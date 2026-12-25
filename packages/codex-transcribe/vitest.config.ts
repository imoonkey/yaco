import { defineConfig } from 'vitest/config'

export default defineConfig({ test: { globalSetup: ['../../cli/test/run-tmpdir.setup.ts'] } })
