import type { AttentionBadge, AttentionTier, BadgeColor } from '../hooks/useAttention'

export function tierColor(tier: AttentionTier): BadgeColor {
  switch (tier) {
    case 'critical': return 'red'
    case 'action': return 'orange'
    case 'handoff': return 'yellow'
    default: return null
  }
}

export function badgeColorVar(color: BadgeColor): string {
  switch (color) {
    case 'red': return 'var(--sol-red)'
    case 'yellow': return 'var(--sol-yellow)'
    case 'orange':
    default: return 'var(--sol-orange)'
  }
}

const URGENCY: BadgeColor[] = [null, 'yellow', 'orange', 'red']

/** One badge for many: all counts, the most urgent color. */
export function sumBadges(badges: (AttentionBadge | undefined)[]): AttentionBadge {
  return badges.reduce<AttentionBadge>((sum, badge) => (badge ? {
    count: sum.count + badge.count,
    color: URGENCY[Math.max(URGENCY.indexOf(sum.color), URGENCY.indexOf(badge.color))]!,
  } : sum), { count: 0, color: null })
}
