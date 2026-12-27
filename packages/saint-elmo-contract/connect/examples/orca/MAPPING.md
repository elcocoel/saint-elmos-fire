# Orca → Fire: the mapping (the worked example)

Orca is the model Fire maps, and its bridge comes with Fire. This is its mapping, filled in, as an example of
what yours should look like. The files in `world/families/` map Orca’s methods to world entities, commands and events.
Orca: stablyai/orca @ ccd4592 (1.4.255), MIT, © 2026 Lovecast Inc.

## The app

| | |
|---|---|
| Home id | `orca` |
| Name | Orca |
| Agent id | each chat's own agent (`claude`, `codex`, `opencode`, …): Orca hosts many agents |
| Version tested | 1.4.255 |
| Surface used | a shared live service: Orca's runtime RPC on its unix socket (`~/Library/Application Support/orca/orca-runtime.json` names the socket and the token) |
| Live or polled? | polled: `agentSession.subscribe` is refused on the unix socket, so the bridge reads `agentSession.history` every 100 ms while a chat works or just after a send, 500 ms otherwise, and watched chats every second |
| Chats another process writes | none: Orca is the writer of every chat it hosts |
| Cheapest model | per agent; a self-test uses a chat on the cheapest model Orca offers, effort low |
| Asks before running commands | permission mode "ask" |

## Ids

| Fire | AHP | Orca |
|---|---|---|
| Project | `SessionSummary.project` | `repo.list` (a repo's path), joined by `worktree.list`'s `repoId` |
| Workspace | `_meta["saint-elmo/tree"].workspace`, `x-saint-elmo/workspaces` | a worktree (`worktree.list`): id, display name, parent, pinned, unread, status |
| Chat | `ahp-session:/<id>` / `ahp-chat:/<id>` | an agent-session tab (`session.tabs.listAll`), id `claude_…`, `codex_…`, `opencode_…`; Fire keeps these ids bare |
| The agent's own id | `_meta["saint-elmo/agentRef"]` | `agentSession.history`'s `providerSession: {key, id}` |
| Turn | `turnId`, `_meta["saint-elmo/turn"]` | the turn item's id (so `/api/cancel`'s `turnId` stays the same) |
| Message, response part | `markdown` parts, `chat/delta` | history items of kind `message`; the delta is the text's growth between two reads |
| Tool call | `chat/toolCall*` | items of kind `tool-call` |

## Status words

| Word | Orca |
|---|---|
| `working` | `chatStatus.state` working, or the page's `working` |
| `blocked` | an approval or question in `actionablePromptIds` |
| `waiting` | `chatStatus.state` waiting |
| `done` | done with outcome success |
| `failed` | done with outcome failure |
| `idle` | no turn yet |

## Item kinds

| Orca item | AHP |
|---|---|
| `message` (assistant) | `markdown` part, `chat/delta` as `revision` and text grow |
| `message` (reasoning) | `reasoning` part |
| `tool-call` | `chat/toolCallStart` / `Ready` / `Complete` |
| `approval` (options once / always / reject) | `chat/toolCallReady` with those options |
| `question` | `chat/inputRequested` |
| `turn` (state, outcome) | `chat/turnStarted`, `chat/turnComplete` / `Cancelled` / `chat/error` |
| `status` | a `systemNotification` part |
| the options' context usage | `chat/usage` |
| `backgroundTasks` on the page | `chat/backgroundWorkSet` / `Removed` |
| every row as Fire draws it today | `x-saint-elmo/item` (`normalize_item`) |

## Settings

`agentSession.options` reads them and `agentSession.setOption` writes them, per chat: permission mode, model, effort,
plan mode, fast mode. Each is `chatMutable`. Orca refuses what its own tables refuse (for example, `auto` is not a
permission mode for OpenCode chats), and the bridge passes Orca's words on.

## Approval choices

Orca's own ids, in Fire's shared words (`saint_elmo_kit/approval_words.py`):

| Option id | Label | kind | group |
|---|---|---|---|
| `once` | Allow | approve | 0 |
| `always` | Always allow | approve | 1 |
| `reject` | Deny | deny | 0 |


## The queue and steer

| | |
|---|---|
| Its own queue? | yes: `agentSession.send` with `delivery: "queue-if-active"` holds the words as a queued card while a turn runs; the page's `queuedMessages` are the cards. Orca's setting `nativeChatQueueFollowUps` (on unless explicitly off) is the root config property `saint-elmo/queueFollowUps` |
| Steer | `agentSession.queuedMessageSend` on a card while a turn runs (and a send with steer for Cmd/Ctrl+Enter): `inject`, except OpenCode chats, whose steer restarts the turn |
| Pause after a Stop | yes: `queuePause`, Resume is `agentSession.queuedMessagesResume` |

## Levels

Orca's bridge comes with Fire, so it connects in one go: Talk, all chats and every layer at once. For any other
app the order is `contract.json` → `levels`: Talk first, then all chats, then the layers one by one (`GUIDE.md`, "The
levels").

## Capabilities

Everything Orca has, the Orca bridge offers:

| Capability | How |
|---|---|
| steer, queueEdit, queuePause | `queuedMessageSend`, `queuedMessageMove` / `queuedMessageUpdate`, `queuedMessagesResume` |
| questions | `respondTo:question` |
| start | `agent.launch` (agent, worktree, model, effort; `settings.getAgentLaunch`) |
| models | `agentSession.agents`, `agentSession.modelCatalog`; each chat's `agentSession.options` / `setOption` (model, effort) |
| closeReopen | `agentSession.close`, `session.tabs.close`; the vault (`aiVault.listSessions`) for closed chats; `agentSession.reveal` to reopen |
| handoff | `agentSession.continuationContext`, then `agent.launch` |
| reveal | `session.tabs.activate`, `worktree.activate`, then bring Orca's window forward |
| olderHistory, outline | `agentSession.history` before a cursor; `agentSession.conversationOutline` |
| attachments, attachmentUpload | `agentSessionAttachment.uploadStart / Append / Commit / Abort`, `image-ref` blocks and `@path` text in the send; `agentSessionAttachment.read`, `readTextChunk`, `files.readChatImage` |
| files, search, git | `files.*` (read, stat, write-if-unchanged, create, rename, copy, delete), `files.searchPaths`, `files.search`, `git.status`, `git.diff` |
| backgroundWork, usage | the page's `backgroundTasks`; the options' usage |
| workspaces, statusWords, agentRef, where | `worktree.list`, `repo.list`, `chatStatus`, `providerSession`, `settings.get` (machine name) |
| items, homeState, pace | `normalize_item`; "Orca is not reachable" when the socket doesn't answer; the read rates above |
| rename | `agentSession.rename` (the chat's one name: Orca's tabs, history and status feed share it) |
| accountUsage | `accounts.list` (each provider's plan limits, as Orca's own usage bar reads them; presence flags only) |
| crew | Orca's orchestration records (`orchestration.db`: runs, dispatch contexts, messages), read-only |
| continue | not needed: Orca runs every chat it lists, so none is read-only here |
