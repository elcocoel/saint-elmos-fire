"""Shared fakes for the server-core tests. No Orca, no models beyond the ONNX VAD/turn files."""

from __future__ import annotations

import asyncio
import copy
import json
import os
import random
import socket
import sys
import tempfile
from pathlib import Path

import pytest

# Voice ID keeps its enrolment under the state root (voice/capabilities.py reads
# FIRE_STATE at import). Tests never touch state/: they get a scratch
# root, and model loads stay offline as under run.sh.
os.environ["FIRE_STATE"] = tempfile.mkdtemp(prefix="fire-test-state-")
# An agent with no folder of its own starts in ~/Fire (fire_engine/fire_folder.py): a test never makes one in the real home.
os.environ["FIRE_USER_FOLDER"] = tempfile.mkdtemp(prefix="fire-test-fire-")
os.environ.setdefault("HF_HUB_OFFLINE", "1")
# The chats speak the system's language when the user never chose one (first_run.system_language): English here, on any
# machine, unless a test says otherwise.
os.environ["FIRE_SYSTEM_LANGUAGES"] = "en-US"
# The voice boxes' background adoption writes receipts into engine/models: never from a test (fire_engine/boxes/routes.py).
os.environ["FIRE_BOXES_ADOPT"] = "0"
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
# A test run started from inside the installed app (an agent it launched inherits the engine's environment) must not
# see that app: not its helper (no restart of it, fire_engine/update_routes.py), not its folder (no homes runtime on the
# real ~/Library/Application Support/Fire), not its process. A test that needs a folder sets a temporary one.
for _inherited in ("FIRE_UV", "FIRE_DIR", "FIRE_PARENT_PID"):
    os.environ.pop(_inherited, None)
# Unit tests opt into their own live connection. An inherited pairing offer would mount extra routes and start a
# sidecar even when a test supplies a fake Orca; and live can be on by default (orca_live.LIVE_DEFAULT), so it is
# turned off here, never left unset (unset, an engine could keep and pair with whatever Orca serves this machine's
# default profile). Nor keep (start) an Orca server, nor find the installed Orca: a test sees only an Orca it is given
# (a fake, or tests/orca_copy.py's scratch copy). tools/engine_env.py is the one place that says how, for every engine
# a test or tool starts; world=False keeps it off inside a scratch world too.
sys.path.append(str(Path(__file__).resolve().parents[2] / "tools"))
from engine_env import fence  # noqa: E402

fence(world=False)
# ...nor its page, port or engines: the installed app's environment points the tests at ITS web build, ITS venvs (a
# Kitten or Parakeet that is "installed" only on that machine) and its port, so a clean checkout and this Mac disagreed.
for _inherited in [k for k in os.environ if k in ("FIRE_WEB_DIST", "FIRE_PORT", "FIRE_ALLOWED_CHATS", "FIRE_NO_OPEN",
                                                  "FIRE_UV_HOME", "FIRE_SHELL_VERSION",
                                                  "FIRE_PAYLOAD_VERSION", "FIRE_LOG_DIR",
                                                  # ...nor its phone door: a test engine never listens on the LAN
                                                  "FIRE_PHONE", "FIRE_PHONE_HOST", "FIRE_PHONE_PORT")
                   or (k.startswith("FIRE_") and k.endswith("_PYTHON"))]:
    os.environ.pop(_inherited, None)

SERVER = Path(__file__).resolve().parents[1]
FIXTURES = Path(__file__).resolve().parent / "fixtures"
ORCA_CLIENT = SERVER.parent / "tools" / "orca-client"
THROWAWAY = "opencode_e8b19957_606b_4cdb_9b15_d72fc6ae1fad"

if str(SERVER) not in sys.path:
    sys.path.insert(0, str(SERVER))

import fire_engine  # noqa: E402,F401  switches ONNX Runtime's telemetry off for every test that loads it

from fire_engine.orca_chat import ChatInfo, SendReceipt  # noqa: E402
from fire_engine import editions as _editions  # noqa: E402

# The edition this tree runs (fire_engine/editions.py): dev in the private repository, alpha in the public export, which
# leaves out the dev edition's voice boxes (fish, voxcpm2, kokoro), their files and its full setup chooser.
DEV_EDITION = _editions.resolve() == "dev"


def dev_edition(why: str):
    """Marks a test that checks what only the dev edition has; the public export (alpha) skips it and says why."""
    return pytest.mark.skipif(not DEV_EDITION, reason=f"dev edition only: {why}")


_HELD = []


def own_port() -> int:
    """A free port on 127.0.0.1 that no other program is given meanwhile. The system hands its ports out from 32768 (Linux)
    or 49152 (Mac, Windows) up, one of those again as soon as it is let go, so this one is from below. Its UDP twin stays
    taken until this run ends: that keeps every other run of the tests off the number, and TCP free for the program."""
    while True:
        port = random.SystemRandom().randrange(20000, 32768)
        mark = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        with socket.socket() as probe:
            try:
                mark.bind(("127.0.0.1", port))
                probe.bind(("127.0.0.1", port))
            except OSError:
                mark.close()
                continue
        _HELD.append(mark)
        return port


def load_fixture(name: str) -> dict:
    return json.loads((FIXTURES / name).read_text())


def run(coro):
    return asyncio.run(coro)


class FakeOrcaChat:
    """Stands in for OrcaChat: serves recorded pages, records every write."""

    def __init__(self, pages: list[dict] | None = None, *, chats: list[ChatInfo] | None = None) -> None:
        self.pages = [copy.deepcopy(p) for p in (pages or [{"items": [], "working": False, "fence": 1}])]
        self.index = 0
        self.chats = chats or [ChatInfo(THROWAWAY, "Throwaway", "opencode", "Fire", None, True)]
        self.sent: list[tuple[str, str]] = []
        self.cancels: list[str] = []
        self.approvals: list[tuple[str, str, int, str]] = []
        self.send_error: str | None = None
        self.deliveries: list[str] = []      # each send: "queue" (delivery queue-if-active) or "now"
        self.queue_setting = True            # Orca's nativeChatQueueFollowUps
        self.queue_reply: dict | None = None  # the queued card Orca answers a queued send with, while working
        self.queued_actions: list[tuple[str, str, str]] = []  # a queued card's send / delete
        self.queued_fields: list[dict | None] = []  # each action's fields: Move's anchor, Update's text
        self.queued_reply: dict | None = None  # Orca's answer to the next queued-card action
        self.items_at: dict[int, dict] = {}   # item_at answers: one raw item per sequence
        self.item_reads: list[int] = []
        self.next_user_item_id: str | None = None
        self.cancel_value = {"cancelled": True}

    @property
    def page(self) -> dict:
        return self.pages[min(self.index, len(self.pages) - 1)]

    async def list_chats(self):
        return list(self.chats)

    async def list_tree(self, *, allowed=None, selected=None):
        from fire_engine.orca_chat import build_tree
        self.tree_calls = getattr(self, "tree_calls", 0) + 1
        tabs = [{"type": "agent-session", "sessionId": c.session_id, "title": c.title, "agent": c.agent,
                 "chatStatus": {"state": c.state or "done", "mainAgent": {"stateStartedAt": 1794785000000}}}
                for c in self.chats]
        return build_tree([{"worktree": "r1::/tmp/Fire", "tabs": tabs}],
                          [{"id": "r1::/tmp/Fire", "repoId": "r1", "projectId": "repo:r1", "displayName": "Fire"}],
                          [{"id": "r1", "path": "/tmp/Fire", "displayName": "Fire"}],
                          allowed=allowed, selected=selected, captured_at=1794785437832)

    async def chat_agent(self, session_id: str) -> str:
        """The chat's agent as its (fake) tab records it, never from the id."""
        return next((c.agent for c in self.chats if c.session_id == session_id), "")

    async def chat_options(self, session_id: str) -> dict:
        from fire_engine.orca_chat import options_view
        self.options_calls = getattr(self, "options_calls", []) + [session_id]
        return options_view(session_id, {"current": {"model": "opus", "effort": "high"},
                                         "models": [{"id": "opus", "label": "Opus", "efforts": [{"value": "high"}]}],
                                         "contextUsage": {"current": {"used": {"kind": "report", "usedTokens": 70708,
                                                                               "windowTokens": 1000000, "percentage": 7}}}},
                            await self.chat_agent(session_id))

    async def set_chat_option(self, session_id: str, key: str, value: str) -> dict:
        from fire_engine.orca_chat import OptionRefused, option_refusal
        refusal = option_refusal(await self.chat_agent(session_id), key, value)
        if refusal:
            raise OptionRefused(refusal)
        if key in ("model", "effort"):
            from fire_engine.orca_chat import choice_refusal
            refusal = choice_refusal(key, value, await self.chat_options(session_id))
            if refusal:
                raise OptionRefused(refusal)
        if getattr(self, "option_refusal_by_orca", None):
            raise OptionRefused(self.option_refusal_by_orca, by_orca=True)
        self.option_writes = getattr(self, "option_writes", []) + [(session_id, key, value)]
        return {"ok": True, "key": key, "value": value, "options": await self.chat_options(session_id)}

    async def chat_where(self, session_id: str) -> dict:
        from fire_engine.orca_chat import where_view
        return where_view(session_id, "r1::/tmp/Fire",
                          [{"id": "r1::/tmp/Fire", "repoId": "r1", "displayName": "Fire",
                            "path": "/tmp/Fire", "branch": "refs/heads/main", "isMainWorktree": True}],
                          [{"id": "r1", "kind": "git"}], "Test Mac")

    async def history(self, session_id: str, limit: int = 30) -> dict:
        return copy.deepcopy(self.page)

    async def queue_follow_ups(self) -> bool:
        """Orca's nativeChatQueueFollowUps: on unless a test turns it off."""
        return self.queue_setting

    async def send(self, session_id: str, text: str, *, queue: bool = False) -> SendReceipt:
        self.sent.append((session_id, text))
        self.deliveries.append("queue" if queue else "now")
        if self.send_error:
            return SendReceipt(ok=False, client_operation_id="", user_item_id="", error=self.send_error)
        coid = f"{1794771541669 + len(self.sent):013d}-{'0' * 31}{len(self.sent)}"
        item_id = self.next_user_item_id or f"orca:{coid}"
        queued = self.queue_reply if queue and self.page.get("working") else None
        return SendReceipt(ok=True, client_operation_id=coid, user_item_id=item_id, error=None, queued=queued)

    async def item_at(self, session_id: str, sequence: int) -> dict | None:
        self.item_reads.append(sequence)
        return copy.deepcopy(self.items_at.get(sequence))

    async def queued_message(self, session_id: str, action: str, message_id: str, fields: dict | None = None) -> dict:
        self.queued_actions.append((session_id, action, message_id))
        self.queued_fields.append(fields)
        if action == "edit-hold":  # a plain call: Orca's result itself
            return dict(self.queued_reply or {"status": "held", "fingerprint": "f" * 64, "leaseDurationMs": 60000})
        return {"ok": True, "value": dict(self.queued_reply or {"messageId": message_id})}

    async def cancel(self, session_id: str) -> dict:
        self.cancels.append(session_id)
        return {"ok": True, "value": dict(self.cancel_value)}

    async def respond_approval(self, session_id, item_id, expected_revision, option_id, *, words="") -> dict:
        self.approvals.append((session_id, item_id, expected_revision, option_id, *([words] if words else [])))
        return {"ok": True, "value": {"itemId": item_id}}


class FakeStackSession:
    """A stack session that hears from a script and records what it was asked to say."""

    def __init__(self, transcripts: list[str] | None = None, *, phrase_streaming: bool = True) -> None:
        self.phrase_streaming = phrase_streaming
        self.transcripts = list(transcripts or [])
        self.spoken: list[tuple[str, int]] = []
        self.voices: list[str | None] = []   # the voice each phrase was spoken with (None = default)
        self.on_speak = None                 # test hook: called after each phrase is recorded
        self.cancel_speech_calls = 0
        self.closed = False

    async def transcribe(self, audio, sample_rate):
        return self.transcripts.pop(0) if self.transcripts else ""

    async def speak(self, text, *, generation, send_media, cancelled, voice_id=None) -> bool:
        if cancelled():
            return False
        self.spoken.append((text, generation))
        self.voices.append(voice_id)
        if self.on_speak is not None:
            self.on_speak(text, voice_id)
        return await send_media(b"OggS-fake", "audio/ogg; codecs=opus", generation)

    async def cancel_speech(self) -> None:
        self.cancel_speech_calls += 1

    async def close(self) -> None:
        self.closed = True


class FakeStack:
    def __init__(self, fire_recipe: str = "nemotron_pvad_candidate", *, available: bool = True,
                 session: FakeStackSession | None = None) -> None:
        self.id = fire_recipe
        self.fire_recipe = fire_recipe
        self.label = fire_recipe
        self.description = fire_recipe
        self._available = available
        self.session = session or FakeStackSession()

    def availability(self):
        return (True, None) if self._available else (False, "fake stack is unavailable")

    async def open_session(self, *, send_json, resources):
        return self.session


class FakeResources:
    def __init__(self) -> None:
        self.mlx_lock = asyncio.Lock()
        self.warm_status = {"kokoro": "skipped"}

    async def warm(self) -> None:
        return None

    def close(self) -> None:
        return None


@pytest.fixture
def myapp_kind(monkeypatch):
    """A second door kind, "myapp" on 8847, as an app in a checkout keeps one (apps/<app>/door/door.json) but with no
    module of its own: Fire's engine tests never need the other app's code, which the public repository leaves out."""
    from fire_engine import doors

    kinds = {"myapp": doors.DoorKind("myapp", 8847, "MYAPP_WEB_DIST", "apps/myapp/dist")}
    monkeypatch.setattr(doors, "_checkout", lambda root=None: (kinds, {}))
    return kinds["myapp"]


@pytest.fixture(autouse=True)
def voice_id_libraries_count_as_installed(monkeypatch):
    """A recording installs Voice ID's torch when it isn't there: never from a test, into the venv the tests run in.
    The real encoder is test_voice_id_live.py's."""
    from voice import voice_id

    monkeypatch.setattr(voice_id, "encoder_available", lambda: True)


@pytest.fixture
def every_language(monkeypatch):
    """For tests of every language's voices and listeners: alpha's language add-on is on, so both editions offer the same
    languages. What alpha offers without it is test_language_addon.py's and test_editions.py's."""
    from fire_engine import language_addon

    monkeypatch.setattr(language_addon, "record", lambda: {"wanted": True, "on": True})


@pytest.fixture
def only_kokoro(monkeypatch):
    """For tests that fake Kokoro's render: the small voices this checkout's first run downloaded don't speak instead."""
    from fire_engine import chat_speech, voice_engines

    real = chat_speech._engine_available
    monkeypatch.setattr(chat_speech, "_engine_available",
                        lambda engine: engine == "kokoro" or (engine not in voice_engines.NEW and real(engine)))


@pytest.fixture
def fake_chat():
    return FakeOrcaChat()


@pytest.fixture(autouse=True)
def no_chatterbox_default_from_another_test(monkeypatch):
    """The "All chats" store is one per engine process; each test starts without one."""
    from fire_engine import chatterbox

    monkeypatch.setattr(chatterbox, "_store", None)


@pytest.fixture(autouse=True)
def onnx_sessions_are_onnx_runtimes_own_again():
    """Kitten's worker replaces ONNX Runtime's session for its whole program (speech_engines.onnxruntime_inside). In a test that
    program is this one: what was replaced is put back."""
    yield
    ort = sys.modules.get("onnxruntime")
    while hasattr(getattr(ort, "InferenceSession", None), "__wrapped__"):
        ort.InferenceSession = ort.InferenceSession.__wrapped__


@pytest.fixture(scope="session", autouse=True)
def never_open_apps(tmp_path_factory):
    """No test opens an app: the app relauncher's opener is a recorder for the whole session (update_routes refuses the
    real one under pytest anyway), and every relauncher a test starts is ended with its process group."""
    import signal

    from fire_engine import update_routes

    folder = tmp_path_factory.mktemp("opener")
    calls = folder / "calls"
    opener = folder / "open"
    opener.write_text(f"#!/bin/sh\necho \"$@\" >> '{calls}'\n")
    opener.chmod(0o755)
    update_routes.OPENER = str(opener)
    update_routes.INSTALLER = "fire-test-no-such-installer"  # another app's Sparkle update never stalls a test
    yield calls
    for process in update_routes.relaunchers:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except OSError:
            pass
        process.wait()
    update_routes.relaunchers.clear()


def pytest_sessionfinish(session, exitstatus):
    import shutil

    shutil.rmtree(os.environ["FIRE_STATE"], ignore_errors=True)


def pytest_terminal_summary(terminalreporter):
    """A check over every connected app (every_connection.py) also says which apps it did not play."""
    checked = sys.modules.get("every_connection")
    if said := checked and checked.left_out():
        terminalreporter.write_line(said)


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(item, call):
    """A model file that a clean checkout doesn't have (engine/models is never committed) skips the test that needs it
    instead of failing it, so a gate on a git archive reports only real failures."""
    outcome = yield
    report = outcome.get_result()
    if report.failed and call.excinfo is not None:
        error = call.excinfo.value
        if isinstance(error, FileNotFoundError) and "model not found" in str(error):
            report.outcome = "skipped"
            report.longrepr = (str(item.path), item.location[1] or 0, f"Skipped: needs a model this checkout doesn't have: {error}")



@pytest.fixture
def pretended_system_has_its_chip(monkeypatch):
    """For a test that makes itself Windows or Linux by setting ``sys.platform`` (``usefixtures``, only those): it gets x64,
    the chip Fire builds Windows (and most Linux) for: ``desktop_platform.platform_key`` names a system and a chip, and the host's chip is the Mac's."""
    import platform
    import sys

    real_system, real_machine = sys.platform, platform.machine

    def machine():
        return "x86_64" if sys.platform != real_system else real_machine()
    monkeypatch.setattr(platform, "machine", machine)
