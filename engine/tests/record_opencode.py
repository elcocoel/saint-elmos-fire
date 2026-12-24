"""Record what the real OpenCode's server says, for ``fake_apps/recorded_opencode.py``. From scratch homes, against the
made-up model; no account, nothing of the user's:

    REAL_OPENCODE=<{"2.6.7": "/scratch/opencode", ...}.json> .venv/bin/python engine/tests/record_opencode.py

Each recording is checked as it is made: the chats the player makes of the events must be the chats the real server answers
with. Nothing of the machine it ran on is kept: folders become ``{cwd}`` and ``{home}``."""
from __future__ import annotations

import asyncio
import json
import sys
import tempfile
from contextlib import suppress
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent), str(HERE.parent / "connections" / "opencode"), str(HERE / "fake_apps")]

import opencode_worlds  # noqa: E402
import recorded_opencode as player  # noqa: E402
from native import NativeError, start_server, stop_server  # noqa: E402
from server_client import NEEDED  # noqa: E402
from test_acp_recordings import NOTES, made_up_model  # noqa: E402

TURNS = ("WAVE2_A_FILE_CHANGE", "WAVE2_A_FILE_APPROVAL", "WAVE2_A_COMMAND_OUTPUT", "WAVE2_AN_ORDER", "WAVE2_A_QUESTION", "WAVE2_A_STEER",
         "WAVE2_A_SUBAGENT", "Run `rm -rf ./gone`", "Count from one to thirty", "ADDED_WORDS for you", "Hello", "/compact")
#: What Fire's lists and settings ask of any OpenCode; ``fs`` and ``stats`` are left to the tests that make their own.
ANSWERS = ("model", "model/default", "agent", "command", "skill", "provider", "location", "project", "config", "permission/saved", "vcs", "worktree")
#: Events that say nothing Fire hears, or something of this machine.
SKIPPED = ("session.instructions.updated", "session.usage.updated", "session.step.first-token", "session.step.streamed", "session.tool.input.ended")
LEFT_OUT = ("started", "slug", "version", "subpath", "seq", "native")
ENDS = tuple(f"session.execution.{end}" for end in player.ENDS)


class Recorder:
    def __init__(self, server, work):
        self.server, self.work, self.seen, self.done = server, work, [], {}

    async def listen(self):
        async for event in self.server.events():
            if event:
                self.seen.append((asyncio.get_running_loop().time(), event))

    async def ask(self, method, path, body=None, **query):
        return await self.server.ask(method, path, body, **query)

    async def until(self, right, what):
        for _ in range(900):
            if right():
                return
            await asyncio.sleep(0.02)
        raise AssertionError(f"never saw {what}")

    async def turn(self, words):
        """One message in a chat of its own, everything it asks allowed or answered: its events, as steps to play."""
        sid = (await self.ask("POST", "/api/session", {"location": {"directory": str(self.work)}}))["data"]["id"]
        if words == "/compact":  # a chat needs something to compact
            await self.turn_in(sid, "Hello")
        start = len(self.seen)
        await self.turn_in(sid, words)
        await self.check(sid)
        steps, delivered, last = [], False, None
        for at, event in self.seen[start:]:
            kind, data = event["type"], event.get("data") or {}
            if not delivered:
                delivered = kind == "session.inbox.delivered"
                last = at
                continue
            if not kind.startswith(("session.", "permission.", "form.")) or kind in SKIPPED or kind in ("permission.replied", "form.replied"):
                continue
            data = {key: value for key, value in data.items() if key not in LEFT_OUT}
            if data.get("location"):
                data["location"] = {"directory": data["location"]["directory"]}
            after, last = round((at - last) * 1000), at
            before = steps[-1] if steps else None
            if before and kind.endswith(".delta") and before["type"] == kind and after < 20:
                key = "text" if kind == "session.compaction.delta" else "delta"
                before["data"][key] += data[key]
                continue
            steps.append({"type": kind, **({"after": after} if after >= 20 else {}), "data": data})
        end = next(i for i in range(len(steps) - 1, -1, -1) if steps[i]["type"] in ENDS)
        if words.startswith("Count"):  # it is stopped in the middle, as every test does: the player ends it itself
            end = next(i for i in range(len(steps) - 1, -1, -1) if steps[i]["type"].endswith(".delta")) + 1
            steps[end:] = [{"type": "hold", "data": {}}]
        return json.loads(json.dumps(steps[:end + (words.startswith("Count"))]).replace(sid, "{session}"))

    async def turn_in(self, sid, words):
        start = len(self.seen)
        def since(*kinds, chat=None):
            return [event for _, event in self.seen[start:] if event["type"] in kinds and chat in (None, event["data"].get("sessionID"))]
        way = "compact" if words == "/compact" else "prompt"
        await self.ask("POST", f"/api/session/{sid}/{way}", {} if way == "compact" else {"text": words})
        if words.startswith("Count"):
            await self.until(lambda: len(since("session.text.delta")) > 50, "the count")
            await self.ask("POST", f"/api/session/{sid}/interrupt")
        answered = set()
        def over():
            for event in since("permission.asked", "form.created"):
                data = event["data"].get("form") or event["data"]
                if data["id"] not in answered and (data["sessionID"] == sid or since(*ENDS, chat=sid)):  # a sub-agent waits: the chat's turn ends
                    answered.add(data["id"])
                    asyncio.ensure_future(self.reply(event["type"], data))
            return len(since(*ENDS, chat=sid)) == (2 if words == "WAVE2_A_SUBAGENT" else 1)
        await self.until(over, f"the end of {words!r}")
        await asyncio.sleep(0.3)

    async def reply(self, kind, data):
        path = f"/api/session/{data['sessionID']}/{kind.partition('.')[0]}/{data['id']}/reply"
        await self.ask("POST", path, {"decision": "once"} if kind == "permission.asked" else
                       {"answer": {data["fields"][0]["key"]: "Summary", data["fields"][1]["key"]: "Meeting notes"}})

    async def check(self, sid):
        """The player keeps the chat as the real server does."""
        state = json.loads(json.dumps(player.EMPTY))
        for _, event in self.seen:
            if event["type"].startswith("session."):
                player.apply(state, event)

        def bare(message):
            message = {key: value for key, value in message.items() if key not in ("time", "metadata", "snapshot")}
            for part in message.get("content") or []:
                part.pop("time", None)
            return message
        real = [bare(message) for message in (await self.ask("GET", f"/api/session/{sid}/message", limit=200))["data"]][::-1]
        made = [bare(message) for message in state["messages"][sid]]
        assert made == real, f"the player keeps this chat otherwise:\n{json.dumps(made, indent=1)}\n{json.dumps(real, indent=1)}"


async def record(version):
    with tempfile.TemporaryDirectory(dir="/tmp", ignore_cleanup_errors=True) as folder:
        root = Path(folder).resolve()
        work = root / "work"
        (work / "notes").mkdir(parents=True)
        for name in NOTES:
            (work / "notes" / name).write_text("")
        with made_up_model(work, root / "model.jsonl", real=True) as model:
            program, _, _ = opencode_worlds.install(version, root / "app", work, model)
            server, process = await start_server(str(program))
            recorder = Recorder(server, work)
            listening = asyncio.create_task(recorder.listen())
            try:
                await asyncio.sleep(1)
                turns = {words: await recorder.turn(words) for words in TURNS}
                answers, project = {}, None
                for name in ANSWERS:
                    query = {"projectID": project} if name in ("permission/saved", "worktree") else {} if name == "project" else {"location[directory]": str(work)}
                    with suppress(NativeError):
                        answers[f"/api/{name}"] = await recorder.ask("GET", f"/api/{name}", **query)
                    if name == "location":
                        project = answers["/api/location"]["project"]["id"]
                routes = await server.routes()
            finally:
                listening.cancel()
                await stop_server(process)
        kept = {"about": "What the real OpenCode's server said to record_opencode.py, against a made-up model.", "version": version,
                "routes": {path: sorted(routes[path]) for path in NEEDED if path in routes}, "project": project, "answers": answers, "turns": turns}
        words = json.dumps(kept, indent=1, ensure_ascii=False)
        for path, name in ((work, "{cwd}"), (root / "app" / "home", "{home}")):
            words = words.replace("/private" + str(path).removeprefix("/private"), name).replace(str(path).removeprefix("/private"), name)
        for skill in (kept_words := json.loads(words))["answers"].get("/api/skill", {}).get("data", []):
            skill.pop("content", None)  # long, and never shown
        opencode_worlds.RECORDINGS.mkdir(parents=True, exist_ok=True)
        (opencode_worlds.RECORDINGS / f"{version}.json").write_text(json.dumps(kept_words, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    for each in opencode_worlds.REAL:
        asyncio.run(record(each))
        print(each)
