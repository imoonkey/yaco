import { useWorkspaceEnv } from './context'
import { getPanelDefinition, type PanelDefinition } from './panelRegistry'
import { resolvePanelTitle } from './panelMeta'
import { PanelFrame } from './PanelFrame'
import { usePanelChromeSlot } from './panelChrome'
import { PanelInstanceProvider, type Parked } from './panelInstance'

// Any value: the ids come from a stored layout. `instanceId` is the panel type for a singleton.
export type PanelHostProps = { id: unknown; instanceId?: string; visible?: boolean; parked?: Parked }

export function PanelHost({ id, instanceId, visible = true, parked }: PanelHostProps) {
  const def = getPanelDefinition(id)
  // No hooks on this path. The key gives another panel a new fiber, because each one has another
  // header hook.
  if (!def) return <PanelPlaceholder id={id} />
  return <HostedPanel key={def.id} def={def} instanceId={instanceId ?? def.id} visible={visible} parked={parked} />
}

function HostedPanel({ def, instanceId, visible, parked }: { def: PanelDefinition; instanceId: string; visible: boolean; parked?: Parked }) {
  const env = useWorkspaceEnv()
  const slot = usePanelChromeSlot(def.id)
  const Body = def.Component
  return (
    <PanelInstanceProvider value={{ type: def.id, instanceId, visible, parked }}>
      <PanelFrame
        chrome={def.chrome}
        title={resolvePanelTitle(def.title, env)}
        useHeader={def.useHeader}
        slot={slot}
        panelId={def.id}
      >
        <Body />
      </PanelFrame>
    </PanelInstanceProvider>
  )
}

function PanelPlaceholder({ id }: { id: unknown }) {
  const label = typeof id === 'string' && id.length > 0 ? id : 'unknown'
  return (
    <div
      role="note"
      aria-label={`Panel ${label} unavailable`}
      className="flex h-full w-full items-center justify-center p-4 text-ui-sm select-none"
      style={{ color: 'var(--sol-text-faint)' }}
    >
      Panel “{label}” is not registered.
    </div>
  )
}
