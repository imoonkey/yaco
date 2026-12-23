import { Hono } from 'hono'
import { fail } from '../lib/response'
import { YACO_AGENT_USAGE_TIMEOUT_MS } from '../lib/constants'
import { ACCOUNT_NAME, CLI_NAME, failFromCliError, runYacoJson } from '../lib/yaco-cli'

interface UsageError {
  code: string
  message: string
}

interface UsageWindow {
  window: string
  scope?: string
  percent: number
  resetsAt?: string
}

interface ProviderUsage {
  provider: string
  account?: string
  plan?: string
  checkedAt: string
  windows: UsageWindow[]
  error?: UsageError
  saveError?: UsageError
}

function isOptionalError(value: unknown): value is UsageError | undefined {
  if (value === undefined) return true
  if (typeof value !== 'object' || value === null) return false
  const error = value as Record<string, unknown>
  return typeof error.code === 'string' && typeof error.message === 'string'
}

function isUsagePayload(payload: unknown): payload is ProviderUsage[] {
  if (!Array.isArray(payload)) return false
  return payload.every((entry) => {
    if (!entry || typeof entry !== 'object') return false
    const usage = entry as Record<string, unknown>
    const provider = typeof usage.provider === 'string'
    const checkedAt = typeof usage.checkedAt === 'string'
    const windows = Array.isArray(usage.windows) ? usage.windows : null
    const hasWindows = windows?.every((window) => {
      if (!window || typeof window !== 'object') return false
      const detail = window as Record<string, unknown>
      const windowName = typeof detail.window === 'string' && detail.window.trim() !== ''
      const isPercent =
        typeof detail.percent === 'number'
        && Number.isFinite(detail.percent)
        && detail.percent >= 0
      return windowName && isPercent
    }) ?? false
    if (!provider || !checkedAt || windows === null || !hasWindows) return false
    return isOptionalError(usage.error) && isOptionalError(usage.saveError)
  })
}

async function respond(
  c: Parameters<typeof fail>[0],
  args: string[],
  only?: { provider: string, account: string },
): Promise<Response> {
  try {
    const payload = await runYacoJson(args, YACO_AGENT_USAGE_TIMEOUT_MS)
    const matches = !only || (Array.isArray(payload) && payload.length === 1
      && payload[0].provider === only.provider && payload[0].account === only.account)
    if (!isUsagePayload(payload) || !matches) {
      return fail(c, 500, 'invalid yaco agent usage payload')
    }
    return c.json(payload)
  } catch (error) {
    return failFromCliError(c, error)
  }
}

const app = new Hono()

/** `?provider=<id>&account=<name>`: one provider, optionally one saved account. */
app.get('/', async (c) => {
  const provider = c.req.query('provider')
  const account = c.req.query('account')
  if ((provider !== undefined && !CLI_NAME.test(provider)) || (account !== undefined && !ACCOUNT_NAME.test(account))) {
    return fail(c, 400, `provider must match ${CLI_NAME.source} and account ${ACCOUNT_NAME.source}`)
  }
  if (account !== undefined && provider === undefined) {
    return fail(c, 400, 'account needs a provider')
  }
  return respond(c, [
    'agent', 'usage',
    ...(provider ? [provider] : []),
    ...(account ? ['--account', account] : []),
    '--json',
  ], provider && account ? { provider, account } : undefined)
})

app.post('/refresh', (c) => respond(c, ['agent', 'usage', '--fresh', '--json']))

export const usageRoutes = app
