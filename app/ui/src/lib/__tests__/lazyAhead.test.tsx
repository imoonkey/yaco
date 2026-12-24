// @vitest-environment jsdom
import { Suspense } from 'react'
import { afterEach, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { lazyAhead } from '../lazyAhead'

afterEach(cleanup)

const Hello = ({ name }: { name: string }) => <p>Hello {name}</p>

it('a part that was loaded ahead draws in the first render, with no fallback', async () => {
  const { Part, ahead } = lazyAhead(() => Promise.resolve(Hello))
  await ahead()
  render(<Suspense fallback="Loading"><Part name="Ann" /></Suspense>)
  expect(screen.queryByText('Loading')).toBeNull()
  screen.getByText('Hello Ann')
})

it('a part that was not loaded ahead loads at its first use', async () => {
  const { Part } = lazyAhead(() => Promise.resolve(Hello))
  render(<Suspense fallback="Loading"><Part name="Ann" /></Suspense>)
  screen.getByText('Loading')
  await screen.findByText('Hello Ann')
})
