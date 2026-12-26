// @vitest-environment jsdom
//
// EditorPanel isolation test (design: VSCode Tab Groups / vt-bodies).
//
// Under the flat tab-group model an editor instance IS a single tab: the panel
// reads its `instanceId` from `usePanelInstance()` and resolves its ONE file/diff
// from the group tree via `editorTabByInstance` — never from a tab bar, never from
// another instance. The GROUP owns the tab strip, so the body renders no `tab`
// elements. These describes assert the single-tab body + per-instance gating + the
// shared per-path buffer.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { EditorPanel, editorPanelDef } from '../EditorPanel'
import { partsAhead } from '../../partsAhead'
import { getChatSession } from '../../../chat/sessionStore'
import { setCompare } from '../../compareState'
import type { AgentSession, GitChange } from '../../../types'
import { PanelInstanceProvider } from '../../panelInstance'
import {
  DEFAULT_LAYOUT, type FileState, type WorkspaceLayout,
  type TabsNode, type WorkspacePanelLayout, type PreviewMode,
} from '../../../hooks/workspaceTypes'
import { fetchGitBaseline, fetchGitCompare, fetchGitDiff } from '../../../hooks/useApi'
import {
  WorkspaceEnvContext, WorkspaceDataContext, WorkspaceSelectionContext,
  WorkspaceEditorBuffersContext, WorkspaceEditorTabsContext,
  WorkspaceLayoutContext, WorkspaceCommandsContext, WorkspaceVoiceContext,
  DEFAULT_WORKSPACE_VOICE,
  type WorkspaceEnv, type WorkspaceData, type WorkspaceSelection,
  type WorkspaceEditorBuffers, type WorkspaceEditorTabs,
  type WorkspaceLayoutContextValue, type WorkspaceCommands, type WorkspaceRawActions,
  type WorkspaceVoiceSurface, type VoiceControlState,
} from '../../context'

// Replace the CodeMirror editor leaf with a stub that echoes its content/filePath/
// insertText props, so the single-file body + the per-instance/per-file insert gate
// + the shared per-path buffer are observable without mounting CM. Only a
// content-bearing file tab renders <Editor>; the diff/loading/empty tests use other
// branches, so this mock leaves them untouched.
type EditorStubProps = {
  insertText?: string | null; content?: string; filePath?: string; jumpToLine?: number | null
  onChange: (content: string) => void; onSave: (content: string) => Promise<void>; onViewportLine: (line: number) => void
}
const editor = vi.hoisted(() => ({ props: null as unknown }))
const editorProps = () => editor.props as EditorStubProps
const drawBreadcrumbs = vi.hoisted(() => vi.fn())
vi.mock('../../WorkspaceBreadcrumbs', async (importOriginal) => {
  const { WorkspaceBreadcrumbs } = await importOriginal<typeof import('../../WorkspaceBreadcrumbs')>()
  return { WorkspaceBreadcrumbs: (props: Parameters<typeof WorkspaceBreadcrumbs>[0]) => { drawBreadcrumbs(); return <WorkspaceBreadcrumbs {...props} /> } }
})
vi.mock('../../../components/Editor', () => ({
  Editor: ({ insertText, content, filePath, jumpToLine, ...rest }: EditorStubProps) => {
    editor.props = rest
    return <div data-testid="cm-editor" data-insert-text={insertText ?? ''} data-content={content ?? ''} data-file-path={filePath ?? ''} data-jump-line={jumpToLine ?? ''} />
  },
}))

// Stub the network reads the panel drives: editor baseline, diff content, and the
// on-demand compare file list. Everything else (API base for useVoice) is kept real
// so the voice machine initializes exactly as in the app.
vi.mock('../../../hooks/useApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../hooks/useApi')>()
  return {
    ...actual,
    fetchGitBaseline: vi.fn().mockResolvedValue({ content: '', exists: false }),
    fetchGitDiff: vi.fn().mockResolvedValue(''),
    fetchGitCompare: vi.fn().mockResolvedValue({ base: 'main', files: [], stats: { added: 0, deleted: 0 }, commits: [] }),
  }
})

const mockFetchGitBaseline = vi.mocked(fetchGitBaseline)
const mockFetchGitDiff = vi.mocked(fetchGitDiff)
const mockFetchGitCompare = vi.mocked(fetchGitCompare)

// The diff/preview surfaces observe their scroll container; jsdom has no ResizeObserver.
vi.stubGlobal('ResizeObserver', class {
  observe() { /* no-op */ }
  unobserve() { /* no-op */ }
  disconnect() { /* no-op */ }
})

// The markdown/html preview surface pointer-detects via matchMedia; jsdom lacks it.
vi.stubGlobal('matchMedia', (query: string) => ({
  matches: false, media: query,
  addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  onchange: null, dispatchEvent() { return false },
}))

afterEach(cleanup)
beforeEach(() => {
  mockFetchGitBaseline.mockReset().mockResolvedValue({ content: '', exists: false })
  mockFetchGitDiff.mockReset().mockResolvedValue('')
  mockFetchGitCompare.mockReset().mockResolvedValue({ base: 'main', files: [], stats: { added: 0, deleted: 0 }, commits: [] })
})

// A minimal unified diff so the diff view renders its toolbar (and the compare ref
// bar) instead of the empty "No changes detected" state.
const FOO_DIFF = [
  'diff --git a/src/foo.ts b/src/foo.ts',
  'index 1111111..2222222 100644',
  '--- a/src/foo.ts',
  '+++ b/src/foo.ts',
  '@@ -1,2 +1,2 @@',
  ' context',
  '-old line',
  '+new line',
  '',
].join('\n')

type TabSpec = { instanceId: string; tabId: string; preview?: boolean; previewMode?: PreviewMode }

type EditorPanelHarnessInput = {
  // When set, the panel is wrapped in a PanelInstanceProvider for this instance;
  // omitted → rendered bare, exercising the active-editor ('editor') fallback.
  instanceId?: string
  // The single file/diff this instance's tab shows (its tabId). null/omitted → this
  // instance has no tab in the group → the "No file open" empty body.
  tabId?: string | null
  // Marks this instance's single tab as the group's preview tab.
  preview?: boolean
  // Extra tabs for OTHER instances in the same group (instance-routing / shared
  // buffer). Defaults to just this instance's tab.
  tabs?: TabSpec[]
  // The group's active tab instanceId (defaults to the rendered instance). Set it to
  // a sibling to prove the body reads ITS OWN tab, not the group's active one.
  activeInstance?: string
  conflictTabs?: string[]
  // Shared per-path buffers (content) so a file tab mounts the (stubbed) editor.
  files?: Record<string, Partial<FileState>>
  // A queued voice insert ({ text, key, instanceId, filePath }) on the voice surface.
  editorInsert?: { text: string; key: number; instanceId?: string; filePath?: string }
  // A go-to-line request on the selection ({ key, path, line, instanceId? }).
  changes?: GitChange[]
  sessions?: Partial<AgentSession>[]
  jumpRequest?: { key: number; path: string; line: number; instanceId?: string }
  // When true, the screen voice surface marks the editor mic eligible.
  voiceEditorEligible?: boolean
  layout?: Partial<WorkspaceLayout>
  isMobile?: boolean
}

// Records every command/action the panel can invoke so behavioral wiring (the
// Suggestions toggle → updateLayout, compare-nav → openPreviewDiffTabByIdIn(id,
// tabId), focus → focusPane(id)) is observable.
function makeEditorPanelCommands() {
  const actions = {
    setActiveTab: vi.fn(), setMobilePane: vi.fn(),
    updateLayout: vi.fn(),
    openPreviewTab: vi.fn(), openPreviewDiffTabByIdIn: vi.fn(),
    setJumpRequest: vi.fn(), setShowSearch: vi.fn(),
  } as unknown as WorkspaceRawActions

  const commands = {
    openFile: vi.fn(), previewFile: vi.fn(), openFileAtLine: vi.fn(),
    openDiff: vi.fn(), openDiffTabId: vi.fn(), selectTab: vi.fn(),
    saveFile: vi.fn().mockResolvedValue({ conflict: false }),
    forceSave: vi.fn().mockResolvedValue(undefined),
    acceptDisk: vi.fn(), updateDraft: vi.fn(), updateViewport: vi.fn(),
    retargetPaths: vi.fn(), deletePath: vi.fn(),
    openToSide: vi.fn(),
    closePane: vi.fn(), focusPane: vi.fn(), movePane: vi.fn(),
    clickSession: vi.fn(), openRow: vi.fn(),
    setSelectedFilePath: vi.fn(), setExplorerFocusedPath: vi.fn(), setFocusTarget: vi.fn(),
    expandFolderInFiles: vi.fn(), setFilesMode: vi.fn(),
    showQuickOpen: vi.fn(), closeFocusedSurface: vi.fn(), toggleTasks: vi.fn(), showTasks: vi.fn(),
    collapsePanel: vi.fn(), resizeSplitChild: vi.fn(), toggleDock: vi.fn(), toggleActivity: vi.fn(),
    resetLayout: vi.fn(),
    setTabView: vi.fn(), setAutocomplete: vi.fn(),
    actions,
  } as unknown as WorkspaceCommands

  return { commands, actions }
}

// One group holding the spec's editor tabs (the working area for the test).
function buildPanelLayout(tabs: TabSpec[], activeInstance: string): WorkspacePanelLayout {
  const group: TabsNode = {
    kind: 'tabs',
    id: 'group:1',
    tabs: tabs.map(t => ({ instanceId: t.instanceId, kind: 'editor', tabId: t.tabId, ...(t.preview ? { preview: true } : {}), ...(t.previewMode && t.previewMode !== 'edit' ? { previewMode: t.previewMode } : {}) })),
    activeTab: activeInstance,
  }
  return {
    version: 1,
    desktop: group,
    mobile: { activeDock: 'editor' },
    panelState: { files: { mode: 'tree' } },
  } as unknown as WorkspacePanelLayout
}

function buildContexts(input: EditorPanelHarnessInput) {
  const { commands, actions } = makeEditorPanelCommands()
  const id = input.instanceId ?? 'editor'
  const tabs = input.tabs
    ?? (input.tabId ? [{ instanceId: id, tabId: input.tabId, preview: input.preview } as TabSpec] : [])
  const activeInstance = input.activeInstance ?? tabs[0]?.instanceId ?? ''

  const env = {
    project: { name: 'demo', path: '/demo', worktree: undefined, effectivePath: '/demo' },
    worktrees: [],
    viewport: { isMobile: input.isMobile ?? false, isLandscape: true, isTouch: false },
  } as unknown as WorkspaceEnv

  const data = {
    git: { changes: input.changes ?? [] },
    sessions: { liveSessionHandles: new Set<string>(), projectSessions: input.sessions ?? [] },
  } as unknown as WorkspaceData

  const files: Record<string, FileState> = {}
  for (const [path, fs] of Object.entries(input.files ?? {})) {
    files[path] = { serverContent: '', draft: null, baseRevision: 1, viewportLine: 1, status: 'clean', editedAt: 0, ...fs } as FileState
  }

  const selection = {
    activeSession: '',
    activeGroupId: 'group:1',
    activeEditorTab: null,
    activeEditorTabId: null,
    terminalBindings: {},
    editorMru: [id],
    terminalMru: [],
    focusedPane: { kind: 'editor', instanceId: id },
    activeEditorId: id,
    activeTerminalId: null,
    selectedFilePath: null,
    explorerFocusedPath: null,
    focusTarget: 'editor',
    recentFiles: [],
    showSearch: false,
  } as unknown as WorkspaceSelection

  // Editor hot state, split out of `selection` (per the render-isolation refactor):
  // the body reads files/jumpRequest from buffers, conflictTabs from tabs.
  const editorBuffers: WorkspaceEditorBuffers = { files, jumpRequest: input.jumpRequest ?? null }
  const editorTabs: WorkspaceEditorTabs = {
    dirtyTabs: new Set<string>(),
    conflictTabs: new Set<string>(input.conflictTabs ?? []),
  }

  const layoutValue = {
    layout: { ...DEFAULT_LAYOUT, ...input.layout },
    mobilePane: 'editor',
    panelLayout: buildPanelLayout(tabs, activeInstance),
  } as WorkspaceLayoutContextValue

  // Screen voice surface: inert by default; opt-in an eligible editor mic and/or a
  // queued editorInsert for the mobile-mic + insert-gate tests.
  const editorVoice: VoiceControlState = input.voiceEditorEligible
    ? { eligible: true, capability: { status: 'ready', maxUploadBytes: 1 }, state: 'idle', onRecord: vi.fn(), onStop: vi.fn(), onOpen: vi.fn() }
    : DEFAULT_WORKSPACE_VOICE.editor
  const voiceSurface: WorkspaceVoiceSurface = {
    ...DEFAULT_WORKSPACE_VOICE,
    editor: editorVoice,
    editorInsert: input.editorInsert ?? null,
  }

  return { commands, actions, env, data, selection, editorBuffers, editorTabs, layoutValue, voiceSurface, id }
}

function wrapProviders(
  ctx: ReturnType<typeof buildContexts>, body: ReactNode,
): ReactNode {
  return (
    <WorkspaceEnvContext.Provider value={ctx.env}>
      <WorkspaceDataContext.Provider value={ctx.data}>
        <WorkspaceCommandsContext.Provider value={ctx.commands}>
          <WorkspaceLayoutContext.Provider value={ctx.layoutValue}>
            <WorkspaceVoiceContext.Provider value={ctx.voiceSurface}>
              <WorkspaceSelectionContext.Provider value={ctx.selection}>
                <WorkspaceEditorTabsContext.Provider value={ctx.editorTabs}>
                  <WorkspaceEditorBuffersContext.Provider value={ctx.editorBuffers}>
                    {body}
                  </WorkspaceEditorBuffersContext.Provider>
                </WorkspaceEditorTabsContext.Provider>
              </WorkspaceSelectionContext.Provider>
            </WorkspaceVoiceContext.Provider>
          </WorkspaceLayoutContext.Provider>
        </WorkspaceCommandsContext.Provider>
      </WorkspaceDataContext.Provider>
    </WorkspaceEnvContext.Provider>
  )
}

function renderEditorPanel(input: EditorPanelHarnessInput = {}) {
  const ctx = buildContexts(input)
  const panel = input.instanceId
    ? <PanelInstanceProvider value={{ type: 'editor', instanceId: input.instanceId, visible: true }}><EditorPanel /></PanelInstanceProvider>
    : <EditorPanel />
  return { commands: ctx.commands, actions: ctx.actions, id: ctx.id, ...render(wrapProviders(ctx, panel)) }
}

describe('editorPanelDef', () => {
  it('is an unframed editor panel with no shared header hook', () => {
    expect(editorPanelDef.id).toBe('editor')
    expect(editorPanelDef.chrome).toBe('unframed')
    expect(editorPanelDef.mobileDock).toBe('editor')
    expect(editorPanelDef.useHeader).toBeUndefined()
    expect(editorPanelDef.Component).toBe(EditorPanel)
    expect(editorPanelDef.minSize.width).toBeGreaterThan(0)
    expect(editorPanelDef.minSize.height).toBeGreaterThan(0)
  })
})

describe('EditorPanel — single-tab body (no own tab bar)', () => {
  it('renders the single file of its tab — the editor body, no tab strip', () => {
    renderEditorPanel({ instanceId: 'editor:2', tabId: 'notes.md', files: { 'notes.md': { serverContent: 'hi' } } })
    const cm = screen.getByTestId('cm-editor')
    expect(cm.getAttribute('data-file-path')).toBe('notes.md')
    expect(cm.getAttribute('data-content')).toBe('hi')
    // The group owns the tab strip — the body renders no tabs.
    expect(screen.queryByTestId('tab')).toBeNull()
  })

  it('says why a file that is not UTF-8 is read-only', () => {
    renderEditorPanel({ instanceId: 'editor:2', tabId: 'latin1.txt', files: { 'latin1.txt': { serverContent: 'caf\ufffd', readOnly: true } } })
    expect(screen.getByRole('status').textContent).toContain('not UTF-8')
  })

  it('reads the md/html view from its OWN tab: a previewMode=preview markdown tab renders no editor (preview only)', () => {
    // Default (edit) → the CodeMirror editor mounts.
    const edit = renderEditorPanel({ instanceId: 'editor:2', tabId: 'notes.md', files: { 'notes.md': { serverContent: '# hi' } } })
    expect(screen.getByTestId('cm-editor').getAttribute('data-file-path')).toBe('notes.md')
    edit.unmount()

    // Same file, but the tab's own previewMode is 'preview' → editor is replaced by
    // the markdown preview (no cm-editor body). Proves the body reads the PER-TAB view.
    renderEditorPanel({
      instanceId: 'editor:2',
      tabs: [{ instanceId: 'editor:2', tabId: 'notes.md', previewMode: 'preview' }],
      files: { 'notes.md': { serverContent: '# hi' } },
    })
    expect(screen.queryByTestId('cm-editor')).toBeNull()
  })

  it('with no tab open, renders the No-file-open prompt; the body owns no action toggles (desktop)', () => {
    renderEditorPanel({ instanceId: 'editor:2', tabId: null })
    expect(screen.getByText('No file open')).toBeTruthy()
    // The editor view controls live in the GROUP TAB BAR now (FIX 4); the desktop
    // body owns no action row, so no Suggestions toggle here.
    expect(screen.queryByRole('button', { name: /Suggestions/ })).toBeNull()
    expect(screen.queryByTestId('tab')).toBeNull()
    expect(mockFetchGitCompare).not.toHaveBeenCalled()
  })

  it('on mobile leaves editor actions to the projection tab row, not the body', () => {
    renderEditorPanel({ instanceId: 'editor:2', tabId: 'notes.md', files: { 'notes.md': { serverContent: '' } }, layout: { autocompleteEnabled: false }, isMobile: true })
    expect(screen.queryByRole('button', { name: /Suggestions/ })).toBeNull()
  })
})

describe('EditorPanel — instance routing', () => {
  it('renders ITS instance tab — not the group active tab, not a sibling', () => {
    // group active is 'editor' (a.ts); we render editor:2 (only.ts) → it shows only.ts.
    renderEditorPanel({
      instanceId: 'editor:2',
      tabs: [
        { instanceId: 'editor', tabId: 'src/a.ts' },
        { instanceId: 'editor:2', tabId: 'src/only.ts' },
      ],
      activeInstance: 'editor',
      files: { 'src/a.ts': { serverContent: 'A' }, 'src/only.ts': { serverContent: 'ONLY' } },
    })
    const cm = screen.getByTestId('cm-editor')
    expect(cm.getAttribute('data-file-path')).toBe('src/only.ts')
    expect(cm.getAttribute('data-content')).toBe('ONLY')
  })

  it('falls back to the active editor instance ("editor") outside a PanelHost', () => {
    renderEditorPanel({ tabId: 'src/a.ts', files: { 'src/a.ts': { serverContent: 'A' } } })
    expect(screen.getByTestId('cm-editor').getAttribute('data-file-path')).toBe('src/a.ts')
  })

  it('mousedown on the editor body focuses THIS instance', () => {
    const { commands } = renderEditorPanel({ instanceId: 'editor:2', tabId: null })
    fireEvent.mouseDown(screen.getByText('No file open'))
    expect(commands.focusPane).toHaveBeenCalledWith('editor', 'editor:2')
  })
})

describe('EditorPanel — voice insert gating (instanceId + filePath)', () => {
  const insertTextOf = () => screen.getByTestId('cm-editor').getAttribute('data-insert-text')

  it('applies an insert aimed at this instance AND its active file', () => {
    renderEditorPanel({
      instanceId: 'editor:2', tabId: 'src/a.ts',
      files: { 'src/a.ts': { serverContent: 'x' } },
      editorInsert: { text: 'TYPED', key: 1, instanceId: 'editor:2', filePath: 'src/a.ts' },
    })
    expect(insertTextOf()).toBe('TYPED')
  })

  it('does NOT apply an insert aimed at a different instance', () => {
    renderEditorPanel({
      instanceId: 'editor:2', tabId: 'src/a.ts',
      files: { 'src/a.ts': { serverContent: 'x' } },
      editorInsert: { text: 'TYPED', key: 1, instanceId: 'editor', filePath: 'src/a.ts' },
    })
    expect(insertTextOf()).toBe('')
  })

  it('does NOT apply an insert whose filePath !== the current active tab (stale after switch)', () => {
    renderEditorPanel({
      instanceId: 'editor:2', tabId: 'src/a.ts',
      files: { 'src/a.ts': { serverContent: 'x' } },
      editorInsert: { text: 'TYPED', key: 1, instanceId: 'editor:2', filePath: 'src/other.ts' },
    })
    expect(insertTextOf()).toBe('')
  })
})

describe('EditorPanel — go-to-line gating (stamped instanceId)', () => {
  // Two editor tabs on ONE path (two instanceIds, sharing one buffer). The jump is
  // stamped with one instanceId, so ONLY that pane jumps — the same-path sibling
  // must NOT consume it (the FLAT double-consume bug).
  const twoPanesOnePath = (jumpRequest: EditorPanelHarnessInput['jumpRequest']) => {
    const ctx = buildContexts({
      instanceId: 'editor',
      tabs: [
        { instanceId: 'editor', tabId: 'src/shared.ts' },
        { instanceId: 'editor:2', tabId: 'src/shared.ts' },
      ],
      activeInstance: 'editor',
      files: { 'src/shared.ts': { serverContent: 'X' } },
      jumpRequest,
    })
    const node = (
      <>
        <PanelInstanceProvider value={{ type: 'editor', instanceId: 'editor', visible: true }}><EditorPanel /></PanelInstanceProvider>
        <PanelInstanceProvider value={{ type: 'editor', instanceId: 'editor:2', visible: true }}><EditorPanel /></PanelInstanceProvider>
      </>
    )
    return wrapProviders(ctx, node)
  }
  // bodies render in DOM order: [editor, editor:2].
  const jumpLines = () => screen.getAllByTestId('cm-editor').map((e) => e.getAttribute('data-jump-line'))

  it('delivers the jump only to the stamped pane; the same-path sibling does not jump', () => {
    render(twoPanesOnePath({ key: 1, path: 'src/shared.ts', line: 42, instanceId: 'editor:2' }))
    expect(jumpLines()).toEqual(['', '42'])
  })

  it('an unstamped (instanceId-less) jump reaches NO pane — every producer must stamp', () => {
    render(twoPanesOnePath({ key: 1, path: 'src/shared.ts', line: 42 }))
    expect(jumpLines()).toEqual(['', ''])
  })
})

describe('EditorPanel — per-pane mic is mobile-only', () => {
  it('renders no per-pane mic on desktop even when the voice surface is eligible', () => {
    renderEditorPanel({ instanceId: 'editor:2', tabId: 'notes.md', files: { 'notes.md': { serverContent: '' } }, voiceEditorEligible: true })
    expect(screen.queryByRole('button', { name: /recording/i })).toBeNull()
  })

  it('leaves the mobile per-pane mic to the projection tab row', () => {
    renderEditorPanel({ instanceId: 'editor:2', tabId: 'notes.md', files: { 'notes.md': { serverContent: '' } }, voiceEditorEligible: true, isMobile: true })
    expect(screen.queryByRole('button', { name: /recording/i })).toBeNull()
  })
})

describe('EditorPanel — compare diff tabs', () => {
  // As the page does. On a busy machine the first load takes longer than a test waits for a text.
  beforeAll(() => Promise.all(partsAhead.map(load => load())))

  it('derives compare context from a self-describing diff tab id', async () => {
    mockFetchGitDiff.mockResolvedValue(FOO_DIFF)
    mockFetchGitCompare.mockResolvedValue({
      base: 'main', files: [{ path: 'src/foo.ts', status: 'M' }, { path: 'src/bar.ts', status: 'M' }],
      stats: { added: 1, deleted: 1 }, commits: [],
    })
    renderEditorPanel({ instanceId: 'editor:2', tabId: 'diff:src/foo.ts?base=main&compare=HEAD' })
    await waitFor(() =>
      expect(mockFetchGitCompare).toHaveBeenCalledWith('demo', 'main', 'HEAD', undefined),
    )
    expect(await screen.findByText('main')).toBeTruthy()
    expect(await screen.findByText('HEAD')).toBeTruthy()
    expect(await screen.findByRole('button', { name: 'Previous file' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Next file' })).toBeTruthy()
  })

  it('navigating compare files opens the sibling diff IN THIS instance and focuses it', async () => {
    mockFetchGitDiff.mockResolvedValue(FOO_DIFF)
    mockFetchGitCompare.mockResolvedValue({
      base: 'main', files: [{ path: 'src/foo.ts', status: 'M' }, { path: 'src/bar.ts', status: 'M' }],
      stats: { added: 1, deleted: 1 }, commits: [],
    })
    const { actions, commands } = renderEditorPanel({
      instanceId: 'editor:2', tabId: 'diff:src/foo.ts?base=main&compare=HEAD',
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Next file' }))
    // Instance-scoped open: lands in THIS editor's group (editor:2), not the active one.
    expect(actions.openPreviewDiffTabByIdIn).toHaveBeenCalledWith('editor:2', 'diff:src/bar.ts?base=main&compare=HEAD')
    expect(commands.openDiffTabId).not.toHaveBeenCalled()
    expect(commands.focusPane).toHaveBeenCalledWith('editor', 'editor:2')
  })

  it('steps through the changes of the working tree, also over a binary file', async () => {
    mockFetchGitDiff.mockResolvedValue('diff --git a/b.bin b/b.bin\nBinary files a/b.bin and b/b.bin differ\n')
    const changes = [{ path: 'a.ts', status: 'M' }, { path: 'b.bin', status: 'M' }, { path: 'dir/', status: 'U' }, { path: 'c.ts', status: 'M' }]
    const { actions } = renderEditorPanel({ instanceId: 'editor:2', tabId: 'diff:b.bin', changes: changes as GitChange[] })
    expect(await screen.findByText('Binary file changed')).toBeTruthy()
    expect(screen.getByRole('button', { name: /^2\s*\/\s*3$/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Next file' }))
    expect(actions.openPreviewDiffTabByIdIn).toHaveBeenCalledWith('editor:2', 'diff:c.ts')
  })

  it('without an agent copies the reference of a line, and of a range with Shift, and opens the file', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    mockFetchGitDiff.mockResolvedValue(FOO_DIFF)
    const { commands, container } = renderEditorPanel({ instanceId: 'editor:2', tabId: 'diff:src/foo.ts' })
    await screen.findByTestId('diff-scroller')
    const line = (n: number) => container.querySelector(`[data-pick-line="${n}"]`)!
    fireEvent.click(line(2))
    fireEvent.click(line(1), { shiftKey: true })
    expect(writeText.mock.calls).toEqual([['src/foo.ts:2'], ['src/foo.ts:1-2']])
    fireEvent.click(screen.getByRole('button', { name: 'Open file' }))
    expect(commands.openFileAtLine).toHaveBeenCalledWith('src/foo.ts', 2)
  })

  it('gives a comment only to an agent that the user chose, when there are more', async () => {
    Element.prototype.scrollIntoView = () => {} // jsdom has none.
    mockFetchGitDiff.mockResolvedValue(FOO_DIFF)
    const agent = (name: string, sessionPath: string) => ({ name, provider: 'claude', status: 'idle' as const, sessionPath })
    const { container } = renderEditorPanel({
      instanceId: 'editor:2', tabId: 'diff:src/foo.ts',
      sessions: [agent('one', '/demo'), agent('two', '/demo/src'), agent('far', '/other'), { ...agent('sh', '/demo'), provider: 'shell' }],
    })
    await screen.findByTestId('diff-scroller')
    fireEvent.click(container.querySelector('[data-pick-line="2"]')!)
    const input = screen.getByRole('textbox', { name: 'Comment' })
    fireEvent.change(input, { target: { value: 'Why?' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByRole('button', { name: 'Add' })).toHaveProperty('disabled', true)
    const choice = screen.getByRole('combobox')
    expect([...choice.querySelectorAll('option')].map(o => o.textContent)).toEqual(['Choose an agent', 'one', 'two'])
    fireEvent.change(choice, { target: { value: 'two' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(getChatSession('two').draft).toBe('/demo/src/foo.ts:2\n> new line\nWhy?')
    expect(getChatSession('one').draft).toBe('')
    expect(screen.queryByRole('textbox', { name: 'Comment' })).toBeNull()
    expect(screen.getByText('1 in the draft')).toBeTruthy()
  })

  it('goes to no other agent when the chosen one ends, and says when the lines are not those of the comment', async () => {
    Element.prototype.scrollIntoView = () => {} // jsdom has none.
    mockFetchGitDiff.mockResolvedValue(FOO_DIFF)
    setCompare('demo:', { agent: 'gone' })
    const input = {
      instanceId: 'editor:2', tabId: 'diff:src/foo.ts',
      sessions: [
        { name: 'other', provider: 'claude', status: 'idle' as const, sessionPath: '/demo' },
        { name: 'unlisted', provider: 'claude', status: 'idle' as const, sessionPath: '/demo/.yaco/worktrees/new' },
      ],
    }
    const first = renderEditorPanel(input)
    await screen.findByTestId('diff-scroller')
    fireEvent.click(first.container.querySelector('[data-pick-line="2"]')!)
    fireEvent.change(screen.getByRole('textbox', { name: 'Comment' }), { target: { value: 'Why?' } })
    expect([...screen.getByRole('combobox').querySelectorAll('option')].map(o => o.textContent)).toEqual(['Choose an agent', 'other'])
    expect(screen.getByRole('button', { name: 'Add' })).toHaveProperty('disabled', true)
    cleanup()

    mockFetchGitDiff.mockResolvedValue(FOO_DIFF.replace('+new line', '+newer line'))
    const second = renderEditorPanel(input)
    expect(await screen.findByText(/before the last change/)).toBeTruthy()
    expect(second.container.querySelector('[data-picked]')).toBeNull()
    fireEvent.click(second.container.querySelector('[data-pick-line="2"]')!)
    expect(screen.queryByText(/before the last change/)).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Comment' })).toHaveProperty('value', 'Why?')
    fireEvent.click(screen.getByRole('button', { name: 'Close the comment' }))
    setCompare('demo:', { agent: null })
  })

  it('does not fetch a compare list for a plain (non-compare) diff tab', async () => {
    renderEditorPanel({ instanceId: 'editor:2', tabId: 'diff:src/foo.ts' })
    await waitFor(() => expect(mockFetchGitDiff).toHaveBeenCalled())
    expect(mockFetchGitCompare).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: /Suggestions/ })).toBeNull()
  })
})

describe('EditorPanel — shared per-path buffer', () => {
  // Two editor tabs on one path (two instanceIds, two groups in real use) read the
  // SAME per-path buffer, so both render the same content and a buffer edit mirrors
  // to both — the FLAT linchpin.
  const twoPanels = (files: Record<string, Partial<FileState>>) => {
    const ctx = buildContexts({
      instanceId: 'editor',
      tabs: [
        { instanceId: 'editor', tabId: 'src/shared.ts' },
        { instanceId: 'editor:2', tabId: 'src/shared.ts' },
      ],
      activeInstance: 'editor',
      files,
    })
    const node = (
      <>
        <PanelInstanceProvider value={{ type: 'editor', instanceId: 'editor', visible: true }}><EditorPanel /></PanelInstanceProvider>
        <PanelInstanceProvider value={{ type: 'editor', instanceId: 'editor:2', visible: true }}><EditorPanel /></PanelInstanceProvider>
      </>
    )
    return wrapProviders(ctx, node)
  }

  it('both panes render the same file, and an edit to the shared buffer mirrors to both', () => {
    const { rerender } = render(twoPanels({ 'src/shared.ts': { serverContent: 'ORIGINAL' } }))
    const bodies = () => screen.getAllByTestId('cm-editor')
    expect(bodies()).toHaveLength(2)
    expect(bodies().every(e => e.getAttribute('data-file-path') === 'src/shared.ts')).toBe(true)
    expect(bodies().every(e => e.getAttribute('data-content') === 'ORIGINAL')).toBe(true)

    // Editing the per-path buffer (a draft) updates BOTH bodies — they key on path,
    // not on instance.
    rerender(twoPanels({ 'src/shared.ts': { serverContent: 'ORIGINAL', draft: 'EDITED' } }))
    expect(bodies().every(e => e.getAttribute('data-content') === 'EDITED')).toBe(true)
  })
})

describe('EditorPanel — what the editor reports goes to the file of the tab', () => {
  const open = (state: Partial<FileState>, input: EditorPanelHarnessInput = {}) =>
    renderEditorPanel({ instanceId: 'editor:2', tabId: 'src/foo.ts', files: { 'src/foo.ts': state }, ...input })

  it('an edit and a save', async () => {
    const { commands } = open({ serverContent: 'old' })
    editorProps().onChange('new')
    expect(commands.updateDraft).toHaveBeenCalledWith('src/foo.ts', 'new')
    await editorProps().onSave('new')
    expect(commands.saveFile).toHaveBeenCalledWith('src/foo.ts', 'new')
  })

  it('the line on the screen, after the scroll, and only the editor area draws again', () => {
    vi.useFakeTimers()
    try {
      const { commands } = open({ serverContent: 'old' })
      drawBreadcrumbs.mockClear()
      act(() => { editorProps().onViewportLine(7); vi.advanceTimersByTime(149) })
      expect(commands.updateViewport).not.toHaveBeenCalled()
      act(() => { vi.advanceTimersByTime(1) })
      expect(commands.updateViewport).toHaveBeenCalledWith('src/foo.ts', 7)
      expect(drawBreadcrumbs).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a click on a folder of its path', () => {
    const { commands } = open({ serverContent: '' })
    fireEvent.click(screen.getByText('src'))
    expect(commands.expandFolderInFiles).toHaveBeenCalledWith('src')
  })

  it('the answer to a conflict', () => {
    const { commands } = open({ serverContent: 'disk', draft: 'mine' }, { conflictTabs: ['src/foo.ts'] })
    fireEvent.click(screen.getByRole('button', { name: 'Accept Disk Version' }))
    expect(commands.acceptDisk).toHaveBeenCalledWith('src/foo.ts', true)
    fireEvent.click(screen.getByRole('button', { name: 'Keep Mine & Save' }))
    expect(commands.forceSave).toHaveBeenCalledWith('src/foo.ts', 'mine')
  })

  it('a file that is gone does not load forever', () => {
    const { container } = open({ serverContent: null, status: 'missing' })
    expect(screen.getByText(/does not exist/)).toBeTruthy()
    expect(container.querySelector('.loading-spinner')).toBeNull()
  })

  it('a drag of the split keeps 20 % for each side', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1000)
    const { commands, container } = renderEditorPanel({
      instanceId: 'editor:2', files: { 'notes.md': { serverContent: '# hi' } },
      tabs: [{ instanceId: 'editor:2', tabId: 'notes.md', previewMode: 'split' }],
    })
    fireEvent.mouseDown(container.querySelector('.resize-handle')!, { clientX: 500 })
    fireEvent.mouseMove(document, { clientX: 600 })
    expect(commands.setTabView).toHaveBeenLastCalledWith('editor:2', { splitSize: 60 })
    fireEvent.mouseMove(document, { clientX: 990 })
    expect(commands.setTabView).toHaveBeenLastCalledWith('editor:2', { splitSize: 80 })
    fireEvent.mouseUp(document)
    vi.restoreAllMocks()
  })
})

it.each([['a.png', 'img'], ['a.pdf', 'iframe'], ['a.mp4', 'video']])('shows %s from its raw URL in <%s>', (tabId, element) => {
  const { container } = renderEditorPanel({ instanceId: 'editor:2', tabId })
  expect(container.querySelector(element)!.getAttribute('src')).toContain(tabId)
  expect(screen.queryByTestId('cm-editor')).toBeNull()
})
