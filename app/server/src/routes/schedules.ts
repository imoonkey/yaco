/** Schedule routes. The GET and the validation are in process; each change and each start
 *  is a `yaco schedule` command, which has the lock. */

import { Hono, type Context } from 'hono'
import { CliError, ErrCode } from 'yaco-cli/core/errors'
import { checkScheduleInput, isScheduleId, readScheduleList, type ScheduleInput, type ScheduleView } from 'yaco-cli/core/schedule'
import { readStateFiles } from '../lib/agent'
import { emitRefresh } from '../lib/notify'
import { fail } from '../lib/response'
import { runYacoJson, YacoCommandError } from '../lib/yaco-cli'
import { requireJson } from '../middleware/json'

/** A change can wait 5 s for the lock. */
const CHANGE_TIMEOUT_MS = 10_000
/** A start takes 10 s at most, and it takes the lock two times. */
const RUN_TIMEOUT_MS = 30_000

const TEXT_FIELDS = new Set(['name', 'project', 'provider', 'prompt', 'cron'])

const app = new Hono()

app.onError((err, c) => {
  const code = err instanceof CliError || err instanceof YacoCommandError ? err.code : undefined
  const message = err instanceof YacoCommandError ? err.reason : err.message
  if (code === ErrCode.INVALID || code === ErrCode.USAGE) return fail(c, 400, message)
  if (code === ErrCode.NOT_FOUND) return fail(c, 404, message)
  if (code === ErrCode.CONFLICT) return fail(c, 409, message)
  console.error('[schedules]', err)
  return fail(c, 500, message)
})

// A schedule starts an agent with the rights of the user.
app.on(['POST', 'PATCH', 'DELETE'], '*', requireJson)

/** The CLI also takes a name; a route takes only an id. */
app.use('/:id/*', async (c, next) => isScheduleId(c.req.param('id')) ? next() : fail(c, 404, 'schedule not found'))

const bodyOf = (c: Context): Promise<unknown> => c.req.json().catch(() => null)

/** As `--key=value`, a text is never a flag. */
const textFlags = (texts: Partial<ScheduleInput>): string[] =>
  Object.entries(texts).map(([key, value]) => `--${key}=${value}`)

/** The flags for the fields in `body`. The CLI checks their values. */
function changeFlags(body: unknown): string[] {
  const { enabled, ...texts } = (body ?? {}) as Record<string, unknown>
  for (const [key, value] of Object.entries(texts)) {
    if (!TEXT_FIELDS.has(key) || typeof value !== 'string' || value.includes('\0')) {
      throw new CliError(ErrCode.INVALID, `the ${key} is not valid`)
    }
  }
  if (enabled !== undefined && typeof enabled !== 'boolean') throw new CliError(ErrCode.INVALID, 'enabled must be true or false')
  return [...textFlags(texts), ...(enabled === undefined ? [] : [enabled ? '--on' : '--off'])]
}

/** Run `yaco schedule <command>` for one schedule. After the `--`, `ref` is never a flag. */
async function change(command: 'add' | 'set' | 'rm' | 'run', ref: string, flags: string[] = []): Promise<unknown> {
  const timeout = command === 'run' ? RUN_TIMEOUT_MS : CHANGE_TIMEOUT_MS
  try {
    const data = await runYacoJson(['schedule', command, ...flags, '--json', '--', ref], timeout)
    return (data as { schedule: unknown }).schedule
  } finally {
    emitRefresh('sessions')
  }
}

app.get('/', async (c) => c.json(await readScheduleList(new Date(), readStateFiles)))

app.post('/', async (c) => {
  const { name, enabled, ...texts } = checkScheduleInput(await bodyOf(c))
  const added = await change('add', name, [...textFlags(texts), ...(enabled ? [] : ['--off'])])
  return c.json(added as ScheduleView)
})

/** Change only the fields in the body: an open form can have old values of the others. */
app.patch('/:id', async (c) => {
  await change('set', c.req.param('id'), changeFlags(await bodyOf(c)))
  return c.json({})
})

app.delete('/:id', async (c) => {
  await change('rm', c.req.param('id'))
  return c.json({})
})

/** Start it now, also when it is off. The answer comes when the session is there. */
app.post('/:id/run', async (c) => {
  await change('run', c.req.param('id'))
  return c.json({})
})

export { app as scheduleRoutes }
