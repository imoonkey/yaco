// PanelFrame draws the header beside the body, so the two share no React state. In this module the
// state also survives a collapse, and each project and worktree starts without it.
import { useEffect, useSyncExternalStore } from 'react'
import type { Commit } from '../hooks/useApi'
import type { GitChange } from '../types'

/** The name that the server knows for the files on disk. It has a space, so no ref has it. */
export const WORKING_TREE = 'Working Tree'

export type CompareResult = { base?: string; files: GitChange[]; stats: { added: number; deleted: number }; commits: Commit[]; key: string; error?: string }
type CompareState = {
  mode: boolean; /** Null: the default branch, which the server names. */ base: string | null; head: string; result: CompareResult | null
  /** One commit of the comparison, by its hash, and what it changed. */
  commit: string | null; ofCommit: CompareResult | null
  /** Bring the section into view. */
  reveal: boolean
  /** Since "Show changes", the panel has half of its column. */
  roomy: boolean
  /** The session that the user came from, or chose: it gets the comments on lines. */
  agent: string | null
}
type CompareSlot = CompareState & { key: string }

const DEFAULT_COMPARE: CompareState = { mode: false, base: null, head: WORKING_TREE, result: null, commit: null, ofCommit: null, reveal: false, roomy: false, agent: null }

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

/** A commit is compared with its parent. */
export const parentOf = (commit: string): string => `${commit}^`

export const refsKey = (base: string | null, head: string): string => `${base}:${head}`

/** What is on the screen: the chosen commit, while the branch has it, else all. `result` is null until
 * the answer for these refs is here. */
export function shownOf({ base, head, result, commit, ofCommit }: CompareState): { commits: Commit[]; commit: string | null; result: CompareResult | null } {
  const all = result?.key === refsKey(base, head) ? result : null
  const commits = all?.commits ?? []
  if (commit === null || !commits.some(({ hash }) => hash === commit)) return { commits, commit: null, result: all }
  return { commits, commit, result: ofCommit?.key === commit ? ofCommit : null }
}

export function setCompare(key: string, patch: Partial<CompareState>): void {
  const current = compareSlot && compareSlot.key === key ? compareSlot : { key, ...DEFAULT_COMPARE }
  compareSlot = { ...current, ...patch, key }
  compareListeners.forEach((listener) => listener())
}

/** Only while the user still looks at that commit. Its files do not change, so a late failure does
 * not replace them. */
export function setOfCommit(key: string, ofCommit: CompareResult): void {
  const { commit, ofCommit: last } = readCompare(key)
  if (commit !== ofCommit.key || (ofCommit.error && last?.key === commit && !last.error)) return
  setCompare(key, { ofCommit })
}

export function renameCompareAgent(renames: ReadonlyMap<string, string>): void {
  const agent = compareSlot?.agent && renames.get(compareSlot.agent)
  if (agent) setCompare(compareSlot!.key, { agent })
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
