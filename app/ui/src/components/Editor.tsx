import { useRef, useEffect } from 'react'
import { isCloseShortcut } from '../lib/shortcuts'
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, scrollPastEnd } from '@codemirror/view'
import { EditorState, EditorSelection, Compartment, Annotation, Transaction } from '@codemirror/state'
import { markdown } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { defaultKeymap, indentWithTab, history, historyKeymap } from '@codemirror/commands'
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search'
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { syntaxHighlighting, bracketMatching, indentOnInput, indentUnit, foldGutter, foldKeymap, LanguageDescription } from '@codemirror/language'
import { json } from '@codemirror/lang-json'
import { javascript } from '@codemirror/lang-javascript'
import { python } from '@codemirror/lang-python'
import { editorTheme, editorHighlight } from '../lib/editorTheme'
import { diffGutterExtension, setDiffData } from '../lib/diffGutter'
import type { DiffHunk } from '../lib/parseDiff'
import { inlineAutocomplete, autocompleteCompartment } from '../lib/editor/inlineAutocomplete.js'
import type { CompletionProvider } from '../lib/editor/inlineAutocomplete.js'
import { recordSuggestionEvent, type SuggestionEvent } from '../lib/editor/suggestionMetrics'
import { isMarkdownFile } from '../lib/binaryFiles'
import { easeScroll } from '../lib/easeScroll'
import { offerCopy } from '../lib/offerCopy'
import { lineEndOf, toLf } from '../lib/lineEnds'
import { takeRequest } from '../lib/takeRequest'
import { indentOf } from '../lib/editor/indent'
import { keepState, restoreState } from '../lib/editor/keptStates'

function suggestionsEligible(filePath: string, readOnly: boolean, enabled: boolean): boolean {
  return enabled && !readOnly && isMarkdownFile(filePath)
}

// Marks changes that come from the server, or the listener would report them as edits of the user.
const ProgrammaticChange = Annotation.define<boolean>()


const autocompleteProvider: CompletionProvider = async (prefix, suffix, fp, signal) => {
  const res = await fetch('/api/autocomplete/complete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefix, suffix, filePath: fp }),
    signal,
  })
  if (!res.ok) return ''
  const { prediction } = await res.json()
  return prediction || ''
}

function langExtension(filePath: string) {
  if (filePath.endsWith('.md')) return markdown({ codeLanguages: languages })
  if (filePath.endsWith('.json')) return json()
  if (filePath.endsWith('.ts') || filePath.endsWith('.tsx')) return javascript({ typescript: true, jsx: filePath.endsWith('.tsx') })
  if (filePath.endsWith('.js') || filePath.endsWith('.jsx')) return javascript({ jsx: filePath.endsWith('.jsx') })
  if (filePath.endsWith('.py')) return python()
  return null
}

function loadDynamicLang(filePath: string, compartment: Compartment, view: EditorView) {
  const desc = LanguageDescription.matchFilename(languages, filePath)
  if (desc) {
    desc.load().then(lang => {
      view.dispatch({ effects: compartment.reconfigure(lang) })
    })
  }
}

/** Replaces only the part that differs, so that the cursor keeps its place, and a change above the
 * first line on screen does not move the text. Not for the undo: that would put an old text over the
 * work of an agent, and a save would then find no conflict. */
function showText(view: EditorView, newText: string): void {
  const oldText = view.state.doc.toString()
  let prefix = 0
  const minLen = Math.min(oldText.length, newText.length)
  while (prefix < minLen && oldText[prefix] === newText[prefix]) prefix++
  let oldSuffix = oldText.length
  let newSuffix = newText.length
  while (oldSuffix > prefix && newSuffix > prefix && oldText[oldSuffix - 1] === newText[newSuffix - 1]) {
    oldSuffix--
    newSuffix--
  }
  if (prefix === oldText.length && prefix === newText.length) return

  const changes = view.state.changes({ from: prefix, to: oldSuffix, insert: newText.slice(prefix, newSuffix) })
  const { scrollTop } = view.scrollDOM
  const isAbove = scrollTop > 0 && oldSuffix <= view.lineBlockAtHeight(scrollTop).from
  view.dispatch({
    changes,
    annotations: [ProgrammaticChange.of(true), Transaction.addToHistory.of(false)],
    effects: isAbove ? view.scrollSnapshot().map(changes) : undefined,
  })
}

interface EditorProps {
  content: string
  filePath: string
  onSave?: (content: string) => void
  onChange?: (content: string) => void
  viewportLine?: number
  onViewportLine?: (line: number) => void
  onRegisterSync?: (scrollTo: ((line: number) => void) | null) => void
  jumpToLine?: number | null
  jumpRequestKey?: number
  jumpScroll?: boolean
  jumpKeepsFocus?: boolean
  onFocus?: () => void
  onCloseRequest?: () => void
  readOnly?: boolean
  diffHunks?: DiffHunk[]
  insertText?: string | null
  insertRequestKey?: number
  autocompleteEnabled?: boolean
  projectName?: string
  worktree?: string | null
}

function readViewportLine(view: EditorView): number {
  const scrollTop = view.scrollDOM.scrollTop
  const block = view.lineBlockAtHeight(scrollTop)
  const lineNumber = view.state.doc.lineAt(block.from).number
  const blockHeight = block.bottom - block.top
  const fraction = blockHeight > 0 ? (scrollTop - block.top) / blockHeight : 0
  return lineNumber + fraction
}

function lineAt(state: EditorState, viewportLine: number) {
  return state.doc.line(Math.max(1, Math.min(Math.floor(viewportLine), state.doc.lines)))
}

function applyViewportLine(view: EditorView, target: number): boolean {
  const fraction = target - Math.floor(target)
  const block = view.lineBlockAt(lineAt(view.state, target).from)
  const targetTop = block.top + fraction * (block.bottom - block.top)
  if (Math.abs(view.scrollDOM.scrollTop - targetTop) < 1) return false
  view.scrollDOM.scrollTop = targetTop
  return true
}

export function Editor({
  content,
  filePath,
  onSave,
  onChange,
  viewportLine = 1,
  onViewportLine,
  onRegisterSync,
  jumpToLine = null,
  jumpRequestKey,
  jumpScroll = true,
  jumpKeepsFocus = false,
  onFocus,
  onCloseRequest,
  readOnly = false,
  diffHunks,
  insertText = null,
  insertRequestKey,
  autocompleteEnabled = false,
  projectName,
  worktree,
}: EditorProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const contentRef = useRef(content)
  const onSaveRef = useRef(onSave)
  const onChangeRef = useRef(onChange)
  const onViewportLineRef = useRef(onViewportLine)
  const onRegisterSyncRef = useRef(onRegisterSync)
  const onFocusRef = useRef(onFocus)
  const onCloseRequestRef = useRef(onCloseRequest)
  const applyingViewportRef = useRef(false)
  const syncActiveRef = useRef(false)
  const lastSelfReportedLineRef = useRef(viewportLine)
  const lineEndRef = useRef('\n')

  const metricsCtxRef = useRef<{ project?: string; worktree?: string | null }>({ project: projectName, worktree })
  const recordSuggestionRef = useRef((event: SuggestionEvent) => {
    const { project, worktree } = metricsCtxRef.current
    if (project) recordSuggestionEvent(project, worktree, event)
  })
  const prevAutocompleteRef = useRef(autocompleteEnabled)

  useEffect(() => {
    onSaveRef.current = onSave
  }, [onSave])

  useEffect(() => {
    onChangeRef.current = onChange
  }, [onChange])

  useEffect(() => {
    onViewportLineRef.current = onViewportLine
  }, [onViewportLine])

  useEffect(() => {
    onRegisterSyncRef.current = onRegisterSync
  }, [onRegisterSync])

  useEffect(() => {
    onFocusRef.current = onFocus
  }, [onFocus])

  useEffect(() => {
    onCloseRequestRef.current = onCloseRequest
  }, [onCloseRequest])

  useEffect(() => {
    metricsCtxRef.current = { project: projectName, worktree }
  }, [projectName, worktree])

  /** The document has `\n` only; the file keeps its own line ends. */
  const textOf = (state: EditorState) => state.doc.toString().replaceAll('\n', lineEndRef.current)

  useEffect(() => {
    if (!containerRef.current) return
    lineEndRef.current = lineEndOf(content)

    const saveKeymap = onSaveRef.current ? [
      { key: 'Mod-s', run: (view: EditorView) => { if (!view.state.readOnly) onSaveRef.current?.(textOf(view.state)); return true } },
    ] : []

    const langCompartment = new Compartment()
    const staticLang = langExtension(filePath)

    const text = toLf(content)
    const extensions = [
      ...diffGutterExtension(),
      indentUnit.of(indentOf(text, filePath)),
      lineNumbers(),
      highlightActiveLine(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      highlightSelectionMatches(),
      bracketMatching(),
      closeBrackets(),
      indentOnInput(),
      foldGutter(),
      history(),
      scrollPastEnd(),
      syntaxHighlighting(editorHighlight),
      editorTheme,
      keymap.of([
        ...saveKeymap,
        indentWithTab,
        ...defaultKeymap,
        ...closeBracketsKeymap,
        ...historyKeymap,
        ...searchKeymap,
        ...foldKeymap,
      ]),
      langCompartment.of(staticLang ?? []),
      EditorView.lineWrapping,
      EditorState.readOnly.of(readOnly),
      suggestionsEligible(filePath, readOnly, autocompleteEnabled)
        ? autocompleteCompartment.of(inlineAutocomplete(autocompleteProvider, filePath, recordSuggestionRef.current))
        : autocompleteCompartment.of([]),
      EditorView.domEventHandlers({
        focus: () => {
          onFocusRef.current?.()
          return false
        },
        mousedown: () => {
          onFocusRef.current?.()
          return false
        },
        keydown: (event) => {
          if (!onCloseRequestRef.current || !isCloseShortcut(event)) return false
          event.preventDefault()
          onCloseRequestRef.current()
          return true
        },
      }),
      EditorView.updateListener.of(update => {
        if (update.docChanged && !update.transactions.some(tr => tr.annotation(ProgrammaticChange))) {
          const nextContent = textOf(update.state)
          contentRef.current = nextContent
          onChangeRef.current?.(nextContent)
        }
      }),
    ]
    const stateKey = JSON.stringify([projectName, worktree, filePath])
    const state = restoreState(stateKey, extensions) ?? EditorState.create({ doc: text, extensions })

    const view = new EditorView({
      state,
      parent: containerRef.current,
      scrollTo: EditorView.scrollIntoView(lineAt(state, viewportLine).from, { y: 'start', yMargin: 0 }),
    })
    viewRef.current = view
    contentRef.current = content
    showText(view, text)
    if (!staticLang) loadDynamicLang(filePath, langCompartment, view)
    // A new view only estimates its line heights. This read makes it measure now, so that the
    // offset uses real heights.
    view.lineBlockAtHeight(0)
    applyViewportLine(view, viewportLine)

    let syncTarget = 0
    let syncRaf = 0

    const lerpSync = () => {
      if (easeScroll(view.scrollDOM, syncTarget)) { syncRaf = 0; syncActiveRef.current = false; return }
      syncRaf = requestAnimationFrame(lerpSync)
    }
    const cancelLerp = () => {
      if (syncRaf) { cancelAnimationFrame(syncRaf); syncRaf = 0 }
      syncActiveRef.current = false
    }

    onRegisterSyncRef.current?.((line: number) => {
      const fraction = line - Math.floor(line)
      const block = view.lineBlockAt(lineAt(view.state, line).from)
      syncTarget = block.top + fraction * (block.bottom - block.top)

      lastSelfReportedLineRef.current = line
      syncActiveRef.current = true
      if (!syncRaf) syncRaf = requestAnimationFrame(lerpSync)
    })

    view.scrollDOM.addEventListener('wheel', cancelLerp, { passive: true })
    view.scrollDOM.addEventListener('touchstart', cancelLerp, { passive: true })

    const handleScroll = () => {
      if (syncActiveRef.current) return
      if (applyingViewportRef.current) {
        applyingViewportRef.current = false
        return
      }
      const line = readViewportLine(view)
      lastSelfReportedLineRef.current = line
      onViewportLineRef.current?.(line)
    }

    view.scrollDOM.addEventListener('scroll', handleScroll, { passive: true })

    return () => {
      onRegisterSyncRef.current?.(null)
      cancelLerp()
      view.scrollDOM.removeEventListener('wheel', cancelLerp)
      view.scrollDOM.removeEventListener('touchstart', cancelLerp)
      view.scrollDOM.removeEventListener('scroll', handleScroll)
      keepState(stateKey, view.state)
      view.destroy()
      viewRef.current = null
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath, readOnly, worktree])

  useEffect(() => {
    const view = viewRef.current
    if (!view || content === contentRef.current) return
    contentRef.current = content
    lineEndRef.current = lineEndOf(content)
    showText(view, toLf(content))
  }, [content])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    // Our own scroll report that comes back.
    if (viewportLine === lastSelfReportedLineRef.current) return
    applyingViewportRef.current = applyViewportLine(view, viewportLine)
  }, [viewportLine])

  useEffect(() => {
    const view = viewRef.current
    if (!view || !takeRequest(jumpRequestKey)) return
    if (jumpToLine == null) { if (!jumpKeepsFocus) view.focus(); return }
    const lineNumber = Math.max(1, Math.min(jumpToLine, view.state.doc.lines))
    const line = view.state.doc.line(lineNumber)
    view.dispatch({
      selection: EditorSelection.cursor(line.from),
      ...(jumpScroll !== false ? { effects: EditorView.scrollIntoView(line.from, { y: 'center' }) } : {}),
    })
    if (!jumpKeepsFocus) view.focus()
    onViewportLineRef.current?.(readViewportLine(view))
  }, [jumpRequestKey, jumpToLine, jumpScroll, jumpKeepsFocus])

  useEffect(() => {
    const view = viewRef.current
    if (!view || insertText == null || !takeRequest(insertRequestKey)) return
    if (view.state.readOnly) {
      offerCopy('Not inserted: this file is read-only', insertText)
      return
    }
    const { from, to } = view.state.selection.main
    view.dispatch({
      changes: { from, to, insert: toLf(insertText) },
      selection: EditorSelection.cursor(from + toLf(insertText).length),
    })
    view.focus()
    const nextContent = textOf(view.state)
    contentRef.current = nextContent
    onChangeRef.current?.(nextContent)
  }, [insertRequestKey, insertText])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({ effects: setDiffData.of(diffHunks ?? []) })
  }, [diffHunks])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    if (prevAutocompleteRef.current && !autocompleteEnabled && view.dom.querySelector('.cm-inline-ghost')) {
      recordSuggestionRef.current('disabled_after_shown')
    }
    prevAutocompleteRef.current = autocompleteEnabled
    const ext = suggestionsEligible(filePath, readOnly, autocompleteEnabled)
      ? inlineAutocomplete(autocompleteProvider, filePath, recordSuggestionRef.current)
      : []
    view.dispatch({ effects: autocompleteCompartment.reconfigure(ext) })
  }, [autocompleteEnabled, readOnly, filePath])

  return <div ref={containerRef} className="h-full overflow-hidden" />
}
