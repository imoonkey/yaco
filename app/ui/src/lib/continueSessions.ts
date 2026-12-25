import { continueStopped } from '../hooks/useApi'
import { toastFailure } from './write'

export async function continueSessions(names: string[]): Promise<void> {
  try {
    await continueStopped(names)
  } catch (err) {
    toastFailure(names.length === 1 ? `continue ${names[0]}` : 'continue all stopped sessions', err, 'continue-stopped')
  }
}
