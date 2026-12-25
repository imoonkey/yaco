// The renderer decides about collapse and size, not the panel. No slot: expanded, and the body
// fills.
import { createContext, useContext } from 'react'

export type PanelChromeSlot = {
  collapsed: boolean
  onToggle: () => void
  containerClassName?: string
  bodyClassName?: string
}

export const PanelChromeContext =
  createContext<Record<string, PanelChromeSlot> | null>(null)

export function usePanelChromeSlot(id: string): PanelChromeSlot | undefined {
  return useContext(PanelChromeContext)?.[id]
}
