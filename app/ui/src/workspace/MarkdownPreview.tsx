import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { rawFileUrl } from '../lib/binaryFiles'
import { sanitizeHtml } from '../lib/sanitizeHtml'
import { escapeHtml, clampLine, decodeHref, renderMarkdown, resolveRelativePath, loadMermaid } from './markdown'
import { mermaidConfig, useThemeKey } from './mermaidTheme'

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

export function MarkdownPreview({
  content,
  filePath,
  projectName,
  worktree,
  viewportLine,
  onViewportLine,
  onActivateLine,
  onNavigateToFile,
  onNavigateDir,
  onRegisterSync,
}: {
  content: string
  filePath?: string
  projectName?: string
  worktree?: string | null
  viewportLine: number
  onViewportLine?: (line: number) => void
  onActivateLine?: (line: number) => void
  onNavigateToFile?: (path: string) => void
  onNavigateDir?: (path: string) => void
  onRegisterSync?: (scrollTo: ((line: number) => void) | null) => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const applyingViewportRef = useRef(false)
  const syncActiveRef = useRef(false)
  const anchorScrollRef = useRef(false)
  const cancelLerpRef = useRef<(() => void) | null>(null)
  const lastReportedLineRef = useRef(-1)
  const appliedDomKeyRef = useRef('')
  const anchorsRef = useRef<CachedAnchor[]>([])
  const onViewportLineRef = useRef(onViewportLine)
  const onRegisterSyncRef = useRef(onRegisterSync)
  useEffect(() => {
    onViewportLineRef.current = onViewportLine
    onRegisterSyncRef.current = onRegisterSync
  })
  const rawHtml = useMemo(() => sanitizeHtml(renderMarkdown(content)), [content])
  const [html, setHtml] = useState(rawHtml)
  const themeKey = useThemeKey()

  // Do not set the raw HTML when there is mermaid: its source text would flash.
  useEffect(() => {
    const parser = new DOMParser()
    const doc = parser.parseFromString(rawHtml, 'text/html')
    const mermaidDivs = doc.querySelectorAll<HTMLElement>('.mermaid')
    if (mermaidDivs.length === 0) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setHtml(rawHtml)
      return
    }

    let cancelled = false
    let counter = 0
    const renderAll = async () => {
      // On a parse error mermaid leaves its error diagram (`d<id>`) in document.body and never
      // removes it.
      document.querySelectorAll('body > [id^="dmermaid-"]').forEach((node) => node.remove())
      for (const div of mermaidDivs) {
        if (cancelled) return
        const source = div.textContent?.trim()
        if (!source) continue
        const id = `mermaid-${Date.now()}-${counter++}`
        // Inside the try: a chunk that fails to load must not stop the rest of the document.
        try {
          const mermaid = await loadMermaid()
          if (cancelled) return
          mermaid.initialize(mermaidConfig())
          const { svg } = await mermaid.render(id, source)
          div.innerHTML = sanitizeHtml(svg, 'diagram')
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : 'Diagram render failed'
          div.innerHTML = `<pre style="color:var(--sol-red);font-size:var(--text-ui-md);white-space:pre-wrap">${escapeHtml(msg)}</pre>`
          document.getElementById(`d${id}`)?.remove()
        }
        div.setAttribute('data-processed', 'true')
      }
      if (!cancelled) {
        setHtml(doc.body.innerHTML)
      }
    }
    renderAll()
    return () => { cancelled = true }
  }, [rawHtml, themeKey])

  // Only when the HTML changes, because it makes the DOM new. The <pre> elements keep their scroll
  // position.
  useLayoutEffect(() => {
    const el = containerRef.current
    const domKey = JSON.stringify([html, filePath ?? null, projectName ?? null, worktree ?? null])
    if (!el || domKey === appliedDomKeyRef.current) return

    const pres = el.querySelectorAll('pre')
    const scrollPositions: number[] = []
    pres.forEach((pre, i) => { scrollPositions[i] = pre.scrollLeft })

    el.innerHTML = html
    appliedDomKeyRef.current = domKey

    if (filePath && projectName) {
      el.querySelectorAll<HTMLImageElement>('img[src]').forEach((img) => {
        const src = img.getAttribute('src')
        if (!src) return
        if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('//')) return
        img.setAttribute('src', rawFileUrl(projectName, resolveRelativePath(filePath, src), worktree))
      })
    }

    anchorsRef.current = buildAnchorCache(el)

    el.querySelectorAll('pre').forEach((pre, i) => {
      if (scrollPositions[i] > 0) pre.scrollLeft = scrollPositions[i]
    })
  }, [html, filePath, projectName, worktree])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const ro = new ResizeObserver(() => { anchorsRef.current = buildAnchorCache(el) })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // LERP takes away the jitter of the passive side while a scroll slows down.
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const EASE = 0.2
    let lerpTarget = 0
    let raf = 0

    const lerpStep = () => {
      const delta = lerpTarget - el.scrollTop
      if (Math.abs(delta) < 0.5) { raf = 0; syncActiveRef.current = false; return }
      el.scrollTop += delta * EASE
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
    if (viewportLine === lastReportedLineRef.current) return
    if (scrollToLine(element, anchorsRef.current, viewportLine)) {
      applyingViewportRef.current = true
    }
    lastReportedLineRef.current = viewportLine
  }, [html, viewportLine])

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

  return (
    <div
      ref={containerRef}
      className="markdown-preview h-full"
      onClick={(event) => {
        const anchor = (event.target as HTMLElement).closest('a, math[href], math [href]')
        if (!anchor) return
        event.preventDefault()
        const href = anchor.getAttribute('href') ?? anchor.getAttribute('xlink:href') // In an SVG.
        if (!href) return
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
        if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) {
          window.open(href, '_blank', 'noopener')
        } else if (filePath) {
          const clean = href.split('#')[0].split('?')[0]
          if (clean.endsWith('/')) {
            onNavigateDir?.(resolveRelativePath(filePath, href))
          } else {
            onNavigateToFile?.(resolveRelativePath(filePath, href))
          }
        }
      }}
      onDoubleClick={(event) => {
        if ((event.target as HTMLElement).closest('a')) return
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
    />
  )
}
