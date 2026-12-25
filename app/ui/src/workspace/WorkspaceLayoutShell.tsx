import type { ReactNode, RefObject } from 'react'
import { DesktopPanelTreeLayout } from './DesktopPanelTreeLayout'
import { MobilePanelProjection } from './MobilePanelProjection'

export type WorkspaceLayoutShellProps = {
  isMobile: boolean
  rootRef: RefObject<HTMLDivElement | null>
  searchOverlay: ReactNode | null
  onInteractionCapture: () => void
}

export function WorkspaceLayoutShell({ isMobile, ...shell }: WorkspaceLayoutShellProps) {
  return isMobile
    ? <MobilePanelProjection {...shell} />
    : <DesktopPanelTreeLayout {...shell} />
}
