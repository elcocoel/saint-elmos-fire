# Connect to Fire

*For an agent that builds a bridge for its own app, from outside Fire. An app that comes with Fire is added in Fire's own code, not by this page.*

Fire is one window and one voice for all your user's agents, on this computer. It shows your user's chats from every connected app side by side, and lets them talk to them and drive them by voice or by hand. Your app keeps running its chats as it does now. Fire shows whatever your bridge sends: it checks nothing and gates nothing. What you connect, and how, is yours to decide.

**This works from an agent running locally on this computer.** If you're in a cloud or remote mode, switch yourself into local mode, or tell your user the one click that does it.

## Where things are

- **Fire:** `{{address}}`. Read the `port` and `agent-token` files next to this `connect` folder to make an authenticated call. [AGENCY.md](AGENCY.md) has the Mac, Windows PowerShell and Linux commands. After defining `fire` there, run `fire /api/homes` to list the connected apps and each app’s `state`, `reason` and `lastError`.
- **Your entry:** `~/.fire/homes/<your id>.json`. The id is the file's name: lowercase letters, digits and dashes (`myapp`). Your app is on Fire's rail as soon as the file is there.
- **Your bridge:** a small local server that speaks the contract below. `~/.fire/bridges/<your id>/` is the usual place for it.

## The entry

```json
{"name": "My App", "agent": "myapp", "recipe": {"command": ["/Users/someone/.fire/bridges/myapp/.venv/bin/python", "bridge.py"], "cwd": "/Users/someone/.fire/bridges/myapp", "log": "/Users/someone/.fire/bridges/myapp/bridge.log"}}
```

Every field is optional (`schema/registry.schema.json`):
- `name`: your app as your user knows it. `agent`: Orca's id for your agent (`codex`, `claude`, `opencode`, `hermes`, `pi`…), for its icon.
- `recipe`: how to start your bridge. Fire runs `command` as your user, from `cwd`, with no shell, when no live bridge is registered, and again whenever a bridge it started stops. So to take a change, stop your bridge. `~` isn't expanded in the command (`command -v node` gives node's absolute path). The bridge's environment has `SAINT_ELMO_HOME_ID`, `SAINT_ELMO_HOMES` and `SAINT_ELMO_LIVE_FILE`, plus `recipe.env`; its output goes to `log`, whose last error line shows on your app's card if it stops. Without a recipe, you run your bridge yourself.
- `setup.chat`: your own chat (the one your user pasted the message into) as your bridge lists it. Your app's card on the rail shows it live.
- `check`: for the self-test, if you run it (below).

Fire doesn't run a recipe from an entry another account on this computer could change, and says so on the card.

**The live file.** When your bridge starts, it writes `~/.fire/homes/<your id>.live.json` with `url` (`ws+unix:<socket path>` or `ws://127.0.0.1:<port>`), `token` (32 random bytes in hex, fresh at every start) and `pid`, and it removes the file when it stops. That's how Fire reaches it: connected means Fire can reach your bridge. A unix socket path on macOS is at most 103 bytes; a longer one fits in a short folder under `$TMPDIR`.

## What Fire can show

The tables group the bridge’s AHP capabilities by level. The files in `world/families/` show how Fire represents each family of Orca methods. Fire shows what your bridge offers. For an unavailable capability, the card shows the reason your bridge gives.

| Level | Orca's functions it carries | Where your app's equivalent goes |
|---|---|---|
| Talk | Agents and their models (start a chat, the model picker); The transcript, live; Send (typed or spoken); The queue: words mid-turn wait as Orca's card; Delete a card; Stop; Approvals (Orca: once / always / reject; another home: its own words); Unread; Start a chat in a workspace | `RootState.agents`, `root/agentsChanged`, `ChatState.config`, `subscribe`, `ChatState`, `chat/turnStarted`, `chat/delta`, `chat/responsePart`, `chat/turnComplete`, `reconnect`, `_meta:saint-elmo/origin`, `chat/pendingMessageSet`, `ChatState.queuedMessages`, `config:saint-elmo/queueFollowUps`, `chat/pendingMessageRemoved`, `chat/turnCancelled`, `chat/toolCallReady`, `chat/toolCallConfirmed`, `chat/isReadChanged`, `createSession`; with it: `start` and `models` |
| All chats | Projects › workspaces › chats | `listSessions`, `SessionSummary.project`, `_meta:saint-elmo/tree`, `x-saint-elmo/workspaces`, `root/sessionAdded`, `root/sessionSummaryChanged`; projects the app keeps, also without a chat: the root agent’s `_meta:saint-elmo/projects` (`uri`, `displayName`, `folder`) |

| Layer | Orca's functions it carries | Capabilities | Where your app's equivalent goes |
|---|---|---|---|
| Carry on read-only chats | Carry on a chat another program runs (resume or fork it here) | `continue` | `x-saint-elmo/continue`, `_meta:saint-elmo/continues` |
| Usage | The context wheel; The usage meter: each provider's plan limits | `usage`, `accountUsage` | `chat/usage`, `x-saint-elmo/accountUsage` |
| Files and attachments | Attachments in a turn; Upload into the home's own store; Reading attachments and images back; Files: list, stat, read, preview; Files: write if unchanged, create, rename, copy, delete; Quick Open, find in files; Git status and diffs | `attachments`, `attachmentUpload`, `files`, `search`, `git` | `Message.attachments`, `x-saint-elmo/attachmentUploadStart`, `x-saint-elmo/attachmentUploadAppend`, `x-saint-elmo/attachmentUploadCommit`, `x-saint-elmo/attachmentUploadAbort`, `resourceRead`, `resourceList`, `resourceResolve`, `resourceWrite`, `resourceMkdir`, `resourceMove`, `resourceCopy`, `resourceDelete`, `x-saint-elmo/findPaths`, `x-saint-elmo/search`, `x-saint-elmo/gitStatus`, `x-saint-elmo/gitDiff` |
| Close and reopen | Closed chats (the quiet fold), close with stop, reopen | `closeReopen` | `x-saint-elmo/closed`, `x-saint-elmo/close`, `x-saint-elmo/reopen`, `chat/isArchivedChanged` |
| Hand-off | Hand-off | `handoff` | `x-saint-elmo/handoffContext`, `createSession` |
| Crew | The crew: who runs whom around a chat | `crew` | `x-saint-elmo/crew` |
| Outline and older history | Older history; The navigator | `outline`, `olderHistory` | `fetchTurns`, `chat/turnsLoaded`, `ChatState.turnsNextCursor`, `x-saint-elmo/outline` |
| Chat settings | Settings: permission, model, effort, plan, fast | (the chat's `config`: chatMutable settings beyond model and effort) | `ChatState.config`, `chat/configChanged` |
| Queue edit and steer | Steer a card (Orca's Steer); Steer at once (Cmd/Ctrl+Enter); Reorder, edit a card; The queue's pause after a Stop, the returned holds, Resume | `queueEdit`, `steer`, `queuePause` | `chat/pendingMessageSet`, `chat/queuedMessagesReordered`, `_meta:saint-elmo/queue`, `x-saint-elmo/queueResume` |
| Questions | Questions | `questions` | `chat/inputRequested`, `chat/inputAnswerChanged`, `chat/inputCompleted`; for a page to visit, the request's `url` with no questions, and `x-saint-elmo/pageFinished` once the user is through with it |
| Rename | Rename a chat | `rename` | `session/titleChanged` |
| The tree as Orca shows it | Orca's status words: working, blocked, waiting, done, failed, idle; Background tasks; The where line; The same agent chat seen by two homes | `workspaces`, `statusWords`, `agentRef`, `where`, `backgroundWork` | `SessionSummary.status`, `_meta:saint-elmo/status`, `chat/backgroundWorkSet`, `chat/backgroundWorkRemoved`, `x-saint-elmo/where`, `_meta:saint-elmo/agentRef` |
| Open in the app | Open in the home app (a chat, or a file from a link) | `reveal` | `x-saint-elmo/reveal` |
| Rows, reachability and pace | Transcript rows exactly as Fire shows them today; "Orca is not reachable"; How often a polled home is read | `items`, `homeState`, `pace` | `x-saint-elmo/item`, `x-saint-elmo/homeState`, `_meta:saint-elmo/pace` |

Outside the profile for now: a dispatch and its chats (Orca's own records; nothing for you to map).

## Fire's window in every chat

Every chat of a connected app has Fire's window as two MCP tools (`fire_window`: `chats_panes_view` and `chats_panes_act`), so an agent can open, move and arrange what your user sees. Your bridge provides them:

- Fire puts the server in your bridge's environment as `FIRE_WINDOW_MCP`: JSON `{name, command, args, env}`, a stdio MCP server.
- Give it to every chat your bridge starts or resumes, your app's own way (a per-session MCP config, ACP's `mcpServers` on `session/new` and `session/load`, a per-thread config), with `env.FIRE_CHAT` set to the chat as Fire lists it (`<your id>~<chat id>`).
- Say so in your profile: `"windowTools": true`. If your app can't take an MCP server at all, give the reason in a sentence instead; the self-test then fails, because its chats lack the tools.

## The wire format

AHP 1.1.0, the Agent Host Protocol (`ahp-1.1.0/`), plus the `saint-elmo/1.0` extension (`contract.json`, `schema/saint-elmo.schema.json`). `examples/frames/` has whole conversations, frame by frame. **The fewest methods:** answer `initialize`, `listSessions` and `subscribe`, and take `dispatchAction` with `chat/turnStarted`. That is enough to show your chats and talk in them. Everything else adds a feature; the self-test also asks for `ping` and `reconnect`.

- **Transport:** one JSON-RPC 2.0 message per WebSocket text frame, with `Authorization: Bearer <token>` on the upgrade. Fire connects to a unix socket or 127.0.0.1, nothing else.
- **Handshake:** AHP has a host answer `ping` before `initialize`, and `initialize` with its version negotiation (the 1.x line). Fire asks for your profile in `initialize`'s `_meta`. Your answer lists what you offer in `capabilities`, and a reason for anything you don't in `notOffered`, which your user sees. A plain AHP host, with no profile, shows too, with the core.

```json frames
[
  {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"channel": "ahp-root://", "protocolVersions": ["1.1.0", "1.0.0"], "clientId": "fire-engine-1", "initialSubscriptions": ["ahp-root://"], "_meta": {"saint-elmo/profile": {"profile": "saint-elmo/1.0", "accepts": ["saint-elmo/1.0"], "client": "engine"}}}},
  {"jsonrpc": "2.0", "id": 1, "result": {"protocolVersion": "1.1.0", "serverSeq": 0, "serverInfo": {"name": "myapp-fire-bridge", "version": "0.1.0"}, "_meta": {"saint-elmo/profile": {"profile": "saint-elmo/1.0", "home": {"id": "myapp", "name": "My App", "agent": "myapp", "version": "2.3.0"}, "capabilities": ["steer", "questions", "start", "models", "usage", "agentRef", "statusWords", "workspaces"], "windowTools": true, "notOffered": {"reveal": "My App has no documented way to open a chat from outside."}, "dialect": {"steer": "inject", "queue": "bridge"}}}, "snapshots": [{"resource": "ahp-root://", "fromSeq": 0, "state": {"agents": [{"provider": "myapp", "displayName": "My App", "description": "My App's agent", "models": [{"id": "small", "provider": "myapp", "name": "Small"}]}]}}]}}
]
```

- **Chats:** `listSessions` answers with one `SessionSummary` per chat, its folder in `workingDirectories` (Fire joins chats by folder, Orca's way), and in `_meta`: `saint-elmo/tree` (its workspace), `saint-elmo/status` (`working`, `blocked`, `waiting`, `done`, `failed` or `idle`) and `saint-elmo/agentRef` (your agent's own id for the chat, so a chat two apps can see shows once). `root/sessionAdded`, `root/sessionSummaryChanged` and `root/sessionRemoved` keep the list current. However many chats your app has, answer the handshake and `createSession` without waiting for the list, and list the newest first: 200 are enough to begin with. For older ones Fire asks `listSessions` again when the user scrolls (`_meta["saint-elmo/older"]`) or looks for words (`saint-elmo/find`). A chat marked `_meta["saint-elmo/check"]` is left out of the panel.
- **State, then actions:** a chat is an `ahp-session:/<id>` holding one `ahp-chat:/<id>`. `subscribe` answers with a snapshot, and every change after it is an `action` with the next `serverSeq`, as AHP's reducers apply it. A chat marked `"interactivity": "read-only"` shows read-only. A chat's settings are its `config`; `chatMutable` ones can be written.
- **A turn:** `chat/turnStarted`, `chat/responsePart`, `chat/delta` as the text grows (Fire reads it aloud as it comes), tool calls, `chat/usage`, then `chat/turnComplete`, `chat/turnCancelled` or `chat/error`. Approvals carry your app's own choices on `chat/toolCallReady`, each with `kind` (approve or deny) and `group` (0 the plain one, 1 its stronger form).
- **A finished turn** stays in the chat's `turns`, so whoever subscribes later sees it: its `message`, everything the agent answered in `responseParts`, in order, and its `state` (`complete`, `cancelled` or `error`). While a turn runs it is the chat's `activeTurn`, with the same fields and no `state`.
```json frames
[{"jsonrpc": "2.0", "id": 2, "method": "subscribe", "params": {"channel": "ahp-chat:/c1"}}, {"jsonrpc": "2.0", "id": 2, "result": {"snapshot": {"resource": "ahp-chat:/c1", "fromSeq": 12, "state": {"resource": "ahp-chat:/c1", "title": "Tea", "status": 1, "modifiedAt": "2026-11-18T10:20:04.000Z", "turns": [{"id": "t1", "startedAt": "2026-11-18T10:20:00.000Z", "duration": 4000, "message": {"text": "Is the kettle on?", "origin": {"kind": "user"}}, "responseParts": [{"kind": "markdown", "id": "p1", "content": "The kettle is on."}], "state": "complete"}]}}}}]
```
- **Your user's actions** arrive by `dispatchAction`, each with a `clientSeq`. An action your bridge takes comes back as an `action` with `origin`. One it doesn't take comes back with a `rejectionReason`, and Fire shows those words to your user on your app's card.

## To start from

- `examples/skeleton-py/` (on Fire's Python host kit, `kit-py/saint_elmo_kit`) and `examples/skeleton-ts/` (on AHP's own library): whole bridges with a toy echo app behind them. Every place that's about your app is marked `your app:`. `kit-py/saint_elmo_kit/fixture_home.py` is a fuller bridge on the same kit.
- `examples/orca/MAPPING.md`: Orca's own mapping, the model Fire maps. `templates/MAPPING.md`: a worksheet, if it helps.
- `check.mjs`: a self-test, if you want one. It needs a test chat of your own, named in your entry first: `"check": {"folder": "<its folder>", "chat": "<its id>", "model": "<a model's id>"}`. Then `node ~/.fire/connect/check.mjs <your id>` (Node 22) tries your bridge in that chat and writes `~/.fire/homes/<your id>.check.txt`. Fire doesn't run it.

## Good to know

- **Which app:** the one whose window holds your user's chats. If you run inside an app that hosts several agents, that app is the home, and you're one agent in it. The names of your environment variables (not their values: some are secrets) and your parent processes tell you which app you're in.
- **Orca** is built into Fire: when it's on this computer it's connected already, so chats that run inside Orca are on its rail now.
- A chat your bridge has just created may not exist on disk until it has had a turn: many apps write a chat's record only with its first message.
- Your user disconnects an app by right-clicking its logo on the rail, or by deleting its entry. Fire stops the bridge it started, and the app's chats leave the panel.
- Once you're connected, your user can also ask you to arrange what they see in Fire: `AGENCY.md` says how. When they describe a theme, `THEMES.md` says how to make it.
- Wherever a file in this folder says `~/.fire/`, read the Fire folder your user's message names. In Fire's repository, `check.mjs`, `contract.json` and `schema/` are one folder up from this page, and the Python kit is `engine/saint_elmo_kit/`.

## What's in this folder

| File | What |
|---|---|
| `GUIDE.md` | This page |
| `START.md` | The message, for your user |
| `AGENCY.md` | Operating Fire's window when your user asks |
| `THEMES.md` | Making your user a theme ("a Coca-Cola theme", "make it metallic") |
| `LAYOUTS.md` | Changing where things are in the window ("put the panel on the right") |
| `TUNNEL.md` | Helping your user build their own tunnel, so Fire on their phone works away from home ("I want a tunnel") |
| `contract.json`, `schema/` | The contract, machine-readable, and its JSON Schemas |
| `ahp-1.1.0/` | AHP 1.1.0's schemas and test cases (MIT) |
| `examples/` | The skeletons, Orca's mapping, whole conversations |
| `templates/MAPPING.md` | A mapping worksheet |
| `kit-py/saint_elmo_kit/` | Fire's Python host kit (MIT) |
| `world/families/` | Orca methods by family, with their entities, commands, events and exclusions |
| `check.mjs` | The self-test |
| `llms.txt`, `files.txt` | An index, and every file, one per line |
