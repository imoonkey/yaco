// @vitest-environment jsdom
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'

const offerCopy = vi.hoisted(() => vi.fn())
vi.mock('../../lib/offerCopy', () => ({ offerCopy }))
const signals = new Set<() => void>()
vi.mock('../../hooks/useSSE', async () => {
  const { useEffect } = await import('react')
  return {
    readFailed: () => {},
    useSSERefresh: (_channel: string, callback: () => void) => {
      useEffect(() => { signals.add(callback); return () => { signals.delete(callback) } })
    },
  }
})
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false, useIsWideViewport: () => true }))
const { TaskScreen } = await import('../TaskScreen')
const { wantTask, wantedTask } = await import('../taskPlaces')

type Task = Record<string, unknown>
const task = (parent: string | null, title: string, extra: Task = {}): Task =>
  ({ parent, title, depends: [], state: 'ready', workset: 'active', ...extra })
const TASKS: Record<string, Task> = {
  a: task(null, 'Alpha'),
  'a-1': task('a', 'Alpha one', { depends: ['b-1', 'z-1'] }),
  'a-2': task('a', 'Alpha two', { note: 'first note' }),
  b: task(null, 'Beta'),
  'b-1': task('b', 'Beta one'),
  'b-g': task('b', 'Beta group'),
  'b-g-1': task('b-g', 'Needle'),
  s: task(null, 'Solo'),
  z: task(null, 'Old', { workset: 'archive', state: 'done' }),
  'z-1': task('z', 'Old one', { workset: 'archive', state: 'done' }),
}

let tasks: Record<string, Task>
let project = 0
let listError: string | null = null
let hint: string | undefined
const patches: { url: string; body: Task }[] = []
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(5) })

beforeEach(() => {
  vi.useFakeTimers()
  tasks = structuredClone(TASKS)
  patches.length = 0
  listError = null
  hint = undefined
  localStorage.clear()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  Element.prototype.scrollTo = vi.fn() as never
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (!init?.method && listError) return { ok: false, status: 500, json: async () => ({ error: listError }) }
    if (init?.method) patches.push({ url, body: JSON.parse(init.body as string) })
    return { ok: true, json: async () => (init?.method ? {} : { tasks: structuredClone(tasks), hint }) }
  }))
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); signals.clear() })

async function open(name = `p${++project}`, props: Partial<ComponentProps<typeof TaskScreen>> = {}) {
  const view = render(<><button>elsewhere</button><TaskScreen projectName={name} {...props} /></>)
  await settle()
  return { ...view, name }
}
async function change(next: Record<string, Task>) {
  tasks = next
  act(() => { for (const signal of [...signals]) signal() })
  await settle()
}
const row = (id: string) => document.querySelector(`[data-layer="nodes"] [data-task-id="${id}"]`)
const selected = () => document.querySelector('[data-selected="true"]')?.getAttribute('data-task-id') ?? null
const panel = () => screen.queryByRole('complementary', { name: 'Task details' })
const inPanel = () => within(panel()!)
const press = (key: string, extra: KeyboardEventInit = {}) =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key, ...extra })

describe('keys', () => {
  it('the keys of an open menu stay in the menu', async () => {
    await open()
    fireEvent.doubleClick(row('a-1')!)
    fireEvent.click(inPanel().getByText('Ready'))
    press('ArrowDown')
    expect(selected()).toBe('a-1')
    press('Enter')
    await settle()
    expect(patches.map(p => [p.url.split('/').at(-1), p.body])).toEqual([['a-1', { state: 'running' }]])

    fireEvent.click(inPanel().getByText('Normal'))
    press('Escape')
    expect(panel()).not.toBeNull()
    press('Escape')
    expect(panel()).toBeNull()
  })

  it.each(['Home', 'End', 'ArrowLeft', 'ArrowRight', ' ', 'E', '/'])('the key %j does nothing below an open menu', async (key) => {
    await open()
    fireEvent.doubleClick(row('a-1')!)
    fireEvent.click(inPanel().getByText('Normal'))
    press(key)
    press('ArrowUp')
    press('Enter')
    await settle()
    expect(patches.map(p => [p.url.split('/').at(-1), p.body])).toEqual([['a-1', { priority: 'high' }]])
  })

  it('an open menu leaves the keys to a dialog that opens above it', async () => {
    await open()
    fireEvent.doubleClick(row('a-1')!)
    fireEvent.click(inPanel().getByText('Normal'))
    screen.getByText('elsewhere').focus()
    expect(press('ArrowDown')).toBe(true)
    expect(press('Enter')).toBe(true)
    expect(patches).toEqual([])
  })

  it('a click on a criterion does not change the task, and Escape still closes the panel', async () => {
    tasks['a-1']!.acceptCriteria = ['ships', 'has a test']
    await open()
    fireEvent.doubleClick(row('a-1')!)
    expect(inPanel().queryByRole('checkbox')).toBeNull()
    fireEvent.click(inPanel().getByText('ships'))
    await settle()
    expect(patches).toEqual([])
    press('Escape')
    expect(panel()).toBeNull()
  })

  it('a shortcut of the browser and a key of another part of the app do nothing here', async () => {
    await open()
    fireEvent.click(row('a')!)
    press('c', { ctrlKey: true })
    expect(row('a-1')).not.toBeNull()

    screen.getByText('elsewhere').focus()
    expect(press('Tab')).toBe(true)
    press('ArrowDown')
    expect(selected()).toBe('a')
  })

  it('Enter acts on the selected task, not on the one that was clicked before', async () => {
    await open()
    ;(row('a-1') as unknown as HTMLElement).focus()
    fireEvent.click(row('a-1')!)
    press('ArrowDown')
    expect(selected()).toBe('a-2')
    press('Enter')
    expect(selected()).toBe('a-2')
    expect(inPanel().getByText('Alpha two')).toBeTruthy()
  })

  it('Enter on a control of the toolbar is for that control', async () => {
    await open()
    fireEvent.click(row('a')!)
    screen.getByLabelText('Workset: backlog').focus()
    expect(press('Enter')).toBe(true)
    expect(panel()).toBeNull()
  })
})

describe('the layout Now', () => {
  const now = () => screen.getByTestId('tasks-now')

  it('opens the details with one click, searches in its rows, and is kept', async () => {
    tasks['a-2']!.state = 'running'
    await open('kept')
    fireEvent.click(screen.getByRole('button', { name: 'Now' }))
    expect(within(now()).getByRole('region', { name: 'Working' }).textContent).toContain('Alpha two')
    expect(now().textContent).not.toContain('Alpha one')
    fireEvent.click(within(now()).getByText('Alpha two'))
    expect(inPanel().getByText('a-2')).toBeTruthy()

    fireEvent.change(screen.getByPlaceholderText('Search tasks...'), { target: { value: 'solo' } })
    expect(now().textContent).not.toContain('Alpha two')
    fireEvent.keyDown(screen.getByPlaceholderText('Search tasks...'), { key: 'Enter' })
    expect(inPanel().getByText('s')).toBeTruthy()

    cleanup()
    await open('kept')
    expect(now()).toBeTruthy()
  })
})

describe('Now and the graph', () => {
  const layout = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

  it('the keys of the graph do nothing in Now, and the open task stays open in Stacked', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all groups' }))
    layout('Now')
    fireEvent.click(within(screen.getByTestId('tasks-now')).getByText('Beta one'))
    press('C', { shiftKey: true })
    expect(inPanel().getByText('b-1')).toBeTruthy()
    layout('Stacked')
    expect(inPanel().getByText('b-1')).toBeTruthy()
    expect(selected()).toBe('b-1')
  })

  it('Now keeps its scroll place, and says when the search has no match', async () => {
    await open()
    layout('Now')
    const list = () => screen.getByTestId('tasks-now')
    fireEvent.scroll(list(), { target: { scrollTop: 70 } })
    layout('Stacked')
    layout('Now')
    expect(list().scrollTop).toBe(70)
    fireEvent.change(screen.getByPlaceholderText('Search tasks...'), { target: { value: 'qqqq' } })
    expect(screen.getByText('No task matches the search')).toBeTruthy()
  })
})

it.each(['Stacked', 'Gantt'])('%s: a click on a row selects it, and a click beside the rows clears that', async (layout) => {
  await open()
  fireEvent.click(screen.getByText(layout))
  fireEvent.click(row('s')!)
  expect(selected()).toBe('s')
  await settle()
  fireEvent.click(row('s')!.closest('svg')!)
  expect(selected()).toBeNull()
})

it('the graph stops to observe its pane when Now takes its place', async () => {
  const [observe, disconnect] = [vi.fn(), vi.fn()]
  vi.stubGlobal('ResizeObserver', class { observe = observe; disconnect = disconnect })
  await open()
  expect(observe).toHaveBeenCalled()
  const running = observe.mock.calls.length - disconnect.mock.calls.length
  fireEvent.click(screen.getByText('Now'))
  expect(observe.mock.calls.length - disconnect.mock.calls.length).toBe(running - 1)
})

it('a click on a bar of the Gantt selects its task', async () => {
  await open()
  fireEvent.click(screen.getByText('Gantt'))
  fireEvent.click(document.querySelector('[data-layer="bars"] [data-task-id="s"]')!)
  expect(selected()).toBe('s')
})

it('a fold with the mouse keeps the selection, and gives that of a hidden task to its group', async () => {
  await open()
  const chevron = (id: string) => row(id)!.querySelector('rect[fill="transparent"]')!
  fireEvent.click(row('s')!)
  fireEvent.click(chevron('a'))
  expect(row('a-1')).toBeNull()
  expect(selected()).toBe('s')
  fireEvent.click(chevron('a'))
  fireEvent.click(row('a-1')!)
  fireEvent.click(chevron('a'))
  expect(selected()).toBe('a')
})

it('Collapse all gives the selection of a task to its group', async () => {
  await open()
  fireEvent.click(row('b-g-1')!)
  fireEvent.click(screen.getByLabelText('Collapse all groups'))
  expect(selected()).toBeNull() // Its group is in a closed one.
  fireEvent.click(screen.getByLabelText('Expand all groups'))
  fireEvent.click(row('a-1')!)
  fireEvent.click(screen.getByLabelText('Collapse all groups'))
  expect(selected()).toBe('a')
})

describe('links to a task that the graph hides', () => {
  const collapse = (id: string) => fireEvent.click(row(id)!.querySelector('rect[fill="transparent"]')!)
  const search = (text: string) => {
    const input = screen.getByPlaceholderText('Search tasks...')
    fireEvent.change(input, { target: { value: text } })
    return () => fireEvent.keyDown(input, { key: 'Enter' })
  }

  it('a dependency in a collapsed group or in the archive opens', async () => {
    await open()
    collapse('b')
    fireEvent.doubleClick(row('a-1')!)
    fireEvent.click(inPanel().getByText('Beta one'))
    expect(selected()).toBe('b-1')
    expect(inPanel().getByText('b-1')).toBeTruthy()

    fireEvent.doubleClick(row('a-1')!)
    fireEvent.click(inPanel().getByText('Old one'))
    expect(selected()).toBe('z-1')
    expect(inPanel().getByText('z-1')).toBeTruthy()
  })

  it('search opens all the groups above a match', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all groups' }))
    search('needle')()
    expect(selected()).toBe('b-g-1')
  })

  it('search finds a task by its agent, its worktree or a tag', async () => {
    tasks['b-1'] = { ...tasks['b-1'], agents: ['w-beta'], worktree: 'beta-tree', tags: ['Urgent'] }
    await open()
    for (const text of ['w-beta', 'beta-tree', 'urgent']) {
      fireEvent.click(row('s')!)
      search(text)()
      expect([text, selected()]).toEqual([text, 'b-1'])
    }
  })

  it('Enter goes to the next match, and to the archive only when no other task matches', async () => {
    await open()
    const enter = search('one')
    const visited = [1, 2, 3].map(() => { enter(); return selected() })
    expect(new Set(visited)).toEqual(new Set(['a-1', 'b-1']))
    expect(visited[2]).toBe(visited[0])
    search('old one')()
    expect(selected()).toBe('z-1')
  })

  it('an arrow key does not go to a hidden root', async () => {
    await open()
    fireEvent.click(row('s')!)
    press('ArrowRight')
    expect(selected()).not.toBeNull()
    expect(row('z')).toBeNull()
  })
})

describe('an update while the user reads or writes', () => {
  it('keeps the typed text, and shows the new text of the other writer', async () => {
    await open()
    fireEvent.doubleClick(row('a-2')!)
    fireEvent.click(inPanel().getByText('first note'))
    const input = () => panel()!.querySelector('textarea')!
    await change({ ...TASKS, 'a-2': { ...TASKS['a-2'], note: 'note of the agent' } })
    expect(input().value).toBe('first note')
    fireEvent.blur(input())
    expect(patches).toEqual([])

    fireEvent.click(inPanel().getByText('note of the agent'))
    fireEvent.change(input(), { target: { value: 'my text' } })
    await change({ ...TASKS, 'a-2': { ...TASKS['a-2'], note: 'one more' } })
    expect(input().value).toBe('my text')
    expect(inPanel().getByRole('status').textContent).toContain('one more')
    fireEvent.blur(input())
    expect(patches.map(p => p.body)).toEqual([{ note: 'my text' }])
  })

  it('shows the new title of another writer below the title that the user types', async () => {
    await open()
    fireEvent.doubleClick(row('a-2')!)
    fireEvent.click(inPanel().getByText('Alpha two'))
    await change({ ...TASKS, 'a-2': { ...TASKS['a-2'], title: 'Renamed' } })
    expect(inPanel().getByRole('status').textContent).toContain('Renamed')
  })

  it('a selected task without an open panel is not kept when it leaves the filter', async () => {
    await open()
    fireEvent.click(screen.getByLabelText('Filter: done'))
    fireEvent.click(row('a-2')!)
    await change({ ...TASKS, 'a-2': { ...TASKS['a-2'], state: 'done' } })
    press('Enter')
    expect(panel()).toBeNull()
  })

  it('keeps the rows in place when tasks above go away and the browser limits the scroll', async () => {
    await open()
    const scroller = row('a')!.closest<HTMLElement>('.overflow-y-scroll')!
    const height = () => Number(scroller.querySelector('svg')!.getAttribute('height'))
    let top = 0
    Object.defineProperties(scroller, {
      clientHeight: { value: 100 },
      scrollTop: { get: () => Math.min(top, height() - 100), set: (v: number) => { top = Math.min(v, height() - 100) } },
    })
    const y = () => Number(row('s')!.querySelector('rect')!.getAttribute('y')) - scroller.scrollTop
    scroller.scrollTop = 9999
    fireEvent.scroll(scroller)
    const before = y()
    const { 'b-g-1': _one, 'b-g': _two, ...rest } = TASKS
    await change(rest)
    expect(y()).toBe(before)
  })

  it('keeps the open task when it leaves the filter, but not when a filter is changed or it is gone', async () => {
    await open()
    fireEvent.click(screen.getByLabelText('Filter: done'))
    fireEvent.doubleClick(row('a-2')!)
    await change({ ...TASKS, 'a-2': { ...TASKS['a-2'], state: 'done' } })
    expect(row('a-2')).toBeNull()
    expect(inPanel().getByText('Done')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Filter: blocked'))
    expect(panel()).toBeNull()

    fireEvent.doubleClick(row('a-1')!)
    const { 'a-1': _gone, ...rest } = TASKS
    await change(rest)
    expect(panel()).toBeNull()
  })
})

describe('a task that a notification asks for', () => {
  const want = async (name: string, id: string) => { act(() => wantTask(name, id)); await settle() }

  it('opens over a filter and a closed group, also while another one is open', async () => {
    const { name } = await open()
    fireEvent.doubleClick(row('a-1')!)
    await want(name, 'z-1')
    expect(selected()).toBe('z-1')
    expect(inPanel().getByText('z-1')).toBeTruthy()
    expect(wantedTask(name)).toBeNull()
  })

  it('waits for the answer when the kept graph does not have it', async () => {
    const { name, unmount } = await open()
    unmount()
    tasks = { ...tasks, n: task(null, 'New one') }
    wantTask(name, 'n')
    await open(name)
    expect(selected()).toBe('n')
    expect(inPanel().getByText('New one')).toBeTruthy()
  })

  it('waits for an answer to a request after the click, on a screen that is open', async () => {
    const { name } = await open()
    const answers: ((withNew: boolean) => void)[] = []
    vi.stubGlobal('fetch', vi.fn(() => new Promise(resolve => {
      answers.push(withNew => resolve({ ok: true, json: async () => ({ tasks: { ...structuredClone(TASKS), ...(withNew && { n: task(null, 'New one') }) } }) }))
    })))
    act(() => { for (const signal of [...signals]) signal() })
    await want(name, 'n')
    answers.splice(0).forEach(answer => answer(false))
    await settle()
    expect(wantedTask(name)?.id).toBe('n')
    answers.splice(0).forEach(answer => answer(true))
    await settle()
    expect(inPanel().getByText('New one')).toBeTruthy()
    expect(wantedTask(name)).toBeNull()
  })

  it('is forgotten when it is gone', async () => {
    const { name } = await open()
    await want(name, 'gone')
    expect(wantedTask(name)).toBeNull()
    expect(panel()).toBeNull()
  })
})

it('the tab comes back at the same task and place', async () => {
  const { name, unmount } = await open()
  fireEvent.doubleClick(row('a-2')!)
  const scroller = () => row('a')!.closest('.overflow-y-scroll')!
  scroller().scrollTop = 120
  fireEvent.scroll(scroller())
  unmount()
  await open(name)
  expect(selected()).toBe('a-2')
  expect(inPanel().getByText('a-2')).toBeTruthy()
  expect(scroller().scrollTop).toBe(120)
})

it('says that the tasks on screen are old, as long as they cannot be read', async () => {
  await open()
  listError = 'invalid JSON in tasks.json'
  await change(TASKS)
  expect(row('a')).not.toBeNull()
  expect(screen.getByRole('alert').textContent).toContain('invalid JSON in tasks.json')
  listError = null
  await change(TASKS)
  expect(screen.queryByRole('alert')).toBeNull()
})

it('says that the filters hide all tasks', async () => {
  await open()
  for (const workset of ['active', 'backlog']) fireEvent.click(screen.getByLabelText(`Workset: ${workset}`))
  expect(screen.getByText('No tasks match the filters')).toBeTruthy()
})

it('an empty graph shows the hint of the server', async () => {
  tasks = {}
  const { unmount } = await open()
  expect(screen.getByText('No tasks defined')).toBeTruthy()
  unmount()
  hint = 'Move them: mv plan .yaco/plan'
  await open()
  expect(screen.getByText(hint)).toBeTruthy()
})

it('a stored collapse of a group that is gone does not hide a collapse control', async () => {
  localStorage.setItem('yaco-task-workspace:stale', JSON.stringify({ collapsedTaskIds: ['x', 'y', 'z1'] }))
  await open('stale')
  expect(screen.getByRole('button', { name: 'Collapse all groups' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Expand all groups' })).toBeNull()
})

it('the details of a group count the tasks at its ends, not the groups in it', async () => {
  await open()
  await change({ ...TASKS, 'b-g-1': { ...TASKS['b-g-1'], state: 'done' } })
  fireEvent.doubleClick(row('b')!)
  expect(inPanel().getByText('1/2 done')).toBeTruthy()
  expect(inPanel().getByText('1 ready')).toBeTruthy()
})

it('the state of a group is not a menu, because the server refuses to set it', async () => {
  await open()
  fireEvent.doubleClick(row('a')!)
  fireEvent.click(inPanel().getByTitle('The state of a group follows its tasks'))
  expect(inPanel().queryByText('Blocked')).toBeNull()
})

it('Enter and Escape of an input method do not end an edit or start the search', async () => {
  await open()
  fireEvent.doubleClick(row('a-2')!)
  fireEvent.click(inPanel().getByText('Alpha two'))
  const input = panel()!.querySelector('input')!
  fireEvent.change(input, { target: { value: 'ni' } })
  for (const key of ['Enter', 'Escape']) fireEvent.keyDown(input, { key, isComposing: true })
  expect(patches).toEqual([])
  expect(panel()!.querySelector('input')!.value).toBe('ni')

  const search = screen.getByPlaceholderText('Search tasks...')
  fireEvent.change(search, { target: { value: 'needle' } })
  fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
  expect(selected()).toBe('a-2')
})

it('Gantt shows a group whose children are all hidden, without a bar', async () => {
  tasks = { g: task(null, 'Group', { state: 'running' }), 'g-1': task('g', 'One', { state: 'done' }), 'g-2': task('g', 'Two'), r: task(null, 'Runs', { state: 'running' }) }
  const name = `p${++project}`
  localStorage.setItem(`yaco-task-workspace:${name}`, JSON.stringify({ layout: 'gantt', states: ['running'] }))
  await open(name)
  expect(row('g')).not.toBeNull()
  const bars = [...document.querySelectorAll('[data-layer="bars"] [data-task-id]')]
  expect(bars.map(bar => bar.getAttribute('data-task-id'))).toEqual(['r'])
})

describe('the text of an edit', () => {
  const editNote = async (text: string) => {
    fireEvent.doubleClick(row('a-2')!)
    fireEvent.click(inPanel().getByText('first note'))
    fireEvent.change(inPanel().getByDisplayValue('first note'), { target: { value: text } })
  }

  it('is offered again when the save fails', async () => {
    await open()
    await editNote('a long note')
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, json: async () => ({ error: 'no' }) })))
    fireEvent.blur(inPanel().getByDisplayValue('a long note'))
    await settle()
    expect(offerCopy).toHaveBeenCalledWith(expect.stringContaining('Alpha two'), 'a long note')
  })

  it('is saved when the tab goes away', async () => {
    const { unmount } = await open()
    await editNote('a long note')
    unmount()
    await settle()
    expect(patches.map(p => p.body)).toEqual([{ note: 'a long note' }])
  })

  it('is not saved after Escape', async () => {
    const { unmount } = await open()
    await editNote('a long note')
    fireEvent.keyDown(inPanel().getByDisplayValue('a long note'), { key: 'Escape' })
    unmount()
    await settle()
    expect(patches).toEqual([])
  })
})

describe('start an agent on a task', () => {
  const look = { kind: 'works', label: 'Working', group: 'Working', since: 0 } as const
  it.each([
    ['a ready task', {}, new Map(), true],
    ['a ready task whose agent has ended', { agents: ['gone'] }, new Map(), true],
    ['one with an agent', { agents: ['w'] }, new Map([['w', look]]), false],
    ['one that is done', { state: 'done' }, new Map(), false],
    ['one before the sessions are known', {}, null, false],
    ['one that waits for another task', { depends: ['open'] }, new Map(), false],
    ['one whose dependency was cancelled', { depends: ['cut'] }, new Map(), true],
  ])('%s', async (_what, over, agentLooks, offered) => {
    tasks = { s: task(null, 'Solo', over), open: task(null, 'Open'), cut: task(null, 'Cut', { state: 'cancelled' }) }
    const onStartAgent = vi.fn(() => new Promise<void>(() => {}))
    await open(undefined, { agentLooks, onStartAgent })
    fireEvent.doubleClick(row('s')!)
    const button = inPanel().queryByRole('button', { name: 'Start Claude' })
    expect(button !== null).toBe(offered)
    if (!button) return
    fireEvent.click(button)
    fireEvent.click(button)
    expect(onStartAgent).toHaveBeenCalledOnce()
    expect(onStartAgent).toHaveBeenCalledWith('claude', expect.objectContaining({ id: 's' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(panel()).toBeNull()
    fireEvent.doubleClick(row('s')!)
    expect(inPanel().getByRole<HTMLButtonElement>('button', { name: 'Start Claude' }).disabled).toBe(true)
  })

  it('locks Start for each task until its own start ends', async () => {
    tasks = { a: task(null, 'A'), b: task(null, 'B') }
    const ends: Record<string, () => void> = {}
    const onStartAgent = vi.fn((_provider: string, { id }: { id: string }) => new Promise<void>((resolve) => { ends[id] = resolve }))
    await open(undefined, { agentLooks: new Map(), onStartAgent })
    const start = (id: string) => {
      fireEvent.doubleClick(row(id)!)
      return inPanel().getByRole<HTMLButtonElement>('button', { name: 'Start Claude' })
    }
    fireEvent.click(start('a'))
    fireEvent.click(start('b'))
    await act(async () => ends.b())
    expect(start('b').disabled).toBe(false)
    expect(start('a').disabled).toBe(true)
  })
})
