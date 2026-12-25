import { useEffect, useImperativeHandle, useRef, useState, type KeyboardEvent, type Ref, type RefObject } from 'react'
import { Copy, X } from 'lucide-react'
import { toast } from 'sonner'
import { addToDraft } from '../../chat/addToDraft'
import { hasChat, useAgentView } from '../../chat/agentView'
import { listedCheckout } from '../../chat/filePaths'
import { setDraftAt } from '../../chat/dictation'
import { chatOwner, getChatSession, useChatSession } from '../../chat/sessionStore'
import { draftToTerminal } from '../../hooks/useApi'
import { errorText } from '../../lib/apiError'
import { catchTyping } from '../../lib/earlyTyping'
import { offerCopy } from '../../lib/offerCopy'
import { writeTextToClipboard } from '../../lib/clipboard'
import type { ParsedFileDiff } from '../../lib/parseDiff'
import { isImeKey } from '../../lib/typing'
import { compareKey, setCompare, useCompareState, WORKING_TREE } from '../compareState'
import { useWorkspaceCommands, useWorkspaceDataContext, useWorkspaceEnv } from '../context'
import { aboutLines, countComments, rangeOf } from './lineComments'

/** As in `PreviewComment`. */
const BUTTON = 'chat-plain-button inline-flex items-center gap-1 h-8 px-3 text-ui-md whitespace-nowrap cursor-pointer disabled:opacity-50'
const MAIN_BUTTON = 'chat-primary-button h-8 px-3 text-ui-md whitespace-nowrap cursor-pointer'

export type LinePicker = (line: number, extend: boolean) => void

interface Box { first: number; from: number; to: number; about: string; text: string }
/** A box that is open outlives its pane: on a phone each look at another pane ends that. */
const boxes = new Map<string, Box>()

/** The sessions that can get a comment on a file of the open checkout. */
function useAgents() {
  const { project, worktrees } = useWorkspaceEnv()
  const { sessions } = useWorkspaceDataContext()
  const key = compareKey(project.name, project.worktree)
  const { agent } = useCompareState(key)
  const agents = sessions.projectSessions.filter(s => hasChat(s.provider) && !s.unmanaged && s.status !== 'crashed' && (
    s.name === agent || (s.sessionPath !== undefined && listedCheckout(s.sessionPath, project.path, worktrees) === project.effectivePath)
  ))
  return {
    agents,
    // Not another one when the chosen one has ended.
    target: agent === null && agents.length === 1 ? agents[0] : agents.find(s => s.name === agent),
    choose: (name: string) => setCompare(key, { agent: name || null }),
    root: project.effectivePath,
  }
}

/** Below the diff and not between its lines: there each change of the box draws all lines again. */
export function LineComment({ ref, placeKey, parsed, compare = WORKING_TREE, scroller, isMobile }: {
  ref: Ref<LinePicker>
  placeKey: string
  parsed: ParsedFileDiff
  compare?: string
  scroller: RefObject<HTMLDivElement | null>
  isMobile: boolean
}) {
  const { agents, target, choose, root } = useAgents()
  const { clickSession } = useWorkspaceCommands()
  const isTerminal = useAgentView() === 'terminal'
  const count = countComments(useChatSession(target?.name ?? '').draft)
  const [box, setBoxState] = useState(() => boxes.get(placeKey) ?? null)
  const [isMoving, setMoving] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const isPicked = useRef(false)
  /** The agent changed the file: the numbers are of other lines now, but the quote is right. */
  const isOld = box !== null && box.about !== aboutLines(parsed, box.from, box.to)

  const setBox = (next: Box | null) => {
    if (next) boxes.set(placeKey, next)
    else boxes.delete(placeKey)
    setBoxState(next)
  }

  const copy = (from: number, to: number) => {
    const reference = rangeOf(parsed.path, from, to)
    if (!box?.text) setBox(null)
    void writeTextToClipboard(reference).then(copied => {
      if (copied) toast(`Copied ${reference}`, { id: 'line-reference', duration: 2000, ...(isMobile && { position: 'bottom-center' }) })
      else toast.error('The browser refused the copy')
    })
  }

  const copiedFrom = useRef<number | null>(null)
  useImperativeHandle(ref, () => (line, extend) => {
    // The numbers of a commit are not those of the file that the agent has.
    if (agents.length === 0 || compare !== WORKING_TREE) {
      const start = copiedFrom.current = extend ? copiedFrom.current ?? line : line
      return copy(Math.min(start, line), Math.max(start, line))
    }
    if (box && !isOld && box.from === line && box.to === line) return copy(line, line)
    const first = box && !isOld ? box.first : line
    isPicked.current = true
    const [from, to] = [Math.min(first, line), Math.max(first, line)]
    setBox({ first, from, to, about: aboutLines(parsed, from, to), text: box?.text ?? '' })
  })

  const { from, to } = box ?? {}
  useEffect(() => {
    if (from === undefined || to === undefined || isOld) return
    const lines = [...scroller.current?.querySelectorAll<HTMLElement>('[data-pick-line]') ?? []]
      .filter(({ dataset }) => Number(dataset.pickLine) >= from && Number(dataset.pickLine) <= to)
    for (const line of lines) line.dataset.picked = ''
    return () => { for (const line of lines) delete line.dataset.picked }
  }, [from, to, isOld, parsed, scroller])
  useEffect(() => {
    if (!isPicked.current) return // A box that comes back leaves the focus and the place.
    isPicked.current = false
    inputRef.current?.focus({ preventScroll: true })
    scroller.current?.querySelector('[data-picked]')?.scrollIntoView({ block: 'nearest' }) // The box can cover it.
  }, [box, scroller])

  const canAdd = !!target && !!box?.text.trim()
  const add = () => {
    if (!box || !canAdd) return
    // Another folder reads a relative path as a file of its own.
    const place = target.sessionPath === root ? '' : `${root}/`
    addToDraft(target.name, `${place}${box.about}${box.text.trim()}`)
    setBox(null)
  }
  const open = async (name: string) => {
    if (!isTerminal) return clickSession(name)
    const owner = chatOwner(name)
    const draft = getChatSession(name).draft.trimEnd()
    const typing = catchTyping({ withKeyboard: true }) // Else the first keys go between the comments.
    clickSession(name)
    setMoving(true)
    try {
      await draftToTerminal(name, draft)
      const now = getChatSession(owner.name).draft
      const added = now.startsWith(draft) ? now.slice(draft.length).trimStart() : now
      setDraftAt(owner.name, added, added.length)
      typing.giveTo(owner.name, { afterDraft: true })
    } catch (e) {
      if (typing.isWaiting()) typing.giveTo(owner.name)
      else typing.giveBack()
      toast.error(`The comments stay in the draft in Chat: ${errorText(e)}`)
    } finally {
      setMoving(false)
    }
  }
  const close = () => {
    if (box?.text.trim()) offerCopy('The comment was not added', box.text)
    setBox(null)
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (isImeKey(e.nativeEvent)) return
    if (e.key === 'Escape') close()
    else if (e.key === 'Enter' && !e.shiftKey && !isMobile) add()
    else return
    e.preventDefault()
    e.stopPropagation()
  }

  if (!box && (count === 0 || !target)) return null
  return (
    <div data-testid="line-comment" className="line-comment text-ui-sm">
      {box && (
        <>
          <div className="flex items-center gap-1">
            <span className="flex-1 min-w-0 truncate font-semibold" title={rangeOf(parsed.path, box.from, box.to)}>
              {rangeOf(parsed.path.split('/').at(-1)!, box.from, box.to)}{isOld && ', before the last change'}
            </span>
            <button type="button" className={BUTTON} onClick={() => copy(box.from, box.to)} title="Copy the reference. Also: a second click on the number"><Copy size={12} aria-hidden="true" />Copy</button>
            <button type="button" className={BUTTON} onClick={close} aria-label="Close the comment"><X size={13} aria-hidden="true" /></button>
          </div>
          <textarea
            ref={inputRef} rows={2} value={box.text} aria-label="Comment"
            placeholder="What must change here? Another number: a range"
            onChange={e => setBox({ ...box, text: e.target.value })} onKeyDown={onKeyDown}
            className="preview-comment-box text-ui-xl"
          />
        </>
      )}
      <div className="flex items-center gap-2">
        {agents.length > (target ? 1 : 0) ? (
          <label className="flex items-center gap-1 min-w-0">For
            <select aria-label="The agent that gets the comments" value={target?.name ?? ''} onChange={e => choose(e.target.value)} className={`${BUTTON} min-w-0 bg-transparent`}>
              <option value="">Choose an agent</option>
              {agents.map(({ name }) => <option key={name}>{name}</option>)}
            </select>
          </label>
        ) : <span className="min-w-0 truncate">{target ? `For ${target.name}` : 'No agent can get it'}</span>}
        <span role="status" className="flex-1 whitespace-nowrap">{count > 0 && `${count} in the draft`}</span>
        {box?.text ? (
          <button type="button" className={MAIN_BUTTON} disabled={!canAdd} onClick={add}>Add</button>
        ) : target && count > 0 && (
          <button type="button" className={MAIN_BUTTON} disabled={isMoving} onClick={() => void open(target.name)}>{isTerminal ? 'Open terminal' : 'Open chat'}</button>
        )}
      </div>
    </div>
  )
}
