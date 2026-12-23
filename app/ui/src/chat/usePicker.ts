// The open picker of a composer: its items, the active one, and its keys. It opens only
// for text that the user types, not for a draft that comes back or is recalled.
import { useEffect, useMemo, useState, type KeyboardEvent, type SyntheticEvent } from 'react'
import { fetchComposerCatalog, fetchSessionFiles } from '../hooks/useApi'
import type { SearchEntry } from '../lib/fuzzySearch'
import { setDraftAt } from './dictation'
import { applyChoice, findTrigger, pickerItems, toFileIndex, type ComposerCatalog, type PickerItem } from './picker'

/** Shown at once while a newer answer is on its way. */
const catalogs = new Map<string, ComposerCatalog>()
const fileIndexes = new Map<string, SearchEntry[]>()

/** The cached value of a session, read again each time that `wanted` becomes true. */
function useRefreshed<T>(cache: Map<string, T>, handle: string, wanted: boolean, read: (handle: string, signal: AbortSignal) => Promise<T>): T | undefined {
  const [, setReads] = useState(0)
  useEffect(() => {
    if (!wanted) return
    const abort = new AbortController()
    read(handle, abort.signal).then((value) => {
      cache.set(handle, value)
      setReads(n => n + 1)
    }).catch((e: unknown) => {
      if (!abort.signal.aborted) console.warn('[chat] cannot read what the picker lists:', e)
    })
    return () => abort.abort()
  }, [cache, handle, wanted, read])
  return cache.get(handle)
}

const readFiles = async (handle: string, signal: AbortSignal) => toFileIndex(await fetchSessionFiles(handle, signal))

const NONE: SearchEntry[] = []

export const optionId = (listId: string, index: number) => `${listId}-${index}`

export interface Picker {
  items: PickerItem[]
  active: number
  choose: (item: PickerItem) => void
}

export function usePicker(handle: string, draft: string, enabled: boolean) {
  const [focused, setFocused] = useState(false)
  const [typed, setTyped] = useState<{ text: string; caret: number } | null>(null)
  /** Where the word starts whose list the user closed. */
  const [closedAt, setClosedAt] = useState<number | null>(null)
  const [selected, setSelected] = useState({ query: '', index: 0 })

  const catalog = useRefreshed(catalogs, handle, focused && enabled, fetchComposerCatalog)
  const trigger = useMemo(
    () => (catalog && typed && typed.text === draft ? findTrigger(draft, typed.caret, catalog.skillPrefix) : null),
    [catalog, typed, draft],
  )
  const files = useRefreshed(fileIndexes, handle, enabled && trigger?.lists === 'files', readFiles) ?? NONE
  const items = useMemo(
    () => (catalog && trigger && enabled && trigger.start !== closedAt ? pickerItems(trigger, catalog, files) : []),
    [catalog, trigger, enabled, closedAt, files],
  )
  // Another query starts at its best match.
  const queryKey = trigger ? `${trigger.start} ${trigger.query}` : ''
  const active = selected.query === queryKey ? Math.min(selected.index, items.length - 1) : 0

  const choose = (item: PickerItem) => {
    if (!trigger) return
    const next = applyChoice(draft, trigger, item)
    setTyped(null)
    setDraftAt(handle, next.draft, next.caret)
  }

  const onKeyDown = (e: KeyboardEvent): boolean => {
    if (items.length === 0 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return false
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (step !== 0) setSelected({ query: queryKey, index: (active + step + items.length) % items.length })
    else if (e.key === 'Enter' || e.key === 'Tab') choose(items[active]!)
    else if (e.key === 'Escape') setClosedAt(trigger!.start)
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
      // The closed word is gone, or it was in a draft that is sent.
      if (closedAt !== null && ![draft, text].every(value => /^[@/$]/.test(value.slice(closedAt)))) setClosedAt(null)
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
