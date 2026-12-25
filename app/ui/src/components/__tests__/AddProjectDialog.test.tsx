// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../lib/apiError'

const api = vi.hoisted(() => ({ addProject: vi.fn(), browseDirs: vi.fn(async () => []) }))
vi.mock('../../hooks/useApi', () => api)

import { AddProjectDialog } from '../AddProjectDialog'

beforeEach(() => { localStorage.clear(); api.addProject.mockReset() })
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
