// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SchedulesDialog } from '../SchedulesDialog'
import type { Project } from '../../types'

vi.mock('../../hooks/useSSE', () => ({ readFailed: () => {}, useSSERefresh: () => {}, addSSEListener: () => () => {} }))
const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: toastError } }))

let prompt = 'old text'
let isDeleted = false
let answerList: () => Promise<void>
let answerWrite: () => Promise<void>

const open = () => render(<SchedulesDialog projects={[{ name: 'shop' } as Project]} activeProject="shop" onOpenSession={vi.fn()} onClose={vi.fn()} />)

beforeEach(() => {
  prompt = 'old text'
  isDeleted = false
  toastError.mockClear()
  answerList = answerWrite = async () => {}
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') {
      await answerWrite()
      prompt = (JSON.parse(init.body as string) as { prompt: string }).prompt
      return Response.json({})
    }
    const schedules = isDeleted ? [] : [['a', 'nightly', prompt], ['b', 'weekly', 'other text']].map(([id, name, prompt]) => (
      { id, name, project: 'shop', provider: 'codex', prompt, cron: '5 9 * * *', session: 'new', enabled: true, nextRun: null, lastRun: null, earlierRuns: [] }))
    await Promise.race([answerList(), new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('timed out'))))])
    return Response.json({ timeZone: 'UTC', schedules })
  })
  open()
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const rowButton = () => screen.findByRole('button', { name: /^nightly/ })
const promptField = () => screen.queryByLabelText<HTMLTextAreaElement>('Prompt')

async function save() {
  fireEvent.click(await rowButton())
  fireEvent.change(await screen.findByLabelText('Prompt'), { target: { value: 'new text' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
}

async function clickRow() {
  await waitFor(async () => { expect((await rowButton()).hasAttribute('disabled')).toBe(false) })
  fireEvent.click(await rowButton())
}

it('a click before the list is read again after a save opens the new text', async () => {
  await rowButton()
  await save()
  const waiting: (() => void)[] = []
  answerList = () => new Promise(resolve => { waiting.push(resolve) })
  await clickRow()
  expect(promptField(), 'not the old text of the row').toBeNull()
  for (const answer of waiting) answer()
  await waitFor(() => { expect(promptField()?.value).toBe('new text') })
})

it('a read that fails opens no form and says why, and the next click works', async () => {
  await save()
  await rowButton()
  answerList = async () => { throw new TypeError('Failed to fetch') }
  await clickRow()
  await waitFor(() => { expect(toastError).toHaveBeenCalledWith('nightly: Failed to fetch') })
  expect(promptField()).toBeNull()
  answerList = async () => {}
  await clickRow()
  await waitFor(() => { expect(promptField()?.value).toBe('new text') })
})

it('a schedule that an agent deleted opens no form and leaves the list', async () => {
  await rowButton()
  isDeleted = true
  await clickRow()
  await screen.findByText('No schedules')
  expect(toastError).toHaveBeenCalledWith('nightly: It was deleted')
  expect(promptField()).toBeNull()
})

it('Cancel does not leave the form while it saves', async () => {
  let written = () => {}
  answerWrite = () => new Promise(resolve => { written = resolve })
  await save()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(promptField()?.value).toBe('new text')
  written()
  await rowButton()
})

it('a late answer to an earlier click opens nothing', async () => {
  await rowButton()
  let answer = () => {}
  answerList = () => new Promise(resolve => { answer = resolve })
  await clickRow()
  const late = answer
  answerList = async () => {}
  fireEvent.click(screen.getByRole('button', { name: /^weekly/ }))
  await waitFor(() => { expect(promptField()?.value).toBe('other text') })
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  await save()
  await rowButton()
  await act(async () => { late() })
  expect(promptField()).toBeNull()
})

it('a late answer does not open a schedule after New', async () => {
  await rowButton()
  let answer = () => {}
  answerList = () => new Promise(resolve => { answer = resolve })
  await clickRow()
  fireEvent.click(screen.getByRole('button', { name: 'New schedule' }))
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  await act(async () => { answer() })
  expect(promptField()).toBeNull()
})

it('a dialog that is closed while it saves, and opened again, shows the new text', async () => {
  let written = () => {}
  answerWrite = () => new Promise(resolve => { written = resolve })
  await save()
  cleanup()
  open()
  await clickRow()
  await act(async () => {})
  expect(promptField(), 'not the text from before the save').toBeNull()
  written()
  await waitFor(() => { expect(promptField()?.value).toBe('new text') })
})

it('a read that hangs does not keep the row locked', async () => {
  const limit = new AbortController()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal)
  await rowButton()
  answerList = () => new Promise(() => {})
  await clickRow()
  answerList = async () => {}
  limit.abort()
  await waitFor(() => { expect(toastError).toHaveBeenCalledWith('nightly: timed out') })
  await waitFor(async () => { expect((await rowButton()).hasAttribute('disabled')).toBe(false) })
})

it('a space in the name becomes a hyphen, as in a rename', async () => {
  await rowButton()
  fireEvent.click(await rowButton())
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'my daily  note ' } })
  const bodies: unknown[] = []
  const answer = fetch
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') bodies.push(JSON.parse(init.body as string))
    return answer(url, init)
  })
  expect(screen.getByLabelText<HTMLInputElement>('Name').checkValidity()).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(bodies).toEqual([{ name: 'my-daily-note' }]))
})
