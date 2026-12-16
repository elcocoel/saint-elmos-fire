"""A recorded-frame stand-in for fire_engine/orca_live_sidecar.cjs: speaks its stdout protocol from a recording.

    python orca_live_standin.py <frames.jsonl> <ops.log> [hold|exit]

Sends "open" for the two global streams, then every recorded line, then holds (reading the engine's ops into
<ops.log>, one per line) or exits. A chat the engine names gets its own "open" line, as the sidecar would.
"""

import json
import sys
import threading

frames, ops, mode = sys.argv[1], sys.argv[2], (sys.argv[3] if len(sys.argv) > 3 else "hold")


def emit(event):
    sys.stdout.write(json.dumps(event) + "\n")
    sys.stdout.flush()


def read_ops():
    with open(ops, "a") as log:
        for line in sys.stdin:
            log.write(line)
            log.flush()
            try:
                for chat in json.loads(line).get("ids", []):
                    emit({"t": "open", "stream": "agentSession.subscribe", "key": "chat:" + chat})
            except ValueError:
                pass
    sys.exit(0)


reader = threading.Thread(target=read_ops, daemon=True)
reader.start()
emit({"t": "hello", "version": None})
emit({"t": "open", "stream": "agentSession.subscribeStatus", "key": "status"})
emit({"t": "open", "stream": "session.tabs.subscribeAll", "key": "tabs"})
with open(frames) as f:
    for line in f:
        if line.strip():
            sys.stdout.write(line if line.endswith("\n") else line + "\n")
sys.stdout.flush()
if mode == "exit":
    sys.exit(0)
reader.join()
