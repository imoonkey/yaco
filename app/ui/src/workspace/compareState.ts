// PanelFrame draws the header beside the body, so the two share no React state. In this module the
// state also survives a collapse, and each project and worktree starts without it.
import { useEffect, useSyncExternalStore } from 'react'
import type { GitChange } from '../types'

/** The name that the server knows for the files on disk. It has a space, so no ref has it. */
export const WORKING_TREE = 'Working Tree'

type CompareResult = { base?: string; files: GitChange[]; stats: { added: number; deleted: number }; key: string; error?: string }
type CompareState = {
  mode: boolean; /** Null: the default branch, which the server names. */ base: string | null; head: string; result: CompareResult | null
  /** Bring the section into view. */
  reveal: boolean
  /** Since "Show changes", the panel has half of its column. */
  roomy: boolean
}
type CompareSlot = CompareState & { key: string }

const DEFAULT_COMPARE: CompareState = { mode: false, base: null, head: WORKING_TREE, result: null, reveal: false, roomy: false }

// Discarded when the key changes: a way back to a project must not show its old compare.
let compareSlot: CompareSlot | null = null
const compareListeners = new Set<() => void>()

export function compareKey(projectName: string, worktree?: string | null): string {
  return `${projectName}:${worktree ?? ''}`
}

function readCompare(key: string): CompareState {
  return compareSlot && compareSlot.key === key ? compareSlot : DEFAULT_COMPARE
}

/** An answer for other refs or another checkout must not replace theirs. */
export const isComparing = (key: string, base: string | null, head: string): boolean =>
  compareSlot?.key === key && compareSlot.base === base && compareSlot.head === head

export const baseOf = ({ base, result }: CompareState): string => base ?? result?.base ?? 'main'

export function setCompare(key: string, patch: Partial<CompareState>): void {
  const current = compareSlot && compareSlot.key === key ? compareSlot : { key, ...DEFAULT_COMPARE }
  compareSlot = { ...current, ...patch, key }
  compareListeners.forEach((listener) => listener())
}

function discardStaleCompare(key: string): void {
  if (compareSlot && compareSlot.key !== key) compareSlot = null
}

function subscribeCompare(listener: () => void): () => void {
  compareListeners.add(listener)
  return () => { compareListeners.delete(listener) }
}

export function useCompareState(key: string): CompareState {
  useEffect(() => { discardStaleCompare(key) }, [key])
  return useSyncExternalStore(subscribeCompare, () => readCompare(key))
}
