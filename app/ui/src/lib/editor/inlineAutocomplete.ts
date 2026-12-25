import {
  StateField,
  StateEffect,
  EditorSelection,
  Compartment,
  Prec,
} from '@codemirror/state'
import type { Extension, EditorState, Text } from '@codemirror/state'
import {
  EditorView,
  ViewPlugin,
  Decoration,
  WidgetType,
  keymap,
} from '@codemirror/view'
import type { DecorationSet, ViewUpdate } from '@codemirror/view'
import { isolateHistory } from '@codemirror/commands'
import type { SuggestionEvent } from './suggestionMetrics'

export type CompletionProvider = (
  prefix: string,
  suffix: string,
  filePath: string,
  signal: AbortSignal,
) => Promise<string>

// Only event names: no text of the document may reach the metrics.
export type SuggestionSink = (event: SuggestionEvent) => void
const noopSink: SuggestionSink = () => {}

export const SUGGESTION_DEBOUNCE_MS = 1000
const REQUEST_TIMEOUT_MS = 3000

const MARKDOWN_EXTS = ['.md', '.markdown', '.mdx']

function isMarkdownPath(filePath: string): boolean {
  const lower = filePath.toLowerCase()
  return MARKDOWN_EXTS.some(ext => lower.endsWith(ext))
}

// The content of a file that is likely a secret never leaves the machine. The server checks it too.
export function isSecretPath(filePath: string): boolean {
  const segments = filePath.split('/')
  const base = segments[segments.length - 1] ?? filePath
  if (/^\.env/.test(base)) return true
  if (/\.(pem|key|crt)$/i.test(base)) return true
  if (base === 'id_rsa') return true
  if (segments.includes('.ssh')) return true
  if (segments.includes('secrets')) return true
  return false
}

function isEligibleFile(filePath: string): boolean {
  return isMarkdownPath(filePath) && !isSecretPath(filePath)
}

// A fence closes only with the same char, at least as long, and nothing after it.
export function isInsideFence(doc: Text, pos: number): boolean {
  const before = doc.sliceString(0, pos)
  let fence: { char: string; len: number } | null = null
  for (const line of before.split('\n')) {
    const m = line.match(/^\s*(`{3,}|~{3,})(.*)$/)
    if (!m) continue
    const char = m[1][0]
    const len = m[1].length
    if (!fence) {
      fence = { char, len }
    } else if (char === fence.char && len >= fence.len && m[2].trim() === '') {
      fence = null
    }
  }
  return fence !== null
}

export function isMidWord(doc: Text, pos: number): boolean {
  const charBefore = pos > 0 ? doc.sliceString(pos - 1, pos) : ''
  const charAfter = pos < doc.length ? doc.sliceString(pos, pos + 1) : ''
  return /\w/.test(charBefore) && /\w/.test(charAfter)
}

const MAX_GHOST_LINES = 2
function clampGhostLines(text: string): string {
  const kept: string[] = []
  let content = 0
  for (const line of text.split('\n')) {
    if (line.trim()) {
      if (content === MAX_GHOST_LINES) break
      content++
    }
    kept.push(line)
  }
  return kept.join('\n').replace(/\s+$/, '')
}

type SuggestionState = { text: string; pos: number; docVersion: number } | null

// This effect wins over the clear on a document change, so accept-word can change the text and keep
// the rest visible.
const setSuggestion = StateEffect.define<SuggestionState>()

const requestSuggestion = StateEffect.define<null>()

const cancelSuggestion = StateEffect.define<null>()

const suggestionField = StateField.define<SuggestionState>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(setSuggestion)) return e.value
      if (e.is(cancelSuggestion)) return null
    }
    if (value && (tr.docChanged || tr.selection)) return null
    return value
  },
})

const GHOST_STYLE = {
  color: 'var(--sol-base1)',
  opacity: '0.7',
  fontStyle: 'italic',
} as const

class InlineGhostWidget extends WidgetType {
  text: string
  constructor(text: string) { super(); this.text = text }

  toDOM() {
    const span = document.createElement('span')
    span.textContent = this.text
    span.style.color = GHOST_STYLE.color
    span.style.opacity = GHOST_STYLE.opacity
    span.style.fontStyle = GHOST_STYLE.fontStyle
    span.style.whiteSpace = 'pre-wrap'
    span.className = 'cm-inline-ghost'
    return span
  }

  eq(other: InlineGhostWidget) { return this.text === other.text }
  ignoreEvent() { return true }
}

const ghostDecorations = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(_, tr) {
    const suggestion = tr.state.field(suggestionField)
    if (!suggestion || !suggestion.text) return Decoration.none
    if (suggestion.pos > tr.state.doc.length) return Decoration.none

    return Decoration.set([
      Decoration.widget({ widget: new InlineGhostWidget(suggestion.text), side: 1 }).range(suggestion.pos),
    ])
  },
  provide: f => EditorView.decorations.from(f),
})

let statusCache: { enabled: boolean; checkedAt: number } | null = null
const STATUS_BACKOFF_MS = 60_000

async function checkEnabled(): Promise<boolean> {
  if (statusCache && Date.now() - statusCache.checkedAt < STATUS_BACKOFF_MS) {
    return statusCache.enabled
  }
  try {
    const res = await fetch('/api/autocomplete/status')
    if (!res.ok) throw new Error()
    const data = await res.json()
    statusCache = { enabled: data.enabled === true, checkedAt: Date.now() }
  } catch {
    statusCache = { enabled: false, checkedAt: Date.now() }
  }
  return statusCache.enabled
}

function createFetchPlugin(provider: CompletionProvider, filePath: string, onEvent: SuggestionSink) {
  const eligibleFile = isEligibleFile(filePath)

  return ViewPlugin.define(view => {
    let debounceTimer: ReturnType<typeof setTimeout> | null = null
    let abortController: AbortController | null = null
    let enabled: boolean | null = null
    let fetchVersion = 0

    function initStatus() {
      checkEnabled().then(e => { enabled = e })
    }
    if (eligibleFile) initStatus()

    // Every cancel comes through here: the new version drops a late response.
    function cancelPending() {
      if (debounceTimer != null) { clearTimeout(debounceTimer); debounceTimer = null }
      if (abortController) { abortController.abort(); abortController = null }
      fetchVersion++
    }

    function contextEligible(state: EditorState): boolean {
      const sel = state.selection.main
      if (!sel.empty) return false
      if (view.composing) return false
      if (isInsideFence(state.doc, sel.head)) return false
      if (isMidWord(state.doc, sel.head)) return false
      return true
    }

    async function fetchAt(pos: number, docLen: number, myVersion: number) {
      const controller = new AbortController()
      abortController = controller
      const { signal } = controller
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)

      const doc = view.state.doc
      const prefix = doc.sliceString(0, pos)
      const suffix = doc.sliceString(pos)

      try {
        const raw = await provider(prefix, suffix, filePath, signal)
        if (signal.aborted) return

        if (fetchVersion !== myVersion) return
        if (view.state.selection.main.head !== pos) return
        if (view.state.doc.length !== docLen) return

        const text = clampGhostLines(raw)
        if (text) {
          onEvent('shown')
          view.dispatch({
            effects: setSuggestion.of({ text, pos, docVersion: myVersion }),
          })
        }
      } catch {
        // A genuine provider/network rejection — not a user-cancel or timeout
        // abort (those set signal.aborted and are expected, not errors).
        if (signal.aborted) return
        onEvent('error')
      } finally {
        clearTimeout(timeout)
      }
    }

    function schedule(manual: boolean) {
      if (!enabled) return
      if (!contextEligible(view.state)) return
      if (!manual && view.state.field(suggestionField)) return

      cancelPending()
      const myVersion = fetchVersion
      const pos = view.state.selection.main.head
      const docLen = view.state.doc.length
      const run = () => {
        if (fetchVersion !== myVersion) return
        if (view.state.selection.main.head !== pos) return
        if (view.state.doc.length !== docLen) return
        void fetchAt(pos, docLen, myVersion)
      }
      if (manual) run()
      else debounceTimer = setTimeout(run, SUGGESTION_DEBOUNCE_MS)
    }

    return {
      update(update: ViewUpdate) {
        if (!eligibleFile) return

        if (enabled === false && statusCache && Date.now() - statusCache.checkedAt >= STATUS_BACKOFF_MS) {
          initStatus()
        }
        if (!enabled) { cancelPending(); return }

        if (update.transactions.some(tr => tr.effects.some(e => e.is(cancelSuggestion)))) {
          cancelPending()
          return
        }

        if (update.transactions.some(tr => tr.effects.some(e => e.is(requestSuggestion)))) {
          schedule(true)
          return
        }

        // CodeMirror tags paste and drop as `input` too, so ask for `input.type`.
        const typing = update.transactions.some(tr => tr.isUserEvent('input.type'))
        if (!typing) {
          if (update.selectionSet || update.docChanged) cancelPending()
          return
        }

        if (update.startState.field(suggestionField)) onEvent('dismissed_typing')

        if (!update.startState.selection.main.empty) return

        schedule(false)
      },

      destroy() {
        cancelPending()
      },
    }
  })
}

function createGhostKeymap(onEvent: SuggestionSink) {
  return Prec.highest(keymap.of([
  {
    key: 'Tab',
    run(view) {
      const suggestion = view.state.field(suggestionField)
      if (!suggestion) return false

      onEvent('accepted_full')
      view.dispatch({
        changes: { from: suggestion.pos, insert: suggestion.text },
        selection: EditorSelection.cursor(suggestion.pos + suggestion.text.length),
        effects: setSuggestion.of(null),
        annotations: isolateHistory.of('full'),
        userEvent: 'input.complete',
      })
      return true
    },
  },
  {
    // Take the key only when a ghost was visible, so that Esc still reaches the search panel.
    key: 'Escape',
    run(view) {
      const had = view.state.field(suggestionField) != null
      if (had) onEvent('dismissed_escape')
      view.dispatch({ effects: cancelSuggestion.of(null) })
      return had
    },
  },
  {
    key: 'Alt-Tab',
    run(view) {
      view.dispatch({ effects: requestSuggestion.of(null) })
      return true
    },
  },
  ]))
}

const eventHandlers = EditorView.domEventHandlers({
  blur(_, view) {
    view.dispatch({ effects: cancelSuggestion.of(null) })
    return false
  },
  // Clear before the paste: the widget would move the paste position.
  paste(_, view) {
    view.dispatch({ effects: cancelSuggestion.of(null) })
    return false
  },
})

export const autocompleteCompartment = new Compartment()

export function inlineAutocomplete(
  provider: CompletionProvider,
  filePath: string,
  onEvent: SuggestionSink = noopSink,
): Extension {
  return [
    suggestionField,
    ghostDecorations,
    createFetchPlugin(provider, filePath, onEvent),
    createGhostKeymap(onEvent),
    eventHandlers,
  ]
}
