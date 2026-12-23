import { describe, expect, it } from 'vitest'
import { checkoutOf, fileIn, fileRef } from '../filePaths'

const ref = (text: string) => fileRef('/r/app', text)

describe('fileRef', () => {
  it.each([
    ['src/a.ts', '/r/app/src/a.ts'],
    ['./src/../a.ts', '/r/app/a.ts'],
    ['/r/app/src/a.ts', '/r/app/src/a.ts'],
    ['a.ts', '/r/app/a.ts'],
    ['.github/ci.yml', '/r/app/.github/ci.yml'],
    ['app/[slug]/页面.tsx', '/r/app/app/[slug]/页面.tsx'],
  ])('%s is a file', (text, path) => expect(ref(text)).toEqual({ path }))

  it.each([['a.ts:12', 12], ['a.ts:12:3', 12], ['a.ts:12-20', 12], ['a.ts#L12', 12], ['a.ts#L12-L20', 12]])(
    '%s has a line', (text, line) => expect(ref(text)).toEqual({ path: '/r/app/a.ts', line }))

  it.each([
    'https://a.test/b.html', 'file:///r/app/a.ts', 'mailto:a@b.ts', 'C:/a.ts',
    '../a.ts', 'src/../../a.ts', '/r/apple/a.ts', '/etc/x.conf', '/r/app', '~/a.ts:x',
    'npm test', 'origin/main', 'and/or', 'session.status', 'a.b()', '1.5', 'v2.0', 'src/', '.ts', '', '..', 'src/$NAME.ts', 'src/*.ts',
  ])('%j is no file', text => expect(ref(text)).toBeNull())
})

it('fileIn is null for the folder itself and what is outside', () => {
  expect(fileIn('/r/app', '/r/app/Makefile')).toBe('/r/app/Makefile')
  expect(fileIn('/r/app', '/r/app/')).toBeNull()
  expect(fileIn('/r/app', '/r/app/../x')).toBeNull()
  expect(fileIn('/r/app', 'https://a.test/b.ts')).toBeNull()
})

it('checkoutOf is the deepest checkout around a folder', () => {
  const roots = ['/r', '/r/.wt/a', '/other']
  expect(checkoutOf('/r/src', roots)).toBe('/r')
  expect(checkoutOf('/r/.wt/a/src', roots)).toBe('/r/.wt/a')
  expect(checkoutOf('/r/.wt/ab', roots)).toBe('/r')
  expect(checkoutOf('/x', roots)).toBeNull()
})
