export type StateKind = 'waits' | 'crashed' | 'stopped' | 'works' | 'starting' | 'your-turn' | 'quiet' | 'gone'

export function StateMark({ kind, label, muted }: { kind: StateKind; label: string; muted?: boolean }) {
  return <span aria-label={label} className="shrink-0 mt-[3px]"><StateGlyph kind={kind} muted={muted} /></span>
}

export function StateGlyph({ kind, muted = false }: { kind: StateKind; muted?: boolean }) {
  const tone = (color: string) => muted ? 'var(--sol-text-faint)' : color
  const mark = kind === 'waits' ? <circle cx="6" cy="6" r="5" fill={tone('var(--sol-orange)')} />
    : kind === 'crashed' ? <path d="M2.5 2.5 9.5 9.5 M9.5 2.5 2.5 9.5" stroke={tone('var(--sol-red)')} strokeWidth="2.4" strokeLinecap="round" />
      : kind === 'stopped' ? <path d="M4 2.5v7 M8 2.5v7" stroke={tone('var(--sol-orange)')} strokeWidth="2.2" strokeLinecap="round" />
      : kind === 'works' || kind === 'starting' ? <circle cx="6" cy="6" r="4" fill="none" stroke={tone(kind === 'starting' ? 'var(--sol-yellow)' : 'var(--sol-cyan)')} strokeWidth="2.2" strokeDasharray="18 7.2" strokeLinecap="round" />
        : kind === 'your-turn' ? <path d="M2 6.4 4.8 9.2 10 3" fill="none" stroke={tone('var(--sol-yellow)')} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          : kind === 'gone' ? <path d="M3 6h6" stroke="var(--sol-base1)" strokeWidth="1.6" strokeLinecap="round" />
          : <circle cx="6" cy="6" r="3.2" fill="none" stroke="var(--sol-base1)" strokeWidth="1.2" />
  return <svg width="12" height="12" viewBox="0 0 12 12" className="block shrink-0" aria-hidden="true">{mark}</svg>
}
