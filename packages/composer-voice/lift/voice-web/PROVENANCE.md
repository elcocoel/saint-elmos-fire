# Provenance

From Saint Elmo Systems: `package.json`, `src/` and `test/`, byte for byte except a few files Fire has changed since.
One of them is `test/capture-recovery.test.mjs`: it imports the shipped microphone,
`../src/shared/voice-web/mic-bus.ts`, not `src/mic-bus.ts` here.

There are no per-file provenance headers on purpose: the package's own
`test/package-boundary.test.mjs` forbids product vocabulary in `src/**` even in
comments, so this file carries the provenance instead.

```sh
npm run test:voice-web   # from the repo root; tsx resolves the shipped tree's extensionless imports
```

Fire's page does not use this package. It builds `../src/shared/voice-web/`. `src/` here is the original copy,
kept for comparison and for the tests that still import it.
