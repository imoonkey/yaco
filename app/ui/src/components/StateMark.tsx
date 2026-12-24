export type StateKind = 'waits' | 'crashed' | 'works' | 'starting' | 'your-turn' | 'quiet'

/** A state as a shape and a color: a disk waits for the user, an open ring works, a check
 *  mark is the turn of the user, a cross is dead, a thin ring is quiet. A muted mark keeps
 *  only the shape: it tells of the past. */
export function StateMark({ kind, label, muted }: { kind: StateKind; label: string; muted?: boolean }) {
  return <span aria-label={label} className="shrink-0 mt-[3px]"><StateGlyph kind={kind} muted={muted} /></span>
}

/** The mark alone, for a line that says the state in words. */
export function StateGlyph({ kind, muted = false }: { kind: StateKind; muted?: boolean }) {
  const tone = (color: string) => muted ? 'var(--sol-text-faint)' : color
  const mark = kind === 'waits' ? <circle cx="6" cy="6" r="5" fill={tone('var(--sol-orange)')} />
    : kind === 'crashed' ? <path d="M2.5 2.5 9.5 9.5 M9.5 2.5 2.5 9.5" stroke={tone('var(--sol-red)')} strokeWidth="2.4" strokeLinecap="round" />
      : kind === 'works' || kind === 'starting' ? <circle cx="6" cy="6" r="4" fill="none" stroke={tone(kind === 'starting' ? 'var(--sol-yellow)' : 'var(--sol-cyan)')} strokeWidth="2.2" strokeDasharray="18 7.2" strokeLinecap="round" />
        : kind === 'your-turn' ? <path d="M2 6.4 4.8 9.2 10 3" fill="none" stroke={tone('var(--sol-yellow)')} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          : <circle cx="6" cy="6" r="3.2" fill="none" stroke="var(--sol-text-faint)" strokeWidth="1.2" />
  return <svg width="12" height="12" viewBox="0 0 12 12" className="block shrink-0" aria-hidden="true">{mark}</svg>
}
