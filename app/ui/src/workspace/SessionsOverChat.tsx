import type { MouseEvent } from 'react'
import { DialogShell } from '../components/DialogShell'
import { useWorkspaceEnv } from './context'
import { PanelFrame } from './PanelFrame'
import { resolvePanelTitle } from './panelMeta'
import { sessionsPanelDef } from './panels/SessionsPanel'

/** On a phone: the list of the sessions over the chat, so that a switch needs no way through "Browse". */
export function SessionsOverChat({ onClose }: { onClose: () => void }) {
  const env = useWorkspaceEnv()
  const { chrome, title, useHeader, Component } = sessionsPanelDef
  // Another session closes the list with its chat. The one that is open does not change the pane.
  const onClick = (e: MouseEvent) => {
    const at = e.target as Element
    if (at.closest('.session-row[aria-current]') && !at.closest('button, input')) onClose()
  }
  return (
    <DialogShell onClose={onClose} animation="sheet" overlayClassName="z-50 items-end justify-center" className="rounded-t-xl w-full flex flex-col overflow-hidden" style={{ height: '75dvh' }}>
      <div data-testid="sessions-over-chat" className="flex-1 min-h-0 flex flex-col" onClick={onClick}>
        <PanelFrame chrome={chrome} title={resolvePanelTitle(title, env)} useHeader={useHeader} panelId={sessionsPanelDef.id}>
          <Component />
        </PanelFrame>
      </div>
    </DialogShell>
  )
}
