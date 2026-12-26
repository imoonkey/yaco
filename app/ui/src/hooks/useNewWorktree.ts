import { useEffect, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { errorText } from '../lib/apiError'
import { toastFailure } from '../lib/write'
import { createWorktree } from './useApi'
import type { WorktreeInfo } from './useProjectWorktrees'

interface NewWorktree {
  name: string
  error: string | null
  isCreating: boolean
  made: { id: string; reused: boolean; selectedBefore: string | null } | null
}

const NONE: NewWorktree = { name: '', error: null, isCreating: false, made: null }

// By project and not in the picker: that unmounts at a change of the pane on a phone, and a
// provision script can need minutes.
const states = new Map<string, NewWorktree>()
const shown = new Set<string>()
const listeners = new Set<() => void>()

const stateOf = (project: string) => states.get(project) ?? NONE

function update(project: string, change: Partial<NewWorktree>): void {
  states.set(project, { ...stateOf(project), ...change })
  listeners.forEach(listener => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const worktreeSlug = (typed: string) => typed.trim().toLowerCase().replace(/[\s_]+/g, '-')

async function create(project: string, selectedBefore: string | null): Promise<void> {
  const { name: typed, isCreating } = stateOf(project)
  const name = worktreeSlug(typed)
  if (!name || isCreating) return
  update(project, { isCreating: true, error: null })
  try {
    const made = await createWorktree(project, name)
    update(project, { ...NONE, made: { ...made, selectedBefore } })
  } catch (e) {
    update(project, { isCreating: false, error: errorText(e) })
    if (!shown.has(project)) toastFailure(`make the worktree "${name}"`, e)
  }
}

/** The name field of the worktree list. `onMade` selects the new worktree. */
export function useNewWorktree({ project, worktrees, activeWorktree, open, onMade }: {
  project: string
  worktrees: WorktreeInfo[]
  activeWorktree: string | null
  open: boolean
  onMade: (id: string) => void
}) {
  const { name, error, isCreating, made } = useSyncExternalStore(subscribe, () => stateOf(project))

  useEffect(() => {
    if (!open) return
    shown.add(project)
    return () => { shown.delete(project) }
  }, [open, project])

  // Only when the list has it: a selection that is not in the list is taken back.
  const listed = made && worktrees.find(wt => wt.id === made.id)
  useEffect(() => {
    if (!made || !listed) return
    update(project, { made: null })
    const isSelected = open && activeWorktree === made.selectedBefore
    if (isSelected) onMade(made.id)
    if (made.reused) toast(`${listed.branch} was there already`)
    else if (!isSelected) toast(`${listed.branch} is ready`)
  }, [project, made, listed, open, activeWorktree, onMade])

  return {
    name, error, isCreating,
    setName: (value: string) => update(project, { name: value, error: null }),
    create: () => { void create(project, activeWorktree) },
  }
}
