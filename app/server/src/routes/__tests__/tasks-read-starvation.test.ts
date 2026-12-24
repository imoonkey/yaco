import { describe, it, expect, afterAll } from 'vitest'
import { execFile, spawnSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { platform, tmpdir } from 'os'
import { join } from 'path'
import { fileURLToPath } from 'url'

import { readTaskList } from 'yaco-cli/core/task'
import { isErr } from 'yaco-cli/core/result'
import { buildChildProcessEnv } from '../../lib/ssh-auth'

/** The event-loop gate for the task-GET read cutover, and the harness that
 *  produced the route medians in `plan/all/cli-node-sdk/qa-task-read-cutover.md`.
 *
 *  The design's condition is specific: an already-queued unrelated request must
 *  be starved no longer by the in-process read than by *the complete subprocess
 *  route it replaces*. "Complete" is why this test lives here and not in `cli`:
 *  the old route was `spawnSync('ssh-add')`, which blocked this process on every
 *  request, `buildChildProcessEnv()`, then `execFile` of the yaco binary and an
 *  envelope parse. All but the probe is production code, imported here rather
 *  than reconstructed; the builder still runs the probe on macOS only.
 *
 *  The statistic is the **worst** gap within one invocation, p95 across
 *  invocations. Pooling every gap and taking p95 of that pool is what an
 *  earlier version of this gate did, and it hides the very thing it measures:
 *  one 50 ms stall among four hundred ordinary 1 ms timer gaps does not reach
 *  the 95th percentile. A queued request waits for the worst gap, not the
 *  typical one.
 *
 *  Two fixtures, because a task graph's size is input-controlled: this
 *  repository's graph, and ten times it, both in the directory store the CLI
 *  writes (`.yaco/plan/tasks`).
 *
 *  When the repository's own `.yaco/plan/tasks` is present it is the source of
 *  both; CI does not carry it — the plan is a separate repository — so a
 *  generated tree of the same scale stands in. **Which one
 *  ran is in every test's name**, not only in a console line, because a run on
 *  the stand-in measures something smaller than production and must not be
 *  readable as one that measured the real store. `[repository data]` claims
 *  exactly one thing — the fixtures were seeded from whatever `.yaco/plan/tasks` this
 *  checkout holds. It is not a claim that the graph is current or complete;
 *  `[synthetic data]` is the one that is decidable, and it is the one that was
 *  being reported silently.
 */

const CLI_BIN = fileURLToPath(new URL('../../../../../cli/bin/yaco.mjs', import.meta.url))
const CLI_BUNDLE = fileURLToPath(new URL('../../../../../cli/dist/yaco.mjs', import.meta.url))
const REPO_TASKS = fileURLToPath(new URL('../../../../../.yaco/plan/tasks', import.meta.url))

/** `npm test` in this package alone can run before the CLI is built; the repo's
 *  `scripts/verify.sh` builds it first. Skipping loudly beats a false red. */
const cliBuilt = existsSync(CLI_BIN) && existsSync(CLI_BUNDLE)

/** One bundle file's worth of tasks. Used only when the repository's own graph
 *  is not in this checkout. */
function syntheticFile(index: number): string {
  const graph: Record<string, unknown> = {}
  for (let t = 0; t < 8; t++) {
    graph[`f${index}-t${t}`] = {
      parent: null,
      depends: [],
      state: 'ready',
      workset: 'active',
      title: `Task ${index}/${t}`,
      description: 'd'.repeat(900),
      acceptCriteria: ['criterion one', 'criterion two', 'criterion three'],
      scope: ['cli/src/**', 'app/server/src/**'],
    }
  }
  return JSON.stringify(graph, null, 2) + '\n'
}

function sourceFiles(): { bodies: string[]; source: 'repository' | 'synthetic' } {
  if (existsSync(REPO_TASKS)) {
    const bodies = readdirSync(REPO_TASKS, { withFileTypes: true, recursive: true })
      .filter(e => e.isFile() && e.name === 'tasks.json')
      .map(e => readFileSync(join(e.parentPath, e.name), 'utf-8'))
    if (bodies.length > 0) return { bodies, source: 'repository' }
  }
  return { bodies: Array.from({ length: 60 }, (_, i) => syntheticFile(i)), source: 'synthetic' }
}

const roots: string[] = []

/** A project root holding `factor` copies of the source graph, ids renamed per
 *  copy so there are no duplicates, spread over a directory of bundle files. */
function seedProject(bodies: string[], factor: number): { root: string; tasks: number; files: number } {
  const root = mkdtempSync(join(tmpdir(), 'yaco-starvation-'))
  roots.push(root)
  const copies: Record<string, unknown>[] = []
  let n = 0
  for (let rep = 0; rep < factor; rep++) {
    for (const body of bodies) {
      const graph = JSON.parse(body) as Record<string, unknown>
      copies.push(Object.fromEntries(Object.entries(graph).map(([k, v]) => [`r${n}-${k}`, v])))
      n++
    }
  }
  const tasks = copies.reduce((sum, g) => sum + Object.keys(g).length, 0)

  copies.forEach((graph, i) => {
    const dir = join(root, '.yaco/plan/tasks', `g${i % 12}`, `b${i}`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'tasks.json'), JSON.stringify(graph, null, 2) + '\n')
  })
  return { root, tasks, files: copies.length }
}

/** The route as it was: the ssh-agent probe, the app's own child environment
 *  builder, then the spawned CLI, then the envelope parse. */
function subprocessRoute(cwd: string): Promise<void> {
  // The builder itself probes only on macOS.
  if (platform() !== 'darwin') spawnSync('ssh-add', ['-l'], { stdio: 'ignore' })
  const env = buildChildProcessEnv()
  return new Promise((resolve, reject) => {
    execFile(
      CLI_BIN,
      ['task', 'list', '--workset', 'all', '--json'],
      { cwd, env, maxBuffer: 256 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const raw = (stdout || stderr).trim()
        if (!raw) return reject(err ?? new Error('no envelope'))
        const parsed = JSON.parse(raw) as { ok: boolean }
        return parsed.ok ? resolve() : reject(new Error(raw.slice(0, 200)))
      },
    )
  })
}

/** The route as it is. */
async function inProcessRoute(repoRoot: string): Promise<void> {
  const result = await readTaskList({ repoRoot, workset: 'all' })
  if (isErr(result)) throw new Error(`${result.code}: ${result.message}`)
}

/** The longest a self-rescheduling timer was kept waiting during one call —
 *  what a request already sitting in the queue experiences — plus the call's
 *  own wall time. The closing interval counts: a fully blocking route lets no
 *  beat fire at all, and counting only the beats that happened would score it
 *  zero. */
async function invoke(route: () => Promise<void>): Promise<{ worstGap: number; wall: number }> {
  let last = performance.now()
  let worstGap = 0
  let running = true
  const beat = (): void => {
    const now = performance.now()
    worstGap = Math.max(worstGap, now - last)
    last = now
    if (running) setTimeout(beat, 0)
  }
  setTimeout(beat, 0)
  await new Promise(r => setTimeout(r, 5))
  worstGap = 0
  last = performance.now()

  const started = performance.now()
  await route()
  const wall = performance.now() - started
  running = false
  return { worstGap: Math.max(worstGap, performance.now() - last), wall }
}

const quantile = (values: number[], q: number): number => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0
}

interface Measured { starvationP95: number; medianWall: number }

const summarize = (samples: { worstGap: number; wall: number }[]): Measured => ({
  starvationP95: quantile(samples.map(s => s.worstGap), 0.95),
  medianWall: quantile(samples.map(s => s.wall), 0.5),
})

/** Resolved at module load, not in `beforeAll`, so the source is available
 *  while the test names are being built. */
const { bodies, source } = sourceFiles()

/** Seed one fixture, measure both routes over it **interleaved**, and print the
 *  row the QA artifact's tables are made of.
 *
 *  Interleaved because the design says so, and for a reason this suite has
 *  already been bitten by: run every sample of one route and then every sample
 *  of the other, and each route's numbers belong to a different slice of the
 *  host's day. On a box running other workers that difference is larger than
 *  the effect being measured. Pairs alternate order too (AB, BA, AB…), so
 *  neither route is always the one running on a cache the other just warmed. */
async function compareRoutes(
  factor: number,
  rounds: number,
  label: string,
): Promise<{ subprocess: Measured; inProcess: Measured; tasks: number }> {
  const { root, tasks, files } = seedProject(bodies, factor)
  const routes = {
    subprocess: () => subprocessRoute(root),
    inProcess: () => inProcessRoute(root),
  }
  // Warm both: the first call of each pays module load and page cache.
  await routes.subprocess()
  await routes.inProcess()

  const samples = { subprocess: [] as { worstGap: number; wall: number }[], inProcess: [] as { worstGap: number; wall: number }[] }
  for (let i = 0; i < rounds; i++) {
    const order: (keyof typeof routes)[] =
      i % 2 === 0 ? ['subprocess', 'inProcess'] : ['inProcess', 'subprocess']
    for (const which of order) samples[which].push(await invoke(routes[which]))
  }

  const subprocess = summarize(samples.subprocess)
  const inProcess = summarize(samples.inProcess)
  // eslint-disable-next-line no-console
  console.log(
    `[read-cutover] ${label} — ${files} file(s), ${tasks} tasks (${source} source), ${rounds} interleaved pairs\n` +
      `  before  subprocess  starvation p95=${subprocess.starvationP95.toFixed(2)}ms  median wall=${subprocess.medianWall.toFixed(1)}ms\n` +
      `  after   in process  starvation p95=${inProcess.starvationP95.toFixed(2)}ms  median wall=${inProcess.medianWall.toFixed(1)}ms`,
  )
  return { subprocess, inProcess, tasks }
}

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

const sizeName = (factor: number): string => (factor === 1 ? 'repository-sized' : 'ten-times')

describe.skipIf(!cliBuilt)('GET /:project — in process vs the complete subprocess route', () => {
  for (const [factor, rounds] of [
    [1, 10],
    [10, 4],
  ] as const) {
    const label = `a ${sizeName(factor)} directory store`
    it(`starves a queued callback no longer than the subprocess route on ${label} [${source} data]`, async () => {
      const { subprocess, inProcess, tasks } = await compareRoutes(factor, rounds, label)

      // The design's condition, unqualified.
      expect(inProcess.starvationP95).toBeLessThanOrEqual(subprocess.starvationP95)
      expect(inProcess.medianWall).toBeLessThan(subprocess.medianWall)
      // Anti-vacuity: a route that did nothing would win both.
      expect(tasks).toBeGreaterThan(100)
      expect(subprocess.starvationP95).toBeGreaterThan(0)
    })
  }
})

describe.skipIf(cliBuilt)('starvation gate', () => {
  it('is skipped because cli/dist is not built — run `npm run build` in cli/', () => {
    expect(cliBuilt).toBe(false)
  })
})
