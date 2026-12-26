import { Fragment, memo, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { formatDuration } from './duration'
import { candidates, folderIn, shownPath, type ChatPlace } from './filePaths'
import { MarkdownText } from './MarkdownText'
import { DiffCounts, ToolDiff } from './ToolDiff'
import { ToolText } from './ToolText'
import { ImageStrip } from './ImageStrip'
import { chatImageUrl, type ChatLogRef } from '../hooks/useApi'
import { callsOf, exitCodeOf, offsetOf, toolGroupLabel, type ToolCall, type ToolStep } from './transcript'

/** By step, and above the groups: an older page can extend a group at its top, and the row that
 * the user reads must stay open. */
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
  log: ChatLogRef | null
  place?: ChatPlace
  renderIn: (folder?: string | null) => (markdown: string) => string
}

type ToolGroupProps = {
  steps: ToolStep[]
  running: ReadonlySet<string>
  disclosures: Disclosures
} & DetailProps

const runs = (step: ToolStep, running: ReadonlySet<string>): boolean => 'tool' in step && running.has(step.tool.callId)

const sameStep = (a: ToolStep, b: ToolStep): boolean =>
  ('tool' in a && 'tool' in b ? a.tool === b.tool && a.result === b.result && a.pictures?.length === b.pictures?.length : keyOf(a) === keyOf(b))

/** The steps are collected again for each new item of the list; their items stay. */
function sameGroup({ steps: a, running: ranBefore, ...before }: ToolGroupProps, { steps: b, running, ...after }: ToolGroupProps): boolean {
  return a.length === b.length && a.every((step, i) => sameStep(step, b[i]!) && runs(step, ranBefore) === runs(b[i]!, running))
    && (Object.keys(after) as (keyof typeof after)[]).every(key => before[key] === after[key])
}

export const ToolGroup = memo(function ToolGroup({ steps, running, disclosures, ...detail }: ToolGroupProps) {
  const label = toolGroupLabel(steps, running)
  const failed = callsOf(steps).filter(call => call.result?.isError).length
  const only = steps.length === 1 ? steps[0]! : null
  const isRunning = steps.some(step => runs(step, running))
  return (
    <Disclosure
      testId="chat-tool-group"
      ids={only ? [groupId(only), stepId(only)] : steps.map(groupId)}
      disclosures={disclosures}
      label={(
        <>
          {label && <span className="shrink-0">{label}</span>}
          {only && 'tool' in only && only.tool.path ? <FileFacts call={only} path={only.tool.path} place={detail.place} /> : (!isRunning || (only && 'tool' in only && only.tool.isDescribed)) && <GroupFacts steps={steps} place={detail.place} />}
          {failed > 0 && <span className="shrink-0" style={{ color: 'var(--sol-status-error)' }}>{failed} failed</span>}
        </>
      )}
    >
      {only
        ? <><StepDetail step={only} {...detail} />{'tool' in only && <SeenPictures call={only} log={detail.log} />}</>
        : steps.map(step => (
          <Fragment key={keyOf(step)}>
            <Disclosure
              testId="chat-tool-call"
              ids={[stepId(step)]}
              disclosures={disclosures}
              label={<StepLabel step={step} running={runs(step, running)} place={detail.place} />}
            >
              <StepDetail step={step} {...detail} />
            </Disclosure>
            {'tool' in step && <SeenPictures call={step} log={detail.log} />}
          </Fragment>
        ))}
    </Disclosure>
  )
}, sameGroup)

const FILES_IN_ROW = 2

function GroupFacts({ steps, place }: { steps: ToolStep[]; place?: ChatPlace }) {
  const calls = callsOf(steps)
  const files = new Map<string, { added: number; removed: number }>()
  for (const { tool: { path: only }, result } of calls) {
    for (const { path, added, removed } of result?.diff?.files ?? (only && result?.diff ? [{ path: only, ...result.diff }] : [])) {
      const known = files.get(path) ?? { added: 0, removed: 0 }
      files.set(path, { added: known.added + added, removed: known.removed + removed })
    }
  }
  if (files.size === 0) {
    const last = calls.at(-1)
    if (!last) return null
    return last.tool.path ? <FileFacts call={last} path={last.tool.path} place={place} /> : <CallSummary {...last.tool} />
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

function StepLabel({ step, running, place }: { step: ToolStep; running: boolean; place?: ChatPlace }) {
  if ('thought' in step) {
    return <><span className="shrink-0">Thought</span><Summary text={step.thought.text.split('\n')[0]!.replaceAll('**', '')} /></>
  }
  const { tool, result } = step
  return (
    <>
      <span className="shrink-0">{tool.name}</span>
      {tool.path
        ? <FileFacts call={step} path={tool.path} place={place} />
        : <><CallSummary {...tool} />{result?.diff && <DiffCounts diff={result.diff} />}</>}
      {result?.isError && FAILED}
      {running && RUNNING}
    </>
  )
}

/** The name first: on a phone the end of the path is cut off. */
function FileFacts({ call: { result }, path, place }: { call: ToolCall; path: string; place?: ChatPlace }) {
  const shown = shownPath(place, path)
  const cut = shown.lastIndexOf('/') + 1
  return (
    <>
      <span className="min-w-0 truncate text-ui-sm" style={{ fontFamily: 'var(--font-mono)' }}>
        <span style={{ color: 'var(--sol-text)' }}>{shown.slice(cut)}</span> <span className="chat-closed-only">{shown.slice(0, cut)}</span>
      </span>
      {result?.diff && <DiffCounts diff={result.diff} />}
    </>
  )
}

function CallSummary({ summary, isDescribed }: ToolCall['tool']) {
  return isDescribed
    ? <span className="min-w-0 truncate" style={{ color: 'var(--sol-text)' }}>{summary}</span>
    : <Summary text={summary} />
}

function Summary({ text }: { text: string }) {
  return <span className="chat-closed-only min-w-0 truncate text-ui-sm" style={{ color: 'var(--sol-text-faint)', fontFamily: 'var(--font-mono)' }}>{text}</span>
}

export function Disclosure({ ids, disclosures, label, testId, children }: {
  ids: string[]; disclosures: Disclosures; label: ReactNode; testId: string; children?: ReactNode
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
      {open && children && <div className="pl-[18px]">{children}</div>}
    </div>
  )
}

function StepDetail({ step, pendingFrom, log, place, renderIn }: { step: ToolStep } & DetailProps) {
  return (
    <div className="flex flex-col gap-1.5 pt-1 pb-2">
      {'thought' in step
        ? <MarkdownText text={step.thought.text} render={renderIn(step.thought.folder)} />
        : <CallDetail call={step} pending={offsetOf(step.tool) >= pendingFrom} log={log} place={place} />}
    </div>
  )
}

function CallDetail({ call, pending, log, place }: { call: ToolCall; pending: boolean } & Pick<DetailProps, 'log' | 'place'>) {
  const { tool, result } = call
  const exitCode = exitCodeOf(call)
  const { diff, images = 0 } = result ?? {}
  const facts = [
    exitCode !== undefined && `exit ${exitCode}`,
    result?.durationMs !== undefined && formatDuration(result.durationMs),
  ].filter(Boolean).join(' · ')
  return (
    <>
      {tool.path && <FilePath path={tool.path} folder={tool.folder} place={place} />}
      {diff && <ToolDiff diff={diff} path={tool.path} log={log} itemKey={result!.key} />}
      {!diff && tool.input && tool.input !== tool.path && <ToolText label="Input" text={tool.input} isCut={tool.isCut} log={log} itemKey={tool.key} />}
      {facts && <span className="text-ui-sm" style={{ color: 'var(--sol-text-faint)' }}>{facts}</span>}
      {!result && <span className="text-ui-sm" style={{ color: 'var(--sol-text-faint)' }}>{pending ? 'No result yet' : 'No result'}</span>}
      {result && (!diff || result.isError) && (result.text || (images === 0 && tool.name !== 'View image')) && (
        <ToolText label="Result" text={result.text} isCut={result.isCut} isError={result.isError} log={log} itemKey={result.key} />
      )}
      {result && <Pictures log={log} itemKey={result.key} images={images} />}
    </>
  )
}

function Pictures({ log, itemKey, images }: { log: DetailProps['log']; itemKey: string; images: number }) {
  return log && images > 0 ? <ImageStrip urls={Array.from({ length: images }, (_, i) => chatImageUrl(log, itemKey, i))} /> : null
}

function SeenPictures({ call: { pictures }, log }: { call: ToolCall; log: DetailProps['log'] }) {
  return pictures?.map(({ key, images }) => <div key={key} className="pt-1 pb-2"><Pictures log={log} itemKey={key} images={images} /></div>)
}

function FilePath({ path, folder, place }: { path: string; folder?: string | null; place?: ChatPlace }) {
  const text = <code className="chat-file-path text-ui-sm">{shownPath(place, path)}</code>
  const file = place && { name: path, folder: folderIn(place, folder) }
  return <div>{file && candidates(place, file).length > 0 ? <a href="#" role="button" className="chat-path" data-path={path} data-folder={file.folder}>{text}</a> : text}</div>
}
