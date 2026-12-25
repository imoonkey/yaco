// What a tap in the list of messages does, before or without a handler of the row itself.
import type { MouseEvent } from 'react'
import { flushSync } from 'react-dom'
import { toast } from 'sonner'
import { writeTextToClipboard } from '../lib/clipboard'
import type { FileRef } from './filePaths'

export async function copy(text: string): Promise<void> {
  if (await writeTextToClipboard(text)) toast.success('Copied')
  else toast.error('Copy failed')
}

/** The scroller holds the bottom, so all from the top of what grows would jump by its height. */
function holdTop(scroller: HTMLElement, el: Element, change: () => void): void {
  const before = el.getBoundingClientRect().top
  change()
  scroller.scrollTop += el.getBoundingClientRect().top - before
}

/** A tap on a control in the text: that is HTML of `chatMarkdown`, with no handlers. */
export function runTextControl(e: MouseEvent, scroller: HTMLElement, onOpenFile: (file: FileRef) => void): void {
  const control = (e.target as Element).closest<HTMLElement>('[data-copy], [data-wrap], [data-path]')
  if (!control) return
  e.preventDefault()
  const { path, folder, line, wrap } = control.dataset
  const block = control.parentElement!
  if (path !== undefined) onOpenFile({ name: path, folder, ...(line !== undefined && { line: Number(line) }) })
  else if (wrap === undefined) void copy(block.querySelector('pre')!.textContent)
  else holdTop(scroller, block, () => control.setAttribute('aria-pressed', String(block.toggleAttribute('data-wrapped'))))
}

/** Call it after the click handler of the row has run. */
export function holdDisclosure(e: MouseEvent, scroller: HTMLElement): void {
  const row = (e.target as Element).closest('[aria-expanded]')?.closest('[data-disclosure]')
  // Draw the result of the click now, to measure it.
  if (row) holdTop(scroller, row, () => flushSync(() => {}))
}

/** For a change that comes later than the tap. A row that is above the view by then moves nothing. */
export function holdRow(control: HTMLElement, change: () => void): void {
  const scroller = control.closest<HTMLElement>('.chat-scroller')
  const row = control.closest('.chat-block')
  if (!scroller || !row || row.getBoundingClientRect().bottom < scroller.getBoundingClientRect().top) change()
  else holdTop(scroller, row, change)
}
