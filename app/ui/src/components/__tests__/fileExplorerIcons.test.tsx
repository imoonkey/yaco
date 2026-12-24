// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import moreIcons from '../../lib/seti-icons-more.json'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
beforeEach(() => { vi.resetModules() })

const paths = (el: Element) => [...el.querySelectorAll('path')].map((p) => p.getAttribute('d')).join()

it('loads the other icons one time, when a file needs one', async () => {
  const { FileTypeIcon } = await import('../fileExplorerIcons')
  const fetchMock = vi.fn(async () => ({ ok: true, json: async () => moreIcons }))
  vi.stubGlobal('fetch', fetchMock)

  const common = render(<><FileTypeIcon name="a.ts" /><FileTypeIcon name="README.md" /><FileTypeIcon name="unknown" /></>)
  expect(fetchMock).not.toHaveBeenCalled()
  const defaultIcon = paths(common.container.children[2])

  const { container } = render(<><FileTypeIcon name="a.rs" /><FileTypeIcon name="b.go" /></>)
  expect(paths(container.children[0])).toBe(defaultIcon)
  await waitFor(() => expect(moreIcons.rust).toContain(paths(container.children[0])))
  expect(moreIcons.go2).toContain(container.children[1].querySelector('path')!.getAttribute('d'))
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('keeps the default icon when they do not load, and tries again for the next file', async () => {
  const { FileTypeIcon } = await import('../fileExplorerIcons')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const fetchMock = vi.fn(async () => ({ ok: false, status: 404 }))
  vi.stubGlobal('fetch', fetchMock)
  const { container } = render(<FileTypeIcon name="a.rs" />)
  await waitFor(() => expect(warn).toHaveBeenCalledTimes(1))
  expect(container.querySelector('svg')).toBeTruthy()
  render(<FileTypeIcon name="b.rs" />)
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
})
