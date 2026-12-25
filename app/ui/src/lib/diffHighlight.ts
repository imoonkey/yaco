import { highlightTree } from '@lezer/highlight'
import { LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { editorHighlight } from './editorTheme'
import type { DiffSegment } from './parseDiff'

/** A diff has no complete file, so each line is tokenized alone: a block comment or a string of
 * several lines can get wrong colors. */

export type SyntaxSpan = { text: string; cls: string }

export type HlSpan = { text: string; cls: string; changed: boolean }

export type LineTokenizer = (text: string) => SyntaxSpan[]

// CodeMirror mounts the rules of these classes only with an editor, and a diff can open without
// one.
let stylesInjected = false
function ensureStyles() {
  if (stylesInjected) return
  const rules = editorHighlight.module?.getRules()
  if (!rules) return // module not ready yet — retry on the next tokenizer load
  const el = document.createElement('style')
  el.dataset.diffHighlight = ''
  el.textContent = rules
  document.head.appendChild(el)
  stylesInjected = true
}

const tokenizerCache = new Map<string, Promise<LineTokenizer | null>>()

function buildTokenizer(filePath: string): Promise<LineTokenizer | null> {
  const desc = LanguageDescription.matchFilename(languages, filePath)
  if (!desc) return Promise.resolve(null)

  const cached = tokenizerCache.get(desc.name)
  if (cached) return cached

  const promise = desc.load().then(support => {
    ensureStyles()
    const parser = support.language.parser
    const tokenize: LineTokenizer = text => {
      const tree = parser.parse(text)
      const spans: SyntaxSpan[] = []
      let pos = 0
      highlightTree(tree, editorHighlight, (from, to, cls) => {
        if (from > pos) spans.push({ text: text.slice(pos, from), cls: '' })
        spans.push({ text: text.slice(from, to), cls })
        pos = to
      })
      if (pos < text.length) spans.push({ text: text.slice(pos), cls: '' })
      return spans
    }
    return tokenize
  }).catch(() => null)

  tokenizerCache.set(desc.name, promise)
  return promise
}

export function loadDiffHighlighter(filePath: string): Promise<LineTokenizer | null> {
  return buildTokenizer(filePath)
}

export function mergeSyntaxAndWord(syntax: SyntaxSpan[], segments: DiffSegment[]): HlSpan[] {
  const out: HlSpan[] = []
  let si = 0
  let gi = 0
  let sOff = 0
  let gOff = 0

  while (si < syntax.length && gi < segments.length) {
    const sText = syntax[si].text
    const gText = segments[gi].text
    const take = Math.min(sText.length - sOff, gText.length - gOff)

    if (take > 0) {
      out.push({
        text: sText.slice(sOff, sOff + take),
        cls: syntax[si].cls,
        changed: segments[gi].kind !== 'same',
      })
      sOff += take
      gOff += take
    }

    if (sOff >= sText.length) { si++; sOff = 0 }
    if (gOff >= gText.length) { gi++; gOff = 0 }
  }

  // Drain any remainder if the two segmentations disagree on total length (a
  // parser quirk could, in theory) so text degrades visibly rather than vanishing.
  for (; si < syntax.length; si++, sOff = 0) {
    const text = syntax[si].text.slice(sOff)
    if (text) out.push({ text, cls: syntax[si].cls, changed: false })
  }
  for (; gi < segments.length; gi++, gOff = 0) {
    const text = segments[gi].text.slice(gOff)
    if (text) out.push({ text, cls: '', changed: segments[gi].kind !== 'same' })
  }

  return out
}
