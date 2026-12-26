import { continueStopped, resumeSession } from '../hooks/useApi'
import type { AgentSession } from '../types'
import { toastFailure } from './write'

export async function continueSessions(names: string[]): Promise<void> {
  try {
    await continueStopped(names)
  } catch (err) {
    toastFailure(names.length === 1 ? `continue ${names[0]}` : 'continue all stopped sessions', err, 'continue-stopped')
  }
}

/** For one that is gone, for example after a crash. */
export async function openAgain({ name, provider, sessionId = '', sessionPath = '' }: AgentSession): Promise<void> {
  try {
    await resumeSession({ provider, id: sessionId, cwd: sessionPath }, name)
  } catch (err) {
    toastFailure(`continue ${name}`, err)
  }
}
