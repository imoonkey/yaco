import { Hono } from 'hono'
import { fail } from '../lib/response'
import { YACO_AGENT_COMMAND_TIMEOUT_MS } from '../lib/constants'
import { CLI_NAME, failFromCliError, runYacoJson } from '../lib/yaco-cli'

interface ProviderAccounts {
  provider: string
  live?: { email?: string, profile?: string } | null
  accounts: Array<{ name: string, email?: string, active: boolean }>
  error?: { code: string, message: string }
}

function isAccountsPayload(payload: unknown): payload is ProviderAccounts[] {
  return Array.isArray(payload) && payload.every((entry) => {
    if (!entry || typeof entry !== 'object') return false
    const value = entry as Record<string, unknown>
    return typeof value.provider === 'string'
      && Array.isArray(value.accounts)
      && value.accounts.every((account) => {
        const a = account as Record<string, unknown> | null
        return !!a && typeof a.name === 'string' && typeof a.active === 'boolean'
      })
  })
}

function isResultPayload(payload: unknown): payload is { provider: string } {
  return !!payload && typeof payload === 'object' && typeof (payload as { provider?: unknown }).provider === 'string'
}

const app = new Hono()

app.get('/', async (c) => {
  try {
    const payload = await runYacoJson(['agent', 'account', 'list', '--json'], YACO_AGENT_COMMAND_TIMEOUT_MS)
    if (!isAccountsPayload(payload)) return fail(c, 500, 'invalid yaco agent account list payload')
    return c.json(payload)
  } catch (error) {
    return failFromCliError(c, error)
  }
})

for (const action of ['save', 'use'] as const) {
  app.post(`/${action}`, async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return fail(c, 400, 'body must be JSON: {provider, name}')
    }
    const { provider, name } = (body ?? {}) as { provider?: unknown, name?: unknown }
    if (typeof provider !== 'string' || !CLI_NAME.test(provider)
      || typeof name !== 'string' || !CLI_NAME.test(name)) {
      return fail(c, 400, `provider and name must match ${CLI_NAME.source}`)
    }
    try {
      const payload = await runYacoJson(['agent', 'account', action, provider, name, '--json'], YACO_AGENT_COMMAND_TIMEOUT_MS)
      if (!isResultPayload(payload)) return fail(c, 500, `invalid yaco agent account ${action} payload`)
      return c.json(payload)
    } catch (error) {
      return failFromCliError(c, error)
    }
  })
}

export const accountsRoutes = app
