# Fire

One window and one voice for all your agents, on one machine. This is Fire's page: a local page that shows the chats of every connected app (Orca, Claude Code, Codex and others), with Fire's voice (conversation, push to talk, dictation, barge-in, Voice ID) and Fire's composer and controls. Voice and typing go into the same chat, through the same turn and approval lane. There is no cloud, no account and no database: the engine runs on 127.0.0.1 and each app stays the source of truth for its own chats.

## Run

```bash
./setup.sh          # once per machine: the venv, npm workspaces, build
apps/fire/run.sh    # http://127.0.0.1:8848/
```

How to use it is in [`RUN.md`](RUN.md).

## What's on the page

- **Side panel:** the connected app's projects › workspaces › chats, a **Now** section for what is working or needs you, a filter, closed chats in a fold, and the rail's **Open in Orca** and appearance menus.
- **Panes:** Orca's tab strip and split panes; the focused pane's chat gets the voice and the composer.
- **Transcript:** Fire's speaker turns with Orca's row kinds (turn bars, reasoning, tool runs, notices, hand-off cards), a message rail to jump through long chats, and Fire's **Play** under every reply to hear it again.
- **Composer and dock:** Fire's composer, orb and voice controls; Orca's permission picker, the context wheel and the model and effort picker in the composer's bottom row; a voice per chat; mute the spoken reply.
- **Chat lifecycle:** start a chat in a workspace, close it (asks first when the agent is working), reopen it, hand it off to another agent.

## Where the code is

| Path | What |
|---|---|
| `apps/fire/src/` | This door's page: `main.tsx` (the CSS order), the HUD and first-run entries. |
| `packages/fire-floor/src/` | Fire's window, shared with any door that shows Fire's chats: `CompanionFloor.tsx` (panes, tabs, lifecycle), `FireSurface.tsx` (the panes' commands), settings, notifications. |
| `packages/composer-voice/` | Fire's lifted web code (`lift/`, from Saint Elmo Systems) and the shared floor (`src/ChatFloor.tsx`). |
| `packages/transcript`, `side-pane`, `chat-lifecycle`, `orca-client`, `ui`, `tokens` | The shared web packages every door uses. |
| `engine/` | The engine (`fire_engine`, Fire's `voice`): speech, the Orca lane, doors, routes. |
| `apps/fire/tests/e2e/` | The end-to-end suite: real engine, real page. |
