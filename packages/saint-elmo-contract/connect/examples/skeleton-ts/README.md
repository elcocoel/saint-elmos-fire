# A TypeScript bridge to start from

A whole bridge with a toy "echo app" behind it, on AHP's own types and reducers (`@microsoft/agent-host-protocol`
1.1.0, MIT). It works as it is, so you can see your setup work before you map your own app. It runs on plain Node 22 (22.6 or newer), with no build step.

| File | What | Change it? |
|---|---|---|
| `bridge.ts` | The toy app, and the mapping from an app to the contract | Yes: every place marked `your app:` |
| `host.ts` | The AHP host: handshake and version negotiation, state through AHP's reducers, `serverSeq`, replay, `listSessions`, the live file | No |
| `ws-server.ts` | A WebSocket server on Node's `http`: unix socket or 127.0.0.1, the Bearer token, no browser Origin | No |

1. For a trial run, copy this folder to `~/.fire/bridges/<your id>-toy/`, and run `npm install` there.
2. Copy `home.sample.json` to `~/.fire/homes/<your id>-toy.json` and put your paths in it (absolute: `~` isn't
   expanded in the command; `command -v node` gives node's). Fire sees the entry, starts the bridge, and the toy's
   chats show on its rail.
3. If you want a self-test too: make its folder `~/.fire/scratch/<your id>-toy/` and run
   `node ~/.fire/connect/check.mjs <your id>-toy`. Then delete the toy's entry: it says nothing about your app.

Then, in your real bridge folder (`<your id>`), replace the toy with your app. What the toy does: a chat answers "ok: <your words>", streamed word by word; a
message asking to list the files runs a tool that needs no approval; a message asking to run a shell command asks for
approval first, with the app's own three choices (and the toy runs nothing but `date`); a turn can be stopped; messages
sent during a turn wait in the queue, which the bridge holds.

This example is MIT-licensed (`examples/LICENSE`): copy it, change it and ship it under any terms.
