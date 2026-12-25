import { useEffect, useState } from 'react'
import { fetchModelChoices, setSessionModel } from '../hooks/useApi'
import { errorText } from '../lib/apiError'
import type { ModelChoices } from '../types'
import { Reason } from './promptParts'

/** Codex logs "gpt-6-luna" and its menu says "GPT-6 Luna". */
const plain = (name: string) => name.toLowerCase().replaceAll(' ', '-')

interface ModelPanelProps {
  handle: string
  model: string | undefined
  effort: string | null | undefined
  isIdle: boolean
  onDone: () => void
  /** The terminal can show a menu now. */
  onRefused: () => void
}

export function ModelPanel({ handle, model, effort, isIdle, onDone, onRefused }: ModelPanelProps) {
  const [choices, setChoices] = useState<ModelChoices | null>(null)
  const [picked, setPicked] = useState<{ model?: string; effort?: string }>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const isRead = choices !== null
  useEffect(() => {
    if (isRead) return
    const request = new AbortController()
    fetchModelChoices(handle, request.signal).then(read => { setChoices(read); setError(null) }, e => {
      if (request.signal.aborted) return
      setError(errorText(e))
      onRefused()
    })
    return () => request.abort()
  }, [handle, isRead, isIdle, onRefused]) // A session at work can refuse the read.

  const now = { model: choices?.models.find(({ name }) => plain(name) === plain(model ?? ''))?.name, effort: choices?.efforts.find(id => id === effort) }
  const next = { ...now, ...picked }
  const isNew = next.model !== now.model || next.effort !== now.effort
  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      await setSessionModel(handle, next.model!, next.effort!)
      onDone()
    } catch (e) {
      setError(errorText(e))
      setSaving(false)
      onRefused()
    }
  }
  return (
    <>
      {!choices && !error && <p className="px-2 py-1 text-ui-md">Reading the models…</p>}
      {choices && (
        <>
          <div role="radiogroup" aria-label="Model">
            {choices.models.map(({ name, detail }) => (
              <button key={name} type="button" role="radio" aria-checked={name === next.model} title={detail} onClick={() => setPicked(p => ({ ...p, model: name }))} className="chat-status-choice w-full flex items-center gap-2 px-2 text-left text-ui-md cursor-pointer">
                <span className="shrink-0">{name}</span>
                <span className="chat-picker-detail min-w-0 truncate text-ui-sm">{detail}</span>
              </button>
            ))}
          </div>
          <div role="radiogroup" aria-label="Effort" className="flex flex-wrap items-center gap-1 px-2 py-1.5">
            <span className="chat-picker-detail mr-1 text-ui-sm">Effort</span>
            {choices.efforts.map(id => (
              <button key={id} type="button" role="radio" aria-checked={id === next.effort} onClick={() => setPicked(p => ({ ...p, effort: id }))} className="chat-status-choice px-2 text-ui-md cursor-pointer">{id}</button>
            ))}
          </div>
        </>
      )}
      {error && <div role="alert" className="px-2 py-1"><Reason text={error} /></div>}
      <div className="flex items-center gap-3 px-2 py-1.5">
        <p className="flex-1 min-w-0 text-ui-sm">{isIdle ? 'Only for this session. New sessions keep their default.' : 'The agent works. You can change the model when it is done.'}</p>
        <button type="button" disabled={!isIdle || saving || !isNew || !next.model || !next.effort} onClick={() => void save()} className="chat-primary-button chat-question-button shrink-0 px-3 text-ui-md font-medium cursor-pointer">
          {saving ? 'Changing…' : 'Change'}
        </button>
      </div>
    </>
  )
}
