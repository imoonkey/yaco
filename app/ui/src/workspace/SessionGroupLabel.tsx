import type { SessionWait } from './sessionGroups'

/** The words of a group, with the number of those that wait for the user in color, else of all. */
export function SessionGroupLabel({ name, waits, total }: { name: string; waits: SessionWait['kind'][]; total: number }) {
  const waiting = waits.filter(kind => kind !== 'with-parent')
  const tone = waiting.includes('needs-you') ? 'var(--sol-orange)' : 'var(--sol-yellow)'
  return (
    <>
      {name}
      {waiting.length > 0
        ? <span className="tabular-nums" style={{ color: tone }} aria-label={`${waiting.length} waiting`}>{waiting.length}</span>
        : <span className="tabular-nums font-normal">{total}</span>}
    </>
  )
}
