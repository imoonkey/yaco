import { describe, expect, it } from 'vitest'
import { candidates, checkoutOf, fileRef, folderIn, matches } from '../filePaths'

const APP = { root: '/r/app', folder: '/r/app' }
const ref = (text: string) => fileRef(APP, '/r/app', text)
/** The first file that it can be, as the tests of one folder see it. */
const first = (text: string) => { const file = ref(text); return file && candidates(APP, file)[0] }

describe('fileRef', () => {
  it.each([
    ['src/a.ts', '/r/app/src/a.ts'],
    ['./src/../a.ts', '/r/app/a.ts'],
    ['/r/app/src/a.ts', '/r/app/src/a.ts'],
    ['a.ts', '/r/app/a.ts'],
    ['.github/ci.yml', '/r/app/.github/ci.yml'],
    ['app/[slug]/页面.tsx', '/r/app/app/[slug]/页面.tsx'],
  ])('%s is a file', (text, path) => expect(first(text)).toBe(path))

  it.each([['a.ts:12', 12], ['a.ts:12:3', 12], ['a.ts:12-20', 12], ['a.ts#L12', 12], ['a.ts#L12-L20', 12]])(
    '%s has a line', (text, line) => expect(ref(text)).toEqual({ name: 'a.ts', folder: '/r/app', line }))

  it.each([
    'https://a.test/b.html', 'file:///r/app/a.ts', 'mailto:a@b.ts', 'C:/a.ts',
    '../a.ts', 'src/../../a.ts', '/r/apple/a.ts', '/etc/x.conf', '/r/app', '~/a.ts:x',
    'npm test', 'origin/main', 'and/or', 'session.status', 'a.b()', '1.5', 'v2.0', 'src/', '.ts', '', '..', 'src/$NAME.ts', 'src/*.ts',
  ])('%j is no file', text => expect(ref(text)).toBeNull())
})

describe('candidates', () => {
  const at = (folder: string, name: string, session = '/r') => candidates({ root: '/r', folder: session }, { name, folder })

  it('looks where the agent worked first, then in each parent up to the checkout', () => {
    expect(at('/r/a/b', 'x.md')).toEqual(['/r/a/b/x.md', '/r/a/x.md', '/r/x.md'])
    expect(at('/r/a/b', '../c/x.md')).toEqual(['/r/a/c/x.md', '/r/c/x.md'])
  })
  it('then in the folder of the session and its parents', () => {
    expect(at('/r/a', 'x.md', '/r/s/t')).toEqual(['/r/a/x.md', '/r/x.md', '/r/s/t/x.md', '/r/s/x.md'])
  })
  it('uses only the folder of the session when the agent worked outside of the checkout', () => {
    expect(at('/tmp/z', 'x.md', '/r/s')).toEqual(['/r/s/x.md', '/r/x.md'])
    expect(at('/rr', 'x.md')).toEqual(['/r/x.md'])
  })
  it('uses the folder of the session when nobody knows that of the agent', () => {
    expect(candidates({ root: '/r', folder: '/r/s' }, { name: 'x.md' })).toEqual(['/r/s/x.md', '/r/x.md'])
  })
  it('is one file for an absolute name, and none outside of the checkout', () => {
    expect(at('/r/a', '/r/b/Makefile')).toEqual(['/r/b/Makefile'])
    for (const name of ['/etc/x.md', '../../../x.md', '/r', '/r/', 'https://a.test/b.ts']) expect(at('/r/a', name), name).toEqual([])
  })
})

describe('matches', () => {
  const FILES = ['/r/x.md', '/r/a/x.md', '/r/a/b/deep/x.md', '/r/c/x.md', '/r/c/ax.md', '/r/c/x.md/y', '/other/x.md']
  const of = (name: string, folder = '/r/a/b') => matches({ root: '/r', folder: '/r' }, { name, folder }, FILES)

  it('are the files whose path ends as the name does, the closest to the agent first', () => {
    expect(of('x.md')).toEqual(['/r/a/b/deep/x.md', '/r/a/x.md', '/r/x.md', '/r/c/x.md'])
    expect(of('../x.md', '/r/c')[0]).toBe('/r/c/x.md')
    expect(of('deep/x.md')).toEqual(['/r/a/b/deep/x.md'])
  })
  it('are none for an absolute name', () => expect(of('/x.md')).toEqual([]))
})

it('folderIn is absolute, and that of the session when the item says none', () => {
  const place = { root: '/r', folder: '/r/s' }
  expect([undefined, '.', 'a/b', '../t', '/z', null].map(f => folderIn(place, f))).toEqual(['/r/s', '/r/s', '/r/s/a/b', '/r/t', '/z', undefined])
})

it('checkoutOf is the deepest checkout around a folder', () => {
  const roots = ['/r', '/r/.wt/a', '/other']
  expect(checkoutOf('/r/src', roots)).toBe('/r')
  expect(checkoutOf('/r/.wt/a/src', roots)).toBe('/r/.wt/a')
  expect(checkoutOf('/r/.wt/ab', roots)).toBe('/r')
  expect(checkoutOf('/x', roots)).toBeNull()
})
