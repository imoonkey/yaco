// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../lib/apiError'

const api = vi.hoisted(() => ({ addProject: vi.fn(), browseDirs: vi.fn(async (): Promise<{ name: string; path: string }[]> => []) }))
vi.mock('../../hooks/useApi', () => api)

import { AddProjectDialog } from '../AddProjectDialog'

beforeEach(() => { localStorage.clear(); api.addProject.mockReset(); api.browseDirs.mockResolvedValue([]) })
afterEach(cleanup)

function add(path: string) {
  const onAdded = vi.fn()
  render(<AddProjectDialog onAdded={onAdded} onClose={vi.fn()} />)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: path } })
  fireEvent.click(screen.getByRole('button', { name: 'Add' }))
  return onAdded
}

it('starts at the home folder', () => {
  render(<AddProjectDialog onAdded={vi.fn()} onClose={vi.fn()} />)
  expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('~/')
})

it.each([
  ['~/my app/', 'my-app', '~/my app'],
  ['/srv/.dot_1', '.dot_1', '/srv/.dot_1'],
])('adds %s with the name %s', async (path, name, sent) => {
  const onAdded = add(path)
  await waitFor(() => expect(onAdded).toHaveBeenCalledWith(name))
  expect(api.addProject).toHaveBeenCalledWith(name, sent)
})

it.each(['été', '项目A'])('does not make another name of %s, which the server refuses', async (folder) => {
  api.addProject.mockRejectedValue(new ApiError(400, { error: 'invalid project name' }))
  add(`~/${folder}`)
  expect(await screen.findByText('invalid project name')).toBeTruthy()
  expect(api.addProject).toHaveBeenCalledWith(folder, `~/${folder}`)
})

it('shows the reason of the server', async () => {
  api.addProject.mockRejectedValue(new ApiError(400, { error: 'path is not an existing directory: /x' }))
  const onAdded = add('/x')
  expect(await screen.findByText('path is not an existing directory: /x')).toBeTruthy()
  expect(onAdded).not.toHaveBeenCalled()
})

it('asks for a name when the name of the folder is not possible', async () => {
  const onAdded = vi.fn()
  render(<AddProjectDialog onAdded={onAdded} onClose={vi.fn()} />)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '~/项目' } })
  const name = screen.getByRole('textbox', { name: 'Name' })
  fireEvent.change(name, { target: { value: 'xiangmu' } })
  fireEvent.keyDown(name, { key: 'Enter', isComposing: true })
  expect(api.addProject).not.toHaveBeenCalled()
  fireEvent.keyDown(name, { key: 'Enter' })
  await waitFor(() => expect(onAdded).toHaveBeenCalledWith('xiangmu'))
  expect(api.addProject).toHaveBeenCalledWith('xiangmu', '~/项目')
})

it.each([
  ['~/', 'No subdirectories'],
  ['/', null],
  ['~/zz', null],
])('without a folder to show, %s has the hint %s', async (path, hint) => {
  render(<AddProjectDialog onAdded={vi.fn()} onClose={vi.fn()} />)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: path } })
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull())
  expect(screen.queryByText(/^No /)?.textContent ?? null).toBe(hint)
})

it('says that it loads or that nothing matches, and the arrow keys and Enter choose a folder', async () => {
  Element.prototype.scrollIntoView = vi.fn()
  api.browseDirs.mockResolvedValue([{ name: 'abc', path: '~/abc' }, { name: 'abd', path: '~/abd' }])
  render(<AddProjectDialog onAdded={vi.fn()} onClose={vi.fn()} />)
  expect(screen.getByText('Loading…')).toBeTruthy()
  await screen.findByText('abc')
  const input = screen.getByRole<HTMLInputElement>('textbox')
  fireEvent.change(input, { target: { value: '~/q' } })
  expect(screen.getByText('No matches')).toBeTruthy()
  expect(fireEvent.keyDown(input, { key: 'ArrowUp' })).toBe(true) // The cursor of the text moves.
  fireEvent.change(input, { target: { value: '~/ab' } })
  expect(screen.queryByText('No matches')).toBeNull()
  expect(fireEvent.keyDown(input, { key: 'ArrowDown' })).toBe(false)
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(input.value).toBe('~/abd/')
  expect(api.addProject).not.toHaveBeenCalled()
})

it('Enter without a list adds the project', async () => {
  const onAdded = vi.fn()
  render(<AddProjectDialog onAdded={onAdded} onClose={vi.fn()} />)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '/srv/p' } })
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
  await waitFor(() => expect(onAdded).toHaveBeenCalledWith('p'))
})
