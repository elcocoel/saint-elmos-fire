"""Defaults per app, live: set a default model (and effort, where the app has one) in a
throwaway engine, open a new chat with nothing chosen, and the chat runs on it; the app's own config files are
unchanged (hash before and after). One agent program at a time; nothing opened on screen; one one-line turn per app.

    .venv/bin/python engine/tests/live/test_defaults_live.py claude-code
    FIRE_LIVE_WORKSPACE=inanna .venv/bin/python engine/tests/live/test_defaults_live.py hermes

``FIRE_LIVE_DEFAULT=<id>`` names the model to pin (else a small, non-local one other than the app's default).
"""

from __future__ import annotations

import hashlib
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_acp_live import FIRST, LOCAL, WORKSPACE, Check, Step  # noqa: E402

HOME = Path.home()
#: Each app's own settings, as the app keeps them: none may change when Fire pins or applies a default.
OWN_CONFIG = {
    "claude-code": [HOME / ".claude/settings.json"],
    "codex": [HOME / ".codex/config.toml"],
    "cursor": [HOME / ".cursor/cli-config.json", HOME / ".cursor/acp-config.json"],
    "opencode": [HOME / ".config/opencode/opencode.json", HOME / ".config/opencode/tui.json",
                 HOME / ".local/state/opencode/model.json"],
    "hermes": [HOME / ".hermes/config.yaml"],
}
SMALL = ("haiku", "mini", "flash", "lite", "small", "nano", "fast")
PIN = (os.environ.get("FIRE_LIVE_DEFAULT") or "").strip() or None


#: Fields an app rewrites on every start by itself, not settings: set aside before hashing (and reported apart).
#: Cursor refreshes its privacy cache's timestamp whenever its agent starts, with or without Fire.
VOLATILE = {"cli-config.json": [("privacyCache", "updatedAt")]}


def _settings_bytes(path: Path) -> bytes:
    raw = path.read_bytes()
    fields = VOLATILE.get(path.name)
    if not fields:
        return raw
    data = json.loads(raw)
    for outer, inner in fields:
        if isinstance(data.get(outer), dict):
            data[outer].pop(inner, None)
    return json.dumps(data, sort_keys=True).encode()


def _files(agent: str) -> list[Path]:
    files = list(OWN_CONFIG.get(agent, []))
    if agent == "hermes" and WORKSPACE:
        files.append(HOME / ".hermes/profiles" / WORKSPACE / "config.yaml")
    return files


def _hashes(agent: str, *, raw: bool = False) -> dict[str, str | None]:
    read = (lambda p: p.read_bytes()) if raw else _settings_bytes
    return {str(p).replace(str(HOME), "~"): hashlib.sha256(read(p)).hexdigest()[:16] if p.is_file() else None
            for p in _files(agent)}


def _pick(models: list[dict]) -> str | None:
    if PIN:
        return PIN
    usable = [m for m in models if not m["isDefault"] and m["id"] != "default"
              and not m["id"].split("[", 1)[0] == "default"
              and not m["id"].lower().startswith(LOCAL)]
    words = lambda m: f"{m['id']} {m['label']}".lower()  # noqa: E731
    # A free model first (the check's one turn costs nothing), then a small one.
    usable.sort(key=lambda m: ("free" not in words(m), not any(w in words(m) for w in SMALL)))
    return usable[0]["id"] if usable else None


class DefaultsCheck(Check):
    def provider(self) -> str:
        """The agent a new chat starts with here (Claude Code's home is ``claude-code``, its agent ``claude``)."""
        agents = self.engine.get("/api/workspaces/agents", worktree=self.worktree()).get("agents") or []
        if not agents:
            raise Step("the workspace offers no agent")
        return agents[0]

    def worktree(self) -> str:
        if WORKSPACE:
            return f"{self.agent}~group/{WORKSPACE}"
        return (self.engine.get(f"/api/homes/{self.agent}/tree").get("start") or {}).get("worktreeId")

    def pin(self) -> dict:
        worktree = self.worktree()
        self.who = self.provider()
        listed = self.engine.get("/api/workspaces/models", worktree=worktree, agent=self.who)
        models = listed.get("models") or []
        learned = False
        if not models:
            # An ACP app tells its models with a session (session/new); one without session/close isn't probed with an
            # empty one, so a fresh engine knows them after the first chat (then from its cache).
            status, body = self.engine.post("/api/workspaces/start", {"worktree": worktree, "agent": self.who})
            if status != 200:
                raise Step(f"the first chat (to learn the models) answered {status}: {body}")
            learned = True
            listed = self.engine.get("/api/workspaces/models", worktree=worktree, agent=self.who)
            models = listed.get("models") or []
        app_default = next((m["id"] for m in models if m["isDefault"]), None)
        if not listed.get("pinsDefault"):
            # An app that saves any model set on it as its own default (agents.json modelDefault: app, Cursor): Fire
            # holds none; a pin is refused and a new chat stays on the app's own default.
            status, body = self.engine.post("/api/workspaces/default", {"worktree": worktree, "agent": self.who,
                                                                        "key": "model", "value": models[-1]["id"]})
            if status == 200:
                raise Step(f"the app holds its own default, yet a pin was taken: {body}")
            self.pinned = {"model": app_default}
            return {"app holds its own default": True, "app default": app_default, "pin refused": body.get("error"),
                    "models": len(models), **({"models learned from a first chat": True} if learned else {})}
        model = _pick(models)
        if model is None:
            raise Step(f"no model to pin besides the app's default ({[m['id'] for m in models]})")
        status, body = self.engine.post("/api/workspaces/default", {"worktree": worktree, "agent": self.who,
                                                                    "key": "model", "value": model})
        if status != 200 or [m["id"] for m in body.get("models") or [] if m["isDefault"]] != [model]:
            raise Step(f"pinning {model} answered {status}: {body}")
        efforts = [e["value"] for e in (models[0].get("efforts") or [])] if models else []
        effort = next((e for e in ("low", "medium") if e in efforts and e != models[0].get("defaultEffort")), None)
        if effort:
            status, body = self.engine.post("/api/workspaces/default", {"worktree": worktree, "agent": self.who,
                                                                        "key": "effort", "value": effort})
            if status != 200 or body.get("pinned", {}).get("effort") != effort:
                raise Step(f"pinning effort {effort} answered {status}: {body}")
        self.pinned = {"model": model, **({"effort": effort} if effort else {})}
        return {"app default": app_default, "pinned": self.pinned, "models": len(models),
                **({"models learned from a first chat": True} if learned else {}),
                "efforts": efforts or "none"}

    def started_on_it(self) -> dict:
        worktree = self.worktree()
        status, body = self.engine.post("/api/workspaces/start", {"worktree": worktree, "agent": self.who})
        if status != 200 or not body.get("sessionId"):
            raise Step(f"Start answered {status}: {body}")
        chat = body["sessionId"]
        self.chats.append(chat)
        options = self.engine.get(f"/api/chats/{chat}/options")
        got = {"model": options.get("model"), **({"effort": options.get("effort")} if "effort" in self.pinned else {})}
        if got != self.pinned:
            raise Step(f"the new chat reads {got}, the pin is {self.pinned}")
        return {"chat": chat, **got, "menu pins": options.get("pinsDefault"), "menu pinned": options.get("pinned")}

    def runs_on_it(self) -> dict:
        reply = self.turn(self.chats[0], FIRST)
        options = self.engine.get(f"/api/chats/{self.chats[0]}/options")
        if options.get("model") != self.pinned["model"]:
            raise Step(f"after the turn the chat reads {options.get('model')}, the pin is {self.pinned['model']}")
        # The app's own word for the model that answered, where its turn reports one (Claude Code's usage).
        ran = (options.get("usage") or {}).get("model")
        return {**reply, "model after turn": options.get("model"), **({"the app says it ran": ran} if ran else {})}

    def run(self) -> list[dict]:
        before, raw_before = _hashes(self.agent), _hashes(self.agent, raw=True)
        snapshot = {str(p): p.read_text() for p in _files(self.agent) if p.is_file()}
        try:
            self.step("engine", lambda: self.engine.start() or {"port": self.engine.port})
            self.step("found", self.found)
            self.step("connected", self.connect)
            self.step("pin a default", self.pin)
            self.step("new chat starts on it", self.started_on_it)
            self.step("a turn runs on it", self.runs_on_it)
        except Step:
            pass
        finally:
            self.engine.close()
        time.sleep(1.0)
        after, raw_after = _hashes(self.agent), _hashes(self.agent, raw=True)
        changed = {k: (before[k], after[k]) for k in before if before[k] != after[k]}
        volatile = sorted(k for k in raw_before if raw_before[k] != raw_after[k] and k not in changed)
        lines = {}
        for path, text in snapshot.items():  # what changed, line by line, so the report can say exactly
            now = Path(path).read_text() if Path(path).is_file() else ""
            if now != text:
                old_lines, new_lines = text.splitlines(), now.splitlines()
                lines[path.replace(str(HOME), "~")] = [f"{i + 1}: {a!r} -> {b!r}" for i, (a, b) in
                                                       enumerate(zip(old_lines, new_lines)) if a != b][:12]
        self.steps.append({"step": "the app's own config unchanged", "ok": not changed,
                           "detail": {"files": before, **({"the app's own start-up writes (not settings)": volatile}
                                                          if volatile else {}),
                                      **({"changed": changed, "lines": lines} if changed else {})}})
        return self.steps


if __name__ == "__main__":
    for name in sys.argv[1:]:
        record = DefaultsCheck(name).run()
        print(json.dumps({"agent": name, "workspace": WORKSPACE, "passed": all(s["ok"] for s in record) and len(record) == 7,
                          "steps": record}, indent=1), flush=True)
