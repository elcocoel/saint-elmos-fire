# Working in this repository

**What Fire is.** One window and one voice for the user's AI agents. A local Python engine on 127.0.0.1 connects to the agent apps on the machine (Orca, Claude Code, Codex and others), and a web page shows their chats, typed or spoken. Native shells put that page in a window on Mac, Windows and Linux. [ARCHITECTURE.md](ARCHITECTURE.md) is the one-page picture.

**Run it.** Development runs on macOS with Python 3.12 (through `uv`), Node 22 and npm.

```sh
./setup.sh                       # once: the Python venv, the npm workspaces, the page's build
FIRE_NO_OPEN=1 apps/fire/run.sh  # Fire on http://127.0.0.1:8848/, without opening a browser; Ctrl-C stops it
npm run build                    # rebuild the page after changing it
```

Fire does nothing outside its own folder until you press. Two things a press does:

- **Setup's button downloads speech models**: turn detection, a listener and a small voice first. Fire's browser (Chromium, about 200 MB) follows by itself once they are here. `FIRE_BOXES_ADOPT=0` keeps Fire from downloading anything but what you ask for.
- **Connecting Orca starts Orca's own server**, on a Mac with its app closed. That server outlives Fire by design, so the chats in Orca keep working. `FIRE_ORCA_LIVE=0` never starts it. To stop a running one, with Fire and Orca's app closed:

```sh
kill "$(plutil -extract pid raw "$HOME/Library/Application Support/orca/orca-runtime.json")"
```

**Test a change.** Run `./setup.sh` first. The gate takes about 10 minutes and ends with `check: all green`. Run it before you send anything.

```sh
uv pip install --python .venv/bin/python -r engine/requirements-test.txt -c engine/constraints.txt   # once
tools/check.sh                                                              # the gate
.venv/bin/python apps/fire/tests/e2e/suites_for.py --base main --commands   # the end-to-end suites a change needs
apps/mac/scripts/test-shell.sh                                              # the Mac shell's tests (needs Xcode)
```

**Connect an app.** Any app can join by running a small bridge that speaks an open protocol. Start with [the guide](packages/saint-elmo-contract/connect/GUIDE.md), then copy one of the two working examples in [`packages/saint-elmo-contract/connect/examples/`](packages/saint-elmo-contract/connect/examples/). Nothing in Fire's own code has to change.

**Send a change.** [CONTRIBUTING.md](CONTRIBUTING.md). The rules a change keeps are [below](#rules).

## Repository map

| Path | What it holds |
|---|---|
| `engine/fire_engine/` | The engine: a local FastAPI server on 127.0.0.1. Routes, connections, chats, voice boxes, first run, doors |
| `engine/voice/` | The voice pipeline: capture, voice activity, turn taking, Voice ID, speech out |
| `engine/saint_elmo_kit/` | The Python kit a bridge builds on; it imports nothing from `fire_engine` |
| `engine/connections/` | One folder per connected app: Orca, Claude Code, Codex, Copilot, Gemini CLI, Goose, Grok Build (`cursor`), Hermes, Nod, OpenCode, Pi, and agents that speak ACP |
| `engine/tools/` | Speech workers and engine tools |
| `engine/tests/` | The engine's tests (pytest) |
| `apps/fire/` | Fire's page (Vite, React), `run.sh`, and the end-to-end suites in `tests/e2e/` |
| `apps/mac/` | The Mac shell (Swift, WKWebView); `project.yml` for XcodeGen |
| `apps/desktop/` | The Windows and Linux shell (Electron) |
| `apps/ios/` | The iPhone and iPad app: pairs with Fire on the same Wi-Fi and shows its page |
| `packages/` | The page's packages, imported as `@elmo/<package>/…` ([ARCHITECTURE.md](ARCHITECTURE.md) lists them) |
| `packages/composer-voice/lift/` | Code copied from Saint Elmo Systems, Fire's original source |
| `packages/orca-*/lift/` | Orca's code, copied byte for byte under its MIT licence |
| `packages/saint-elmo-contract/` | The contract a bridge speaks: schemas, examples, a self-test |
| `tools/orca-client/` | A small client for Orca's local API, used by some end-to-end suites |
| `tools/release/` | Builds and verifies each platform's payload, and the platform checks the gate runs |
| `tools/ui-gate/` | Pixel checks for UI changes, headless |
| `tools/scratch-orca.sh` | A throwaway Orca for tests, isolated from any installed one |

Local and never committed: `.venv*`, `node_modules/`, `state/`, `engine/models/`, `.gate/`.

## Where to look

| Question | Place |
|---|---|
| What did the engine say? | From source, the terminal. Installed, `engine.log` in `~/Library/Logs/Fire` (Mac), `%LOCALAPPDATA%\Fire\logs` (Windows) or `~/.local/state/Fire/logs` (Linux) |
| Is it up, and what can it hear and speak with? | `curl http://127.0.0.1:8848/api/health` |
| What happens to a spoken turn? | `engine/fire_engine/voice_pipeline.py`, on the parts in `engine/voice/` |
| When does a reply stop because someone speaks? | In the page: `packages/composer-voice/lift/voice-web/src/conversation-session.ts` |
| Which voice does a chat get? | `engine/fire_engine/chat_speech.py` |
| Which models download first? | `engine/fire_engine/boxes/tiers.json`, started by `boxes/routes.py` |

**A new built-in theme** is one JSON file in `engine/fire_engine/themes/`, as 25 of the 30 are ([the format](packages/saint-elmo-contract/connect/THEMES.md)). The other five are written in code, and one more of those touches five files: the theme in `packages/tokens/src/fire/theme-factory/themes/`, `THEMES` in `packages/tokens/src/layer.ts`, `ROSTER_THEMES` in `packages/tokens/src/theme-catalog.ts`, `ROSTER` in `engine/fire_engine/theme_routes.py` and `alpha.themes` in `engine/fire_engine/editions.json`. Then run `node packages/tokens/src/emit.ts`, and `node apps/mac/scripts/splash-themes.mjs` for the launch screen's copy of the colours.

## Checks

`tools/check.sh` runs, in order, and stops at the first failure:

| Step | What it checks |
|---|---|
| generic | `tools/check-generic.mjs`: no home folder path in shipped files |
| boundary | `tools/check-boundary.mjs`: every file is one `.publication-boundary` allows, and none holds a key or a token |
| platform-data | `tools/release/check_platform_data.py`: every platform has an entry or a reason, and every part of the voice loop its entry (one without a time is listed as not known) |
| platform-boundary | `tools/release/check_platform_boundary.py`: feature code never checks the operating system |
| tokens | `packages/tokens/src/emit.ts --check`: tokens fresh, text contrast at least 4.5:1 |
| literals | `tools/ui-gate/check-literals.mjs`: no raw colours, sizes or durations on lines added since `main` |
| spacing | `tools/check-spacing.mjs`: no raw spacing values, no outer margins on a layout's children |
| composer-menu | `tools/check-composer-menu.mjs`: the list over the message box while the user types (`/` commands, `@` files) is drawn only by `packages/ui/src/ComposerMenu.tsx`; no exceptions |
| waste | `tools/check-waste.mjs`: nothing written per pointer move, scroll or key without a frame or a pause |
| settings | `tools/check-settings.mjs`: every settings screen is drawn by the parts in `packages/ui/src/settings` |
| one-choice | `tools/check-one-choice.mjs`: a choice with a standard (appearance; a model with its effort; one of a few, each with a comment) is drawn only by the standard's own component; exceptions in `tools/one-choice.json` with their reasons, a list that only gets shorter |
| contract | `packages/saint-elmo-contract/tools/world_check.py` and its tests: every page, command and catalogue an app brings is one the page can draw |
| orca-* | Each copy of Orca's code against its manifest, its bundle, its typecheck and its tests |
| web-tests | `npm test`: packages and apps |
| voice-web-tests | `npm run test:voice-web` |
| engine-tests | `pytest engine/tests`, minus two tests that read voice models from the machine's disk |

There is no separate linter; the generic, token and literal checks play that part. A check that warns has failed; deprecation warnings from dependencies do not count. The end-to-end suites start the real engine and drive a headless page, so they are not in the gate.

Building the installed apps needs signing keys: [tools/release/README.md](tools/release/README.md). The iPhone app's build and simulator steps are in [apps/ios/README.md](apps/ios/README.md).

## Sources of truth

| What | Where |
|---|---|
| What differs between platforms | `engine/fire_engine/platform_data.json` |
| The platforms Fire builds for | `PLATFORM_KEYS` in `engine/fire_engine/desktop_platform.py`: mac-arm64, win-x64, win-arm64, linux-x64, linux-arm64 |
| Design tokens and themes | `packages/tokens/src/layer.ts` and the theme factory, and the themes in `engine/fire_engine/themes/`; `tokens.generated.css` is generated |
| Voice recognition settings | `engine/config.yaml`, read through `voice/config.py` |
| Voice boxes on offer | `engine/fire_engine/box_catalog.json` |
| Editions | `engine/fire_engine/editions.json`, read through `fire_engine/editions.py` |
| The bridge contract | `packages/saint-elmo-contract/contract.json` and its schemas |
| Copied code | Each `packages/orca-*/lift/` manifest |
| Python and npm pins | `engine/requirements.lock`, `engine/constraints.txt`, `package-lock.json` |

## Rules

- **Every platform at once.** Feature code asks the platform layer (`desktop_platform.py` and its peers, `packages/ui/src/client-platform.ts`) and never checks the operating system itself: no `sys.platform`, `os.name`, `platform.system()`, `process.platform` or `navigator.userAgent` outside it. What differs is data, with an entry for every platform or a reason. A bug found on one platform is checked on the others before it counts as fixed.
- **Detect, don't pin.** Never gate a feature on an exact version of a connected app. Detect what it provides and adapt.
- **Parity.** A connected app works in Fire as it does in itself. Check the app's own code before stating a limit.
- **Tokens.** Use a token, never a raw colour, length or duration. Change tokens in `layer.ts` or a theme, then run `node packages/tokens/src/emit.ts`; never edit `tokens.generated.css` by hand. A line that must keep a raw value says why in a `ui-gate-ok:` comment.
- **Spacing belongs to the container.** A layout sets its gaps once, with the rhythm roles (`--rhythm-label`, `-item`, `-group`, `-section`, `-page`); its children carry no outer margins.
- **Contrast.** Text keeps at least 4.5:1 in every theme, light and dark. The token emitter checks it.
- **Nothing runs that the user does not see.** No work on a pointer move, a scroll or a key without a frame or a pause; state from a stream of events lands once a frame (`@elmo/ui/frame-latest`); storage waits for a pause.
- **Fast at a heavy user's size.** What runs on a chat switch, for every spoken phrase, on a key or on a poll never reads or works out a whole collection again for each item in it: ask once, or keep the answer until what it came from changes. Nothing slow runs on the engine's event loop; it goes to a thread. A change that adds to a collection (voices, themes, chats) is tried with 200 recordings and 600 chats. `engine/tests/test_heavy_user.py` guards it for every change in `engine/`.
- **Speech stays with its chat.** A message being spoken stays with the chat it began in, whatever the user clicks or opens, in any door, until it is sent or discarded.
- **Copied code stays as copied.** Files under a `lift/` folder are not edited.
- **Generic.** Code, prompts and copy say "the user" and "this machine", never a person's name or a home folder.
- **Copy is short.** Names, sizes, states. One plain line per moment.
- **Tests are headless and silent.** Use the bundled Chromium or WebKit and a scratch Orca (`tools/scratch-orca.sh`). Never open windows on the screen, play sound, or use real profiles or logins. An engine a test starts takes its environment from `tools/engine_env.py`. Stop every process you start.
- **One change at a time**, and test what it touches.
