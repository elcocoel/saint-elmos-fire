# Release tools

Every release ships four payloads (mac-arm64, win-x64, linux-x64, linux-arm64) built from one commit, never a working tree, and the maintainers publish them on the [releases page](https://github.com/elcocoel/fire-releases/releases). Payloads are signed; the shells verify them before they install one. Signing needs the maintainers' keys, so a checkout can build and check everything here but publish nothing.

The gate (`tools/check.sh`) runs two of these on every change: `check_platform_data.py` and `check_platform_boundary.py`.

| Tool | What it does |
|---|---|
| `stage.sh` | Builds and signs the four payloads from a clean export of one commit (the alpha edition unless `FIRE_EDITION` says otherwise) |
| `apply_edition.py` | Makes an assembled payload one edition: stamps it and leaves every dev-only file out (`engine/fire_engine/editions.json`) |
| `candidate.cjs` | One release candidate: four payloads from one commit and one sequence, checked against the last release |
| `committed-sources.sh` | Refuses when the release tooling or the lock files here differ from the release commit |
| `verify-mac.sh`, `verify-mac.swift` | The released Mac update code takes the new payload from the active one |
| `verify-desktop.sh`, `verify-desktop.cjs` | The released desktop updater on each target: the feed, a retry after a failed download, a staged restart |
| `smoke.sh`, `smoke.py` | The compiled engine boots from the Mac payload in a scratch home |
| `package-desktop.sh` | Windows and Linux installers from a clean export of a commit |
| `release-frame.sh` | The Mac app's frame: build, sign, notarize, DMG and appcast, when the shell changes |
| `voice-packs.py` | Stages the voices Fire ships, one clip of each Kitten voice, as one archive and its manifest |
| `runtime_sizes.py` | Measures what each speech environment downloads, per platform |
| `check_platform_data.py` | Fails when what differs between platforms is not stated for every platform |
| `check_platform_boundary.py`, `platform_boundary.cjs` | Fails when feature code checks the operating system itself |
| `check_connected_updates.py` | Fails when a connected app's launch stops carrying its update policy |
| `check_orca_live.py` | Checks the Mac payload's Orca client against an installed Orca and a throwaway server |
| `check_ios_ipa.py` | Refuses an iPhone and iPad build a target device can't install (`--devices`) |
| `guards.json` | The limits a release candidate must keep |

The tests are in `tests/` (`node --test tools/release/tests/`).
