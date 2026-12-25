// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

const commands = { actions: { setShowSearch: vi.fn(), updateLayout: vi.fn() }, setActiveGroup: vi.fn(), showTasks: vi.fn() }
vi.mock('../context', () => ({ useWorkspaceCommands: () => commands }))
const { EmptyGroup } = await import('../EmptyGroup')

afterEach(() => { cleanup(); vi.clearAllMocks() })

it('shows the tasks in its own group and leaves the active group to them', () => {
  render(<EmptyGroup groupId="group:2" />)
  fireEvent.click(screen.getByRole('button', { name: /Show the tasks/ }))
  expect(commands.showTasks).toHaveBeenCalledExactlyOnceWith('group:2')
  expect(commands.setActiveGroup).not.toHaveBeenCalled()
})

it('makes its group the target of a file search', () => {
  render(<EmptyGroup groupId="group:2" />)
  fireEvent.click(screen.getByRole('button', { name: /Open a file/ }))
  expect(commands.setActiveGroup).toHaveBeenCalledExactlyOnceWith('group:2')
  expect(commands.actions.setShowSearch).toHaveBeenCalledWith(true)
})
