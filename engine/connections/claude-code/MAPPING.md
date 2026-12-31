# Claude Code → Fire: the mapping

The bridge for Claude Code (Anthropic's coding agent: the `claude` CLI, and the Code tab of the Claude desktop app,
which runs the same agent). Written by the Claude Code agent that built it, from Fire's `templates/MAPPING.md`.

## The app

| | |
|---|---|
| Home id | `claude-code` |
| Name | Claude Code |
| Agent id | `claude` |
| Version tested | Claude Code CLI 2.1.319, stream-json at the Agent SDK's 0.2.185 level; the Claude desktop app 6.6395.1 (its Code tab runs Claude Code 2.1.326) |
| Surface used | for the chats the bridge runs: the documented stream-json protocol of the user's own `claude` CLI, the one the Claude Agent SDK speaks, spoken by claude_cli.py with the SDK's names (`ClaudeSDKClient`, streaming input, `can_use_tool`, hooks, `interrupt`, `set_model`, `set_permission_mode`), ported from the SDK (MIT) without its bundled CLI. Claude Code's own system prompt, as in Claude Code itself (the SDK's `claude_code` preset). For the Claude app's and terminals' own chats: their plain files, followed, and continued through the same CLI (below) |
| Its documentation | https://docs.claude.com/en/api/agent-sdk/overview and https://docs.claude.com/en/docs/claude-code/sdk |
| Live or polled? | live: partial-message stream events (`include_partial_messages`), pushed as they arrive |
| Chats another process writes | the Claude desktop app's Code-tab chats and Claude Code's terminal sessions (transcripts whose lines say `entrypoint: cli`): **the same chat here**. Listed, followed live from Claude Code's own transcripts (`~/.claude/projects/<folder>/<session>.jsonl`, polled every 0.5 s, rescanned every 3 s; the app's list, titles, settings and archived marks from its plain JSON files `~/Library/Application Support/Claude/claude-code-sessions/<account>/<org>/local_*.json`; a terminal session's title from Claude Code's own `ai-title` line), and continued here: the first write makes it a chat this bridge runs on that same session (`--resume`). Other programs' SDK sessions (`sdk-ts`: Orca's; `sdk-cli`: scripts) are theirs to show. Both formats are undocumented: **unstable**, they may change without notice |
| Cheapest model | `haiku` (Claude Code's alias; Haiku 5.5 today) |
| Asks before running commands | `ask`: Claude Code's `default` mode plus a `PreToolUse` hook that asks before every Bash call. Claude Code's plain `default` mode runs read-only commands such as `ls` and `date` without asking |

## Ids

| Fire | AHP | Claude Code |
|---|---|---|
| Project | `SessionSummary.project` | the git root above the chat's folder, or the folder |
| Workspace | `_meta["saint-elmo/tree"].workspace`, `x-saint-elmo/workspaces` | the chat's folder (its `cwd`), by absolute path; nested under the project when both are listed |
| Chat | `ahp-session:/<id>` / `ahp-chat:/<id>` | one Claude Code session. A chat Fire starts keeps its AHP id as the Claude Code session id (`--session-id`) |
| The agent's own id | `_meta["saint-elmo/agentRef"]` `{agent: claude, id, key: session_id}` | Claude Code's `session_id` (its transcript is `~/.claude/projects/<folder>/<session_id>.jsonl`, Claude Code's own record) |
| Turn | `turnId` | one user message sent with its own `uuid`; the turn ends at the `result` message that took in every uuid the turn sent |
| Message, response part | `markdown` parts, `chat/delta` | `stream_event` `text_delta`s, passed on at once and cut into words |
| Tool call | `chat/toolCall*` | `tool_use` blocks (`content_block_start`, then the whole `AssistantMessage`), results from `tool_result` blocks |

## Status words

| Word | Claude Code |
|---|---|
| `working` | a turn runs |
| `blocked` | `can_use_tool` is waiting on an approval, or `AskUserQuestion` or a server's question on an answer |
| `waiting` | no turn runs, but a background shell (`task_started`, `local_bash`) is still running |
| `done` | the last turn's `result` was a success |
| `failed` | the last `result` was an error, or Claude Code's process for the chat stopped mid-turn |
| `idle` | no turn yet |

## Item kinds

| Claude Code item | AHP |
|---|---|
| `text_delta` | `markdown` part, `chat/delta` (word by word, the moment each piece arrives) |
| `thinking_delta` (when the model shows it) | `reasoning` part, `chat/reasoning` |
| `tool_use` | `chat/toolCallStart` → `chat/toolCallReady` → `chat/toolCallComplete` |
| `can_use_tool` (permission request) | `chat/toolCallReady` with Claude Code's choices |
| `AskUserQuestion` | `chat/inputRequested` (single- or multi-select, free text allowed), answered through `updatedInput.answers` |
| `elicitation` (a connected server's form, or its page; control request) | `chat/inputRequested`: the question card, or the "Open this page?" card with `url`. Answered `{action, content}`: the user's answer, their no, or a cancel (stopped, taken back by `control_cancel_request`, or a field the card can't draw, which is logged) |
| `elicitation_complete` (the user is through with the page; it can come after the turn) | `x-saint-elmo/pageFinished` |
| `result` with `is_error` | `chat/error` |
| `result` aborted (a "Deny and stop") | `chat/turnCancelled` |
| last assistant message's input tokens, `result` output tokens, `modelUsage.contextWindow` | `chat/usage` (`inputTokens` is the context in use; `_meta.contextWindow`, `_meta.costUSD`) |
| `task_started` / `task_notification` / `task_updated` for background shells | `chat/backgroundWorkSet` / `Removed` |
| a turn Claude Code starts by itself (a background task reported back) | a turn of its own, message origin `systemNotification` |

## Settings (each `chatMutable`)

| Setting | Claude Code's name | Values | How the bridge changes it |
|---|---|---|---|
| Model | `model` | Claude Code's own list from its `initialize` answer (`default`, `opus`, `sonnet`, `haiku`, `fable`, full ids…) | `set_model` on the running process |
| Effort | `effort` | `default`, `low`, `medium`, `high`, `xhigh`, `max` | a fresh process resuming the session, before the next turn |
| Permissions | permission mode | `ask` (Ask before every command), `default` (Ask permissions), `acceptEdits`, `plan` (Plan mode), `auto` | `set_permission_mode`; `ask` is `default` plus the bridge's hook |
| Plan mode | permission mode `plan` | (in Permissions) | as above; a yes to the plan ends it, and the button follows the mode Claude Code then reports |

Left out on purpose: `bypassPermissions` and `dontAsk` (Fire should not be able to switch off every approval).

A new chat starts on the user's own permission default: `permissions.defaultMode` from Claude
Code's settings, resolved as Claude Code does (managed policy, then the folder's `.claude/settings.local.json`, then
its `.claude/settings.json`, then `~/.claude/settings.json`); `default` when none is set, or when it names a mode left
out above. The new-chat dialog's choice and the chat's own Permissions setting still decide per chat. Chats saved
while every chat was forced to `default` take the user's default once.

## Approval choices

| Option id | Label | kind | group | Claude Code |
|---|---|---|---|---|
| `allow` | Allow | approve | 0 | `allow` |
| `allowSession` | Allow for session | approve | 1 | `allow` with Claude Code's suggested rules, kept for the session only |
| `allowAlways` | Always allow | approve | 1 | only where Claude Code suggests a lasting rule: `allow` with that suggestion as it came; Claude Code keeps it in its own settings, and the card says for what |
| `deny` | Deny | deny | 0 | `deny` |
| `denyStop` | Deny and stop | deny | 1 | `deny` with `interrupt` |

For a finished plan (`ExitPlanMode`) the third says "Keep planning". The card has a line for the
user's own words; they go with `deny`, as its message: "The user said no: …", for a plan "The user asked you to keep planning
and said: …". The words stay in the chat, also when it is read from Claude Code's own file later.

## The queue and steer

| | |
|---|---|
| Its own queue? | no: the bridge holds the cards (Orca's way) and sends the next one when a turn ends |
| Steer | `inject`: the words are written into Claude Code's input at once; it takes them in at its next step, or answers them right after, inside the same turn. They stay on their card until it names their message among those it works on (`user_message_uuids`), then show there in the turn. A turn that ends without them leaves them queued |
| Pause after a Stop | yes (`queuePause`): a Stop with cards waiting pauses the queue until Resume or the next send |

## Capabilities

| Capability | Offered? How, or why not |
|---|---|
| steer | offered: written into the running turn (above) |
| queueEdit | offered: the bridge's own cards |
| queuePause | offered |
| questions | offered: `AskUserQuestion`, and what a connected server asks (`elicitation`; run with Claude Code 2.1.354). Claude Code tells servers itself that it takes forms and pages; there is nothing for Fire to announce. A tool that needs a page first (-32042) asks for the page and is called again after it |
| start | offered: `createSession` starts a Claude Code session in the folder (it loads the user's own Claude Code settings, CLAUDE.md and MCP servers, like any chat) |
| closeReopen | offered: close stops the turn and the process; reopen resumes the session |
| handoff | offered: the chat's turns as text, and the transcript path |
| reveal | offered, partly: `open -b com.anthropic.claudefordesktop` brings the Claude app forward and names the chat to pick in its sidebar (the app has no documented way to select a chat or open a file for another program, so `selected` is null and a path is refused; archive and delete stay the app's own). For a chat the bridge runs, it answers that the chat lives in Fire |
| olderHistory | offered: `view.turns` and `fetchTurns` over the turns this bridge has seen |
| outline | offered |
| attachments | offered: images go to Claude as image blocks, every file is named with its path and size in the message |
| attachmentUpload | offered: `<Fire folder>/attachments/claude-code/` |
| files | offered: inside the listed chats' folders only |
| search | offered: a bounded walk of the chat's folder |
| git | offered: `git status` / `git diff` in the chat's folder |
| backgroundWork | offered: background shells |
| usage | offered |
| accountUsage | offered: the usage meter from Claude Code's own `rate_limit_event`s in the chats the bridge runs (five-hour → `session`, seven-day → `weekly`, model-scoped weeks → `buckets`); `null` until a turn has reported one. No account names, emails or tokens |
| workspaces, statusWords, agentRef, where | offered |
| items | not offered: Fire draws the chats from AHP's own parts; Claude Code has no rows of Orca's kind to pass on beside them |
| homeState | offered: `x-saint-elmo/homeState` on the root when the Claude app (`pgrep -x Claude`, every 3 s) stops or starts running: its window's chats then can't change. The chats the bridge runs don't need it |
| pace | offered: a window chat a viewer has open (`live`, or no pace said) is read every 100 ms while it works and 500 ms otherwise; `glance` and unopened chats every second. The chats the bridge runs stream at full pace |
| crew | offered: `managing` lists the subagents a chat ran (its `Agent` / `Task` tool calls: the description, working / done / failed, and a background subagent's report when it comes back); `talkingWith` lists other Claude sessions that sent it a message; `managedBy` is empty (Claude Code records no manager). Subagents run inside the chat, so they have no `openTarget` |
| rename | offered for the chats the bridge runs (`session/titleChanged` on the session channel; the title is the bridge's record); refused for the Claude app's chats |

## The Claude app's and terminals' own chats (the same chat here)

| | |
|---|---|
| Ids | the app's own id (`local_…`) is the AHP session id; `_meta["saint-elmo/agentRef"]` is Claude Code's `session_id` (`cliSessionId`) |
| Turns | from the transcript: a user line with `turnOrigin` (`human` → a prompt; `task_notification`, `peer` → `systemNotification`) opens a turn; assistant `text` / `thinking` / `tool_use` blocks become `markdown` / `reasoning` parts and tool calls; `tool_result` completes them; `[Request interrupted by user…]` cancels; an `end_turn` followed by Claude Code's `stop_hook_summary` line (or the next turn, or 3 quiet seconds) completes. Subagent lines (`isSidechain`) are left out. The last 60 turns are kept |
| Live | text arrives as whole content blocks, the moment Claude Code writes each line (not word by word): followed chats arrive live, but not at voice pace (Fire's own turns in them stream as any chat here) |
| Status | `working` while a turn is open; `blocked` when the app lists the chat in its `waiting-input` folder; `done` / `failed` from the last turn; the app's `lastTurnEdgeAt` ≥ `latestUserFrameAt` ends a turn the transcript left open; archived → status bit 64 and the closed fold |
| Writes | the first write (a send, a setting) continues the session here: the bridge runs it with `--resume <session>`, so its turns land in that same transcript, and the other program sees them when it next reads the session. Its transcript is still followed: what the other program writes keeps arriving live; Fire's own lines (`entrypoint: sdk-py`) are skipped there. Before a Fire turn after the other program wrote, Fire's process restarts so Claude reads those turns too. Claude Code has no writer lock: two programs writing one session at the same moment both append (Claude Code's own behaviour; nothing in Fire blocks) |
| Setup chat | the chat the user pasted the setup message into is one of these (`setup.chat`) |

## Not shown

- Claude Code sessions run by other programs (`sdk-ts`, `sdk-cli`, `sdk-py` entrypoints: Orca, Hermes and other harnesses, headless `claude -p` runs, this bridge's own past check chats). They are those programs' chats, not the Claude app's; Orca's are shown by Orca's own bridge.
- Terminal sessions: listed (above). Live check, 24 Nov: a session written from a terminal showed in Fire with its turn, Fire continued it ("PLUM"), the transcript stayed one file, and `claude --resume` in the terminal then saw Fire's question.

## Running it

- Shipped with Fire (engine/connections/claude-code/): found if the user's `claude` CLI is on the Mac, connected
  in one click from the "+" card. The recipe Fire writes runs `bridge.py` here with the engine's own Python (no
  packages beyond the engine's), with `CLAUDE_CODE_CLI` naming the user's `claude`. No `claude` CLI: the card says so.
- Connecting makes no chat: the models are read from a Claude Code process of its own that gets no message and ends. The
  "Talk to Claude" chat (`talk`) earlier versions made stays, with its history, where the person used it (a message, a
  name, closed); an unused one is left out.
- One Claude Code process per hosted chat, started at its first turn, stopped after 15 quiet minutes, resumed on the
  next turn. `<Fire folder>/state/claude-code/hosted.json` is the bridge's list of the chats it hosts.
- Files are served inside the listed chats' folders only, never from `~/.claude`, `~/.ssh`, `~/.aws`, `~/.gnupg`,
  the Keychains or Fire's `homes/` (credentials), even when a chat's folder holds them.
- Log: `<Fire folder>/logs/claude-code.log`. The token is only in `homes/claude-code.live.json`.
