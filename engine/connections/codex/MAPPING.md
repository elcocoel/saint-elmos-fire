# Codex → Fire

Tested native app: ChatGPT desktop's bundled Codex CLI 0.169.0-alpha.11.1.
Bridge revision: 0.4.0. AHP 1.1.0 plus saint-elmo/1.0.
Official protocol: https://learn.chatgpt.com/docs/app-server
Shipped with Fire (engine/connections/codex/): found if the ChatGPT app's Codex (or a codex CLI) is on the Mac,
connected in one click from the "+" card. Codex's generated protocol schemas are not shipped; `codex app-server
generate-json-schema` writes them for the installed version.

## Surface and ownership

The desktop window runs a private stdio app-server. No documented shared control listener was available.
The bridge runs its own documented app-server over stdio, using the installed CLI's normal authentication.
It never reads or copies auth tokens, encrypted stores, or the screen. The desktop chat receiving setup is
shown read-only from its plain JSONL rollout. The voice destination is a separate, persistent bridge-owned
Codex chat. The original setup chat cannot be sent messages or steered through this bridge.

One native writer per chat: only IDs in the bridge's own registry are ever resumed or driven. Every other
local chat, including archived chats and subagents, is listed read-only, never resumed. A process lock
prevents two bridge instances from owning the native sessions. Other programs' chat writes are refused.
The native CLI is the writer of its normal session records; the bridge only reads other chats' records.

Chats the bridge starts get one developer instruction, so Codex's own background-shell inventory sees the commands
it runs in the background. Native command, file-change, and permission requests are forwarded; the bridge never
supplies a fabricated human approval. New chats use Codex's own default model (model/list's isDefault).

## IDs, projects, and live history

Native thread UUID → session/chat ID for existing chats. Stable Fire aliases for hosted chats map to
native UUIDs in state/codex/hosted.json. agentRef always carries the real native UUID for deduplication.
Client AHP turn IDs and native turn IDs remain separate. Native item IDs identify streaming response parts
and tool calls. Text deltas are forwarded immediately and retain native item boundaries.

project/list supplies project names and roots, including empty projects. A folder identifies a workspace.
Thread project IDs and project roots select its project; unassigned folders remain folder-named projects.
thread/list supplies all locally available source kinds and archive states. Catalogue refresh: five seconds.
Codex reads that list by walking its files, which takes longer than linear with a long history (codex-cli 0.179.0: 7 s
for three helpers among 9,000 chats on a fast Mac). `useStateDbOnly` reads the same rows from its table of threads: the
helpers are asked for that way, and every list once a walk has taken ten seconds.
Existing transcripts are read-only from native paths; both modern item_completed and older user_message /
agent_message events are supported. Their plain formats are unstable. They reveal completed persisted
items, not every live token or runtime approval inside the desktop's private server. Selected file-backed
chats poll around 100 ms while active and 500 ms otherwise; glance-only subscriptions poll at one second.
Hosted chats push native notifications. Successful hosted history and settings survive bridge restarts.

A chat begun in Codex itself holds what one begun in Fire holds (recorded.py turns a recorded item into the app-server's own,
journal.py puts the chat together): changed files, commands and their output, servers' tools, web searches with what they
found, helpers, plans, words sent into a running turn, a chat it shortened, a review, and a command that ended after its
turn. Codex's desktop app wraps a message in headings of its own: the user's words are shown, the files it names as
attachments, and the chat's title is those words. Codex records no warnings and no change of model: those show for the
turns Fire runs. `engine/tests/recordings/codex/every_kind.jsonl` is one real chat of every kind (codex-cli 0.180.0).

## "/" commands and what Codex says itself

commands.py has Codex's own commands that mean something outside its terminal, and the skills Codex lists for the chat's
folder (`skills/list`). The app-server runs no "/" command, it has a call for what each does: compact
(`thread/compact/start`), review (`review/start`), init (Codex's own prompt), plan (the mode), rename (`thread/name/set`),
ps and stop (`thread/backgroundTerminals`), mcp (`mcpServerStatus/list`), status, and diff (git, as the terminal does it). A
skill is sent as Codex takes one, `$name` with its file. A command sent while a turn runs waits for its end.
notices.py has what Codex says itself (`contextCompaction`, `warning`, `model/rerouted`, `configWarning` …), in its words.

## Status, tools, approvals, and settings

working = active turn (8); blocked = approval/question (24); failed = error (2); done/idle = no active turn
(1), depending on history. waiting = no turn but actual managed background terminals remain. Read and
archive flags use AHP's 32/64 bits. Desktop runtime state is unavailable until persisted events expose it.
Native tool starts/results become toolCallStart/Ready/Complete. Visible native text becomes markdown
parts/deltas. Reasoning becomes reasoning parts/deltas, one per native item: the summary Codex writes, or the
model's own words where Codex sends those (the kind that comes first), its sections a paragraph apart. An old chat reads
the same from its recording. A model that sends neither shows none. Transcript rows mirror those actual AHP events.

Command/file approval IDs: accept, acceptForSession, decline, cancel, with approve/deny and group 0/1. Their words: Allow,
Allow for session (Codex keeps that yes to the same command, the same files, the host or the added permissions), Deny, and
Deny and stop: `cancel` ends the turn. A helper's no is always Deny.
A choice Codex keeps as a rule of its own is Always allow or Always deny, and what the rule is for stands on the card: the
start of a command (`acceptWithExecpolicyAmendment`) or an address (`applyNetworkPolicyAmendment`). The decision goes back
whole, as Codex sent it. As in Codex's terminal, a rule with a line break in it isn't offered (run with 0.180.0).
Native permission grants retain turn/session scope. Unknown native server requests fail closed; auth proof,
attestation, and device-verification requests are not proxied or fabricated. Native structured questions map to inputRequested / draft /
completed answers. Codex's question tool is available in Plan mode; a question may stay open, as in its terminal.

Outside Plan mode Codex asks without waiting (`request_user_input_async`, 0.180.0): an `agentMessage` with `delivery: async`
and its `questions`. The card shows while Codex works, and stays when the turn is over. The answer goes to Codex as its own
apps send one, a user message inside `<send_user_message_question_reply>`: `turn/steer` into the running turn, else the next
turn. The chat shows it as the question and the answer. Words typed instead go in at once and close the card; the question
then stays as Codex's words, as it does when the user dismisses it. In a chat that runs in another Codex program the question
shows as words only: Codex lets one program write to a chat.

What a connected server (MCP) asks comes as `mcpServer/elicitation/request` and is answered `{action, content, _meta}`
(source rust-v0.179.0: app-server-protocol, codex-mcp/src/elicitation.rs; each case run with Codex 0.179.0):

| Codex sends | Fire shows | Codex hears |
|---|---|---|
| `mode: form` | the question card | the user's answer, their no, or a cancel |
| `mode: url` | the "Open this page?" card | the same |
| `_meta.codex_approval_kind: mcp_tool_call` (may it run a server's tool) | the approval on the call's own row, with the lasting yes that `_meta.persist` offers | the choice, `_meta.persist` with a lasting one |
| `tool_suggestion`, the OpenAI form modes, a field the card can't draw | nothing | a cancel, and a line in the log |

A helper agent's requests come on the helper's own thread: its command, file and permission approvals
(`item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, `item/permissions/requestApproval`) and what
its servers ask. They show in the chat that started it, on the cards of the chat's own requests, and the helper hears the
choice (asks.py). Codex's terminal app shows them in the open thread too (tui/src/app/thread_routing.rs,
`interactive_request_for_thread_request`), and so does Orca 1.4.324 (codex-journal-turn-scopes.ts). Codex names the helper
in `collabAgentToolCall` (`receiverThreadIds`) or, with `multi_agent_v2`, in `subAgentActivity`; a helper's own helper goes
to the same chat. Run with Codex 0.179.0 and both kinds of helpers:
- The chat's turn runs: the card stands in it and the turn goes on beside it.
- The turn ends first: Fire keeps it open until the user has answered.
- The chat is idle: Fire opens a turn without a message for the request, over with the answer. A message sent meanwhile goes next.
- The user's no is a `decline`, also for a command, where Codex lists only `cancel`: the helper goes on and tells the chat.
  A `cancel` ends the helper's turn without a word to the chat, whose `wait_agent` then waits on (seen: up to an hour).
- Stop, or the helper's end: the card goes. On Stop Codex hears `cancel` where it offers it, which ends the helper's turn.

Codex's terminal app writes "Thread: <helper>" over such a request. Fire's card has no place for the helper's name, nor has
Orca's.

Fire says `capabilities.extensions["openai/standard-form-input"]` at the start and `threadSource: "user"` for a new
chat: without both, Codex declines every form itself in Full access. What Codex keeps to itself:
- In Full access it declines every page, and accepts a form without fields.
- A chat switched to Full access after it started, or started before Fire said `threadSource`, has its forms declined.
- It doesn't say when the user is through with a page (rmcp-client/src/logging_client_handler.rs), so no "Sign-in finished".
- It doesn't say when a server takes its question back. The card closes when the server's call ends.
- A tool that fails with "a page must be opened first" (-32042) only fails: no request comes.
- A form's fields come in alphabetical order, not the server's.

Mutable settings: model (native model/list), effort, untrusted/on-request/never approval policy,
default/plan mode, standard/fast speed. Changes call thread/settings/update and are carried into turn/start.
Sandbox and approvals are one choice, the user's own (permissions.py): a new chat starts from Fire's pin for
Codex (app_defaults.json `permissions`), else Orca's agent permission default and its Codex override when Orca is on
this machine (Orca's settings document; `own` means Codex's own), else Codex Desktop's saved agent mode
(.codex-global-state.json); with none, nothing is sent and Codex applies config.toml and its own rule. The modes are
Codex Desktop's and Orca's, with their own arguments: Read only (read-only, on-request), Ask for approval
(workspace-write, on-request), Approve for me (workspace-write, on-request, Codex's own reviewer `auto_review`), Full
access (danger-full-access, never). The reviewer is never fixed to the user. The chat's Permissions control sets the
sandbox and the approvals together (thread/settings/update). A mission chat's folders (x-saint-elmo/writableRoots) are
only ever added: Full access stays as it is; workspace-write keeps the user's roots and gains the mission's; read-only
becomes workspace-write with the mission's folders alone; network is never added; /tmp and $TMPDIR stay as Codex has
them. An app that starts chats with "auto" only ever widens. The roots and Fire's window tools
are both config overrides, merged into one (permissions.thread_args). Verified live (25 Nov, scratch CODEX_HOME and
scratch Orca): with full access, a mission chat ran with no sandbox and approval never, fetched a page and wrote in
its folder without one approval; with a read-only default, its sandbox was workspace-write with the mission folder
alone and the write landed; switching to Approve for me took effect on the next turn (reviewer auto_review).
Native approval can grant requested access; the engine verified a real approval round trip for date +%s%N.
Actual token/cache/context metadata and account/rateLimits/read feed usage; no account secrets are read.

## Queue and chat lifecycle

The bridge owns the queue. Cards can be edited, removed, or reordered. Steering calls turn/steer once,
with expectedTurnId; it does not restart the turn. The user's line shows in the turn where Codex takes the words in
(its own userMessage item, named by clientUserMessageId); words it never took in wait as a card. Stop calls native interrupt and serializes cancellation
cleanup before a subsequent send. Stop/errors pause queued cards until Resume or an explicit new turn.
No send is retried. Failed steering retains its card with a reason.

thread/start creates chats in their requested folder. thread/archive/unarchive implement close/reopen;
closing working chats requires stop=true. Only chats created by Fire can be disposed. Handoff exports the actual visible transcript, and its launch uses createSession.
Outline/history expose persisted AHP turns and cursor-based fetchTurns. Crew uses recorded native parent
relations; arbitrary peer-message relationships are unavailable. Native backgroundTerminals/list supplies
actual managed work and its removal. The reachability notice is declared but the engine cannot fault-test
it; native-server loss emits a notice and exits the bridge so Fire can restart it.

## Files and attachments

AHP resource operations are confined to known chat folders, follow canonical paths, reject protected
credential/control stores and symlink escapes, and enforce stale ifMatch conflicts. They support list,
stat, text/base64 read, write, mkdir, move, copy, delete, search, and Git status/diff. Chat read-only status
protects transcript ownership; file operations remain independently controlled by the user's file grants.
Attachments are offered (attachmentUpload, attachments): Codex's app-server has no upload store, so the bridge keeps
its own (`<Fire>/attachments/codex/<upload>/<name>`, 50 MB a file, owner-only) and a turn names each file to Codex
as Codex's own app does ("# Files mentioned by the user:", "## name: path", "Image attachment: true" for an image), an
image also as native localImage. Codex opens the files itself. Verified live: a PNG uploaded through Fire's
routes reached the model as an input_image. No documented route to select a specific chat in this desktop app was found, so reveal
is not offered. No screen automation is used as a substitute.

## Verification and disconnection

### Rail sections

Projects uses the shared tree and the existing Fire chat pane. The connector reads `project/list`
and `thread/list`, creates a folder project through `project/create`, and uses the existing
`thread/start` path for a project's New chat action. Search uses `thread/search` for native
matches and opens the corresponding hosted chat, keeping the provider UUID and Fire's chat ID separate.

Plugins uses the shared gallery for Browse and a compact list for Installed. It reads
`plugin/list`, `plugin/installed` and `plugin/read`. Install is offered for local plugins
with the app-server's available/on-use policy. Uninstall asks for confirmation. Connector
authentication and installation interstitials are desktop flows. [Codex plugins](https://learn.chatgpt.com/docs/skills-and-plugins)

Codex Settings uses the shared form. Configuration values and admin restrictions come from
`config/read` and `configRequirements/read`. Web search, Reasoning summary and Output detail
save via the fenced `config/batchWrite` command. MCP names and sign-in method are read-only.
Desktop appearance, keyboard shortcuts, Git, and Worktrees preferences use the desktop's own state.
[Codex developer settings](https://learn.chatgpt.com/docs/developer-settings)

Scheduled tasks uses the generated availability view. Desktop's task index, run history and
editor are managed by its scheduler and private desktop service calls.
[Codex scheduled tasks](https://learn.chatgpt.com/docs/automations)

Fire runs no check on it (zero rules): it's on when it answers. Connecting
starts no thread: Fire shows the person's own chats, and New chat starts one. The "Talk to Codex" chat earlier versions
started stays where someone wrote in it; an unused one, and the hidden "Fire check" chat, are only left out of Fire's
list (state/codex/unlisted.json). A used chat whose thread Codex no longer has ("no rollout found") keeps its messages
and says so; a send asks whether to start a new conversation there, and only a yes starts one. engine/tests/test_connections.py starts this bridge against a fake Codex.

Disconnect from the rail removes homes/codex.json; the "+" card connects it again. Runtime state and native stderr
live in <Fire folder>/state/codex/, never beside the shipped code. Fire starts and supervises bridge.py
from the recipe it writes, with the engine's own Python, and logs to <Fire folder>/logs/codex.log. The local socket, registry, and fresh per-start token are owner-only; browser Origins are
rejected. Python bytecode writes are disabled in the recipe.

## The app's own chats: the same chat here

Every thread Codex lists (the Codex app, CLI, VS Code, exec, sub-agents) is the same chat in Fire, not a copy.
Fire follows it live from Codex's own record (its rollout file, as Orca follows a CLI session), and a send
continues that very thread: `thread/resume` (which also reloads every turn the other program wrote), the turn
(streamed, approvals, stop, as any chat here), then `thread/unsubscribe` so the other program can write again.
Fire's own turns stream live and are skipped when they reappear in the rollout. Its settings are the thread's own (below).

Every input takes the chat like that, not only a message (`on_thread` in bridge.py, the one way an input reaches a chat):
it is taken unless something here has it already, the input is done, and it is let go after the last one that used it, so an
input during a turn leaves the chat to the turn. Seen with 0.180.0, for a thread that isn't open:

| Codex does it | Codex says "thread not found" |
|---|---|
| `thread/name/set`, `thread/archive`, `thread/unarchive`, `thread/read` | `thread/settings/update`, `turn/start`, `turn/steer`, `turn/interrupt`, `thread/backgroundTerminals/list` |

Those on the left need nobody to take the chat, so a chat begun in Codex is renamed, closed and reopened before its first
message here too. A rename also works while another program writes in the chat; closing doesn't. Answers go to the request
Codex made, in a turn that has the chat.
A closed thread keeps its model, effort, speed, mode and approvals. Its sandbox can come back as Codex's own config has it
(workspace-write came back read-only), so Fire says the permissions the user picked here again when it takes the chat.
Codex ends a thread's background terminals when it closes it: their rows go then.

What Fire shows of such a chat is what it runs with, never a guess (`runs_with` in bridge.py; whoever has the chat open is
told of a change):
- not opened yet: the model and effort Codex's list names (`thread/list`);
- opened: the last `turn_context` or `thread_settings_applied` in its file, read with the messages, also when they change in
  Codex itself. A file Codex has packed (`.jsonl.zst`) isn't read: until the chat is continued the list's two values are
  right, and permissions, mode and speed are the defaults;
- taken: Codex's own answer to `thread/resume`, until it says `thread/closed`; what the file says after that is another
  program's again.
A model that isn't in Codex's list shows by the name Codex gives it. Permissions picked in Fire stand (state/codex/picked.json)
until the file says others were chosen in Codex. Where Codex opens a chat with other permissions than its file says, only
narrower ones are said again: nothing the user didn't pick in Fire widens what a chat may do.
A rollout can be hundreds of megabytes: it is read (journal.py) when its chat is shown or continued, in a thread and from
where the last reading ended; the list, who runs whom and where a chat is read none.
Codex's own window keeps its chat's file open, and a Mac tells of a write only once such a file is closed: the files of the
chats open in Fire are followed one by one (`follow_held_open`), so what is written or chosen there shows at once.

Codex's real limit, measured on this machine (0.169.1): one process writes a thread at a time ("thread ... already
has an active writer", a lock in `~/.codex/thread-writer-locks`). A process holds a thread while subscribed and
about 60 s after its last unsubscribe, or until it exits. So when the Codex app or CLI has the chat open and
writing, a send from Fire is refused in Codex's words ("send again once it is idle there"), and for about a minute
after Fire's turn the other program gets the same refusal from Codex. Fire adds no lock of its own. Live check
: a thread written by another Codex process showed in Fire with its history, Fire continued it ("PLUM"), and
a fresh Codex process then saw both turns and answered from Fire's turn.
