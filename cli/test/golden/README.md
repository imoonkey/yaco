# Golden matrix

Frozen CLI observable baseline: exit code, stdout, stderr, and durable
`$YACO_HOME` state for every case in `cases.ts`, captured against the hermetic
sandbox in `fixture.ts`.

```bash
node test/golden/capture.ts --out test/golden/matrix.json
```

`golden.test.ts` captures again and compares with `matrix.json` byte for byte. The
matrix is runtime- and machine-independent. It records the `casesDigest`, so a change
of `cases.ts` requires a recapture.

Recapture `matrix.json` in the same commit when an observable changes on purpose, and
say in the message which cases moved and why.

`install-dry-run-json` plans one action per shipped skill, so **adding or removing
a skill under `agent-config/global/skills/` requires a recapture** — an honest
coupling: the plan is the skill list.
