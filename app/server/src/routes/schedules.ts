import { Hono, type Context } from 'hono'
import { fail } from '../lib/response'
import { forgetRuns, listSchedules, RunRefused, runSchedule } from '../lib/scheduler'
import { addSchedule, parseScheduleInput, readSchedules, removeSchedule, replaceSchedule } from '../lib/schedules'

const app = new Hono()

app.onError((err, c) => {
  console.error('[schedules]', err)
  return fail(c, 500, err.message)
})

// A schedule starts an agent with the rights of the user. A JSON media type forces a
// CORS preflight, so a page on another origin cannot write or run one.
app.use('*', async (c, next) => {
  const type = c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase()
  if (c.req.method !== 'GET' && type !== 'application/json') return fail(c, 415, 'content-type must be application/json')
  await next()
})

const inputOf = async (c: Context) => parseScheduleInput(await c.req.json().catch(() => null))
const findSchedule = async (id: string) => (await readSchedules()).find((s) => s.id === id)

app.get('/', async (c) => c.json({
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  schedules: await listSchedules(new Date()),
}))

app.post('/', async (c) => {
  const input = await inputOf(c)
  return typeof input === 'string' ? fail(c, 400, input) : c.json(await addSchedule(input))
})

app.put('/:id', async (c) => {
  const id = c.req.param('id')
  if (!await findSchedule(id)) return fail(c, 404, 'schedule not found')
  const input = await inputOf(c)
  if (typeof input === 'string') return fail(c, 400, input)
  await replaceSchedule({ id, ...input })
  return c.json({})
})

app.delete('/:id', async (c) => {
  const id = c.req.param('id')
  if (!await findSchedule(id)) return fail(c, 404, 'schedule not found')
  await removeSchedule(id)
  await forgetRuns(id)
  return c.json({})
})

/** Start it now, also when it is off. The answer comes when the session is there. */
app.post('/:id/run', async (c) => {
  const schedule = await findSchedule(c.req.param('id'))
  if (!schedule) return fail(c, 404, 'schedule not found')
  try {
    await runSchedule(schedule, new Date())
    return c.json({})
  } catch (err) {
    if (err instanceof RunRefused) return fail(c, 409, err.message)
    throw err
  }
})

export { app as scheduleRoutes }
