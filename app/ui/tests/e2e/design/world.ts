// A made-up day of work for the design pictures: several projects, sessions in all states,
// a rich chat, a terminal, a task graph and changes. No real content.
import type { APIRequestContext } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { FakeSession } from '../helpers/chat'
import { FIXTURE_MARKER, serverHome } from '../helpers/cleanup'
import { RECORDS, toLines } from '../helpers/providerLog.mjs'
import { fixturePrefix } from '../helpers/test'
import { requireEphemeralHome, seedSession, seedSessionIdleEvent, type FixtureProject, type SeedSessionOpts } from '../helpers/workspace'

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' })

const CART = `import { formatMoney } from '../lib/money'
import type { CartLine, Discount } from '../types'

/** The totals below the cart. All amounts are in cents. */
export function cartTotals(lines: CartLine[], discounts: Discount[]) {
  const subtotal = lines.reduce((sum, line) => sum + line.price * line.quantity, 0)
  const discount = discounts.reduce((sum, d) => sum + Math.round(subtotal * d.rate), 0)
  const shipping = subtotal - discount >= 5000 ? 0 : 490
  return { subtotal, discount, shipping, total: subtotal - discount + shipping }
}

export function CartTotals({ lines, discounts }: { lines: CartLine[]; discounts: Discount[] }) {
  const totals = cartTotals(lines, discounts)
  return (
    <dl className="cart-totals">
      <dt>Subtotal</dt>
      <dd>{formatMoney(totals.subtotal)}</dd>
      {totals.discount > 0 && (
        <>
          <dt>Discount</dt>
          <dd>−{formatMoney(totals.discount)}</dd>
        </>
      )}
      <dt>Shipping</dt>
      <dd>{totals.shipping === 0 ? 'Free' : formatMoney(totals.shipping)}</dd>
      <dt>Total</dt>
      <dd>{formatMoney(totals.total)}</dd>
    </dl>
  )
}
`

const DESIGN = `# Checkout design

One page, three steps. A step opens when the one before it is complete.

\`\`\`mermaid
flowchart LR
  C[Cart totals] --> A[Address] --> P[Payment] --> D((Done))
  P -->|card refused| P
\`\`\`

## Rules

- All amounts are in **cents**. Never use a float for money.
- Shipping is free from $50, *after* the discount.
- The address form works with the keyboard alone.

| Step | File | State |
|---|---|---|
| Totals | \`CartTotals.tsx\` | done |
| Address | \`AddressForm.tsx\` | in work |
| Payment | \`PaymentStep.tsx\` | next |

> Open question: do we keep the invoice for companies only?
`

const FILES: Record<string, string> = {
  'README.md': '# Lumen web\n\nThe shop of Lumen: catalog, cart and checkout.\n\n## Start\n\n```sh\nnpm ci\nnpm run dev\n```\n\n| Part | Folder | Owner |\n|---|---|---|\n| Catalog | `src/catalog` | search |\n| Checkout | `src/checkout` | payments |\n\n> Prices are in cents. Never use a float for money.\n',
  'package.json': '{\n  "name": "lumen-web",\n  "private": true\n}\n',
  'src/checkout/CartTotals.tsx': CART,
  'src/checkout/AddressForm.tsx': 'export function AddressForm() {\n  return null\n}\n',
  'src/checkout/PaymentStep.tsx': 'export function PaymentStep() {\n  return null\n}\n',
  'src/checkout/__tests__/cartTotals.test.ts': "import { cartTotals } from '../CartTotals'\n",
  'src/catalog/ProductGrid.tsx': 'export const ProductGrid = () => null\n',
  'src/catalog/SearchBox.tsx': 'export const SearchBox = () => null\n',
  'src/lib/money.ts': "export const formatMoney = (cents: number) => `$${(cents / 100).toFixed(2)}`\n",
  'src/types.ts': 'export interface CartLine { price: number; quantity: number }\nexport interface Discount { rate: number }\n',
  'docs/checkout-design.md': DESIGN,
}

const task = (parent: string | null, state: string, title: string, extra: object = {}) => ({
  parent, depends: [], state, workset: 'active', title, description: title, acceptCriteria: ['Works on a phone and a desktop', 'Tests pass'], worktree: null, ...extra,
})
const TASKS = {
  checkout: task(null, 'running', 'One-page checkout'),
  'cart-totals': task('checkout', 'done', 'Cart totals with discounts and free shipping', { estimate: '1d' }),
  'address-form': task('checkout', 'running', 'Address form with autocomplete', { estimate: '2d', depends: ['cart-totals'], worktree: 'address-form' }),
  'payment-step': task('checkout', 'ready', 'Payment step: card, wallet, invoice', { estimate: '3d', depends: ['address-form'] }),
  'checkout-e2e': task('checkout', 'ready', 'End-to-end tests of the complete checkout', { estimate: '1d', depends: ['payment-step'] }),
  search: task(null, 'running', 'Search that forgives typing errors'),
  'search-index': task('search', 'running', 'Build the search index', { estimate: '2d' }),
  'search-ranking': task('search', 'blocked', 'Rank by sales of the last 30 days', { estimate: '1d', depends: ['search-index'] }),
  'search-ui': task('search', 'ready', 'Results while you type', { estimate: '2d', depends: ['search-index'] }),
  'perf-budget': task(null, 'ready', 'Performance budget of 170 kB for the first page', { estimate: '1d' }),
  'design-tokens': task(null, 'ready', 'Design tokens for the new brand', { workset: 'backlog', estimate: '2d' }),
}

function repo(name: string, files: Record<string, string>, tasks?: object): string {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), fixturePrefix('proj'))))
  writeFileSync(join(parent, FIXTURE_MARKER), '')
  const root = join(parent, name)
  mkdirSync(root)
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'config', 'user.email', 'design@example.com')
  git(root, 'config', 'user.name', 'design')
  const all = tasks ? { ...files, '.yaco/plan/tasks/tasks.json': JSON.stringify(tasks, null, 2) } : files
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  writeFileSync(join(root, '.gitignore'), '.yaco/\n')
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'Start')
  return root
}

/** A log with one request of the user, which gives the row its summary. */
function seedLog(provider: 'claude' | 'codex', id: string, cwd: string, prompt: string, reply: string): void {
  const log = provider === 'claude'
    ? join(serverHome(), '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9-]/g, '-'), `${id}.jsonl`)
    : join(serverHome(), '.codex', 'sessions', '2026', '12', '23', `rollout-2026-12-23T09-00-00-${id}.jsonl`)
  mkdirSync(dirname(log), { recursive: true })
  writeFileSync(log, toLines([...RECORDS[provider].user(0, prompt), ...RECORDS[provider].assistant(1, reply)]))
}

const SCREEN = [
  '\x1b[36m●\x1b[0m Build the search index, then compare it with the old one.', '',
  '\x1b[2m•\x1b[0m Ran \x1b[35mnpm run index -- --all\x1b[0m',
  '  \x1b[2m└\x1b[0m 48,210 products read in 6.4 s',
  '    index: 11.8 MB, 212,904 terms', '',
  '\x1b[2m•\x1b[0m Edited \x1b[34msrc/catalog/index/tokens.ts\x1b[0m (\x1b[32m+18\x1b[0m \x1b[31m-6\x1b[0m)',
  '    \x1b[2m41\x1b[0m  \x1b[31m-  return word.toLowerCase()\x1b[0m',
  '    \x1b[2m41\x1b[0m  \x1b[32m+  return stem(fold(word))\x1b[0m',
  '    \x1b[2m42\x1b[0m  \x1b[32m+  // "lampe" and "lamp" are one term\x1b[0m', '',
  '\x1b[2m•\x1b[0m Ran \x1b[35mnpx vitest run src/catalog\x1b[0m',
  '  \x1b[2m└\x1b[0m \x1b[32m✓\x1b[0m 34 tests passed (2.1 s)', '',
  '  Recall rises from \x1b[33m0.81\x1b[0m to \x1b[32m0.94\x1b[0m on the 500 real queries.', '',
  '\x1b[36m◦\x1b[0m Working \x1b[2m(2m 14s • esc to interrupt)\x1b[0m', '',
  '\x1b[1m›\x1b[0m \x1b[2mAsk anything\x1b[0m', '',
  '  \x1b[36mgpt-6.3-astra medium\x1b[0m \x1b[2m·\x1b[0m 81% left \x1b[2m·\x1b[0m \x1b[32mlumen-web\x1b[0m',
].join('\r\n')

/** The color codes that Claude Code uses in its light theme. */
const CLAUDE_SCREEN = [
  '\x1b[48;5;254;38;5;16m> Write the release notes of 4.2 from the merged work          \x1b[0m', '',
  '\x1b[38;5;16m●\x1b[0m I read the 14 merged changes first.', '',
  '\x1b[38;5;28m●\x1b[0m \x1b[1mBash\x1b[0m(git log --oneline v4.1..main)',
  '  \x1b[38;5;240m⎿  14 commits, 3 with a change of the API\x1b[0m', '',
  '\x1b[38;5;28m●\x1b[0m \x1b[1mUpdate\x1b[0m(\x1b[38;5;27mdocs/release-4.2.md\x1b[0m)',
  '      12 \x1b[48;5;224;38;5;236m-  Prices are rounded per line                    \x1b[0m',
  '      12 \x1b[48;5;195;38;5;236m+  Prices are rounded once, on the total          \x1b[0m', '',
  '\x1b[38;5;124m●\x1b[0m \x1b[1mBash\x1b[0m(npm run docs:check)',
  '  \x1b[38;5;124m⎿  Error: 1 dead link\x1b[0m', '',
  '\x1b[33m✻ Working…\x1b[0m \x1b[38;5;245m(38s · esc to interrupt)\x1b[0m', '',
  '\x1b[38;5;245m────────────────────────────────────────────────────────────\x1b[0m',
  '> ',
  '\x1b[38;5;245m────────────────────────────────────────────────────────────\x1b[0m',
  '  \x1b[38;5;240mlumen-web (main)  Opus 5.6  71% left\x1b[0m   \x1b[38;5;124mbypass permissions on\x1b[0m',
].join('\r\n')

const SCREENS = { 'w-search-index': SCREEN, 'release-notes': CLAUDE_SCREEN }

export interface World { main: FixtureProject; dispose: () => Promise<void> }

export async function buildWorld(request: APIRequestContext): Promise<World> {
  const home = requireEphemeralHome()
  const root = repo('lumen-web', FILES, TASKS)
  const names: [string, string][] = [
    ['lumen-web', root],
    ['atlas-api', repo('atlas-api', { 'README.md': '# Atlas\n' })],
    ['infra', repo('infra', { 'README.md': '# Infra\n' })],
    ['payments-ledger-migration-2026', repo('payments-ledger-migration-2026', { 'README.md': '# Ledger\n' })],
    ['notes', repo('notes', { 'README.md': '# Notes\n' })],
  ]
  for (const [name, path] of names) await request.post('/api/projects', { data: { name, path } })
  const pathOf = Object.fromEntries(names)

  git(root, 'worktree', 'add', '-q', '-b', 'task/address-form', '.yaco/worktrees/address-form')
  git(root, 'worktree', 'add', '-q', '-b', 'task/search-index', '.yaco/worktrees/search-index')
  const address = join(root, '.yaco/worktrees/address-form')
  const index = join(root, '.yaco/worktrees/search-index')

  const session = (project: string, handle: string, prompt: string, opts: Partial<SeedSessionOpts> & Pick<SeedSessionOpts, 'status'>, minutes: number, reply = 'Done.') => {
    const provider = (opts.provider ?? 'claude') as 'claude' | 'codex'
    const sessionPath = opts.sessionPath ?? pathOf[project]
    const statusEnteredAt = ago(minutes)
    seedLog(provider, `seed-${handle}`, sessionPath, prompt, reply)
    seedSession({ handle, sessionPath, spawnedBy: 'user:web', statusEnteredAt, ...opts })
    if (opts.status === 'idle' && opts.spawnedBy !== 'agent') seedSessionIdleEvent(project, handle, statusEnteredAt)
  }
  const L = 'lumen-web'
  session(L, 'lead-checkout', 'Lead the one-page checkout: split it, start the workers, review and merge', { status: 'processing' }, 42)
  session(L, 'w-address-form', 'Address form with autocomplete, keyboard first', { status: 'blocked', blockReason: 'permission', notice: 'Bash: npm install @lumen/address-data@2', spawnedBy: 'agent', parentSession: 'lead-checkout', sessionPath: address }, 3)
  session(L, 'r-cart-review', 'Review the cart totals: rounding, discounts, free shipping', { status: 'idle', provider: 'codex', spawnedBy: 'agent', parentSession: 'lead-checkout' }, 12)
  session(L, 'pricing-copy', 'Write the text of the pricing page in three lengths', { status: 'blocked', blockReason: 'question', notice: 'Which tone do you want for the headline: plain, warm or bold?' }, 8)
  session(L, 'fix-flaky-login-e2e-on-safari-and-firefox', 'The login test fails one time in ten on Safari and Firefox. Find the cause and fix it.', { status: 'idle', notice: 'Fixed: the test clicked before the form was ready. 200 runs, no failure.' }, 17)
  session(L, 'perf-budget', 'Bring the first page below 170 kB', { status: 'crashed', exitCode: 137 }, 25)
  session(L, 'docs-refresh', 'Update the checkout docs after the change of the steps', { status: 'idle', provider: 'codex', notice: 'The docs match the code. Two old pages are gone.' }, 34)
  session(L, 'release-notes', 'Keep the release notes of 4.2 up to date', { status: 'idle', spawnedBy: 'agent' }, 190)
  session(L, 'image-pipeline', 'Compare AVIF and WebP for the product pictures', { status: 'idle', provider: 'codex', spawnedBy: 'agent' }, 300)
  session(L, 'ask-tax-rules', 'How do we round tax for each line?', { status: 'idle', spawnedBy: 'agent' }, 1500)
  session('atlas-api', 'rate-limits', 'Add rate limits to the public routes', { status: 'processing', provider: 'codex' }, 5)
  session('atlas-api', 'openapi-sync', 'Keep the OpenAPI file and the routes the same', { status: 'idle' }, 22)
  session('infra', 'renew-certs', 'Renew the certificates before January', { status: 'blocked', blockReason: 'permission', notice: 'Bash: terraform apply -target=module.certs' }, 6)
  session('payments-ledger-migration-2026', 'ledger-backfill', 'Fill the new ledger from the old tables', { status: 'processing' }, 80)

  // SHOTS_MANY: 25 sessions in the project.
  if (process.env.SHOTS_MANY) {
    for (let i = 0; i < 12; i++) {
      session(L, `${['catalog-facets', 'order-mails', 'ledger-export'][i % 3]}-${i + 1}`, 'Find out why the numbers of the weekly report differ from the shop, then fix the cause', { status: i < 4 ? 'processing' : 'idle', spawnedBy: 'agent' }, 30 + i * 70)
    }
  }

  // The two sessions with a terminal picture.
  session(L, 'w-search-index', 'Build the search index, then compare it with the old one', { status: 'processing', provider: 'codex', sessionPath: index }, 2)
  for (const [name, text] of Object.entries(SCREENS)) {
    const screen = join(home, `${name}.txt`)
    writeFileSync(screen, text)
    execFileSync('tmux', ['new-session', '-d', '-s', name, '-x', '110', '-y', '40', 'sh', '-c', `stty -echo; while :; do clear; cat '${screen}'; read -r _; done`])
    execFileSync('tmux', ['set-option', '-t', name, 'status', 'off'])
  }
  // The attach resizes the pane; an Enter then draws it again.

  // The two sessions with a real chat.
  const project: FixtureProject = { name: L, path: root, dispose: async () => undefined }
  const chat = new FakeSession(project, 'claude', 'w-cart-totals')
  chat.cwd = root
  chat.write('user', 'Add the discount and the free shipping to the cart totals. Shipping is free from $50, after the discount.')
  chat.write('assistant', 'I look at the totals and their tests first.')
  chat.write('run', 'rg -n "subtotal|shipping" src/checkout', 'src/checkout/CartTotals.tsx:6:  const subtotal = …\nsrc/checkout/CartTotals.tsx:8:  const shipping = …')
  chat.write('run', 'npx vitest run src/checkout', '✓ 12 tests passed')
  chat.write('edit', join(root, 'src/checkout/CartTotals.tsx'), '  const shipping = subtotal >= 5000 ? 0 : 490', '  const shipping = subtotal - discount >= 5000 ? 0 : 490')
  chat.write('assistant', 'The limit for free shipping used the price **before** the discount. Now it uses the price after it:\n\n- a cart of $52 with 10% off is $46.80, so shipping is `$4.90`\n- a cart of $60 with 10% off is $54.00, so shipping is free\n\n```ts\nconst discount = Math.round(subtotal * rate)\nconst shipping = subtotal - discount >= 5000 ? 0 : 490\n```\n\n| Cart | Discount | Shipping | Total |\n|---|---|---|---|\n| $52.00 | $5.20 | $4.90 | $51.70 |\n| $60.00 | $6.00 | Free | $54.00 |\n\nThe change is in `src/checkout/CartTotals.tsx`.')
  chat.write('turnEnd', 154_000)
  chat.write('user', 'Good. Add tests for both carts, and one for a discount of 100%.')
  chat.write('run', 'npx vitest run src/checkout', 'FAIL  cartTotals > discount of 100%\nexpected 490 to be 0', true)
  chat.write('assistant', 'A discount of 100% gives a total of $4.90 for shipping only. I think that is right for a gift card, but the text of the page says "free". I keep the rule and change the text.')
  chat.write('edit', join(root, 'src/checkout/__tests__/cartTotals.test.ts'), "it('is free')", "it('asks only for shipping when the discount is 100%')")
  chat.write('run', 'npx vitest run src/checkout', '✓ 15 tests passed')
  chat.write('answer', 'All 15 tests pass. The three new ones cover both carts and the discount of 100%.', { model: 'claude-opus-5-6', effort: 'medium', used: 290_000, window: 1_000_000, bypass: false })
  chat.setStatus('processing', { spawnedBy: 'agent', parentSession: 'lead-checkout' })
  chat.hook('UserPromptSubmit', 'T')
  chat.run('T', 'npm run lint -- src/checkout')

  const asks = new FakeSession(project, 'claude', 'migrate-node-24')
  asks.cwd = root
  asks.write('user', 'Move the build to Node 24 and tell me what breaks.')
  asks.write('run', 'node --version', 'v22.11.0')
  asks.write('answer', 'Two packages need a new version. I ask before I change the lock file.', { model: 'claude-opus-5-6', effort: 'medium', used: 120_000, window: 1_000_000, bypass: false })
  asks.request({ kind: 'command', command: 'npm install sharp@0.35 esbuild@0.28 --save-exact', description: 'Install the versions that support Node 24' })

  mkdirSync(join(home, 'ui-state'), { recursive: true })
  await request.put(`/api/ui-state/pinned-sessions?project=${L}`, { data: { sessions: ['release-notes'] } })

  // Changes of the checkout.
  writeFileSync(join(root, 'src/checkout/CartTotals.tsx'), CART.replace('subtotal - discount >= 5000', 'subtotal - discount >= FREE_FROM').replace('/** The totals', 'const FREE_FROM = 5000\n\n/** The totals'))
  appendFileSync(join(root, 'docs/checkout-design.md'), '\nShipping is free from $50, after the discount.\n')
  writeFileSync(join(root, 'src/checkout/GiftCard.tsx'), 'export const GiftCard = () => null\n')

  return { main: project, dispose: async () => { chat.dispose(); asks.dispose(); for (const name of Object.keys(SCREENS)) execFileSync('tmux', ['kill-session', '-t', `=${name}`]) } }
}
