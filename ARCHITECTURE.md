# Architecture

Fire is one local engine and the pages it serves. Everything below runs on the user's machine.

```
 agent apps on this machine               Fire's engine (Python, 127.0.0.1)              what the user sees
 ─────────────────────────               ──────────────────────────────────             ──────────────────
 Orca, Claude Code, Codex,  ◄─ bridge ─►  connections, chats, voice, first run  ◄─ HTTP,  Fire's page (React)
 Copilot, Gemini CLI, Goose, Grok         voice boxes, the window tool, doors      SSE,      in a native shell:
 Build, Hermes, OpenCode, Pi, ACP agents                                            WS ─►     Mac, Windows, Linux,
                                                                                              iPhone and iPad
```

## The engine

`engine/fire_engine/` is a FastAPI server that listens on 127.0.0.1. It owns everything with state:

- **Connections.** Each agent app has a folder in `engine/connections/<app>/`: a bridge that reads the app's chats and drives them the way the app itself does (its CLI, its local API, its session files). A bridge never needs an exact version of the app; it detects what the app offers and adapts.
- **Chats.** Start, close, reopen and hand off a chat; its transcript, its queue, its approvals.
- **Voice.** `engine/voice/` is the voice pipeline: capture, voice activity, turn taking, barge-in, Voice ID and speech out. The speech models run in worker processes (`engine/tools/`), one per voice box.
- **Voice boxes.** A voice box is a listener and a voice that work together (for example Parakeet and Kitten). `engine/fire_engine/box_catalog.json` lists them; `engine/fire_engine/boxes/` installs them (the first ones once the user chooses a voice, others when picked), from pinned recipes per platform, and checks each one with a sample before offering it.
- **Doors.** A door is a page on a port. Fire's door is 8848. Every door runs on the same engine, with the same voice, agents and window tool behind it. The mic lease (`lease.py`) keeps one door speaking at a time, and a message being spoken stays with the chat it began in.
- **The window tool.** An agent can read and drive the window it is shown in (open a chat beside it, change the theme, press a control). The engine relays the request to the page that shows the agent's chat (`surface.py`) and returns the page's answer.

The engine keeps its data in Fire's folder on the machine, never in this repository: `~/Library/Application Support/Fire` on Mac, `%LOCALAPPDATA%\Fire` on Windows and `~/.local/share/Fire` on Linux (`$XDG_DATA_HOME/Fire` when that is set). The user's own voices, themes and layouts are in its `voices`, `themes` and `layouts` folders.

## The page

`apps/fire/` is Fire's page: Vite and React, built into static files the engine serves. It is assembled from the packages in `packages/`, imported as `@elmo/<package>`:

| Package | What it holds |
|---|---|
| `tokens` | The design tokens and themes. Every colour, size and duration comes from here |
| `ui` | Shared pieces: overlays, popovers, the model list, agent icons, and `client-platform.ts`, the page's only platform check |
| `composer-voice` | The composer and the voice controls. `lift/` is code copied from Fire's original source |
| `transcript` | The transcript and its renderers, the chat settings pickers, split panes |
| `side-pane` | The rail, the chat panel, the navigator |
| `fire-floor` | Fire's window around its chats: split panes, tab groups, settings, notifications |
| `layout` | The window described as data: rows, columns, stacks, blocks |
| `surface` | The registry the window tool reads and drives |
| `chat-lifecycle`, `orca-client` | Starting and handing off chats; the client for the engine's chat routes |
| `files` | Viewers for code, Markdown, images and PDF |
| `first-run`, `hud` | The first-run screens and the HUD |
| `orca-bots`, `orca-chat`, `orca-sidebar`, `orca-terminal` | Orca's own code, copied byte for byte under its MIT licence (`lift/`), and Fire's code on top of it |

## Older names in the code

Fire grew out of earlier private work called Saint Elmo Systems and Constellation, and its own working name was Elmo. The names remain in the package scope (`@elmo`), in the page's theme attributes and stored settings (`constellation`), and in the headers of the files copied from that work.

## The shells

The page runs inside a native window: Swift on the Mac (`apps/mac/`), Electron on Windows and Linux (`apps/desktop/`), Swift on the iPhone and iPad (`apps/ios/`). A shell starts the engine, shows the page and installs updates. Updates are signed payloads; a shell checks the signature against the public keys it carries before it applies one.

The phone pairs with the engine on the same Wi-Fi. It reaches a separate door on the local network, over TLS pinned to the machine's key.

## The bridge contract

`packages/saint-elmo-contract/` is the contract a bridge speaks: AHP 1.1.0 plus the `saint-elmo/1.0` extension. It holds the schemas, examples and a self-test. `engine/saint_elmo_kit/` is the Python kit a bridge can build on; it imports nothing from the engine. The engine serves the guide to any agent that wants to connect its own app (`/connect/`).

## Platforms

Fire ships for mac-arm64, win-x64, win-arm64, linux-x64 and linux-arm64 from one commit. What differs between platforms is data (`engine/fire_engine/platform_data.json`), read through one platform layer per language (`engine/fire_engine/desktop_platform.py` and its peers, `packages/ui/src/client-platform.ts`). Feature code never checks the operating system; `tools/release/check_platform_boundary.py` holds that.

## Editions

The builds published from this repository are the alpha edition: Light (Kitten) or Better (Chatterbox) voices, Parakeet as the English listener. `engine/fire_engine/editions.json` names the voice boxes of the maintainers' dev edition; their files are not in this repository, so a checkout of it runs alpha.
