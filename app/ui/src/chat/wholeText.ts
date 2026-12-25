import { useState } from 'react'
import { flushSync } from 'react-dom'
import { fetchChatText } from '../hooks/useApi'
import { holdRow } from './textControls'
import type { CutText } from './ToolText'

const GAP = /… \[\d+ characters not shown\]/

/** The second part starts after the first mark of what is missing. */
export function cutAtGap(text: string): [string, string] {
  const gap = GAP.exec(text)
  const at = gap ? gap.index + gap[0].length : text.length
  return [text.slice(0, at), text.slice(at)]
}

export interface WholeText {
  text: string
  /** Null when nothing is missing. `control` is in the row that grows. */
  load: ((control: HTMLElement) => Promise<string>) | null
  isLoading: boolean
  error: string | null
}

export function useWholeText({ text, isCut, log, itemKey }: CutText, part: 'input' | 'text' | 'diff'): WholeText {
  const [state, setState] = useState<{ whole?: string; isLoading: boolean; error: string | null }>({ isLoading: false, error: null })
  if (!isCut || !log || state.whole !== undefined) return { text: state.whole ?? text, load: null, isLoading: false, error: null }
  const load = async (control: HTMLElement) => {
    setState({ isLoading: true, error: null })
    try {
      const whole = await fetchChatText(log, itemKey, part)
      holdRow(control, () => flushSync(() => setState({ whole, isLoading: false, error: null })))
      return whole
    } catch (e) {
      setState({ isLoading: false, error: (e as Error).message })
      throw e
    }
  }
  return { text, load, isLoading: state.isLoading, error: state.error }
}
