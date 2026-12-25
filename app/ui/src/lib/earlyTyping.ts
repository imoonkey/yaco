import { toast } from 'sonner'
import { offerCopy } from './offerCopy'

/** Longer than the first load of the terminal code on a slow link. */
const UNCLAIMED_MS = 10_000

const fields = new Map<string, HTMLTextAreaElement>()
const composing = new WeakSet<HTMLTextAreaElement>()
const takers = new Set<{ session: string; take: () => void }>()

function textOf(field: HTMLTextAreaElement): string {
  field.remove()
  return field.value
}

/** Takes the keys from the click that opens a session until its input is on the page. Without it
 * the button keeps the focus: the words are lost, and each space starts one more session.
 * `withKeyboard`: a phone opens its keyboard only in the tap itself, and keeps it for the next input. */
export function catchTyping({ withKeyboard = false } = {}): { giveTo: (session: string, options?: { afterDraft?: boolean }) => void; giveBack: () => void; isWaiting: () => boolean } {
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
  field.className = 'text-ui-2xl fixed top-0 left-0 w-px h-px opacity-0 pointer-events-none'
  // Else a phone would open its keyboard, and it has no keys to lose.
  if (withKeyboard || !matchMedia('(pointer: coarse)').matches) {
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
    /** It has the focus, and nothing is typed. */
    isWaiting: () => document.activeElement === field && field.value === '' && !composing.has(field),
    // `afterDraft`: the input is open and has the start of a message, so no line end is an Enter.
    giveTo: (session, { afterDraft = false } = {}) => {
      if (afterDraft) field.dataset.afterDraft = ''
      const before = fields.get(session)
      if (before) field.value = textOf(before) + field.value
      fields.set(session, field)
      for (const taker of [...takers]) if (taker.session === session) taker.take()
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

/** For an input that is on the page already when it gets the words. */
export function onTypingGiven(session: string, take: () => void): () => void {
  const taker = { session, take }
  takers.add(taker)
  return () => { takers.delete(taker) }
}

/** An input must not take the focus from the words for another session. */
export const isTypingEarly = (): boolean => document.activeElement?.matches('[data-early-typing]') ?? false

/** Only for the input that takes the focus next. A line end in a paste is no Enter. While an IME
 * composes there is only its raw text: `retry` runs at the end of it. */
export function takeTyping(session: string, retry: () => void): { text: string; isPaste: boolean; afterDraft?: true } | null {
  const field = fields.get(session)
  if (!field) return null
  if (composing.has(field)) {
    field.addEventListener('compositionend', retry, { once: true })
    return null
  }
  fields.delete(session)
  const text = textOf(field)
  return text ? { text, isPaste: 'pasted' in field.dataset || text.trimEnd().includes('\n'), ...('afterDraft' in field.dataset && { afterDraft: true }) } : null
}
