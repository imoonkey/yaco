/** Schedule routes. The GET and the validation are in process; each change and each start
 *  is a `yaco schedule` command, which has the lock. */

import { Hono, type Context } from 'hono'
import { CliError, ErrCode } from 'yaco-cli/core/errors'
import { checkScheduleInput, readScheduleList, type ScheduleView } from 'yaco-cli/core/schedule'
import { readStateFiles, runYacoJson, YacoCommandError } from '../lib/agent'
import { emitRefresh } from '../lib/notify'
import { fail } from '../lib/response'
import { requireJson } from '../middleware/json'

/** A change can wait 5 s for the lock. */
const CHANGE_TIMEOUT_MS = 10_000
/** A start takes 10 s at most, and it takes the lock two times. */
const RUN_TIMEOUT_MS = 30_000

const app = new Hono()

app.onError((err, c) => {
  const code = err instanceof CliError || err instanceof YacoCommandError ? err.code : undefined
  const message = err instanceof YacoCommandError ? err.reason : err.message
  if (code === ErrCode.INVALID) return fail(c, 400, message)
  if (code === ErrCode.NOT_FOUND) return fail(c, 404, message)
  if (code === ErrCode.CONFLICT) return fail(c, 409, message)
  console.error('[schedules]', err)
  return fail(c, 500, message)
})

// A schedule starts an agent with the rights of the user.
app.on(['POST', 'PUT', 'DELETE'], '*', requireJson)

/** The flags for the schedule in the body, but not its name. As `--key=value`, a text is
 *  never a flag. */
async function bodyOf(c: Context): Promise<{ name: string; enabled: boolean; flags: string[] }> {
  const { name, enabled, ...texts } = checkScheduleInput(await c.req.json().catch(() => null))
  return { name, enabled, flags: Object.entries(texts).map(([key, value]) => `--${key}=${value}`) }
}

/** Run `yaco schedule <command>` for one schedule. After the `--`, `ref` is never a flag. */
async function change(command: 'add' | 'set' | 'rm' | 'run', ref: string, flags: string[] = []): Promise<unknown> {
  const timeout = command === 'run' ? RUN_TIMEOUT_MS : CHANGE_TIMEOUT_MS
  try {
    const data = await runYacoJson(['schedule', command, ...flags, '--json', '--', ref], timeout, `schedule ${command}`)
    return (data as { schedule: unknown }).schedule
  } finally {
    emitRefresh('sessions')
  }
}

app.get('/', async (c) => c.json(await readScheduleList(new Date(), readStateFiles)))

app.post('/', async (c) => {
  const { name, enabled, flags } = await bodyOf(c)
  const added = await change('add', name, enabled ? flags : [...flags, '--off'])
  return c.json(added as ScheduleView)
})

app.put('/:id', async (c) => {
  const { name, enabled, flags } = await bodyOf(c)
  await change('set', c.req.param('id'), [`--name=${name}`, ...flags, enabled ? '--on' : '--off'])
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
