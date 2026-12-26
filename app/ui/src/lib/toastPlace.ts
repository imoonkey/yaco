import { isMobileNow } from '../hooks/useIsMobile'

/** Not where the notices of agents come: they would cover Undo. On a phone those come at
 * the top. */
export const undoPlace = () => (isMobileNow() ? 'bottom-center' : 'bottom-left')
