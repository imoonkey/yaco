import { defineConfig } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { e2eTmuxDir, resolveDevPorts } from './e2ePorts'

// e2e runs ISOLATED by default: its own port + an ephemeral YACO_HOME, never the
// real ~/.yaco. Crucially, the isolated server serves the PRODUCTION BUILD of
// the UI (static dist) + /api + /ws on one port — no vite-dev, so there is no
// per-request module compilation to contend under load (the cause of flaky
// timeouts on a busy machine). Build cost is paid once at startup.
//
// Escape hatch `E2E_REUSE=1`: run against the live dev server (vite 5173 + api
// 3001, real ~/.yaco) for interactive debugging; global-teardown then prunes
// leftover test fixtures from the real registry.
//
// `E2E_SKIP_BUILD=1`: reuse an existing dist-e2e instead of rebuilding — fast
// local iteration when the UI hasn't changed.
const { ui: UI_PORT, api: API_PORT, yacoHome } = resolveDevPorts({ e2e: true })
const isolated = yacoHome !== null

// Isolated → the API server serves the UI too, so target IT. Reuse → vite.
const BASE_URL = `http://127.0.0.1:${isolated ? API_PORT : UI_PORT}`

// e2e builds into its OWN dist so it never clobbers ../server/ui (which
// `npm run start:app` serves). Absolute path for the server's YACO_UI_DIST.
const E2E_UI_DIST = fileURLToPath(new URL('./dist-e2e', import.meta.url))

const apiServerEnv: Record<string, string> = {
  WORKFLOW_PORT: String(API_PORT),
  NODE_OPTIONS: process.env.NODE_OPTIONS ?? '', // Without the change below.
  // Never start the messaging channels in e2e: they launch headless Chromes
  // (puppeteer) that orphan when Playwright kills the server and pile up. Disable
  // Channels are off by default: they read ${YACO_HOME}/channels/enabled.json,
  // and each run gets a throwaway YACO_HOME where that file does not exist.
}

// The six workers inherit this. With a small young generation each one holds about half
// the memory, and the run takes the same time.
process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --max-semi-space-size=2`

// The isolated server runs THIS checkout's CLI, and its provider homes and
// provider CLIs are hermetic: HOME (session logs) and CLAUDE_CONFIG_DIR /
// CODEX_HOME (logins) live inside the ephemeral home, and `claude` / `codex` resolve to tests/e2e/provider-bin
// stubs (plus a `security` that never reads the macOS keychain), so no spec
// can read or switch the real logins.
const CLI_LAUNCHER = fileURLToPath(new URL('../../cli/bin/yaco.mjs', import.meta.url))
const PROVIDER_BIN = fileURLToPath(new URL('./tests/e2e/provider-bin', import.meta.url))
if (yacoHome) {
  // A tmux server of its own: the default one hosts the user's sessions, and a
  // crash or a leak there ends them. The specs and the server inherit this
  // environment; TMUX would override it.
  process.env.TMUX_TMPDIR = e2eTmuxDir(yacoHome)
  delete process.env.TMUX
  delete process.env.TMUX_PANE
  mkdirSync(process.env.TMUX_TMPDIR, { recursive: true, mode: 0o700 })
  apiServerEnv.YACO_HOME = yacoHome
  apiServerEnv.YACO_LISTEN_ADDRESS = '127.0.0.1'
  apiServerEnv.HOME = `${yacoHome}/home`
  apiServerEnv.XDG_DATA_HOME = '' // The trash is then below HOME.
  apiServerEnv.YACO_UI_DIST = E2E_UI_DIST
  apiServerEnv.YACO_PATH = CLI_LAUNCHER
  apiServerEnv.CLAUDE_CONFIG_DIR = `${yacoHome}/providers/claude`
  apiServerEnv.CODEX_HOME = `${yacoHome}/providers/codex`
  // The server also reads `app/server/.env` of the checkout, and a set name wins over it.
  apiServerEnv.GROQ_API_KEY = ''
  apiServerEnv.YACO_ALLOWED_HOSTNAMES = ''
  apiServerEnv.PATH = `${PROVIDER_BIN}:${process.env.PATH ?? ''}`
}

// Isolated mode boots its OWN server; reuse mode reuses the dev servers.
const reuseExistingServer = !isolated

// Isolated command: build the static UI into dist-e2e (served by the server),
// wipe the ephemeral home (web servers start before globalSetup, so preclean
// here), then boot. A static build has no per-request compilation, so it stays
// responsive under load — the fix for vite-dev's flaky timeouts. Build dominates
// startup → allow time. `import.meta.env.DEV` is false in a build, so dev-only
// test hooks are opt-in at build time; the E2E-only voice capture seam is enabled
// here without entering ordinary production builds. The preclean reads YACO_HOME from the env (not
// a shell-interpolated path) and validates it before any rm.
const buildStep = isolated && !process.env.E2E_SKIP_BUILD
  ? 'npm --prefix ../../cli run build:bundle && VITE_YACO_E2E_FAKE_CAPTURE=1 npx vite build --outDir dist-e2e && '
  : ''
// `development` resolves the workspace packages to their source, as `npm start` does,
// so the server needs no build of them and never runs an old one.
const startServer = 'node --conditions=development --import tsx ../server/src/index.ts'
const apiCommand = isolated
  ? `${buildStep}node tests/e2e/preclean.mjs && ${startServer}`
  : startServer

const apiServer = {
  command: apiCommand,
  env: apiServerEnv,
  url: `http://127.0.0.1:${API_PORT}/api/health`,
  reuseExistingServer,
  timeout: isolated ? 180_000 : 30_000,
}

// Only reuse mode needs a separate vite dev server (proxying /api to our API
// port); isolated mode serves the built UI straight from the API server.
const webServer = isolated
  ? [apiServer]
  : [
      apiServer,
      {
        command: `npx vite --port ${UI_PORT}`,
        env: { VITE_PROXY_API_PORT: String(API_PORT) },
        url: BASE_URL,
        reuseExistingServer,
        timeout: 30_000,
      },
    ]

const browserName = process.env.E2E_BROWSER ?? 'chromium'
if (browserName !== 'chromium' && browserName !== 'webkit') throw new Error(`E2E_BROWSER is chromium or webkit, not "${browserName}"`)

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.spec.ts',
  timeout: 60_000,
  // The static server handles concurrency well, but /api is one process and the
  // box is often busy — two retries absorb the rare transient contention blip.
  retries: 2,
  // Hermetic specs (own fixtures + isolated YACO_HOME) → run FILES in parallel.
  // The built UI removes the vite-dev compile bottleneck, so workers can be
  // higher than dev-mode allowed; tune with E2E_WORKERS.
  workers: process.env.E2E_WORKERS ? Number(process.env.E2E_WORKERS) : 6,
  globalSetup: './tests/e2e/global-setup.ts',
  globalTeardown: './tests/e2e/global-teardown.ts',
  use: {
    baseURL: BASE_URL,
    headless: true,
    actionTimeout: 10_000,
    screenshot: 'only-on-failure',
    trace: 'on-first-retry',
  },
  projects: [{ name: browserName, use: { browserName } }],
  webServer,
  outputDir: './test-results',
  reporter: [['list'], ['html', { open: 'never', outputFolder: './playwright-report' }]],
})
