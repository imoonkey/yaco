import { toast } from 'sonner'
import { offerCopy } from './offerCopy'

/** Longer than the first load of the terminal code on a slow link. */
const UNCLAIMED_MS = 10_000

const fields = new Map<string, HTMLTextAreaElement>()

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
  field.className = 'fixed top-0 left-0 w-px h-px opacity-0 pointer-events-none'
  // A phone would open its keyboard, and has no keys to lose.
  if (!matchMedia('(pointer: coarse)').matches) {
    document.body.append(field)
    field.focus({ preventScroll: true })
  }
  const giveBack = () => {
    const text = textOf(field)
    if (text.trim()) offerCopy('Not sent: the session did not take input', text)
  }
  return {
    giveBack,
    giveTo: (session) => {
      fields.set(session, field)
      setTimeout(() => {
        if (fields.get(session) !== field) return
        fields.delete(session)
        giveBack()
      }, UNCLAIMED_MS)
    },
  }
}

/** An input must not take the focus from the words for another session. */
export const isTypingEarly = (): boolean => document.activeElement?.matches('[data-early-typing]') ?? false

/** Only for the input that takes the focus next. A line end in a paste is no Enter. */
export function takeTyping(session: string): { text: string; isPaste: boolean } | null {
  const field = fields.get(session)
  if (!field) return null
  fields.delete(session)
  const text = textOf(field)
  return text ? { text, isPaste: 'pasted' in field.dataset || text.trimEnd().includes('\n') } : null
}
