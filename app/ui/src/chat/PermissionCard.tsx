// No button takes the focus, and no key is bound to one. -> See:
// doc/main/app/ui/chat-view.md#permissions
import { diffArrays } from 'diff'
import { useState } from 'react'
import type { PromptPermission as AnyPermission } from '../types'
import { FromSubagent, OpenTerminal, Reason, ScrollDown, type OpenAgent } from './promptParts'
import { showHidden } from './showHidden'
import { useChatSession } from './sessionStore'
import { useReply, type ReplyTarget } from './useReply'

type PromptPermission = Exclude<AnyPermission, { kind: 'plan' }>

const TITLE: Record<PromptPermission['kind'], string> = {
  command: 'Run this command?',
  write: 'Create this file?',
  edit: 'Edit this file?',
  patch: 'Make these edits?',
}

const SIGN: Record<string, string> = { added: '+', removed: '-', context: ' ' }

/** Sends the draft when `first` gives true. Null while nothing can be sent. */
export type SendAfter = ((first: () => Promise<boolean>) => void) | null

interface PermissionCardProps extends ReplyTarget {
  permission: PromptPermission
  onOpenAgent: OpenAgent
  onSendAfter: SendAfter
}

export function PermissionCard({ permission, onOpenAgent, onSendAfter, ...target }: PermissionCardProps) {
  const { answerable, armed, sending, problem, send } = useReply(target)
  const { agentType, cwd, note } = target.prompt
  const disabled = !armed || sending
  const { draft, images, uploading } = useChatSession(target.handle)
  // Another draft is for later, also when the user goes on with it here.
  const [startsEmpty] = useState(draft.trim() === '' && images.length + uploading === 0)
  const hasWords = startsEmpty && /^\s*[^\s/!]/.test(draft) && onSendAfter !== null
  const deny = () => send({ decision: 'deny' })
  // The buttons come after the text, so a long command is passed before they are reached.
  return (
    <div role="group" aria-label="Permission request" data-testid="chat-permission" className="chat-blocked chat-question overflow-y-auto overscroll-contain px-3 py-2.5 flex flex-col gap-2">
      <p className="text-ui-lg font-semibold" style={{ color: 'var(--sol-text-dark)' }}>{TITLE[permission.kind]}</p>
      <p className="chat-question-text text-ui-md" style={{ color: 'var(--sol-text)' }}>
        <FromSubagent prompt={target.prompt} onOpen={onOpenAgent} />In {showHidden(cwd ?? '')}
      </p>
      {permission.kind === 'command' && permission.description && (
        <p className="chat-question-text text-ui-md" style={{ color: 'var(--sol-text)' }}>{permission.description}</p>
      )}
      <Request permission={permission} />
      {permission.kind === 'command' && permission.background && <Reason text="It runs in the background." />}
      {permission.kind === 'command' && permission.timeoutMs !== undefined && (
        <p className="text-ui-md" style={{ color: 'var(--sol-text)' }}>Time limit: {permission.timeoutMs / 1000} s</p>
      )}
      {note && <Reason text={note} />}
      <div role="status" className="empty:hidden">{problem && <Reason text={problem} />}</div>
      {answerable && !agentType && <p className="text-ui-md" style={{ color: 'var(--sol-text)' }}>Deny stops the current turn.</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <OpenTerminal primary={!answerable && !target.prompt.isScrolledUp} />
        {target.prompt.isScrolledUp && <ScrollDown {...target} />}
        {answerable && (
          <>
            <button
              type="button" onClick={() => (hasWords ? onSendAfter(deny) : void deny())} disabled={disabled}
              className="chat-plain-button chat-question-button shrink-0 px-3 text-ui-md font-medium cursor-pointer"
            >
              {hasWords ? 'Deny and send' : 'Deny'}
            </button>
            <button
              type="button" onClick={() => void send({ decision: 'allow' })} disabled={disabled}
              className="chat-primary-button chat-question-button shrink-0 px-3 text-ui-md font-medium cursor-pointer"
            >
              {sending ? 'Sending…' : 'Allow once'}
            </button>
          </>
        )}
      </div>
    </div>
  )
}

function Request({ permission }: { permission: PromptPermission }) {
  if (permission.kind === 'command') return <pre className="chat-permission-text">{permission.command}</pre>
  if (permission.kind === 'patch') return <PatchDiff patch={permission.patch} />
  return (
    <>
      <p className="chat-question-text text-ui-md font-medium" style={{ color: 'var(--sol-text-dark)' }}>{permission.path}</p>
      {permission.kind === 'write'
        ? <FileText label="Text of the file" text={permission.content} />
        : <EditDiff before={permission.before} after={permission.after} />}
    </>
  )
}

const linesOf = (text: string) => (text === '' ? [] : text.split('\n'))

/** All lines of both texts: what is not here, the user did not allow. */
function EditDiff({ before, after }: { before: string; after: string }) {
  const lines = diffArrays(linesOf(before), linesOf(after))
    .flatMap(({ value, added, removed }) => value.map(line => ({ kind: added ? 'added' : removed ? 'removed' : 'context', line })))
  return (
    <pre className="chat-permission-text chat-diff" aria-label="Diff">
      {lines.map(({ kind, line }, i) => <span key={i} data-line={kind}>{SIGN[kind]}{line}</span>)}
    </pre>
  )
}

const KIND_OF_SIGN: Record<string, string> = { '+': 'added', '-': 'removed', ' ': 'context', '@': 'hunk' }

function PatchDiff({ patch }: { patch: string }) {
  return (
    <pre className="chat-permission-text chat-diff" aria-label="Diff">
      {patch.trimEnd().split('\n').slice(1, -1).map((line, i) => (
        <span key={i} data-line={KIND_OF_SIGN[line.charAt(0)] ?? 'heading'}>{line.replace(/^\*{3} /, '') || ' '}</span>
      ))}
    </pre>
  )
}

function FileText({ label, text }: { label: string; text: string }) {
  return (
    <figure className="flex flex-col gap-1">
      <figcaption className="text-ui-md" style={{ color: 'var(--sol-text)' }}>{label}{text === '' && ': nothing'}</figcaption>
      {text !== '' && <pre className="chat-permission-text">{text}</pre>}
    </figure>
  )
}
