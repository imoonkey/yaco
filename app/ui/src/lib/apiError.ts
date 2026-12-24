const STATUS_TEXT: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  413: 'Payload Too Large',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
}

export class ApiError extends Error {
  readonly status: number
  readonly body: Record<string, unknown>

  constructor(status: number, body: Record<string, unknown>) {
    const message = typeof body.error === 'string'
      ? body.error
      : STATUS_TEXT[status] ?? `HTTP ${status}`
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.body = body
  }
}

/** Throw the error of a failed response, with the reason that its body gives. */
export async function assertOk(res: Response): Promise<void> {
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => ({})))
}

/** What to show for a caught value. */
export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))
