# The Saint Elmo contract

AHP 1.1.0 plus the `saint-elmo/1.0` extension: what a bridge in a home app (Codex, Claude Code, OpenCode, Hermes,
Orca…) speaks so that Fire can show and drive that app's chats. Fire is a receiver: it
shows whatever a bridge sends, and checks nothing. This
package is the spec. Status: **candidate**.

This package has no `src/` on purpose: the doors' Tailwind scans `packages/*/src`, so nothing here can reach a
page's CSS.

| Path | What |
|---|---|
| `contract.json` | The index: the levels (the guide's grouping: Talk, All chats, then the layers, each capability in one), the AHP pin, the transport, the handshake, the core, every capability with how the self-test tries it, every extension request, action, notification and `_meta` key, errors, ids, the registry, versioning |
| `schema/saint-elmo.schema.json` | JSON Schema (2020-12) for every `x-saint-elmo` request, result, action and notification and every `_meta["saint-elmo/…"]` key. Each result is today's engine JSON for its `/api` route |
| `schema/registry.schema.json` | `~/.fire/homes/<id>.json` (the agent writes it), `<id>.live.json` (the running bridge), both read as they are |
| `schema/report.schema.json` | The self-test's report, `<id>.check.json` |
| `ahp-1.1.0/` | AHP 1.1.0's schemas and test cases, pinned (tag `spec/v1.1.0`, `a501ea4`, MIT; `PROVENANCE.md`) |
| `world/families/` | Each family claims methods from the pinned Orca catalog and maps them to entities, commands and events or records a reason for exclusion. Run `tools/world_check.py` to check coverage. |
| `world/homes/<home>/<section>.json` | Section descriptions bind a home’s rail section to a shared Fire view. Version 1 supports list with details. The schema checks structure and `tools/world_check.py --engine URL` checks typed fields, targets and arguments against the running command catalogue. |
| `examples/*.json` | Example frames and files: the handshake, the tree, a live turn with an approval, the queue, the extension's requests, the registry |
| `tools/spec_check.py` | The spec check: every example (and every ```` ```json frame ```` block in the Markdown here, or in files you name) validates; `contract.json` agrees with the schemas |
| `tools/test_spec_check.py` | Proves the spec check refuses bad frames |
| `check.mjs` | **The self-test**, an agent's own tool if it wants one (Fire doesn't run it), one file on plain Node 22: `node check.mjs <home id> [--homes <folder>] [--by agent\|test] [--keep <checks>]` (`--keep`: skip what an earlier run tried). Built from `check/` (`check/build.mjs`, esbuild, AHP's library bundled in) |
| `check/` | The self-test's TypeScript on AHP's own client and reducers: `ws.ts` (a WebSocket client on Node's `http`: unix socket, Bearer token), `link.ts` (one connection, recorded and mirrored), `checks.ts` (the four core checks and every capability), `schema.ts` (the contract's schemas, bundled), `main.ts` (the command line, the report and the summary) |
| `tools/test_check.py` | The self-test against the fixture home: everything in full mode, the core in AHP-only mode, and what it finds in each broken bridge |
| `connect/` | **The guide (6b.10):** `START.md` (the message to paste, a few lines), `GUIDE.md` (one page that informs: where Fire is, how to map an app’s capabilities, the wire format, where the files go), `templates/MAPPING.md`, `examples/orca/MAPPING.md` (the worked example), `examples/skeleton-py/` and `examples/skeleton-ts/` (whole bridges with a toy echo app, each passing the core as it is), `llms.txt`. No notes on particular apps: the agent in the other app works out its own bridge. The engine (`engine/fire_engine/homes/connect.py`) serves it at `/connect/` and writes it to `<Fire folder>/connect/` together with `contract.json`, `world/`, `schema/`, `ahp-1.1.0/`, `check.mjs`, `examples/*.json` (as `examples/frames/`) and the Python kit (as `kit-py/`) |

```
.venv/bin/python packages/saint-elmo-contract/tools/spec_check.py [guide.md …]
.venv/bin/python -m pytest packages/saint-elmo-contract/tools -q -p no:cacheprovider     # spec check, and the self-test on the fixture home
node --max-old-space-size=1024 packages/saint-elmo-contract/check/build.mjs              # rebuild check.mjs (AHP_LIB until the library is pinned)
```

## The self-test

`check.mjs` reads `<homes>/<id>.json` (`SAINT_ELMO_HOMES`, or `--homes`), starts the bridge from its recipe when no
live bridge is registered (and stops it after), connects as an independent AHP client, and tries, in a test chat of the
agent's own (the entry's `check.chat`):

- **Safe:** the live process alive and the user's; local only; no token and a wrong token turned away, and a browser
  Origin; ping before initialize; AHP's version-negotiation cases (for the profile's 1.0.0 baseline); the profile; the
  token not in the recipe's log.
- **Shown:** the test chat listed; every session with its folder, provider and status; the tree fields valid and the
  test chat marked; snapshots; `serverSeq` rising; `reconnect` replaying or re-snapshotting to the same state; the state
  AHP's own reducers build from the actions equal to a fresh snapshot (root, session and chat).
- **Live:** a turn that lists the folder: it starts, streams (95% of text gaps at most 250 ms), opens and closes a
  tool call, and completes.
- **Driven:** the send echoed once with the self-test's clientSeq; two messages queued mid-turn, one removed, the other
  becoming the next turn; Stop ending that turn as cancelled; every `chatMutable` setting written to its current value.
- **Each declared capability** on its own (contract.json → capabilities). Not declared with a reason: "not offered".

`contract.json` → `behaviours` names what else a chat can do ("/" commands, order kept, reasoning, tools in old chats, and so on). A bridge doesn't declare these; each of Fire's own connections answers every capability and every behaviour in its `engine/connections/<app>/features.json` (`engine/fire_engine/connection_features.py`).
  Reveal and homeState are "unconfirmed": only the user can see them. `--keep` skips what an earlier run tried.

It writes `<id>.check.json` (schema/report.schema.json, with every failed step's frames) and `<id>.check.txt`, and
exits 0 when the core works. Nothing it finds changes what Fire shows. One bridge start per home at a time:
`<id>.lock` holds its pid, so the self-test and Fire take turns. Run from a Fire folder's `connect/`, it reads
that folder's `homes/`. Chats it starts are closed again. Against the fixture home a full run takes about 6 s.

## Reading AHP's schema

AHP's schema is generated from TypeScript and writes every union as `oneOf`. Its snapshot-state union includes
`EmptyState` (`{type: object}`), which matches every object, so a strict validator refuses every non-empty snapshot.
TypeScript unions aren't exclusive, so the spec check reads `oneOf` as `anyOf` for AHP's own schemas (ours stay
strict), and checks each action against the definition its `type` names.

## What 6b.1 confirmed

1. **AHP's TypeScript library over a unix socket.** Its client takes any transport with `send`, `recv` and
   `close` (`AhpTransport`). Its own `WebSocketTransport` needs the global `WebSocket`, which in Node 22 can't open a
   unix socket or set an `Authorization` header. So the check brings a small WebSocket client of its own, on Node's
   `http` (unix socket path, Bearer header, no Origin), and hands it to the library. No `ws` dependency. Proven
   end to end in 6b.3.
2. **Orca exposes the agent's own thread id.** `agentSession.history`'s result carries
   `providerSession: {key, id, …}` beside `page` (Orca @ ccd4592, `agent-session-wire.ts`), and live Orca 1.4.255
   fills it (`key: "session_id"`, a UUID, read on this builder's own chat). So the Orca bridge can tag every chat with
   `_meta["saint-elmo/agentRef"]` and a chat two homes can see is shown once.
3. **A Codex client can't set the queue.** Codex 0.166's app-server has 106 client requests and none reads or sets a
   queue; its only queue message is the notification `thread/queue/changed`, which carries just `threadId`. So the
   Codex bridge holds the queue itself (`dialect.queue: "bridge"`), Orca's way, and steers with `turn/steer`.
