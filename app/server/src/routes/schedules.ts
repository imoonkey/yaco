import { Hono, type Context } from 'hono'
import { fail } from '../lib/response'
import { listSchedules, RunRefused, runSchedule } from '../lib/scheduler'
import { addSchedule, parseScheduleInput, readSchedules, removeSchedule, replaceSchedule } from '../lib/schedules'
import { requireJson } from '../middleware/json'

const app = new Hono()

app.onError((err, c) => {
  console.error('[schedules]', err)
  return fail(c, 500, err.message)
})

// A schedule starts an agent with the rights of the user.
app.on(['POST', 'PUT', 'DELETE'], '*', requireJson)

const inputOf = async (c: Context) => parseScheduleInput(await c.req.json().catch(() => null))

app.get('/', async (c) => c.json({
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  schedules: await listSchedules(new Date()),
}))

app.post('/', async (c) => {
  const input = await inputOf(c)
  return typeof input === 'string' ? fail(c, 400, input) : c.json(await addSchedule(input))
})

app.put('/:id', async (c) => {
  const input = await inputOf(c)
  if (typeof input === 'string') return fail(c, 400, input)
  return await replaceSchedule({ id: c.req.param('id'), ...input }) ? c.json({}) : fail(c, 404, 'schedule not found')
})

app.delete('/:id', async (c) => (
  await removeSchedule(c.req.param('id')) ? c.json({}) : fail(c, 404, 'schedule not found')
))

/** Start it now, also when it is off. The answer comes when the session is there. */
app.post('/:id/run', async (c) => {
  const id = c.req.param('id')
  if (!(await readSchedules()).some((s) => s.id === id)) return fail(c, 404, 'schedule not found')
  try {
    await runSchedule(id, new Date())
    return c.json({})
  } catch (err) {
    if (err instanceof RunRefused) return fail(c, 409, err.message)
    throw err
  }
})

export { app as scheduleRoutes }
