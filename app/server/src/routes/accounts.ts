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

const optional = (value: unknown, type: string) => value === undefined || typeof value === type

function isAccountsPayload(payload: unknown): payload is ProviderAccounts[] {
  return Array.isArray(payload) && payload.every((entry) => {
    if (!entry || typeof entry !== 'object') return false
    const value = entry as Record<string, unknown>
    const live = value.live as Record<string, unknown> | null | undefined
    const error = value.error as Record<string, unknown> | undefined
    return typeof value.provider === 'string'
      && (live === undefined || live === null
        || (typeof live === 'object' && !Array.isArray(live) && optional(live.email, 'string') && optional(live.profile, 'string')))
      && (error === undefined || (typeof error === 'object' && error !== null
        && typeof error.code === 'string' && typeof error.message === 'string'))
      && Array.isArray(value.accounts)
      && value.accounts.every((account) => {
        const a = account as Record<string, unknown> | null
        return !!a && typeof a.name === 'string' && typeof a.active === 'boolean' && optional(a.email, 'string')
      })
  })
}

/** The CLI confirmed exactly the operation that was asked for. */
function confirms(action: 'save' | 'use', payload: unknown, provider: string, name: string): boolean {
  if (!payload || typeof payload !== 'object') return false
  const p = payload as Record<string, unknown>
  if (p.provider !== provider) return false
  return action === 'save'
    ? p.name === name
    : p.active === name && typeof p.changed === 'boolean' && optional(p.notice, 'string') && optional(p.previous, 'string')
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
    // A JSON media type forces a CORS preflight, so a page on another origin
    // cannot switch the login with a "simple" cross-site POST.
    if (c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
      return fail(c, 415, 'content-type must be application/json')
    }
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
      if (!confirms(action, payload, provider, name)) return fail(c, 500, `invalid yaco agent account ${action} payload`)
      return c.json(payload)
    } catch (error) {
      return failFromCliError(c, error)
    }
  })
}

export const accountsRoutes = app
