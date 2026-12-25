import { describe, expect, it } from 'vitest'
import type { SearchEntry } from '../../lib/fuzzySearch'
import { applyChoice, findTrigger, pickerItems, toFileIndex, type ComposerCatalog } from '../picker'

const claude: ComposerCatalog = {
  skillPrefix: '/', filePrefix: '@',
  commands: [{ name: 'compact', description: 'Summarize' }, { name: 'clear', description: 'Start new' }],
  skills: [{ name: 'code-review', description: 'Review' }, { name: 'tdd', description: 'Tests first' }],
  builtins: ['compact', 'clear', 'usage', 'status', 'review'],
}
const codex: ComposerCatalog = { ...claude, skillPrefix: '$', filePrefix: '' }
const files = toFileIndex([
  { name: 'alpha.ts', path: 'src/lib/alpha.ts', type: 'file' },
  { name: 'my file.md', path: 'docs/my file.md', type: 'file' },
  { name: 'README.md', path: 'README.md', type: 'file' },
  { name: 'src', path: 'src', type: 'dir' },
  { name: 'lib', path: 'src/lib', type: 'dir' },
] satisfies SearchEntry[])

/** `|` marks the caret. */
const at = (marked: string, prefix: '/' | '$' = '/') => {
  const caret = marked.indexOf('|')
  return findTrigger(marked.replace('|', ''), caret, prefix)
}

describe('what opens a list', () => {
  it.each([
    ['@|', 'files', ''], ['look at @src/al|', 'files', 'src/al'], ['a\n@x|', 'files', 'x'],
    ['/|', 'commands and skills', ''], ['/com|', 'commands and skills', 'com'],
    ['use /td|', 'skills', 'td'], ['use\n/|', 'skills', ''], [' /td|', 'skills', 'td'],
  ])('%j lists %s', (text, lists, query) => {
    for (const prefix of ['/', '$'] as const) expect(at(text, prefix)).toMatchObject({ lists, query })
  })

  it.each(['src/a|', 'me@home|', 'see /usr/bin|', '/tdd |', 'plain|', '|/tdd', 'a$b|', 'see @|alpha', '/|tdd'])('%j opens nothing', (text) => {
    for (const prefix of ['/', '$'] as const) expect(at(text, prefix)).toBeNull()
  })

  it('takes $ for skills only where the agent does', () => {
    expect(at('$|', '$')).toMatchObject({ lists: 'skills', query: '' })
    expect(at('use $td|', '$')).toMatchObject({ lists: 'skills', query: 'td' })
    expect(at('$home|', '$')).toMatchObject({ lists: 'skills' })
    for (const text of ['$|', '$tdd|']) expect(at(text, '/')).toBeNull()
  })

  it.each(['$HOME|', '$PATH|', '$5|', '$(pwd)|', '$?|', '$_|', '${x}|', '$-x|', '$H|OME'])('%j is shell', (text) => {
    expect(at(text, '$')).toBeNull()
  })
})

describe('what is listed', () => {
  const labels = (text: string, catalog = claude) => pickerItems(at(text, catalog.skillPrefix)!, catalog, files).map(i => i.label)

  it('lists commands and skills at the start, and skills alone elsewhere', () => {
    expect(labels('/|')).toEqual(['compact', 'clear', 'code-review', 'tdd'])
    expect(labels('use /|')).toEqual(['code-review', 'tdd'])
    expect(labels('$|', codex)).toEqual(['code-review', 'tdd'])
    expect(labels('/rev|')).toEqual(['code-review'])
    expect(labels('/zzz|')).toEqual([])
  })

  it('matches a part of a word, never scattered letters', () => {
    const skills = ['cloudflare:sandbox-migrate-to-next', 'create-statusline', 'web-status', 'stat'].map(name => ({ name, description: '' }))
    const catalog = { ...claude, skills }
    expect(labels('/usag|', catalog)).toEqual([])
    expect(labels('/STAT|', catalog)).toEqual(['stat', 'web-status', 'create-statusline'])
    expect(labels('/box|', catalog)).toEqual(['cloudflare:sandbox-migrate-to-next'])
  })

  it('offers nothing else for the exact name of a built-in command', () => {
    const catalog = { ...codex, skills: [{ name: 'create-statusline', description: '' }, { name: 'code-review', description: '' }] }
    expect(labels('/status|', catalog)).toEqual([])
    expect(labels('/review|', catalog)).toEqual([])
    expect(labels('/compact|', catalog)).toEqual(['compact'])
    expect(labels('$status|', catalog)).toEqual(['create-statusline'])
    expect(labels('/review|', { ...codex, skills: [{ name: 'review', description: '' }] })).toEqual([])
    expect(labels('/status|', { ...claude, skills: [{ name: 'status', description: '' }] })).toEqual(['status'])
  })

  it('lists files and folders, those near the top first', () => {
    expect(labels('@|')).toEqual(['README.md', 'src/', 'my file.md', 'lib/', 'alpha.ts'])
    expect(labels('@alph|')).toEqual(['alpha.ts'])
    expect(labels('@src/|')).toContain('src/')
  })
})

describe('what a choice inserts', () => {
  const choose = (marked: string, label: string, catalog = claude) => {
    const trigger = at(marked, catalog.skillPrefix)!
    const item = pickerItems(trigger, catalog, files).find(i => i.label === label)!
    const { draft, caret } = applyChoice(marked.replace('|', ''), trigger, item)
    return `${draft.slice(0, caret)}|${draft.slice(caret)}`
  }

  it('uses the token of the agent', () => {
    expect(choose('/rev|', 'code-review')).toBe('/code-review |')
    expect(choose('/rev|', 'code-review', codex)).toBe('$code-review |')
    expect(choose('/com|', 'compact', codex)).toBe('/compact |')
    expect(choose('$rev|', 'code-review', codex)).toBe('$code-review |')
    expect(choose('see @alph|', 'alpha.ts')).toBe('see @src/lib/alpha.ts |')
    expect(choose('see @alph|', 'alpha.ts', codex)).toBe('see src/lib/alpha.ts |')
    expect(choose('@my|', 'my file.md')).toBe('@"docs/my file.md" |')
    expect(choose('@my|', 'my file.md', codex)).toBe('"docs/my file.md" |')
    expect(choose('@src|', 'src/')).toBe('@src/ |')
  })

  it.each([
    ['先用 /td|帮我看看，然后再改', 'tdd', '先用 /tdd |帮我看看，然后再改'],
    ['/com|之后继续', 'compact', '/compact |之后继续'],
    ['看 @alph|这个文件。 再说', 'alpha.ts', '看 @src/lib/alpha.ts |这个文件。 再说'],
    ['use /td|the rest', 'tdd', 'use /tdd |the rest'],
    ['use @alph| now', 'alpha.ts', 'use @src/lib/alpha.ts |now'],
  ])('keeps all text behind the caret: %j', (text, label, result) => {
    expect(choose(text, label)).toBe(result)
  })
})
