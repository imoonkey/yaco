import { useEffect, useMemo, useState } from 'react'
import { prepareHtmlPreviewSrcDoc } from './htmlPreviewSrcDoc'

// Never `allow-same-origin`, `allow-top-navigation` or the escape of popups: the HTML is not
// trusted, and with the origin of the app it reaches localStorage and our APIs. So relative asset
// URLs do not resolve.
const SANDBOX = 'allow-scripts allow-modals allow-popups allow-forms'

// For a file above 1 MB, whose buffer never loads. Through the same srcdoc, so the sandbox is the
// same.
export function HtmlPreview({ content, rawUrl, useRaw }: { content: string; rawUrl: string; useRaw: boolean }) {
  // With its URL: the text of another URL reads as "not ready yet".
  const [raw, setRaw] = useState<{ url: string; content: string | null; error: boolean }>({ url: '', content: null, error: false })

  useEffect(() => {
    if (!useRaw || !rawUrl) return
    const ac = new AbortController()
    let active = true
    fetch(rawUrl, { signal: ac.signal })
      .then(res => res.ok ? res.text() : Promise.reject(new Error(String(res.status))))
      .then(text => { if (active) setRaw({ url: rawUrl, content: text, error: false }) })
      .catch((err: unknown) => { if (active && (err as { name?: string })?.name !== 'AbortError') setRaw({ url: rawUrl, content: null, error: true }) })
    return () => { active = false; ac.abort() }
  }, [useRaw, rawUrl])

  const ready = raw.url === rawUrl
  const rawContent = ready ? raw.content : null
  const rawError = ready && raw.error

  const source = useRaw ? rawContent : content
  const srcDoc = useMemo(() => source == null ? '' : prepareHtmlPreviewSrcDoc(source), [source])

  if (useRaw && rawError) {
    return (
      <div className="flex items-center justify-center h-full" style={{ color: 'var(--sol-text)' }}>
        Unable to load preview
      </div>
    )
  }
  if (useRaw && rawContent == null) {
    return <div className="flex items-center justify-center h-full"><div className="loading-spinner" /></div>
  }

  return (
    <iframe
      title="HTML preview"
      srcDoc={srcDoc}
      sandbox={SANDBOX}
      referrerPolicy="no-referrer"
      className="w-full h-full"
      style={{ border: 'none', backgroundColor: 'white' }}
    />
  )
}
