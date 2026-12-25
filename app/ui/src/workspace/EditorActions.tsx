import { Sparkles, Columns2, Rows2, Pencil, Eye, type LucideIcon } from 'lucide-react'
import { isDiffTab, isFileTab, type PreviewMode, type SplitDirection, type EditorTabView } from '../hooks/workspaceTypes'
import { isBinaryPreviewFile, isPreviewableFile } from '../lib/binaryFiles'

const SUGGESTIONS_BTN: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  width: 24, height: 22, padding: 0,
  fontSize: 'var(--text-ui-sm)', border: 'none', borderRadius: 'calc(3px * var(--round))', cursor: 'pointer',
}

function PreviewModeToggle({ mode, splitDirection, onChange, onDirectionChange, isTouch }: {
  mode: PreviewMode; splitDirection: SplitDirection
  onChange: (m: PreviewMode) => void; onDirectionChange: (d: SplitDirection) => void; isTouch: boolean
}) {
  const isRight = splitDirection === 'horizontal'
  const modes: { value: PreviewMode; label: string; Icon: LucideIcon }[] = [
    { value: 'edit', label: 'Edit', Icon: Pencil },
    ...(isTouch ? [] : [{ value: 'split' as const, label: isRight ? 'Split preview right' : 'Split preview down', Icon: isRight ? Columns2 : Rows2 }]),
    { value: 'preview', label: 'Preview', Icon: Eye },
  ]

  return (
    <div className="flex items-center shrink-0">
      <div className="flex rounded border overflow-hidden" style={{ borderColor: 'var(--sol-border)' }}>
        {modes.map(({ value, label, Icon }) => {
          const active = mode === value
          const isTurn = value === 'split' && active
          const name = isTurn ? (isRight ? 'Switch split preview down' : 'Switch split preview right') : label
          return (
            <button key={value} onClick={() => (isTurn ? onDirectionChange(isRight ? 'vertical' : 'horizontal') : onChange(value))}
              aria-label={name}
              aria-pressed={active}
              title={name}
              className="flex items-center justify-center cursor-pointer"
              style={{
                width: isTouch ? 34 : 26,
                height: isTouch ? 28 : 22,
                backgroundColor: active ? 'color-mix(in srgb, var(--sol-blue) 8%, transparent)' : 'var(--sol-bg)',
                color: active ? 'var(--sol-blue)' : 'var(--sol-text)',
                borderRight: value !== modes[modes.length - 1].value ? '1px solid var(--sol-border)' : undefined,
              }}>
              <Icon size={13} aria-hidden="true" />
            </button>
          )
        })}
      </div>
    </div>
  )
}

export interface EditorActionsProps {
  tabId: string
  previewMode: PreviewMode
  splitDirection: SplitDirection
  autocompleteEnabled: boolean
  isTouch: boolean
  onSetView: (patch: Partial<EditorTabView>) => void
  onSetAutocomplete: (enabled: boolean) => void
}

export function EditorActions({ tabId, previewMode, splitDirection, autocompleteEnabled, isTouch, onSetView, onSetAutocomplete }: EditorActionsProps) {
  const filePath = isFileTab(tabId) ? tabId : null
  const canTogglePreview = !!filePath && isPreviewableFile(filePath) && !isBinaryPreviewFile(filePath)
  const showSuggestions = !isDiffTab(tabId)
  if (!canTogglePreview && !showSuggestions) return null

  const suggestionsLabel = autocompleteEnabled
    ? 'Suggestions: disable inline suggestions'
    : 'Suggestions: enable inline suggestions'
  const suggestionsTitle = autocompleteEnabled
    ? 'Disable inline suggestions'
    : 'Enable inline suggestions - sends nearby markdown text to the model provider'

  return (
    <div className="flex items-center gap-0.5 shrink-0">
      {showSuggestions && (
        <button
          className="touch-reach"
          onClick={() => onSetAutocomplete(!autocompleteEnabled)}
          title={suggestionsTitle}
          aria-label={suggestionsLabel}
          aria-pressed={autocompleteEnabled}
          style={{
            ...SUGGESTIONS_BTN,
            background: autocompleteEnabled ? 'color-mix(in srgb, var(--sol-blue) 8%, transparent)' : 'transparent',
            color: autocompleteEnabled ? 'var(--sol-text)' : 'var(--sol-text-dim)',
            opacity: autocompleteEnabled ? 1 : 0.6,
          }}
        >
          <Sparkles size={13} aria-hidden="true" />
        </button>
      )}
      {canTogglePreview && (
        <PreviewModeToggle
          mode={previewMode}
          splitDirection={splitDirection}
          onChange={(mode) => onSetView({ previewMode: mode })}
          onDirectionChange={(dir) => onSetView({ splitDirection: dir })}
          isTouch={isTouch}
        />
      )}
    </div>
  )
}
