// The open picker of a composer: its items, the active one, and its keys. It opens only
// for text that the user types, not for a draft that comes back or is recalled.
import { useEffect, useMemo, useState, type KeyboardEvent, type SyntheticEvent } from 'react'
import { fetchComposerCatalog, fetchSessionFiles } from '../hooks/useApi'
import type { SearchEntry } from '../lib/fuzzySearch'
import { setDraftAt } from './dictation'
import { applyChoice, findTrigger, pickerItems, toFileIndex, type PickerItem } from './picker'

/** What `read` gave last. It is read again each time that `wanted` becomes true. */
function useRefreshed<T>(handle: string, wanted: boolean, read: (handle: string, signal: AbortSignal) => Promise<T>): T | null {
  const [value, setValue] = useState<T | null>(null)
  useEffect(() => {
    if (!wanted) return
    const abort = new AbortController()
    read(handle, abort.signal).then(setValue).catch((e: unknown) => {
      if (!abort.signal.aborted) console.warn('[chat] cannot read what the picker lists:', e)
    })
    return () => abort.abort()
  }, [handle, wanted, read])
  return value
}

const readFiles = async (handle: string, signal: AbortSignal) => toFileIndex(await fetchSessionFiles(handle, signal))

const NONE: SearchEntry[] = []

/** `text` starts with the word, longer or shorter than it was. Not so when another word
 *  replaced it, or the draft was sent. */
function isSameWord(word: string, text: string): boolean {
  const now = /^\S*/.exec(text)![0]
  return now !== '' && (now.startsWith(word) || word.startsWith(now))
}

export const optionId = (listId: string, index: number) => `${listId}-${index}`

export interface Picker {
  items: PickerItem[]
  active: number
  choose: (item: PickerItem) => void
}

export function usePicker(handle: string, draft: string, enabled: boolean) {
  const [focused, setFocused] = useState(false)
  const [typed, setTyped] = useState<{ text: string; caret: number } | null>(null)
  /** The word whose list the user closed. */
  const [closed, setClosed] = useState<{ start: number; word: string } | null>(null)
  const [selected, setSelected] = useState(0)

  const catalog = useRefreshed(handle, focused && enabled, fetchComposerCatalog)
  const trigger = useMemo(
    () => (catalog && typed && typed.text === draft ? findTrigger(draft, typed.caret, catalog.skillPrefix) : null),
    [catalog, typed, draft],
  )
  const files = useRefreshed(handle, enabled && trigger?.lists === 'files', readFiles) ?? NONE
  const items = useMemo(
    () => (catalog && trigger && enabled && trigger.start !== closed?.start ? pickerItems(trigger, catalog, files) : []),
    [catalog, trigger, enabled, closed, files],
  )
  const active = Math.min(selected, items.length - 1)

  const choose = (item: PickerItem) => {
    if (!trigger) return
    const next = applyChoice(draft, trigger, item)
    setTyped(null)
    setDraftAt(handle, next.draft, next.caret)
  }

  const onKeyDown = (e: KeyboardEvent): boolean => {
    if (items.length === 0 || e.shiftKey) return false
    if (e.key !== 'Enter' && (e.metaKey || e.ctrlKey || e.altKey)) return false
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (step !== 0) setSelected((active + step + items.length) % items.length)
    else if (e.key === 'Enter' || e.key === 'Tab') choose(items[active]!)
    else if (e.key === 'Escape') setClosed({ start: trigger!.start, word: draft.slice(trigger!.start, trigger!.end) })
    else return false
    e.preventDefault()
    e.stopPropagation()
    return true
  }

  const read = (e: SyntheticEvent<HTMLTextAreaElement>) => {
    const { value: text, selectionStart, selectionEnd } = e.currentTarget
    return { text, caret: selectionEnd, isRange: selectionStart !== selectionEnd }
  }
  return {
    picker: items.length > 0 ? { items, active, choose } satisfies Picker : null,
    /** True when the key was for the list. */
    onKeyDown,
    onType: (e: SyntheticEvent<HTMLTextAreaElement>) => {
      const { text, caret } = read(e)
      setTyped({ text, caret })
      setSelected(0) // Another query starts at its best match.
      if (closed && ![draft, text].every(value => isSameWord(closed.word, value.slice(closed.start)))) setClosed(null)
    },
    /** The caret moved: the list follows it, or closes. */
    onCaret: (e: SyntheticEvent<HTMLTextAreaElement>) => {
      const { caret, isRange } = read(e)
      setTyped(last => (last === null || isRange ? null : last.caret === caret ? last : { ...last, caret }))
    },
    onFocus: () => setFocused(true),
    onBlur: () => { setFocused(false); setTyped(null) },
  }
}
