# Scratch Orca for Fire

```sh
SCRATCH_ORCA_CODEX=fixture tools/scratch-orca.sh up
tools/scratch-orca.sh status   # URLs, PIDs and the isolation proof
tools/scratch-orca.sh check    # isolation proof only
tools/scratch-orca.sh run CMD  # run CMD with a clean environment after the proof, inside the fence
tools/scratch-orca.sh fence CMD  # run CMD inside the fence with your own environment (no world needed)
tools/scratch-orca.sh down     # stop this world's processes: its engine and orcad, and everything they started
                               # (the terminal daemon, agent CLIs), matched by the scratch HOME
```

State lives in the git-ignored `.gate/scratch-orca/`. Set `SCRATCH_ORCA_DIR`
to give each worker its own world. Run `up` and `down` with the same value.

## What `up` prepares

- It never runs the installed Orca. It keeps private copy-on-write copies of
  Orca.app (`app/Orca.app`) and of the orcad build of the same version
  (`orcad/`), refreshed when the installed versions change, and starts the
  copied orcad headless with a private HOME and profile. An updated Orca makes
  its orcad build only when it first serves; until then the copy's own
  serve-runtime selection makes it in `orcad-build/`, with the pinned Node copied
  in so nothing downloads. A `package.json` beside the copies says CommonJS, as
  this repo's says module. After the change below, the copy's `.version` names
  the changed build, which 1.4.291 checks at start. orcad looks for an installed Orca at
  `/Applications/Orca.app` to host its browser, with no setting to change it.
  That host is Orca.app's Electron serve mode, which shows in the Dock and runs
  Orca's updater, so the copied build names a path that doesn't exist there and
  the world runs no browser host; `up` refuses a build where that path isn't
  found exactly once. The pairing offer is in `pairing/serve.out`. The preview Fire engine binds to
  its own free port. It uses the scratch runtime file and state folder.
- It creates and registers the scratch Git repo. The e2e chat harness uses its
  detached `.claude/worktrees/fire-e2e` worktree, so its chats never belong
  to the operator's repo or account. The harness closes its chats at exit and
  keeps its cleanup ledger in the scratch HOME.
- The Codex double's terminal mode (a terminal agent: Fire's "New Terminal
  Agent", `orca agent launch --surface terminal`) is a Codex-shaped CLI: raw
  keys, bracketed paste, history, Ctrl-C and Esc, slash commands, a rollout, and
  Codex's hooks, so Orca learns its session and transcript.
- It gives the scratch HOME private copies of the installed voice packs,
  local model files and receipts, using copy-on-write on APFS. It links
  installed voice interpreters and cached model data for offline use. In a Git
  worktree the assets come from the primary checkout. Set `SCRATCH_ORCA_ASSETS`
  to another prepared checkout if needed. A checkout still needs its own
  `.venv`, web dependencies and Fire build.
- Another app in the checkout names its suites, their ports and what it reads
  from the home folder in its own `apps/<app>/tests/e2e/suites.json`.

## Choosing Codex

`SCRATCH_ORCA_CODEX=fixture` uses a local stdio app-server built on the repo's
Codex test double. It produces deterministic replies and usage limits and
sends a command approval through Orca's ordinary request and response path.
It treats the requested command as text and never executes it. In fixture
mode the e2e harness starts both chat roles with this provider. The suite
still uses the real Orca, Fire, headless Chrome and installed speech models.

The default, `SCRATCH_ORCA_CODEX=stock`, starts the installed CLI in the
scratch profile, signed out. `SCRATCH_ORCA_CODEX_AUTH=copy` is an independent,
stock-only opt-in that copies the real Codex login into that profile. `down`
removes the copy. If the copy refreshes a ChatGPT token first, the original
login may be signed out. Restart the scratch world to change its provider.

## A phone door for the Simulator

`SCRATCH_ORCA_PHONE_PORT=<port>` gives the world's engine a phone door on
127.0.0.1 at that port (never the real Fire's 8851). `POST /api/phone/pair` on
the engine answers a `firephone://pair?...` link for `xcrun simctl openurl`, so
Fire for iPad in a Simulator pairs with the scratch engine, not the user's.

## Running a suite

Build Fire in your checkout, then run a selector command inside the
world. Use a shell for selector lines that start with environment assignments.

```sh
npm run build
tools/scratch-orca.sh run .venv/bin/python -m pytest apps/fire/tests/e2e/test_two_doors.py -q -s -p no:cacheprovider
tools/scratch-orca.sh run /bin/zsh -c 'FIRE_E2E_SCENARIOS=approval .venv/bin/python -m pytest apps/fire/tests/e2e/test_e2e.py -q -s -p no:cacheprovider'
```

Every engine a suite starts takes its environment from `tools/engine_env.py`:
inside a world its live connection runs against the world's offer and copy of
Orca.app; anywhere else live, keeping and the installed Orca.app are off.

Each `run` allocates separate loopback ports for suite fixtures, including
two-door fixtures. `FIRE_SCRATCH_PORT` is the preview engine's port.
Use `run env NAME=value CMD` to override a test setting. `env` prints shell
exports for manual work. It leaves other shell variables in place, so use
`run` for a clean test environment.

For a manual Orca command, use
`tools/scratch-orca.sh run .gate/scratch-orca/app/Orca.app/Contents/Resources/bin/orca ...`
(`run` also exports its path's app as `SCRATCH_ORCA_APP`). The copy's CLI honours the scratch profile. The installed desktop launcher on
PATH forces the real profile. Use headless browsers with audio muted.

## Tests that run Orca's own code

`tools/scratch-orca.sh app` makes the Orca.app copy without starting a world and
prints its path; `prepare` makes both copies `up` runs, also without starting anything. `engine/tests/orca_copy.py` gives it to the tests that run
Orca's code as Node (`test_orca_settings_apply.py`, `test_orca_bundle_exports.py`)
and refuses any app under an Applications folder. The engine tests' setup hides
the installed Orca from every other test.

## The fence

Everything the world starts (orcad, the preview engine, the copy's CLI, every
`run` and `fence` command and all their children) runs under `sandbox-exec`
with `.gate/scratch-orca/fence.sb`, written fresh each time. Inside it:

- the installed Orca.app and Fire.app, the real Orca profile (its socket too),
  and Fire's and Mini-Elmo's folders can't be read, written or run;
- the installed browsers (Chrome, Edge, Brave, Chromium, Arc, Opera, Firefox)
  can't be read or run, and their profiles can't be read or written: tests
  drive Playwright's bundled headless browsers only (`tools/test-browser.mjs`),
  which Playwright starts without Chromium's own sandbox;
- nothing can listen on the real Orca's ports or reach the real Fire's ports.
  Dialing the real Orca's websocket port stays open on purpose: before orcad
  binds a loopback port it dials it, and moves on when something answers. The
  real app listens on every interface, so without that dial a scratch orcad
  would take 127.0.0.1:6768 and with it the app's loopback callers;
- `open`, `osascript`, LaunchServices, the window server and the Dock are
  out of reach, so nothing inside can show a window or a Dock icon;
- setuid programs (`ps`) can't run at all, as in any sandbox.

`fence` writes the fence and proves it loads and keeps the installed Orca out
before running anything. Use it for checks that make their own profile.

## Isolation proof

`up`, `status`, `check` and `run` verify the engine's process environment points
at the scratch HOME and runtime file. The runtime file must name this world's
orcad PID. The proof compares it with the operator runtime's PID and checks
that the scratch engine holds no connection to the operator runtime's endpoints.
The engine's `fire_engine.orca_rpc.runtime_json_path()` gives the explicit
`FIRE_ORCA_RUNTIME` priority over the HOME-relative path.
