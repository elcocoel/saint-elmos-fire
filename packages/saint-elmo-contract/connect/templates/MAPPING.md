# <Your app> → Fire: the mapping

A worksheet, if it helps: what your user needs to talk to you, then all their chats, then each layer. Kept in your
bridge folder, it explains your bridge to the next agent who maintains it, and its "not offered" reasons are what your
user sees on the card. See `examples/orca/MAPPING.md` for a worked example and `world/families/` for Orca’s method mappings.

## The app

| | |
|---|---|
| Home id (file name, lowercase) | |
| Name your user knows it by | |
| Agent id (Orca's names: codex, claude, opencode, hermes, pi…) | |
| Version tested | |
| Surface used (best first: shared live service / protocol the bridge runs / hooks / files) | |
| Its documentation | |
| Live (pushes changes) or polled? If polled, how often the bridge reads | |
| Chats another process writes (shown read-only) | |
| The talk chat: your own chat (your app takes outside messages into its running chat) or a fresh chat your bridge hosts | |
| Cheapest model (for a self-test's chat, if you run one) | |

## 1. Talk: what your user needs to talk to you

Send, the live transcript, the queue, stop, approvals and the chat's settings: AHP's core. With them, a new chat
(`start`) and each chat's model choice (`models`) when your app has them, or the reason it doesn't.

### A new chat and the model choice

| | Your app | Offered? How, or why not |
|---|---|---|
| A new chat (`start`): `createSession` with `provider`, `workingDirectories`, `config` (`model`, `effort`) | | |
| Your agents and their models (`models`): `RootState.agents[].models` (`id`, `name`) | | |
| Each chat's model and effort (`models`): chatMutable `model` (enum of those ids) and `effort` in its config | | |

### Ids

| Fire | AHP | Your app | Notes |
|---|---|---|---|
| Project | `SessionSummary.project` (`{uri, displayName}`) | | a folder, usually the repo root |
| Workspace | `_meta["saint-elmo/tree"].workspace` and `x-saint-elmo/workspaces` | | a folder; workspaces may nest |
| Chat | `ahp-session:/<id>` holding `ahp-chat:/<id>` | | one chat = one session with one chat |
| The agent's own id for the chat | `_meta["saint-elmo/agentRef"]` `{agent, id}` | | so a chat two homes can see is shown once |
| Turn | `chat/turnStarted.turnId` (and `_meta["saint-elmo/turn"]`) | | |
| Message, response part | `markdown` parts, `chat/delta` | | |
| Tool call | `chat/toolCall*`, `toolCallId` | | |

### Status words

| Fire word | AHP status bits | Your app's state |
|---|---|---|
| `working` | 8 (in progress) | |
| `blocked` (waiting on an approval or a question) | 24 (input needed) | |
| `waiting` | 1 (idle) | |
| `done` | 1 (idle) | |
| `failed` | 2 (error) | |
| `idle` | 1 (idle) | |

### Item kinds

| Your app's item | AHP response part or action | Notes |
|---|---|---|
| Assistant text | `chat/responsePart` `markdown`, then `chat/delta` | at least every 250 ms while it streams |
| Reasoning | `reasoning` part, `chat/reasoning` | |
| Tool call | `chat/toolCallStart` → `chat/toolCallReady` → `chat/toolCallComplete` | |
| Approval request | `chat/toolCallReady` with `options` | |
| Question | `chat/inputRequested` | |
| Error | `chat/error` | |
| Usage | `chat/usage` | |
| Background work | `chat/backgroundWorkSet` / `Removed` | |

### Settings (each `chatMutable` in the chat's config schema; with none, Talk still passes, and the Settings layer adds them)

| Setting | Your app's name | Values (and labels) | How the bridge changes it |
|---|---|---|---|
| Model | | | |
| Effort | | | |
| Permissions | | | |
| Plan mode | | | |

### Approval choices

Your app's own options, word for word. `kind` is `approve` or `deny`; `group` 0 is "this once", 1 is "always" or "for
this session".

| Option id | Label | kind | group |
|---|---|---|---|
| | | | |

### The queue and steer

| | |
|---|---|
| Does your app hold a queue of its own? (if not, the bridge holds it) | |
| Steer: words into the running turn (`inject`), or cancel and resend (`restart`)? | |
| After a Stop, does the queue pause until Resume? | |

## 2. All chats

| | |
|---|---|
| Where your app keeps every chat (its window's too) | |
| How your bridge reads them (live or polled) | |
| Chats shown read-only, and when they become drivable | |

## 3. The layers, one by one

Each layer is on once your bridge declares it. For each, "offered" (and how) or "not offered" (and why, in a sentence
for your user):

| Layer | Capabilities | Offered? How, or why not |
|---|---|---|
| Carry on read-only chats | `continue` | |
| Usage | `usage`, `accountUsage` | |
| Files and attachments | `attachments`, `attachmentUpload`, `files`, `search`, `git` | |
| Close and reopen | `closeReopen` | |
| Hand-off | `handoff` | |
| Crew | `crew` | |
| Outline and older history | `outline`, `olderHistory` | |
| Chat settings | (chatMutable settings beyond model and effort) | |
| Queue edit and steer | `queueEdit`, `steer`, `queuePause` | |
| Questions | `questions` | |
| Rename | `rename` | |
| The tree as Orca shows it | `workspaces`, `statusWords`, `agentRef`, `where`, `backgroundWork` | |
| Open in the app | `reveal` | |
| Rows, reachability and pace | `items`, `homeState`, `pace` | |

## World families

Use `world/families/` to find the Orca methods behind a feature. For example, `world/families/chats.json` maps
`agentSession.subscribe` frames to chat entities. For each feature your app offers, record its data source or
operation and the world entity, command or event it supplies.

| Family | Your app’s source or operation | World entity, command or event |
|---|---|---|
| | | |
