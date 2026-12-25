import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { rawFileUrl } from '../lib/binaryFiles'
import { easeScroll } from '../lib/easeScroll'
import { sanitizeHtml } from '../lib/sanitizeHtml'
import { takeRequest } from '../lib/takeRequest'
import { escapeHtml, clampLine, decodeHref, fileLink, renderMarkdown, resolveRelativePath, loadMermaid, type FileLink } from './markdown'
import { mermaidConfig, useThemeKey } from './mermaidTheme'
import { keepingPlace, showBlocks, type Block } from './previewBlocks'
import type { Quote } from './context'
import { fileRef, type ChatPlace } from '../chat/filePaths'
import type { FileRefs } from '../chat/useFileRefs'
import { PreviewComment, type Picked } from './PreviewComment'
import { MessageSquarePlus } from 'lucide-react'
import { toast } from 'sonner'

type CachedAnchor = {
  lineStart: number
  lineEnd: number
  top: number
  bottom: number
}

function buildAnchorCache(container: HTMLDivElement): CachedAnchor[] {
  return Array.from(container.querySelectorAll<HTMLElement>('.markdown-block[data-source-line-start]')).map(el => ({
    lineStart: clampLine(Number(el.dataset.sourceLineStart)),
    lineEnd: clampLine(Number(el.dataset.sourceLineEnd ?? el.dataset.sourceLineStart)),
    top: el.offsetTop,
    bottom: el.offsetTop + el.offsetHeight,
  }))
}

// A long paragraph is often one source line: the fraction of a line is the position inside it, as
// in the editor.
function lineCount(block: CachedAnchor): number {
  return Math.max(1, block.lineEnd - block.lineStart + 1)
}

function lineFromAnchors(anchors: CachedAnchor[], scrollTop: number): number {
  if (anchors.length === 0) return 1
  const block = anchors.find(a => a.bottom > scrollTop) ?? anchors[anchors.length - 1]
  const height = Math.max(1, block.bottom - block.top)
  const relativeY = Math.max(0, Math.min(height, scrollTop - block.top))
  return block.lineStart + (relativeY / height) * lineCount(block)
}

function scrollTopForLine(anchors: CachedAnchor[], viewportLine: number): number | null {
  if (anchors.length === 0) return null
  const targetLine = Math.max(1, viewportLine)
  const block = anchors.find(a => targetLine >= a.lineStart && targetLine < a.lineEnd + 1)
    ?? anchors.findLast(a => a.lineStart <= targetLine)
    ?? anchors[0]
  const ratio = Math.max(0, Math.min(1, (targetLine - block.lineStart) / lineCount(block)))
  return block.top + ratio * Math.max(1, block.bottom - block.top)
}

function scrollToLine(container: HTMLDivElement, anchors: CachedAnchor[], viewportLine: number): boolean {
  const targetTop = scrollTopForLine(anchors, viewportLine)
  if (targetTop === null || Math.abs(container.scrollTop - targetTop) < 1) return false
  container.scrollTop = targetTop
  return true
}

/** A wide diagram would shrink to a narrow pane: not below 65 % of its size. */
function keepReadable(svg: SVGSVGElement | null): void {
  const width = Number(svg?.getAttribute('viewBox')?.split(/[\s,]+/)[2])
  if (svg && width > 0) svg.style.minWidth = `${Math.round(width * 0.65)}px`
}

function selectionIn(block: HTMLElement): Picked | null {
  const selection = getSelection()
  const all = selection?.toString() ?? ''
  const text = all.trim()
  if (!selection || !text || !block.contains(selection.anchorNode) || !block.contains(selection.focusNode)) return null
  const before = document.createRange()
  const { startContainer, startOffset } = selection.getRangeAt(0)
  before.setStart(block, 0)
  before.setEnd(startContainer, startOffset)
  return { text, before: before.toString() + all.slice(0, all.indexOf(text)) }
}

/** A document can have an anchor of its own that looks the same. */
const fileControls = new WeakSet<Element>()

/** A file in backticks is a control, as in a chat. */
function markFiles(block: Element, place: ChatPlace): void {
  for (const code of block.querySelectorAll('code:not(a code, pre code)')) {
    if (!fileRef(place, place.folder, code.textContent)) continue
    const control = document.createElement('a')
    control.href = '#'
    control.role = 'button'
    control.className = 'chat-path'
    fileControls.add(control)
    code.replaceWith(control)
    control.append(code)
  }
}

function blockAt(body: HTMLElement | null, target: EventTarget): HTMLElement | null {
  let el = target as HTMLElement | null
  while (el && el.parentElement !== body) el = el.parentElement
  return el?.dataset.sourceLineStart ? el : null
}

export function MarkdownPreview({
  content,
  filePath,
  projectName,
  worktree,
  rootPath = '',
  viewportLine,
  jump,
  onViewportLine,
  onActivateLine,
  onComment,
  onQuote,
  paneId,
  fileRefs,
  onNavigateToFile,
  onNavigateDir,
  onRegisterSync,
}: {
  content: string
  filePath?: string
  projectName?: string
  worktree?: string | null
  rootPath?: string
  viewportLine: number
  jump?: { key: number; line: number } | null
  onViewportLine?: (line: number) => void
  onActivateLine?: (line: number) => void
  /** Puts a comment under line `line` of `content`. Gives the reason if it cannot. */
  onComment?: (content: string, line: number, comment: string) => string | null
  onQuote?: Quote | null
  paneId?: string
  fileRefs?: FileRefs
  onNavigateToFile?: (link: FileLink) => void
  onNavigateDir?: (path: string) => void
  onRegisterSync?: (scrollTo: ((line: number) => void) | null) => void
}) {
  const place = fileRefs?.place
  const containerRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const blocksRef = useRef<Block[]>([])
  const drawnRef = useRef({ theme: '', diagrams: new Map<string, string>() })
  const applyingViewportRef = useRef(false)
  const syncActiveRef = useRef(false)
  const anchorScrollRef = useRef(false)
  const cancelLerpRef = useRef<(() => void) | null>(null)
  const lastReportedLineRef = useRef(-1)
  const scopeRef = useRef('')
  const appliedLineRef = useRef(-1)
  const anchorsRef = useRef<CachedAnchor[]>([])
  const onViewportLineRef = useRef(onViewportLine)
  const onRegisterSyncRef = useRef(onRegisterSync)
  useEffect(() => {
    onViewportLineRef.current = onViewportLine
    onRegisterSyncRef.current = onRegisterSync
  })
  const rawHtml = useMemo(() => sanitizeHtml(renderMarkdown(content)), [content])
  // With its source: a diagram draws later than the text changes, and the lines must fit.
  const [{ html, source }, setShown] = useState({ html: rawHtml, source: content })
  const themeKey = useThemeKey()
  // The block under the pointer, or the one of the last tap.
  const [pointed, setPointed] = useState<{ el: HTMLElement; top: number } | null>(null)
  const [commented, setCommented] = useState<{ block: HTMLElement; picked: Picked | null } | null>(null)

  // Do not set the raw HTML when there is mermaid: its source text would flash.
  useEffect(() => {
    const parser = new DOMParser()
    const doc = parser.parseFromString(rawHtml, 'text/html')
    const mermaidDivs = doc.querySelectorAll<HTMLElement>('.mermaid')
    if (mermaidDivs.length === 0) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setShown({ html: rawHtml, source: content })
      return
    }

    let cancelled = false
    let counter = 0
    if (drawnRef.current.theme !== themeKey) drawnRef.current = { theme: themeKey, diagrams: new Map() }
    const { diagrams } = drawnRef.current
    const used = new Map<string, string>()
    const renderAll = async () => {
      // On a parse error mermaid leaves its error diagram (`d<id>`) in document.body and never
      // removes it.
      document.querySelectorAll('body > [id^="dmermaid-"]').forEach((node) => node.remove())
      for (const div of mermaidDivs) {
        if (cancelled) return
        const code = div.textContent?.trim()
        if (!code) continue
        const drawn = used.get(code) ?? diagrams.get(code)
        if (drawn !== undefined) {
          div.innerHTML = drawn
          used.set(code, drawn)
          div.setAttribute('data-processed', 'true')
          continue
        }
        const id = `mermaid-${Date.now()}-${counter++}`
        // Inside the try: a chunk that fails to load must not stop the rest of the document.
        try {
          const mermaid = await loadMermaid()
          if (cancelled) return
          mermaid.initialize(mermaidConfig())
          const { svg } = await mermaid.render(id, code)
          div.innerHTML = sanitizeHtml(svg, 'diagram')
          keepReadable(div.querySelector('svg'))
          used.set(code, div.innerHTML)
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : 'Diagram render failed'
          div.innerHTML = `<pre style="color:var(--sol-red);font-size:var(--text-ui-md);white-space:pre-wrap">${escapeHtml(msg)}</pre>`
          document.getElementById(`d${id}`)?.remove()
        }
        div.setAttribute('data-processed', 'true')
      }
      if (!cancelled) {
        drawnRef.current.diagrams = used
        setShown({ html: doc.body.innerHTML, source: content })
      }
    }
    renderAll()
    return () => { cancelled = true }
  }, [rawHtml, content, themeKey])

  useLayoutEffect(() => {
    const el = containerRef.current
    const body = bodyRef.current
    if (!el || !body) return
    const scope = JSON.stringify([filePath, projectName, worktree])
    if (scopeRef.current !== scope) {
      scopeRef.current = scope
      body.replaceChildren()
      blocksRef.current = []
    }

    const prepare = (block: Element) => {
      if (place) markFiles(block, place)
      if (!filePath || !projectName) return
      block.querySelectorAll<HTMLImageElement>('img[src]').forEach((img) => {
        const src = img.getAttribute('src')
        if (!src) return
        if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('//')) return
        img.setAttribute('src', rawFileUrl(projectName, resolveRelativePath(filePath, src), worktree))
      })
    }
    keepingPlace(el, blocksRef.current, () => {
      blocksRef.current = showBlocks(body, blocksRef.current, html, prepare)
    })
    setPointed(null)
    anchorsRef.current = buildAnchorCache(el)
  }, [html, filePath, projectName, worktree, place])

  useEffect(() => {
    const el = containerRef.current
    const body = bodyRef.current
    if (!el || !body) return
    const ro = new ResizeObserver(() => { anchorsRef.current = buildAnchorCache(el) })
    ro.observe(el)
    ro.observe(body)
    return () => ro.disconnect()
  }, [])

  // LERP takes away the jitter of the passive side while a scroll slows down.
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    let lerpTarget = 0
    let raf = 0

    const lerpStep = () => {
      if (easeScroll(el, lerpTarget)) { raf = 0; syncActiveRef.current = false; return }
      raf = requestAnimationFrame(lerpStep)
    }
    const cancelLerp = () => {
      if (raf) { cancelAnimationFrame(raf); raf = 0 }
      syncActiveRef.current = false
    }
    cancelLerpRef.current = cancelLerp

    onRegisterSyncRef.current?.((line: number) => {
      if (anchorScrollRef.current) return
      const t = scrollTopForLine(anchorsRef.current, line)
      if (t === null) return
      lerpTarget = t
      lastReportedLineRef.current = line
      syncActiveRef.current = true
      if (!raf) raf = requestAnimationFrame(lerpStep)
    })

    // Only the user causes wheel and touch, never a programmatic scrollTop.
    el.addEventListener('wheel', cancelLerp, { passive: true })
    el.addEventListener('touchstart', cancelLerp, { passive: true })
    return () => {
      onRegisterSyncRef.current?.(null); cancelAnimationFrame(raf)
      el.removeEventListener('wheel', cancelLerp)
      el.removeEventListener('touchstart', cancelLerp)
    }
  }, [])

  // Before the paint, or the old position flashes.
  useLayoutEffect(() => {
    const element = containerRef.current
    if (!element) return
    // The debounced content is empty at the first mount: keep the line until there are blocks.
    if (anchorsRef.current.length === 0) return
    // New HTML with the line of before: the place is already right.
    if (viewportLine === appliedLineRef.current) return
    appliedLineRef.current = viewportLine
    if (viewportLine === lastReportedLineRef.current) return
    if (scrollToLine(element, anchorsRef.current, viewportLine)) {
      applyingViewportRef.current = true
    }
    lastReportedLineRef.current = viewportLine
  }, [html, viewportLine])

  useLayoutEffect(() => {
    const el = containerRef.current
    if (!el || !jump || anchorsRef.current.length === 0 || !takeRequest(jump.key)) return
    cancelLerpRef.current?.()
    scrollToLine(el, anchorsRef.current, jump.line)
  }, [html, jump])

  // In the commit of the positioning above: that causes a scroll event, which must find it.
  useLayoutEffect(() => {
    const element = containerRef.current
    if (!element) return
    const isTouch = matchMedia('(pointer: coarse)').matches
    let timer = 0
    const reportLine = () => {
      const line = lineFromAnchors(anchorsRef.current, element.scrollTop)
      lastReportedLineRef.current = line
      onViewportLineRef.current?.(line)
    }
    const onScroll = () => {
      if (syncActiveRef.current) return
      if (anchorScrollRef.current) return
      if (applyingViewportRef.current) {
        applyingViewportRef.current = false
        return
      }
      if (isTouch) {
        clearTimeout(timer)
        timer = window.setTimeout(reportLine, 120)
      } else {
        reportLine()
      }
    }
    element.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      element.removeEventListener('scroll', onScroll)
      clearTimeout(timer)
    }
  }, [])

  // After a tap a browser also sends mouse events, some at an old place.
  const canHover = matchMedia('(hover: hover)').matches
  const pointAt = (target: EventTarget) => {
    const el = blockAt(bodyRef.current, target)
    if (el && el !== pointed?.el) setPointed({ el, top: el.offsetTop })
  }

  return (
    <div className="preview-pane h-full flex flex-col">
    <div
      ref={containerRef}
      className="markdown-preview flex-1 min-h-0"
      onMouseOver={onComment && canHover ? event => pointAt(event.target) : undefined}
      onMouseLeave={canHover ? () => setPointed(null) : undefined}
      onClick={(event) => {
        if (onComment) pointAt(event.target)
        const anchor = (event.target as HTMLElement).closest('a, math[href], math [href]')
        if (!anchor) return
        event.preventDefault()
        const href = anchor.getAttribute('href') ?? anchor.getAttribute('xlink:href') // In an SVG.
        if (!href) return
        const file = place && fileControls.has(anchor) && fileRef(place, place.folder, anchor.textContent)
        if (file) return fileRefs?.open(file)
        if (href.startsWith('#')) {
          const id = decodeHref(href.slice(1))
          const el = containerRef.current
          const target = el?.querySelector(`[id="${CSS.escape(id)}"]`)
          if (target && el) {
            cancelLerpRef.current?.()
            anchorScrollRef.current = true
            target.scrollIntoView({ behavior: 'smooth', block: 'start' })
            const done = () => {
              anchorScrollRef.current = false
              const line = lineFromAnchors(anchorsRef.current, el.scrollTop)
              lastReportedLineRef.current = line
              onViewportLineRef.current?.(line)
            }
            el.addEventListener('scrollend', done, { once: true })
            // `scrollend` does not fire when the target is already in place.
            setTimeout(() => { if (anchorScrollRef.current) done() }, 800)
          }
          return
        }
        const link = fileLink(filePath ?? '', href, rootPath)
        if (link === 'outside') toast.error(`Outside of the project: ${href}`)
        else if (!link) window.open(href, '_blank', 'noopener')
        else if (!filePath) return
        else if (/\/(?:[?#]|$)/.test(href)) onNavigateDir?.(link.path)
        else onNavigateToFile?.(link)
      }}
      onDoubleClick={(event) => {
        if ((event.target as HTMLElement).closest('a, button')) return
        if (!onActivateLine) return
        const element = containerRef.current
        if (!element) return
        const blockElement = (event.target as HTMLElement | null)?.closest<HTMLElement>('.markdown-block[data-source-line-start]')
        if (!blockElement) {
          onActivateLine(lineFromAnchors(anchorsRef.current, element.scrollTop))
          return
        }
        const lineStart = clampLine(Number(blockElement.dataset.sourceLineStart))
        const lineEnd = clampLine(Number(blockElement.dataset.sourceLineEnd ?? blockElement.dataset.sourceLineStart))
        if (lineStart === lineEnd) {
          onActivateLine(lineStart)
          return
        }
        const blockTop = blockElement.offsetTop
        const blockHeight = Math.max(1, blockElement.offsetHeight)
        const rect = element.getBoundingClientRect()
        const absoluteY = element.scrollTop + (event.clientY - rect.top)
        const relativeY = Math.max(0, Math.min(blockHeight, absoluteY - blockTop))
        const ratio = relativeY / blockHeight
        const lineCount = lineEnd - lineStart + 1
        onActivateLine(Math.min(lineEnd, Math.floor(lineStart + ratio * lineCount)))
      }}
    >
      <div ref={bodyRef} />
      {pointed && onComment && (
        <button
          type="button"
          aria-label="Comment"
          title="Comment"
          className="touch-reach preview-comment-button"
          style={{ top: pointed.top }}
          onClick={(event) => { event.stopPropagation(); setCommented({ block: pointed.el, picked: selectionIn(pointed.el) }) }}
          onMouseDown={event => event.preventDefault() /* The selection stays. */}
        >
          <MessageSquarePlus size={14} aria-hidden="true" />
        </button>
      )}
    </div>
    {commented && onComment && filePath && (
      <PreviewComment keepKey={`${paneId}:${projectName}:${worktree ?? ''}:${filePath}`} block={commented.block} picked={commented.picked} html={html} content={source} filePath={filePath} onComment={onComment} onQuote={onQuote} onClose={() => setCommented(null)} />
    )}
    </div>
  )
}
