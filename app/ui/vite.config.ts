import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv, type Connect, type PluginOption } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import compression from 'compression'
import { resolveDevPorts } from './e2ePorts'
import { compressDist } from './scripts/compress-dist'

// Worktree-isolated dev ports (main checkout → 5173 / 3001 unchanged).
const { ui: UI_PORT, api: API_PORT } = resolveDevPorts()

// The /api + /ws proxy target. e2e runs an isolated API server on a different
// port and injects VITE_PROXY_API_PORT so this dev server proxies to THAT server
// (the isolated YACO_HOME) instead of the real dev server on 3001.
const PROXY_API_PORT = process.env.VITE_PROXY_API_PORT
  ? Number(process.env.VITE_PROXY_API_PORT)
  : API_PORT

// Host headers the dev server accepts beyond localhost, so the UI can be reached
// over a LAN or tailnet name. Same variable and syntax the API server uses for its
// origin check (`app/server/src/lib/origin.ts`): comma-separated, a leading dot
// allows a domain. Entries are lowercased and validated the same way — Vite's
// comparison is case-sensitive, and a bare `.` would match any hostname carrying
// the DNS root dot (`evil.example.`).
const ALLOWED_HOSTS = (process.env.YACO_ALLOWED_HOSTNAMES ?? '')
  .split(',')
  .map(s => s.trim().toLowerCase())
  .filter(s => s && (!s.startsWith('.') || (s.length > 1 && !s.includes('..'))))

// The variable of the API server, from the environment or from the `.env` of that server.
// Without it only this computer reaches the dev server: it serves and runs source files.
const LISTEN_ADDRESS = loadEnv('development', fileURLToPath(new URL('../server', import.meta.url)), 'YACO_LISTEN_ADDRESS').YACO_LISTEN_ADDRESS || '127.0.0.1'
// Not a URL: the proxy cannot resolve an IPv6 address in brackets.
const API_TARGET = {
  protocol: 'http:',
  host: ['0.0.0.0', '::'].includes(LISTEN_ADDRESS) ? 'localhost' : LISTEN_ADDRESS,
  port: PROXY_API_PORT,
}

// Self-hosted VAD assets removed: the voice path now records with the native
// MediaRecorder (src/hooks/voiceCapture.ts) and no longer ships a neural VAD.

const devGzip = (): PluginOption => ({
  name: 'dev-gzip',
  apply: 'serve',
  configureServer(server) {
    const mw = compression({
      threshold: 512,
      filter: (req, res) => {
        const ct = res.getHeader('content-type')
        if (typeof ct === 'string' && ct.includes('text/event-stream')) return false
        return compression.filter(req, res)
      },
    })
    server.middlewares.use(mw as Connect.NextHandleFunction)
  },
})

// Precompressed .br/.gz siblings for the server's `pickEncoding` negotiation.
// A plugin, not a post-build npm step, so `vite build --watch` compresses too.
// It follows the resolved outDir rather than naming one: e2e overrides it with
// `--outDir dist-e2e`, and a hardcoded directory compresses the build nobody is
// serving while the one being served ships uncompressed.
const buildCompress = (): PluginOption => {
  let outDir = ''
  return {
    name: 'compress-dist',
    apply: 'build',
    configResolved: (config) => { outDir = config.build.outDir },
    closeBundle: () => compressDist(outDir),
  }
}

// The files of a worktree are hard links to these: each link made or deleted looks like a change.
const watchWithoutDependencies = (): PluginOption => ({
  name: 'watch-without-dependencies',
  apply: 'build',
  config: ({ build }) => build?.watch ? { build: { watch: { exclude: /[\\/]node_modules[\\/]/ } } } : undefined,
})

export default defineConfig({
  // The built UI ships inside `yaco-app` and the server resolves it from that
  // package's root (`app/server/src/package-root.ts`), so vite writes it there
  // directly. Building into `app/ui/dist` and copying at pack time would leave
  // `build:watch` — a long-running service — writing to a directory nothing
  // serves, since a `&&`-chained copy never runs while a watcher is alive.
  build: {
    outDir: '../server/ui',
    // Vite refuses to empty an outDir outside the project root unless told to,
    // and a stale asset from a previous build is one the SPA's hashed imports
    // no longer reference — dead weight in every tarball after it.
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          // What the first page needs and an app change does not touch keeps its hash,
          // so a browser downloads it once and not for each deploy.
          groups: [{ name: 'vendor', test: /[\\/]node_modules[\\/]|[\\/]seti-\w+\.json$/, tags: ['$initial'] }],
        },
      },
    },
  },
  plugins: [
    react(),
    tailwindcss(),
    devGzip(),
    buildCompress(),
    watchWithoutDependencies(),
  ],
  server: {
    host: LISTEN_ADDRESS,
    port: UI_PORT,
    allowedHosts: ALLOWED_HOSTS,
    headers: { 'X-Frame-Options': 'SAMEORIGIN' },
    warmup: {
      clientFiles: [
        './src/main.tsx',
        './src/App.tsx',
        './src/workspace/WorkspaceScreen.tsx',
      ],
    },
    proxy: {
      '/api': { target: API_TARGET, headers: { host: 'localhost' } },
      '/ws': {
        target: API_TARGET,
        ws: true,
      },
    },
  },
})
