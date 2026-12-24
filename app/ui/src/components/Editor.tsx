import { useRef, useEffect } from 'react'
import { isCloseShortcut } from '../lib/shortcuts'
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, scrollPastEnd } from '@codemirror/view'
import { EditorState, EditorSelection, Compartment, Annotation } from '@codemirror/state'
import { markdown } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { defaultKeymap, indentWithTab, history, historyKeymap } from '@codemirror/commands'
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search'
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { syntaxHighlighting, bracketMatching, indentOnInput, foldGutter, foldKeymap, LanguageDescription } from '@codemirror/language'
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
import { offerCopy } from '../lib/offerCopy'

// Inline suggestions are markdown-only and never run in read-only editors.
function suggestionsEligible(filePath: string, readOnly: boolean, enabled: boolean): boolean {
  return enabled && !readOnly && isMarkdownFile(filePath)
}

// Marks transactions dispatched programmatically (server-driven content refreshes)
// so the change listener can skip them instead of echoing them back as user edits.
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
  const jumpRequestKeyRef = useRef<number | undefined>(undefined)
  // Seeded with the key present at mount: an insert request is a one-shot event
  // aimed at the editor that was live when it was produced. The screen keeps the
  // last request in state, so a fresh mount must ignore it — replaying it here
  // would duplicate the text at the new view's cursor (position 0).
  const insertRequestKeyRef = useRef<number | undefined>(insertRequestKey)

  // Content-free suggestion metrics. The ref carries the latest (project,
  // worktree) so the stable sink — captured once by the editor extension —
  // always records under the active key without re-creating the extension.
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

  useEffect(() => {
    if (!containerRef.current) return

    const saveKeymap = onSaveRef.current ? [
      { key: 'Mod-s', run: (view: EditorView) => { if (!view.state.readOnly) onSaveRef.current?.(view.state.doc.toString()); return true } },
    ] : []

    const langCompartment = new Compartment()
    const staticLang = langExtension(filePath)

    const state = EditorState.create({
      doc: content,
      extensions: [
        ...diffGutterExtension(),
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
            const nextContent = update.state.doc.toString()
            contentRef.current = nextContent
            onChangeRef.current?.(nextContent)
          }
        }),
      ],
    })

    const view = new EditorView({
      state,
      parent: containerRef.current,
      scrollTo: EditorView.scrollIntoView(lineAt(state, viewportLine).from, { y: 'start', yMargin: 0 }),
    })
    viewRef.current = view
    contentRef.current = content
    if (!staticLang) loadDynamicLang(filePath, langCompartment, view)
    // A new view only estimates its line heights. This read makes it measure and
    // scroll to the line now, so the fractional offset uses real heights.
    view.lineBlockAtHeight(0)
    applyViewportLine(view, viewportLine)

    // LERP-based scroll sync from Preview
    const EASE = 0.2
    let syncTarget = 0
    let syncRaf = 0

    const lerpSync = () => {
      const delta = syncTarget - view.scrollDOM.scrollTop
      if (Math.abs(delta) < 0.5) { syncRaf = 0; syncActiveRef.current = false; return }
      view.scrollDOM.scrollTop += delta * EASE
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

    // Cancel LERP on direct user interaction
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
      cancelAnimationFrame(syncRaf)
      view.scrollDOM.removeEventListener('wheel', cancelLerp)
      view.scrollDOM.removeEventListener('touchstart', cancelLerp)
      view.scrollDOM.removeEventListener('scroll', handleScroll)
      view.destroy()
      viewRef.current = null
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath, readOnly])

  useEffect(() => {
    const view = viewRef.current
    if (!view || content === contentRef.current) return
    contentRef.current = content

    // Compute minimal change (common prefix/suffix) to preserve cursor position
    const oldText = view.state.doc.toString()
    let prefix = 0
    const minLen = Math.min(oldText.length, content.length)
    while (prefix < minLen && oldText[prefix] === content[prefix]) prefix++
    let oldSuffix = oldText.length
    let newSuffix = content.length
    while (oldSuffix > prefix && newSuffix > prefix && oldText[oldSuffix - 1] === content[newSuffix - 1]) {
      oldSuffix--
      newSuffix--
    }

    if (prefix === oldText.length && prefix === content.length) return // identical
    view.dispatch({
      changes: { from: prefix, to: oldSuffix, insert: content.slice(prefix, newSuffix) },
      annotations: ProgrammaticChange.of(true),
    })
  }, [content])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    // Skip if this viewport line is just our own scroll report echoing back
    if (viewportLine === lastSelfReportedLineRef.current) return
    applyingViewportRef.current = applyViewportLine(view, viewportLine)
  }, [viewportLine])

  useEffect(() => {
    const view = viewRef.current
    if (!view || jumpToLine == null || jumpRequestKeyRef.current === jumpRequestKey) return
    jumpRequestKeyRef.current = jumpRequestKey
    const lineNumber = Math.max(1, Math.min(jumpToLine, view.state.doc.lines))
    const line = view.state.doc.line(lineNumber)
    view.dispatch({
      selection: EditorSelection.cursor(line.from),
      ...(jumpScroll !== false ? { effects: EditorView.scrollIntoView(line.from, { y: 'center' }) } : {}),
    })
    view.focus()
    onViewportLineRef.current?.(readViewportLine(view))
  }, [jumpRequestKey, jumpToLine, jumpScroll])

  // Insert text at cursor / replace selection as a single undoable edit
  useEffect(() => {
    const view = viewRef.current
    if (!view || insertText == null || insertRequestKeyRef.current === insertRequestKey) return
    insertRequestKeyRef.current = insertRequestKey
    if (view.state.readOnly) {
      offerCopy('Not inserted: this file is read-only', insertText)
      return
    }
    const { from, to } = view.state.selection.main
    view.dispatch({
      changes: { from, to, insert: insertText },
      selection: EditorSelection.cursor(from + insertText.length),
    })
    view.focus()
    const nextContent = view.state.doc.toString()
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
    // disabled_after_shown: the toggle went off while a ghost was visible.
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
