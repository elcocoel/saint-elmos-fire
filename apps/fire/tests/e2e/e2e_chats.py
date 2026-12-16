"""The chats the e2e suites run on: fresh throwaways, launched for each run and closed after it.

A reused test chat resends its whole history with every message, so each run cost more than the
last. So every run launches its own chats (``orca agent launch``, in the background) and closes them at the end, as
Orca's close button does (agentSession.close and session.tabs.close).

Nobody sees them: the tests run in the background, in chats the user never sees. They are launched in WORKSPACE,
the git worktree ``.claude/worktrees/fire-e2e`` of this repository (detached; made once with
``git -C <repo> worktree add --detach .claude/worktrees/fire-e2e``). Orca counts any worktree
under ``.claude/worktrees`` as agent scratch, a built-in visibility source that is hidden unless the repo opts in, and
keeps agent scratch out of its "new external worktrees" inbox (Orca @ ccd4592: shared/worktree/ownership.ts,
worktree/visibility-sources.ts, external-worktree-inbox.ts). So the chats appear neither in Orca's sidebar nor in its
worktree list, and Fire's tree leaves them out unless a door's allowlist names them (fire_engine/orca_chat.py,
``is_e2e_workspace``): live Fire never lists them, and an engine under test lists only its own run's. A missing
worktree stops the launch before anything reaches Orca, with the command that makes it. The chats:

* the main chat: Codex, gpt-5.6-luna, effort low, at permission "ask". A fresh Codex chat starts at "full-access",
  and browser_e2e.mjs's approval scenarios need an agent that asks before a write. Tests run on a cheap Codex model
  unless running local models is the point of the test. Never the user's own chats.
* the second chat, only for suites that need two (the split, the chat switch): a fresh
  Claude chat. No suite sends it a turn.

Overrides: FIRE_E2E_CHAT and FIRE_E2E_SECOND_CHAT name chats the caller supplies (its own throwaways);
those are used as they are and never closed. Whichever chats a run uses go into the environment under those same
names, so every browser script a test starts (``*_e2e.mjs``) runs on them too.

    from e2e_chats import allowed_chats, main_chat, second_chat
    env["FIRE_ALLOWED_CHATS"] = allowed_chats(second=True)   # in a fixture, after its skips: not at import

The launch happens on first use, once per process, so one pytest run shares its chats across its suites. They are
closed when the process exits, also when it is stopped by SIGTERM, SIGHUP or a ``perl -e 'alarm …'`` timeout
(SIGALRM): those become a KeyboardInterrupt, so pytest's own teardown runs first. Every launch is written to a
ledger in the user's temp folder; the next launch closes whatever a run killed outright (SIGKILL) left open, and
``python e2e_chats.py sweep`` does it by hand. For a browser script run by hand:

    eval "$(.venv/bin/python apps/fire/tests/e2e/e2e_chats.py launch --second)"   # prints two export lines
    .venv/bin/python apps/fire/tests/e2e/e2e_chats.py close                        # closes what `launch` kept

The old names (E2E_CHAT, SECOND_CHAT, TEST_CHATS) still import, but they launch at import time; use the functions.
"""

from __future__ import annotations

import asyncio
import atexit
import fcntl
import json
import os
import signal
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]  # the repo root (or an export of it)
if str(ROOT / "engine") not in sys.path:
    sys.path.insert(0, str(ROOT / "engine"))

from fire_engine.orca_chat import E2E_WORKTREE  # noqa: E402 - after the engine path above

#: Where the chats are launched: the repo's hidden agent-scratch worktree (see above), so a run's chats never show
#: in a workspace the user works in.
WORKSPACE = os.environ.get("FIRE_E2E_WORKSPACE") or str(
    Path(__file__).resolve().parents[4] / ".claude/worktrees" / E2E_WORKTREE)
MAIN = {"agent": "codex", "model": "gpt-5.6-luna", "effort": "low", "permission": "ask"}
SECOND = ({"agent": "codex", "model": MAIN["model"], "effort": MAIN["effort"]}
          if os.environ.get("FIRE_E2E_CODEX_FIXTURE") else {"agent": "claude"})
#: An id no chat has. FIRE_ALLOWED_CHATS set to it allows no chat at all (an empty value would allow every one).
NO_CHAT = "claude_00000000_0000_0000_0000_000000000000"
LEDGER = Path(tempfile.gettempdir()) / "fire-e2e-chats.json"
#: The scratch world's own copy of Orca's CLI (tools/scratch-orca.sh run/env set SCRATCH_ORCA_APP). Never the `orca`
#: on PATH nor the installed app's: those reach the real Orca and its profile. Outside a scratch world there is none.
ORCA_CLI = (str(Path(os.environ["SCRATCH_ORCA_APP"]) / "Contents/Resources/bin/orca")
            if os.environ.get("SCRATCH_ORCA_APP") and not os.environ["SCRATCH_ORCA_APP"].startswith("/Applications/") else None)
#: The test Orca's runtime file, as its scratch world names it. The installed Orca's is never looked for: a test engine
#: can't reach it (tools/engine_env.py), so a suite that needs Orca skips without a test one.
ORCA_RUNTIME = Path(os.environ.get("FIRE_ORCA_RUNTIME") or "/nonexistent/orca-runtime.json")
NO_TEST_ORCA = "no test Orca (run under tools/scratch-orca.sh run)"
LAUNCH_TIMEOUT_S = 120

_ENV = {"main": "FIRE_E2E_CHAT", "second": "FIRE_E2E_SECOND_CHAT"}
_OVERRIDES = {role: os.environ.get(name, "").strip() for role, name in _ENV.items()}  # read once, before we set them
_chats: dict[str, str] = {}
_launched: list[str] = []
_lock = threading.RLock()
_hooked = False
_swept = False


def main_chat() -> str:
    """The run's main chat: FIRE_E2E_CHAT, else a fresh Codex chat (launched on first use)."""
    return _chat("main")


def second_chat() -> str:
    """The run's second chat: FIRE_E2E_SECOND_CHAT, else a fresh Claude chat (launched on first use)."""
    return _chat("second")


def allowed_chats(*, second: bool = False) -> str:
    """FIRE_ALLOWED_CHATS for an engine under test: the main chat, and the second one when asked."""
    return ",".join([main_chat(), second_chat()] if second else [main_chat()])


def _chat(role: str) -> str:
    with _lock:
        if role not in _chats:
            chat = _OVERRIDES[role] or launch(**(MAIN if role == "main" else SECOND))
            _chats[role] = chat
            os.environ[_ENV[role]] = chat
        return _chats[role]


def launch(agent: str, *, model: str | None = None, effort: str | None = None, permission: str | None = None,
           keep: bool = False) -> str:
    """A fresh chat for ``agent`` in WORKSPACE, closed when this process ends (unless ``keep``, the CLI's launch)."""
    _require_workspace()
    _sweep_once()
    if ORCA_CLI is None:
        raise RuntimeError("launching a chat needs the scratch world: run under tools/scratch-orca.sh run")
    command = [ORCA_CLI, "agent", "launch", "--agent", agent, "--surface", "chat", "--worktree", f"path:{WORKSPACE}",
               "--json"]
    if model:
        command += ["--model", model]
    if effort:
        command += ["--effort", effort]
    done = subprocess.run(command, capture_output=True, text=True, timeout=LAUNCH_TIMEOUT_S, cwd=ROOT)
    try:
        answer = json.loads(done.stdout)
    except ValueError:
        raise RuntimeError(f"orca agent launch failed (exit {done.returncode}): {done.stderr.strip()[-400:]}") from None
    result = answer.get("result", answer) if isinstance(answer, dict) else {}
    outcome = result.get("outcome") or {}
    chat = outcome.get("sessionId")
    if done.returncode != 0 or outcome.get("kind") != "structured" or not chat:
        detail = (result.get("receipt") or {}).get("detail") or answer.get("error") or done.stderr.strip()[-400:]
        raise RuntimeError(f"orca agent launch did not open a {agent} chat: {detail}")
    with _lock:
        if not keep:
            _launched.append(chat)
            _hook_cleanup()
        _ledger(lambda rows: [*rows, {"sessionId": chat, "pid": 0 if keep else os.getpid(), "at": int(time.time())}])
    if permission:
        try:
            _set_permission(chat, permission)
        except Exception:
            close(chat)
            raise
    print(f"e2e_chats: launched {chat} ({agent}{f', {model}' if model else ''}{f', {effort}' if effort else ''}"
          f"{f', {permission}' if permission else ''}) in {WORKSPACE}", file=sys.stderr)
    return chat


def close(chat: str) -> None:
    """Close one chat as Orca's close button does (a working one is stopped); a chat already gone counts as closed."""
    from fire_engine.chat_lifecycle import ChatLifecycle
    from fire_engine.handoff import HandoffChatMissing
    from fire_engine.orca_chat import OrcaChat

    async def closing() -> None:
        orca = OrcaChat()
        try:
            await ChatLifecycle().close(orca.rpc, orca.history, chat, stop=True, allowed=None)
        except HandoffChatMissing:
            pass

    try:
        _run(closing)
        print(f"e2e_chats: closed {chat}", file=sys.stderr)
    except Exception as error:  # never let a close hide the run's own result; the ledger keeps it for a sweep
        print(f"e2e_chats: could not close {chat} ({type(error).__name__}: {error}); "
              f"`python {Path(__file__).name} sweep` retries", file=sys.stderr)
        return
    with _lock:
        if chat in _launched:
            _launched.remove(chat)
        _ledger(lambda rows: [r for r in rows if r.get("sessionId") != chat])


def close_all() -> None:
    """Close every chat this process launched (not the overrides)."""
    with _lock:
        chats = list(_launched)
    for chat in chats:
        close(chat)


def sweep(*, kept: bool = False) -> list[str]:
    """Close the ledger's chats whose launching process is gone (and, with ``kept``, the CLI's kept ones)."""
    rows = _ledger(lambda rows: rows)
    stale = [r["sessionId"] for r in rows if (r.get("pid") == 0 and kept) or (r.get("pid") and not _alive(r["pid"]))]
    for chat in stale:
        close(chat)
    return stale


# ── internals ───────────────────────────────────────────────────────────────

def _require_workspace() -> None:
    """Stop before anything reaches Orca when WORKSPACE is missing; the harness never makes it (a git write)."""
    place = Path(WORKSPACE)
    standard = place.parts[-3:] == (".claude", "worktrees", E2E_WORKTREE)
    if (place / ".git").exists() if standard else place.is_dir():
        return
    if standard:
        raise RuntimeError(f"the test chats' worktree {place} is missing (Orca hides it, so nobody sees the chats). "
                           f"Make it once:\n    git -C {place.parents[2]} worktree add --detach .claude/worktrees/{E2E_WORKTREE}")
    raise RuntimeError(f"FIRE_E2E_WORKSPACE names {place}, which is not a folder")


def chats_from_plus() -> None:
    """A pane's "+" opens each agent where Orca's "Open agents as" says (Orca's way), and a new Orca
    profile says Terminal: a world whose walk starts chats from the "+" makes this Orca open them as chats."""
    from fire_engine.orca_rpc import OrcaRpc

    frame = _run(lambda: OrcaRpc().call("settings.update", {"agentDefaultSurface": "chat"}, timeout_s=30))
    if not frame.get("ok"):
        raise RuntimeError(f"Orca kept its agents in terminals: {frame}")


def queue_follow_ups() -> None:
    """Words sent while a turn runs wait as Orca's queued card only when Orca's own setting says so, and a new Orca
    profile may say they join the turn: a suite that expects the card turns the setting on in its scratch Orca first."""
    from fire_engine.orca_rpc import OrcaRpc

    if ORCA_CLI is None:  # the only Orca whose settings a test may change
        raise RuntimeError("changing Orca's settings needs the scratch world: run under tools/scratch-orca.sh run")
    frame = _run(lambda: OrcaRpc().call("settings.update", {"nativeChatQueueFollowUps": True}, timeout_s=30))
    if not frame.get("ok"):
        raise RuntimeError(f"Orca did not turn on queued follow-ups: {frame}")


def _set_permission(chat: str, mode: str) -> None:
    from fire_engine.orca_chat import OrcaChat

    last = None
    for _ in range(5):  # a chat launched a moment ago may not take writes yet
        try:
            options = _run(lambda: OrcaChat().set_chat_option(chat, "permissionMode", mode))["options"]
            if options.get("permissionMode") == mode:
                return
            last = f"Orca reports {options.get('permissionMode')!r}"
        except Exception as error:
            last = f"{type(error).__name__}: {error}"
        time.sleep(1)
    raise RuntimeError(f"could not set {chat} to permission {mode!r}: {last}")


def _run(make_coroutine):
    """Run one coroutine to its end on a thread of its own, so a caller inside an event loop can use it too."""
    box: dict = {}

    def target() -> None:
        try:
            box["value"] = asyncio.run(make_coroutine())
        except BaseException as error:  # noqa: BLE001 - handed back to the caller below
            box["error"] = error

    worker = threading.Thread(target=target, daemon=True)
    worker.start()
    worker.join(60)
    if worker.is_alive():
        raise TimeoutError("Orca did not answer within 60 s")
    if "error" in box:
        raise box["error"]
    return box.get("value")


def _ledger(update):
    """Read, change and write the ledger under a lock (several workers' runs may share it)."""
    LEDGER.touch(exist_ok=True)
    with open(LEDGER, "r+", encoding="utf-8") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        try:
            rows = json.loads(handle.read() or "[]")
        except ValueError:
            rows = []
        rows = update(rows if isinstance(rows, list) else [])
        handle.seek(0)
        handle.truncate()
        handle.write(json.dumps(rows))
        return rows


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def _sweep_once() -> None:
    global _swept
    with _lock:
        if _swept:
            return
        _swept = True
    left = sweep()
    if left:
        print(f"e2e_chats: closed {len(left)} chat(s) an earlier run left open: {', '.join(left)}", file=sys.stderr)


def _on_signal(signum, _frame) -> None:
    # A stop (SIGTERM, SIGHUP, an alarm timeout) unwinds like Ctrl-C, so pytest's teardown runs and the exit hook
    # closes the chats. Should anything then hang, the process still ends within 90 s.
    watchdog = threading.Timer(90, os._exit, (128 + signum,))
    watchdog.daemon = True
    watchdog.start()
    raise KeyboardInterrupt(f"stopped by signal {signum}")


def _hook_cleanup() -> None:
    global _hooked
    if _hooked:
        return
    _hooked = True
    atexit.register(close_all)
    if threading.current_thread() is not threading.main_thread():
        return
    for sig in (signal.SIGTERM, signal.SIGHUP, signal.SIGALRM):
        if signal.getsignal(sig) in (signal.SIG_DFL, None):
            signal.signal(sig, _on_signal)


def __getattr__(name: str) -> str:
    """The old constants, for a file not yet moved over: these launch at import time."""
    if name == "E2E_CHAT":
        return main_chat()
    if name == "SECOND_CHAT":
        return second_chat()
    if name == "TEST_CHATS":
        return allowed_chats(second=True)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


if __name__ == "__main__":
    usage = "usage: e2e_chats.py launch [--second] | close [<chat> …] | sweep"
    command, *rest = sys.argv[1:] or ["help"]
    if command == "launch":
        first = launch(**MAIN, keep=True)
        print(f"export FIRE_E2E_CHAT={first}")
        if "--second" in rest:
            print(f"export FIRE_E2E_SECOND_CHAT={launch(**SECOND, keep=True)}")
    elif command == "close":
        for chat in rest:
            close(chat)
        if not rest:
            sweep(kept=True)
    elif command == "sweep":
        print(f"closed: {', '.join(sweep()) or 'none'}")
    else:
        sys.exit(usage)
