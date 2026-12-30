# Operate Fire's window

When your user asks you to arrange what they see in Fire ("get these out of my face", "put the coordinator beside it", "switch the voice to Chatterbox"), you can do it yourself. Fire's open page tells you what it offers, does what you ask the way a click would, and answers with what it now shows. Your user doesn't have to touch anything.

In every chat of an app connected to Fire (directly or through Orca), these actions are already your own tools (`fire_window`: `chats_panes_view` and `chats_panes_act`), with nothing to set up; use them. The rest of this page is for any other chat.

The installed app takes requests on this account’s saved loopback port. It writes a new agent token each time its engine starts. Use the line for your shell to define `fire`. Each call reads `port` and `agent-token` from the app’s data folder and sends the token in the Authorization header.

**Mac (Terminal)**

```sh
fire() { local d="$HOME/Library/Application Support/Fire" pathpart="$1" port; port=$(cat "$d/port") || return 1; case "$port" in ''|*[!0-9]*) return 1;; esac; shift; if [ "$#" -gt 0 ]; then set -- -H 'Content-Type: application/json' --data-binary "$1"; fi; printf 'Authorization: Bearer %s\n' "$(cat "$d/agent-token")" | curl -fsS -H @- "$@" "http://127.0.0.1:$port$pathpart"; }
```

**Windows (PowerShell)**

```powershell
function fire($path, $body) { $d = Join-Path $env:LOCALAPPDATA 'Fire'; $p = [int](Get-Content -Raw -ErrorAction Stop (Join-Path $d 'port')); $t = (Get-Content -Raw -ErrorAction Stop (Join-Path $d 'agent-token')).Trim(); $r = @{ Uri = "http://127.0.0.1:$p$path"; Headers = @{ Authorization = "Bearer $t" }; MaximumRedirection = 0 }; if ($body) { $r.Method = 'Post'; $r.ContentType = 'application/json'; $r.Body = $body }; Invoke-RestMethod @r }
```

**Linux (shell)**

```sh
fire() { local d="${XDG_DATA_HOME:-$HOME/.local/share}/Fire" pathpart="$1" port; port=$(cat "$d/port") || return 1; case "$port" in ''|*[!0-9]*) return 1;; esac; shift; if [ "$#" -gt 0 ]; then set -- -H 'Content-Type: application/json' --data-binary "$1"; fi; printf 'Authorization: Bearer %s\n' "$(cat "$d/agent-token")" | curl -fsS -H @- "$@" "http://127.0.0.1:$port$pathpart"; }
```

Run these in the same shell. The first asks the open page for its actions, the second reads its view, and the third hides one chat.

```sh
fire /api/surface '{"operation":"discover"}'
fire /api/surface '{"operation":"invoke","action":"view.read","arguments":{}}'
fire /api/surface '{"operation":"invoke","action":"chats.hide","arguments":{"chats":["Worker A"]}}'
```

With Node installed, run `node surface.mjs list` or `node surface.mjs read` from this guide’s folder. In the repository the same command is `node tools/surface.mjs`. Both find the installed app automatically. To use a development engine, pass its address with `--url`.

## The answer

Every answer is `{ok, code, message, result, door}`. A change answers `result.said`: one short sentence of what was observed, for you to tell your user, and `result.view`: the screen as it is now. When `ok` is false, `code` says why (`chat_unavailable`, `chat_ambiguous` with the candidates, `surface_unavailable` when no page is open, `surface_timeout` when the outcome is unknown: read the view before trying again).

## What the page offers

Run `discover` for the current list; it is the authority. Today, in Fire:

| Action | What it does |
|---|---|
| `hud.show`, `hud.hide`, `hud.toggle` | Show, hide or toggle the Fire app’s floating chat. With no argument it uses Fire’s focused chat. To put another chat in the HUD, pass its title or id in `chat`. |
| `read_window_below` | Identify the window underneath the HUD or main Fire window, including its bounds. macOS supplies titles when Fire already has Screen Recording access. |
| `view.read` | The screen now. Read it before acting and to check a result. |
| `chats.open {chat, pane?}` | Bring a chat to the front (it gets the voice and typing). |
| `chats.hide {chats}` | Hide chats from this door. They keep running; nothing is stopped. |
| `chats.show {chats}` | Bring hidden chats back. |
| `chats.close {chat}` | Stop and close a chat. While it works, Fire asks your user, who answers on screen or by voice ("yes" or "no"). Only your user can answer: tell them it is asking. |
| `chats.rename {chat, title}` | Rename a chat (its own name in its app). |
| `panes.split {chat, pane?, side?}` | Open a chat in a new pane beside another. A chat of another workspace opens in a group of its own beside that pane's group (or in the group already showing its workspace); the other groups stay as they were. |
| `panes.focus {pane}` | Give a pane the voice and typing. |
| `panes.closeTab {tab}` | What a tab's × does: a chat hides, a file closes. |
| `roles.set {chats, role, coordinator?}` | Remember what your user said about who is who: coordinators, and the workers of a coordinator. Kept for every door. |
| `roles.forget {chats}` | Forget it. |
| `chats.showOnly {keep}` | `coordinators`: hide every chat named a worker (they keep running), leave the rest; it names the chats nobody classified, so you can ask your user once. `everything`: bring every hidden chat back. |
| `panes.arrange {chats, shape?}` | Lay chats out, each in its own pane: a grid, side by side or stacked. `chats` may be `"all"`. |
| `chats.start {count?, beside?, agent?}` | Start new chats in their app, as the tab strip's "+" does: one, or a hundred. Each is a real agent, idle until talked to. The first message is your user's: `prompt` answers `user_only`. |
| `appearance.read`, `appearance.setTheme {theme}`, `appearance.setMode {mode}` | The theme and mode: read them, switch them. |
| `themes.save {theme, mode?}`, `themes.remove {theme}` | Make a theme your user describes, or change one, and show it at once (`THEMES.md`); remove one they made. |
| `layout.read {name?}`, `layout.switch {name}`, `layout.clone {name, as?}` | The window's layout: which part goes where (rail, panel, panes, usage strip). Read it, copy Fire's own and edit the copy's file, then switch (`LAYOUTS.md`). Control-Option-Shift-Escape always brings Fire's own back. |
| `layout.toggle {id?}`, `layout.show {id?}`, `layout.hide {id?}`, `layout.resize {id?, px?, weight?}` | Show, hide or size any part of the window as its button, its edge and its sashes do: the panel (the default, and `"tools"` for the workspace tools' width) or any node of the layout by id or block name. The layout's file is not changed; `layout.read` answers what is drawn (`arranged`). |
| `layout.move {id, to, where}`, `layout.reset`, `layout.arrange {on?}` | Move a block beside another (`before`, `after`, `left`, `right`, `above`, `below`) or into tabs with it (`tab`); give back the file's sizes and places; turn arrange mode on or off (`LAYOUTS.md`). Kept per door and layout; `undo` puts each back. |
| `sections.toggle {section?}` | Open or close one of the app's sections (search, tasks, explorer, source control, checks…), as its button and its key do; `view.read` lists them under `window.sections`. One kept in Settings (`side: settings`) opens its page there. Left out: the tools on the right. |
| `search.quickAction {action}` | Open Search on one of its quick actions: a new workspace, deleting this one (it asks the user), a terminal or a browser tab. |
| `apps.select {app}`, `apps.add` | Show an app's chats in the panel (its logo on the rail); open the + card. |
| `workspaces.next`, `workspaces.prev`, `workspaces.select {index}`, `workspaces.back`, `workspaces.forward` | Pick a workspace, as the workspace keys do. |
| `workspaces.search`, `workspaces.rename`, `workspaces.focusList`, `projects.toggleCollapse` | The workspace list: its search, the picked one's name to type, the keyboard on the list, every project folded or open. |
| `tab.next {sameType?}`, `tab.prev {sameType?}`, `tab.select {index}`, `tab.recent`, `tab.reopen`, `tab.close`, `tab.rename`, `tab.new` | The focused pane's tabs, as the tab keys do: move between them, open the chat closed last again, close the one in front, open its name to type, start the default agent's chat there. |
| `pane.zoom {pane?}`, `pane.split {direction}`, `pane.next`, `pane.prev` | Show only one pane, or all again; move the tab in front into a new pane right or down; focus the next or previous pane. |
| `app.reset` | The escape hatch (Control-Option-Shift-Escape): Fire's own layout back, the user's files kept. |
| `editor.find`, `editor.preview`, `editor.toggleWordWrap`, `editor.copyContext` | The file in front: its find bar, a Markdown file as it reads, long lines wrapped or not, the selection copied with its place. |
| `explorer.copyPath {relative?}`, `explorer.copy`, `explorer.cut`, `explorer.paste`, `explorer.rename`, `explorer.delete {permanently?}`, `explorer.undo`, `explorer.redo` | The Explorer's file the keyboard is on. Deleting asks the user. |
| `terminal.search`, `terminal.selectAll`, `terminal.copy`, `terminal.close`, `terminal.split {direction}`, `terminal.focus {step}` | The terminal the keyboard is on. |
| `terminal.expand`, `terminal.equalize`, `terminal.setTitle`, `terminal.clearTitle`, `terminal.tab {step}`, `terminal.toggleChat` | The terminal pane: one terminal of a split alone or all again, its title to type or its own back, the workspace's next or previous terminal tab, back to the chat. |
| `editor.replace`, `editor.addReviewNote` | A file being edited: its replace bar; a Markdown file's review notes with a new note to type. |
| `chat.find`, `speech.step {direction}`, `viewer.zoom {direction}`, `comment.format {mark}`, `comment.submit`, `settings.search` | Find in Chat; the sounding reply's next or previous phrase; the image viewer's zoom; a comment's format and post; Settings' search. |
| `files.quickOpen`, `files.openMarkdown`, `files.closeAll` | Go to File, Open Markdown, Close File Tabs. |
| `appearance.menu`, `usage.open`, `usage.refresh`, `models.open`, `setup.open`, `orca.menu` | The rail's and the usage strip's buttons: the Appearance menu, the usage, the models on this machine, Setup, Open in Orca. |
| `help.report {happened?}` | Open the report about Fire, with “What happened?” filled in for your user to change ([When Fire is the trouble](#when-fire-is-the-trouble)). |
| `undo` | Undo the last change made through these actions: calls made together are one change. |
| `voice.openSettings`, `voice.closeSettings` | Voice settings. |
| `voice.pickBox {box}` | Use a voice engine for every chat. An engine this computer hasn't installed isn't picked; the answer says why. |
| `voice.pickVoice {voice, scope?}` | Pick the speaking voice, for this chat or all chats. |
| `controls.inspect`, `controls.find`, `controls.activate`, `controls.setValue`, `controls.setChecked`, `controls.dismiss` | Any visible control, for anything the named actions don't cover: inspect, then act on a handle. The ones marked `humanOnly` are your user's alone: the answers on an approval or a question, a chat's permission mode, the composer's Send, a queued message, a new chat's first message, a handoff's start, a bot's questions, comments and automations, a new file's name. |

Chats are named by their title (or a part of it that names one chat) or their id, as `view.read` shows them. Panes are numbered from the first (left or top).

Every button and key in the window runs one of these commands, so whatever your user can do there, you can too, by the same name. A few are your user's own and answer `user_only` when you call them: `voice.dictate` (it turns on the microphone), `phone.pair` (it lets a phone on this network connect), `app.update` (Fire restarts), `terminal.paste` (it types the clipboard into a running program), `terminal.clear` (its output goes), `terminal.quickCommands` (they run in the terminal), `editor.save` (it saves the user's edit), `composer.alternateSend` and `composer.steerQueue` (they send or steer the user's own words), and `floating.toggle`, `floating.maximize`, `floating.minimize`, `dashboard.toggle` and `app.forceReload`, which open the user's own windows or reload Fire. `discover` marks them `userOnly`.

The keys are data too: each row of `fire-shortcuts.json` (in the contract's `world` folder) names the command its key runs, its arguments and when it applies.

## Every app's own commands

Each connected app's own commands come through the same door, by name: its workspaces, a chat's options and history, its settings. `discover` with `"world": true` adds the ones you may run (`"family": "chats"` gives one family), each with what it acts on and its arguments, and `invoke` runs one, even with no window open. Name what it acts on in `arguments.target`, as `{home, kind, id}`. `COMMANDS.md`, which Fire writes beside this page, lists every command, and whether you may run it, the user confirms it, or it is your user's own. Those answer `action_unavailable`: ask your user to do it in Fire.

Some of the commands you may run take an argument that is your user's own, marked `userArguments`: one that runs something (a terminal's `command` or `env`, a new worktree's setup script or first command), allows something without being asked, or speaks into a chat. With one of them the command answers `refused`, says why, and does nothing. Call it without: a plain terminal, worktree or chat opens as asked. A worktree you make doesn't run its project's setup script. Files and folders whose names start with a dot are your user's own to change here too. To run a command or change such a file, use your own tools, where your app asks your user.

## When Fire is the trouble

Your user says something in Fire is slow, broken or missing: speech takes long, an app's chats don't show, a button does nothing. Then:

1. **Read the facts**: `help.facts`, no arguments. It works with no window open. It answers with this computer, this Fire and its last update, how long the last sentences and phrases took, each connected app with its chats, how long its last list took and its last fault, and the last errors. A fact Fire can't read is `unknown`.
2. **Try to help**: say what you see in plain words and what your user can do about it. Don't guess past the facts.
3. **If that isn't enough, offer the report**, and open it when they want it: `help.report {happened}` with what went wrong, in their words and without names, folders or what their chats say. They can change it.

You can't send it, and no command does. Your user reads it and presses Send, or not. Say so, and never say it was sent.

## Try, propose, and your user fires

A door that acts on something that matters (money, files, anything that can't be undone) takes your user's words as a script and offers three commands under its own name. `<door>.try {script}` checks it with no effect: the answer says exactly what it would do, one line each in `result.will`, or why it can't in one line (`refused`). `<door>.propose {script, note?}` checks it again and puts it on screen, waiting, marked as yours. `<door>.fire` is your user's own and answers `user_only`: only their click or key runs it, and it checks once more first. A refused script never waits on screen. A new proposal replaces the one waiting, and `<door>.dismiss` takes it away. Try until the answer is what your user said, propose it, then tell them it is waiting for them.

## Many at once

Calls run one after another, in the order they arrive, so you can send several together. A long one, such as a hundred new chats, keeps its call open until it's done. Calls made together are undone together.

## Themes and layouts

When they describe a theme, `THEMES.md` says how to make it. When they want things somewhere else in the window ("put the panel on the right"), `LAYOUTS.md` says how. When they want Fire on their phone away from home ("I want a tunnel"), `TUNNEL.md` says how.

## The rules

- **Act only when your user asks**, and only on what they asked about. Hiding is safe (the chat keeps running, and `undo` brings it back); stopping is not yours to confirm.
- **The current door.** A call reaches the door your user is talking in. Add `"door":"<name>"` (another door's name) only when they name it.
- **Say what was observed.** Tell your user `result.said`, in one short sentence, and that they can say "undo". If `ok` is false, say what didn't happen.
