// A run of tool calls: one collapsed row, then its calls and the thoughts between them,
// then a call's input and result.
import { memo, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { formatDuration } from './duration'
import { candidates, folderIn, type ChatPlace } from './filePaths'
import { MarkdownText } from './MarkdownText'
import { DiffCounts, ToolDiff } from './ToolDiff'
import { callsOf, exitCodeOf, offsetOf, toolGroupLabel, type ToolCall, type ToolStep } from './transcript'

/** The open rows of a list, by step. It lives above the groups, because an older
 *  page can extend a group at its top, and the row the user reads must stay open. */
export interface Disclosures {
  open: ReadonlySet<string>
  set: (ids: string[], open: boolean) => void
}

const keyOf = (step: ToolStep) => ('tool' in step ? step.tool.key : step.thought.key)
const groupId = (step: ToolStep) => `group ${keyOf(step)}`
const stepId = (step: ToolStep) => `call ${keyOf(step)}`

const FAILED = <span className="shrink-0" style={{ color: 'var(--sol-status-error)' }}>failed</span>
const RUNNING = <span className="shrink-0" style={{ color: 'var(--sol-status-active)' }}>running</span>

interface DetailProps {
  /** A call from this offset on can still get a result. */
  pendingFrom: number
  place?: ChatPlace
  /** The markdown renderer for a text that was written in `folder`. */
  renderIn: (folder?: string | null) => (markdown: string) => string
}

type ToolGroupProps = {
  steps: ToolStep[]
  /** The ids of the calls that run, of all groups. */
  running: ReadonlySet<string>
  disclosures: Disclosures
} & DetailProps

const runs = (step: ToolStep, running: ReadonlySet<string>): boolean => 'tool' in step && running.has(step.tool.callId)

const sameStep = (a: ToolStep, b: ToolStep): boolean =>
  ('tool' in a && 'tool' in b ? a.tool === b.tool && a.result === b.result : keyOf(a) === keyOf(b))

/** The steps are collected again for each new item of the list; their items stay. */
function sameGroup({ steps: a, running: ranBefore, ...before }: ToolGroupProps, { steps: b, running, ...after }: ToolGroupProps): boolean {
  return a.length === b.length && a.every((step, i) => sameStep(step, b[i]!) && runs(step, ranBefore) === runs(b[i]!, running))
    && (Object.keys(after) as (keyof typeof after)[]).every(key => before[key] === after[key])
}

export const ToolGroup = memo(function ToolGroup({ steps, running, disclosures, ...detail }: ToolGroupProps) {
  const failed = callsOf(steps).filter(call => call.result?.isError).length
  const only = steps.length === 1 ? steps[0]! : null
  // The row above the composer has the command that runs.
  const isRunning = steps.some(step => runs(step, running))
  return (
    <Disclosure
      testId="chat-tool-group"
      // A group of one opens straight to its step.
      ids={only ? [groupId(only), stepId(only)] : steps.map(groupId)}
      disclosures={disclosures}
      label={(
        <>
          <span className="shrink-0">{toolGroupLabel(steps, running)}</span>
          {only && 'tool' in only && only.tool.path ? <FileFacts call={only} path={only.tool.path} /> : !isRunning && <GroupFacts steps={steps} />}
          {failed > 0 && <span className="shrink-0" style={{ color: 'var(--sol-status-error)' }}>{failed} failed</span>}
        </>
      )}
    >
      {only
        ? <StepDetail step={only} {...detail} />
        : steps.map(step => (
          <Disclosure
            key={keyOf(step)}
            testId="chat-tool-call"
            ids={[stepId(step)]}
            disclosures={disclosures}
            label={<StepLabel step={step} running={runs(step, running)} />}
          >
            <StepDetail step={step} {...detail} />
          </Disclosure>
        ))}
    </Disclosure>
  )
}, sameGroup)

const FILES_IN_ROW = 2

/** What the user looks for in a closed group: the edited files, else the last command. */
function GroupFacts({ steps }: { steps: ToolStep[] }) {
  const calls = callsOf(steps)
  const files = new Map<string, { added: number; removed: number }>()
  for (const { tool: { path }, result } of calls) {
    if (!path || !result?.diff) continue
    const { added, removed } = files.get(path) ?? { added: 0, removed: 0 }
    files.set(path, { added: added + result.diff.added, removed: removed + result.diff.removed })
  }
  if (files.size === 0) {
    const last = calls.at(-1)
    return last ? <Summary text={last.tool.summary} /> : null
  }
  return (
    <>
      {[...files].slice(0, FILES_IN_ROW).map(([path, counts]) => (
        <span key={path} title={path} className="flex min-w-0 gap-1.5">
          <span className="min-w-0 truncate text-ui-sm" style={{ color: 'var(--sol-text)', fontFamily: 'var(--font-mono)' }}>{path.slice(path.lastIndexOf('/') + 1)}</span>
          <DiffCounts diff={counts} />
        </span>
      ))}
      {files.size > FILES_IN_ROW && <span className="shrink-0">+{files.size - FILES_IN_ROW}</span>}
    </>
  )
}

function StepLabel({ step, running }: { step: ToolStep; running: boolean }) {
  if ('thought' in step) {
    return <><span className="shrink-0">Thought</span><Summary text={step.thought.text.split('\n')[0]!.replaceAll('**', '')} /></>
  }
  const { tool, result } = step
  return (
    <>
      <span className="shrink-0">{tool.name}</span>
      {tool.path
        ? <FileFacts call={step} path={tool.path} />
        : <><Summary text={tool.summary} />{result?.diff && <DiffCounts diff={result.diff} />}</>}
      {result?.isError && FAILED}
      {running && RUNNING}
    </>
  )
}

/** The file of a call and how much changed. The name first: on a phone the end of the
 *  path is cut off. */
function FileFacts({ call: { result }, path }: { call: ToolCall; path: string }) {
  const cut = path.lastIndexOf('/') + 1
  return (
    <>
      <span className="min-w-0 truncate text-ui-sm" style={{ fontFamily: 'var(--font-mono)' }}>
        <span style={{ color: 'var(--sol-text)' }}>{path.slice(cut)}</span> {path.slice(0, cut)}
      </span>
      {result?.diff && <DiffCounts diff={result.diff} />}
    </>
  )
}

function Summary({ text }: { text: string }) {
  return <span className="min-w-0 truncate text-ui-sm" style={{ color: 'var(--sol-text-faint)', fontFamily: 'var(--font-mono)' }}>{text}</span>
}

function Disclosure({ ids, disclosures, label, testId, children }: {
  ids: string[]; disclosures: Disclosures; label: ReactNode; testId: string; children: ReactNode
}) {
  const open = ids.some(id => disclosures.open.has(id))
  return (
    <div data-testid={testId} data-disclosure>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => disclosures.set(ids, !open)}
        className="chat-disclosure flex items-center gap-1.5 w-full text-left text-ui-md cursor-pointer rounded"
      >
        <ChevronRight
          size={12} aria-hidden="true" className="shrink-0"
          style={{ transform: open ? 'rotate(90deg)' : undefined, transition: 'transform var(--transition-fast)' }}
        />
        {label}
      </button>
      {open && <div className="pl-[18px]">{children}</div>}
    </div>
  )
}

function StepDetail({ step, pendingFrom, place, renderIn }: { step: ToolStep } & DetailProps) {
  return (
    <div className="flex flex-col gap-1.5 pt-1 pb-2">
      {'thought' in step
        ? <MarkdownText text={step.thought.text} render={renderIn(step.thought.folder)} />
        : <CallDetail call={step} pending={offsetOf(step.tool) >= pendingFrom} place={place} />}
    </div>
  )
}

function CallDetail({ call, pending, place }: { call: ToolCall; pending: boolean; place?: ChatPlace }) {
  const { tool, result } = call
  const exitCode = exitCodeOf(call)
  const diff = result?.diff
  const facts = [
    exitCode !== undefined && `exit ${exitCode}`,
    result?.durationMs !== undefined && formatDuration(result.durationMs),
  ].filter(Boolean).join(' · ')
  return (
    <>
      {tool.path && <FilePath path={tool.path} folder={tool.folder} place={place} />}
      {diff && <ToolDiff diff={diff} />}
      {/* The diff says what the input of an edit says. */}
      {!diff && tool.input && tool.input !== tool.path && <pre className="chat-tool-text" aria-label="Input">{tool.input}</pre>}
      {facts && <span className="text-ui-sm" style={{ color: 'var(--sol-text-faint)' }}>{facts}</span>}
      {!result && <span className="text-ui-sm" style={{ color: 'var(--sol-text-faint)' }}>{pending ? 'No result yet' : 'No result'}</span>}
      {result && (!diff || result.isError) && (
        <pre className="chat-tool-text" aria-label="Result" data-error={result.isError || undefined}>{result.text || '(no output)'}</pre>
      )}
    </>
  )
}

/** The list opens it, as it does for a path in a text. */
function FilePath({ path, folder, place }: { path: string; folder?: string | null; place?: ChatPlace }) {
  const text = <code className="chat-file-path text-ui-sm">{path}</code>
  const file = place && { name: path, folder: folderIn(place, folder) }
  return <div>{file && candidates(place, file).length > 0 ? <a href="#" role="button" className="chat-path" data-path={path} data-folder={file.folder}>{text}</a> : text}</div>
}
