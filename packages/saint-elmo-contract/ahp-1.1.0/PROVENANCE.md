# AHP 1.1.0, pinned

A copy of the Agent Host Protocol's machine-readable parts at its 1.1.0 release, so the Saint Elmo contract,
its check and its guide never depend on a moving upstream.

- **Source:** https://github.com/microsoft/agent-host-protocol, tag `spec/v1.1.0`, commit
  `a501ea480fde1adc2675243039cb6195085f4b96` ("release: AHP 1.1.0").
- **Licence:** MIT, Copyright (c) Microsoft Corporation. The licence text is `LICENSE` in this folder and
  covers every file here. JSON can't carry a header, so this note and `LICENSE` stand for it.
- **What was copied, unchanged:**
  - `schema/*.schema.json` ← `schema/` (JSON Schema 2020-12: actions, commands, errors, notifications, state);
  - `test-cases/` ← `types/test-cases/` (`reducers/` 351 cases, `round-trips/` 114, `version-negotiation.json`).
- **The TypeScript library** is `@microsoft/agent-host-protocol@1.1.0` on npm (MIT, no runtime dependencies,
  integrity `sha512-6LXOqqXWGwMtrGxhIquNW9ECDPSHuW4yOpnIrOperBQuVZeRqbbmIGYn6ZZK3Q41/8heOi2LUlP9x9Wrsru3Eg==`).
  The check (`check.mjs`) is bundled from it, so running the check needs nothing installed.
- **Not copied:** the TypeScript sources, the other languages' clients, the docs site. Read them upstream at the
  tag above.

Refresh only when the contract moves to a new AHP version: copy the same two folders from the new tag, update
this note, and re-run the spec check (`../tools/spec_check.py`).
