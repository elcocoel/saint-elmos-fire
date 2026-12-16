# A Python bridge to start from

`bridge.py` is a whole bridge with a toy "echo app" behind it. It works as it is, so you can see your setup work
before you map your own app.

1. For a trial run, copy this folder to `~/.fire/bridges/<your id>-toy/`.
2. Make its environment: `python3 -m venv .venv && .venv/bin/pip install 'websockets>=13'` (Python 3.11 or newer).
3. Copy `home.sample.json` to `~/.fire/homes/<your id>-toy.json` and put your paths in it (absolute: `~` isn't
   expanded in the command). Fire sees the entry, starts the bridge, and the toy's chats show on its rail.
4. If you want a self-test too: make its folder `~/.fire/scratch/<your id>-toy/` and run
   `node ~/.fire/connect/check.mjs <your id>-toy`. Then delete the toy's entry: it says nothing about your app.

Then, in your real bridge folder (`<your id>`), replace the toy with your app: every place that is about your app is marked `# your app:`. The bridge's part
(below "the bridge") mostly stays as it is. Fire's host kit (`~/.fire/connect/kit-py/saint_elmo_kit`, found by
`bridge.py` itself) does the socket, the token, the handshake, `serverSeq`, snapshots, replay and `listSessions`.
`kit-py/saint_elmo_kit/fixture_home.py` is a fuller example on the same kit: steer, questions, attachments, files,
start, close and reopen, and every `x-saint-elmo` request.

What the toy does: a chat answers "ok: <your words>", streamed word by word; a message asking to list the files runs a
tool that needs no approval; a message asking to run a shell command asks for approval first, with the app's own three
choices (and the toy runs nothing but `date`); a turn can be stopped; messages sent during a turn wait in the queue,
which the bridge holds.

This example is MIT-licensed (`examples/LICENSE`), and so is Fire's host kit, which it imports
(`kit-py/saint_elmo_kit/LICENSE`): copy them, change them and ship them under any terms.
