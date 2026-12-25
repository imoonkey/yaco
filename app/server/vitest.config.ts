import { configDefaults, defineConfig } from 'vitest/config'

/** Files that compare times: other test files beside them change the result. */
const TIMING = ['src/routes/__tests__/tasks-read-starvation.test.ts']

/** `unit` and `integration` are one directory apart: everything under `test/integration/`
 *  needs the packages actually built, packed and installed, everything else
 *  runs against the source tree. Same split `cli/vitest.config.ts` draws, for
 *  the same reason — one suite is seconds of assertions, the other is minutes
 *  of npm and native compilation, and a developer should be able to run the
 *  first without paying for the second.
 */
export default defineConfig({
  test: {
    globalSetup: ['../../cli/test/run-tmpdir.setup.ts'],
    projects: [
      {
        test: {
          name: 'unit',
          setupFiles: ['../../cli/test/hermetic-env.setup.ts', '../../cli/test/real-home-guard.setup.ts'],
          // Tests sit beside their subject in `src/**/__tests__/` and, for a
          // few older ones, in `test/`.
          include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
          testTimeout: 60_000, // A runner of GitHub can need much longer than a desktop.
          hookTimeout: 60_000,
          exclude: [...configDefaults.exclude, 'test/integration/**', ...TIMING],
        },
      },
      {
        test: {
          name: 'timing',
          setupFiles: ['../../cli/test/hermetic-env.setup.ts', '../../cli/test/real-home-guard.setup.ts'],
          include: TIMING,
          sequence: { groupOrder: 1 }, // After all files of `unit`.
        },
      },
      {
        test: {
          name: 'integration',
          include: ['test/integration/**/*.test.ts'],
          // A clean-prefix `npm install` compiles node-pty from source on
          // Linux; the packing step ahead of it runs a full UI build.
          testTimeout: 900_000,
          hookTimeout: 900_000,
          // These files pack the workspaces, and `prepack` deletes and rebuilds
          // `dist/` and `ui/` under any sibling doing the same.
          fileParallelism: false,
        },
      },
    ],
  },
})
