import { toast } from 'sonner'
import { offerCopy } from './offerCopy'

/** Longer than the first load of the terminal code on a slow link. */
const UNCLAIMED_MS = 10_000

const fields = new Map<string, HTMLTextAreaElement>()
const composing = new WeakSet<HTMLTextAreaElement>()

function textOf(field: HTMLTextAreaElement): string {
  field.remove()
  return field.value
}

/** Takes the keys from the click that starts a session until its input is on the page. Without it
 * the button keeps the focus: the words are lost, and each space starts one more session. */
export function catchTyping(): { giveTo: (session: string) => void; giveBack: () => void } {
  const field = document.createElement('textarea')
  field.setAttribute('aria-label', 'First message')
  field.dataset.earlyTyping = ''
  field.onkeydown = e => { if (e.key === 'Tab') e.preventDefault() }
  field.onpaste = (e) => {
    const { files, types } = e.clipboardData!
    if (types.includes('text/plain')) field.dataset.pasted = ''
    else if (files.length > 0) toast('Image not sent: the session did not take input yet')
  }
  field.addEventListener('compositionstart', () => { composing.add(field) })
  field.addEventListener('compositionend', () => { composing.delete(field) })
  field.className = 'fixed top-0 left-0 w-px h-px opacity-0 pointer-events-none'
  // A phone would open its keyboard, and has no keys to lose.
  if (!matchMedia('(pointer: coarse)').matches) {
    document.body.append(field)
    field.focus({ preventScroll: true })
  }
  const giveBack = () => {
    if (composing.has(field)) {
      field.addEventListener('compositionend', giveBack, { once: true })
      return
    }
    const text = textOf(field)
    if (text.trim()) offerCopy('Not sent: the session did not take input', text)
  }
  return {
    giveBack,
    giveTo: (session) => {
      fields.set(session, field)
      const expire = () => {
        if (fields.get(session) !== field) return
        if (composing.has(field)) {
          field.addEventListener('compositionend', () => setTimeout(expire), { once: true })
          return
        }
        fields.delete(session)
        giveBack()
      }
      setTimeout(expire, UNCLAIMED_MS)
    },
  }
}

/** An input must not take the focus from the words for another session. */
export const isTypingEarly = (): boolean => document.activeElement?.matches('[data-early-typing]') ?? false

/** Only for the input that takes the focus next. A line end in a paste is no Enter. While an IME
 * composes there is only its raw text: `retry` runs at the end of it. */
export function takeTyping(session: string, retry: () => void): { text: string; isPaste: boolean } | null {
  const field = fields.get(session)
  if (!field) return null
  if (composing.has(field)) {
    field.addEventListener('compositionend', retry, { once: true })
    return null
  }
  fields.delete(session)
  const text = textOf(field)
  return text ? { text, isPaste: 'pasted' in field.dataset || text.trimEnd().includes('\n') } : null
}
