# UI gate

One shared gate for UI work: pixels before and after a change, and the walk on a live Orca (below). Headless bundled Chromium through `playwright-core` only (`tools/test-browser.mjs`); every step is capped.

## Pixel gate

```bash
export NODE_OPTIONS=--max-old-space-size=1024
node tools/ui-gate/gate.mjs --files .gate/<name>/release-files.txt --out .gate/<name>/gate --port 18960   # your files on top of it
node tools/ui-gate/gate.mjs --tree --out .gate/<name>/gate --port 18960                                   # the whole working tree
node tools/ui-gate/gate.mjs --live-vs-live --out .gate/<name>/noise --port 18961                           # noise floor: must be zero
```

- **Baseline:** where this branch left `main` (`--base <commit>` overrides). Baseline and candidate are `git archive` exports in a scratch folder (`--scratch`, default `$TMPDIR/ui-gate`), each built with Vite (`apps/fire`); one fixture engine (`fixture_engine.py`, from the baseline's own engine) serves both pages. The working tree is only read.
- **Candidate:** `--files` lays the listed files (from the tree, or from a snapshot folder with `--files-root`) on the baseline; `--tree` lays every changed or untracked file under `apps/`, `packages/` and the root manifests.
- **Scenes:** `scenarios.json` (copy it, pass `--scenarios`). Viewports 1440×900, 1024×768, 600×900; themes `pitch`, `saint-elmo` and the made theme `blood-guild` (`made-theme.json`), each light and dark; scenes `idle`, `working` (selected pane working) and `split-watched` (another pane working). A scene is `{name, flips, chat, split?, ready?, expect?, allow?}`: `flips` sets fixture chat states (`claude_coord` … in `fixture_engine.py`); `ready` is a DOM precondition the page must meet, or the scene fails loudly; `expect: "identical"` fails on any changed pixel; `allow: [{selector, bottom?, pad?}]` lists the zones a change may fall in (measured in both pages, unioned); a change outside them fails. `--widths`, `--themes`, `--scenes` narrow a run.
- **Still:** clock pinned (`fixedTime`), `Math.random` seeded, reduced motion plus no transitions/animations/caret, sRGB, no LCD text, the pointer parked, and a scene is taken only after three identical screenshots in a row.
- **Output** (`--out`): `regions.json` (per scene: changed pixels, changed regions with exact bounds and pixel counts, pixels outside the allowed zones, verdict), `distance/<scene>.png` (half-size candidate), `shots/{before,after,diff}/`, `index.html` (static, relative paths, filters; serve with `python3 -m http.server <port> --bind 127.0.0.1 -d <out>`), `build-*.log`. Exit 1 if any scene fails.
- **Caps:** build 900 s, engine start 60 s, a scene 180 s, the whole run 3600 s; ports 18960-18979 only. `--keep` keeps the scratch folder.
- **Not covered:** states needing a real turn in flight, hover, motion between frames (use `check-motion` style probes for those), another app's door.

## The walk (live Orca)

The user's real use of Fire on a live Orca, one whole window per step, pixel for pixel against an approved baseline. Every run builds the page from the checkout and brings up its own new scratch Orca world (`tools/scratch-orca.md`: the Codex test double, Fire's live connection on), then takes it down and removes it, so no earlier chat, closed chat or provider state reaches the window. No tokens, nothing on the user's screen:

```bash
.venv/bin/python -m pytest apps/fire/tests/e2e/test_walk.py -q -s -p no:cacheprovider
FIRE_WALK_APPROVE=1 .venv/bin/python -m pytest apps/fire/tests/e2e/test_walk.py -q -s -p no:cacheprovider   # approve a deliberate change
```

- **Steps** (`walk.mjs`): open Fire; select a chat; switch to a second and back; open a third the page never opened; a new chat from the pane's +; an attachment staged, switched away from and back to; the window at 1024, 760 and 600 (1440 before); two chats split side by side; a rail section (Search) and back (Orca's chats); dark. About a minute, a little more with the world's start.
- **Each step:** held still as the pixel gate holds it (`still.mjs`: clock pinned, random seeded, no motion, three identical frames), compared with `walk-baselines/<step>.png`. Masked, because they differ by machine and not by change: the composer's machine and folder line and the usage and models strip. Checked too: one composer in the window, on the focused pane (Fire keeps one dock), with its ladder rung, its voice chip and its + (on the Folded rung, its meter), nothing in its control row overlapping, the staged attachment on its own chat. The rail's order, top to bottom, is in the log and `regions.json`.
- **The world:** `test_walk.py` brings it up in `.gate/walk/world` (`SCRATCH_ORCA_CODEX=fixture`); `walk_world.py` runs inside it: an engine with the live connection and no `FIRE_ALLOWED_CHATS`, three Codex chats in the scratch repo's checkout (a workspace Orca shows, so the pane's + works), the walk, every chat closed. It stops before walking if that checkout holds any other chat, open or closed. `FIRE_WEB_DIST=<dir>` walks an already built page (an older commit's) instead of building one.
- **Output** (`FIRE_WALK_OUT`, default `.gate/walk/run`): `index.html` (before = the baseline, after = this run, the diff), `regions.json`, `shots/`. Exit 1 on any changed pixel or failed check.
- **Approving:** `FIRE_WALK_APPROVE=1` (or `walk.mjs --approve`) rewrites `walk-baselines/` from the run; commit them with the change. Baselines are this Mac's rendering (fonts, voice packs): approve on the machine that runs it.
- **Runs when** a change touches the composer, the panes, the rail or side pane, or the Orca bridge (`apps/fire/tests/e2e/suites_for.py`, `WALK_CODE`).

## The iPad and iPhone pass

Fire's page as Fire for iPad and iPhone draws it, headless, and what it must keep there:

```bash
.venv/bin/python -m pytest apps/fire/tests/e2e/test_tablet.py -q -s -p no:cacheprovider
TABLET_ONLY=ipad node tools/ui-gate/tablet.mjs <base> <served page folder> <shots>   # one part: ipad, iphone, swipe, follow
```
- **States** (`tablet.mjs`): a 12.9-inch iPad in Full Screen Apps (landscape and portrait), a maximised window and a
  small window, as the app measures them on iPadOS 26 (the page below the app's top band, the bottom safe area's 25 pt
  under it, corner 18, a window's 32); an iPhone 17 Pro upright and on its side, and a 13 mini. Each with touch, in
  WebKit.
- **Safe areas as variables.** Headless browsers have none, so the pass hands the page its insets the way the app may:
  `--fm-safe-top|right|bottom|left` and `--fm-screen-corner` on the root (`packages/side-pane/src/shell.css` declares
  the first four as `env(safe-area-inset-*)`; every rule that keeps clear of the screen's edges reads them).
- **iPad:** not the phone layout; the usage line along the bottom, filling the bottom safe area, its contents clear of
  the corners and of the window's resize grip; the pane's tabs below the page's top; the top band's colours: the app's
  own probe (`PadEdges.swift`, `observe`) run in the page says the page's bar colour, hairline and stroke, in light and
  dark.
- **iPhone:** the phone layout; the panel button, the tabs and the composer inside the safe areas; the foot filling the
  home band, its reading centred low in it, clear of the corners; the sheet up from its button and away on a tap beside
  it, Escape, a picked chat and a swipe back (the swipe in Chromium: headless WebKit sends no touch events); the theme
  button in the sheet opening its menu on top and switching the mode; with a split, one pane on top and its tab alone;
  the composer's field on its own line with the voice controls under it, stepping aside while the field has the
  keyboard.
- **Follow** (`packages/ui/src/page-follow.ts`): the page in the app (its user agent says `FirePhone/`) carries its id;
  the engine's page changes (the pass edits the served copy's `index.html`); a turn working holds the page; once calm, a
  return to the app reloads it into the new page, with its two panes, the draft and the chat's scroll place kept.
- **Output:** one line per check, pictures in `.gate/tablet/`. Exit 1 on any failed check. About 40 s.
- **Runs when** a change touches what draws the page on a tablet or a phone (`suites_for.py`, `TABLET_CODE`), or
  `PadEdges.swift`.
- **Beside it:** `test_ipad_edges.py` draws the iPad's foot in Chromium with the system's own insets (CDP).
- **Not covered:** the app's own band (native, drawn over the page: the Simulator shows it), an open microphone holding
  the reload (no microphone headless; `holdPage` has its unit test), the keyboard's real height.

## Literals

```bash
node tools/ui-gate/check-literals.mjs --diff                        # literals added since this branch left main: exit 1 if any
node tools/ui-gate/check-literals.mjs --files list.txt [--files-root dir]
node tools/ui-gate/check-literals.mjs --all [--package transcript] [--list]   # the existing debt, never gating
```

Scans `packages/*/src` and `apps/*/src` (CSS, TS, TSX; not an app whose `package.json` names a check of its own, `ownTokenCheck`; not `packages/tokens/src`, generated CSS, `composer-voice/lift`, tests). Flags colours (hex, `rgb()`…, named), sizes (`px`, `rem`, … other than 0) and durations (`ms`, `s`). A line that must keep one carries `ui-gate-ok: <reason>` in a comment. The standard's 160 ms stays a literal until `--duration-settle` exists, so it is flagged: add the pragma.
