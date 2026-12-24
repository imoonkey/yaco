import { Hono } from 'hono'
import { fail } from '../lib/response'
import { YACO_ACCOUNT_CHANGE_TIMEOUT_MS, YACO_AGENT_COMMAND_TIMEOUT_MS } from '../lib/constants'
import { ACCOUNT_NAME, CLI_NAME, failFromCliError, runYacoJson } from '../lib/yaco-cli'

interface ProviderAccounts {
  provider: string
  live?: { email?: string, profile?: string } | null
  accounts: Array<{ name: string, active: boolean }>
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
        return !!a && typeof a.name === 'string' && typeof a.active === 'boolean'
      })
  })
}

/** The CLI confirmed exactly the operation that was asked for: `use` takes a
 *  name or a unique prefix of one and answers the full name. */
function confirms(payload: unknown, provider: string, name?: string): boolean {
  if (!payload || typeof payload !== 'object') return false
  const p = payload as Record<string, unknown>
  if (p.provider !== provider) return false
  return name === undefined
    ? typeof p.name === 'string'
    : typeof p.active === 'string' && p.active.startsWith(name) && typeof p.changed === 'boolean'
      && optional(p.notice, 'string') && optional(p.previous, 'string')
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

/** `POST /save {provider}` saves the live login; `POST /use {provider, name}` switches. */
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
      return fail(c, 400, 'body must be JSON')
    }
    const { provider, name } = (body ?? {}) as { provider?: unknown, name?: unknown }
    if (typeof provider !== 'string' || !CLI_NAME.test(provider)) {
      return fail(c, 400, `provider must match ${CLI_NAME.source}`)
    }
    if (action === 'use' && (typeof name !== 'string' || !ACCOUNT_NAME.test(name))) {
      return fail(c, 400, `name must match ${ACCOUNT_NAME.source}`)
    }
    const target = action === 'use' ? name as string : undefined
    try {
      const payload = await runYacoJson(
        ['agent', 'account', action, provider, ...(target ? [target] : []), '--json'],
        YACO_ACCOUNT_CHANGE_TIMEOUT_MS,
      )
      if (!confirms(payload, provider, target)) return fail(c, 500, `invalid yaco agent account ${action} payload`)
      return c.json(payload)
    } catch (error) {
      return failFromCliError(c, error)
    }
  })
}

export const accountsRoutes = app
