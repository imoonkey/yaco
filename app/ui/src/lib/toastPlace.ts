import { isMobileNow } from '../hooks/useIsMobile'

/** Not where the notices of agents come: they would cover the button of the toast. On a phone those
 * come at the top. */
export const undoPlace = () => (isMobileNow() ? 'bottom-center' : 'bottom-left')
/** The bottom of a phone has Send, and this toast stays for long. */
export const offerPlace = () => (isMobileNow() ? undefined : 'bottom-left')
