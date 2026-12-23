// The list of a picker, above the composer. The input keeps the focus, so that a tap
// does not close the keyboard of a phone.
import { useEffect, useRef } from 'react'
import { Folder, Sparkles, Terminal } from 'lucide-react'
import { FileTypeIcon } from '../components/fileExplorerIcons'
import type { PickerItem } from './picker'
import { optionId, type Picker } from './usePicker'

const KIND_LABEL: Record<PickerItem['kind'], string | null> = { command: 'Command', skill: 'Skill', file: null, folder: null }

function KindIcon({ item }: { item: PickerItem }) {
  if (item.kind === 'file') return <FileTypeIcon name={item.label} />
  const Icon = { command: Terminal, skill: Sparkles, folder: Folder }[item.kind]
  return <Icon size={14} className="shrink-0" aria-hidden="true" />
}

export function PickerList({ id, picker: { items, active, choose } }: { id: string; picker: Picker }) {
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    listRef.current?.children[active]?.scrollIntoView({ block: 'nearest' })
  }, [items, active])

  return (
    <div ref={listRef} id={id} role="listbox" aria-label="Suggestions" className="chat-picker" onMouseDown={e => e.preventDefault()}>
      {items.map((item, index) => (
        <div
          key={`${item.kind} ${item.token}`}
          id={optionId(id, index)}
          role="option"
          aria-selected={index === active}
          title={item.detail}
          onClick={() => choose(item)}
          className="chat-picker-row flex items-center gap-2 px-2.5 text-ui-md cursor-pointer"
        >
          <KindIcon item={item} />
          <span className="chat-picker-name truncate">{item.label}</span>
          <span className="chat-picker-detail flex-1 min-w-0 truncate text-ui-sm">{item.detail}</span>
          {KIND_LABEL[item.kind] && <span className="chat-picker-detail shrink-0 text-ui-sm">{KIND_LABEL[item.kind]}</span>}
        </div>
      ))}
    </div>
  )
}
