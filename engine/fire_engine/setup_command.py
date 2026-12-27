"""Fire's ``setup`` command: the person's own AI sets Fire up, and they never see setup's page.

    "<Fire's data folder>/connect/setup" --app <app id> --voice light|better [--language-add-on | --no-language-add-on]
    "<Fire's data folder>/connect/setup" --voice          both voices, the add-on and their downloads here; changes nothing

The engine writes it there at each start (``programs``), with its own Python and address, so it needs nothing else on
the machine. It asks the engine (``outside_setup.py``) and prints short plain lines an AI can pass on. It never blocks
for long (``PATIENCE_S``): what isn't done by then it says, and the same command carries on.

It starts no chat, sends no message and leaves the microphone alone.

Exit codes: 0 only when the app is connected; 3 still under way, run it again; 1 it stopped, and the
last lines say why and what to do; 2 the command was typed wrong.

This file runs alone, copied beside the launcher: standard library only (``programs`` is the engine's part).
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

URL_ENV, DIR_ENV, SELF_ENV = "FIRE_SETUP_URL", "FIRE_SETUP_DIR", "FIRE_SETUP_COMMAND"
#: AI apps cut a long command short: one run takes this long at most, then says where it is.
PATIENCE_S = 20.0
LOOK_S = 0.5
DONE, STOPPED, TYPED_WRONG, AGAIN = 0, 1, 2, 3


class NotReady(Exception):
    """Fire didn't answer, or isn't serving this yet."""


def programs(root: Path, address: str) -> dict[str, str]:
    """The launcher for Fire's ``connect`` folder (file name -> text), and this file beside the window's launcher."""
    from fire_engine import desktop_platform

    folder = Path(root) / "bin"
    folder.mkdir(parents=True, exist_ok=True)
    source = Path(__file__)
    script = folder / ("setup_command" + source.suffix)  # source in a checkout, compiled bytes in a release
    for stale in (folder / "setup_command.py", folder / "setup_command.pyc"):
        if stale != script:
            stale.unlink(missing_ok=True)
    temp = script.with_name(script.name + ".tmp")
    temp.write_bytes(source.read_bytes())
    desktop_platform.replace(temp, script)
    target = Path(root) / "connect" / desktop_platform.launcher_name("setup")
    return {target.name: desktop_platform.launcher_script(
        [(URL_ENV, address), (DIR_ENV, root), (SELF_ENV, target)], desktop_platform.python_argv(script),
        "Sets Fire up from outside (Fire writes this file each time it starts).", root=root, at=target)}


# ── the engine ──────────────────────────────────────────────────────────────


def call(method: str, path: str, body: dict | None = None, timeout: float = 15.0) -> tuple[int, dict]:
    url = (os.environ.get(URL_ENV) or "").rstrip("/")
    headers = {"Content-Type": "application/json", "X-Fire-Action": "1"}
    try:  # written anew at each start of Fire: read on every call
        token = (Path(os.environ.get(DIR_ENV) or ".") / "agent-token").read_text(encoding="utf-8").strip()
    except OSError:
        token = ""
    if token:
        headers["Authorization"] = f"Bearer {token}"
    else:  # an engine run from source, without the app's shell
        headers["Origin"] = url
    request = urllib.request.Request(url + path, method=method, headers=headers,
                                     data=json.dumps(body or {}).encode() if method == "POST" else None)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # this machine: never through a proxy
    try:
        with opener.open(request, timeout=timeout) as answer:
            return answer.status, json.loads(answer.read() or b"{}")
    except urllib.error.HTTPError as refused:
        try:
            found = json.loads(refused.read() or b"{}")
        except ValueError:
            found = {}
        if not isinstance(found, dict) or "code" not in found:  # still starting (an old token), or another engine
            raise NotReady(f"Fire answered {refused.code}") from None
        return refused.code, found
    except (OSError, ValueError) as exc:
        raise NotReady(str(exc)) from None


# ── the words ───────────────────────────────────────────────────────────────


def say(line: str) -> None:
    print(line, flush=True)


def size(count: float) -> str:
    if count < 1e9:
        return f"{max(1, round(count / 1e6))} MB"
    return f"{count / 1e9:.1f} GB"


#: The language add-on as it was typed (True, False, or None: left to Fire), for the same line again.
typed_add_on: bool | None = None


def command(app: str = "<app id>", voice: str = "light|better") -> str:
    add_on = {True: " --language-add-on", False: " --no-language-add-on", None: ""}[typed_add_on]
    here = os.environ.get(SELF_ENV) or "setup"
    # PowerShell reads a quoted path as text, not as a command, unless & comes first; cmd and Git Bash run it as it is.
    note = "\n  In PowerShell, type & and a space in front of it." if here.lower().endswith(".cmd") else ""
    return f'"{here}" --app {app} --voice {voice}{add_on}{note}'


def again(app: str, voice: str, seconds: int = 10) -> int:
    say(f"Not finished yet. Wait {seconds} seconds, then run the same command again; it carries on from here:")
    say(f"  {command(app, voice)}")
    return AGAIN


def stopped(*lines: str) -> int:
    for line in lines:
        if line:
            say(line)
    return STOPPED


def refused(body: dict, app: str, voice: str) -> int:
    code, name = body.get("code"), body.get("name") or app
    if code == "already-set-up":
        with_app = f" with {body['connected']}" if body.get("connected") else ""
        return stopped(f"Fire is already set up{with_app}. Nothing was changed.",
                       "To connect another app or change the voice, the person does it in Fire's own window.")
    if code == "unknown-app":
        here = ", ".join(f"{row['id']} ({row['name']})" for row in body.get("here") or [])
        return stopped(f"Fire has no built-in connection called {app}. Nothing was changed.",
                       f"Apps Fire can connect on this machine: {here}." if here else "Fire found no app it can connect on this machine.",
                       "Run the command again with one of these ids after --app." if here else "")
    if code == "app-missing":
        return stopped(f"{name} isn't ready on this machine. Nothing was changed.", body.get("reason") or "",
                       f"Next: install {name} or finish its own setup, then run the same command again.")
    if code == "unknown-voice":
        return stopped(f"There is no voice called {voice}. Nothing was changed.",
                       f"Choose one: {', '.join(body.get('voices') or ['light', 'better'])}.")
    if code == "voice-too-big":
        return stopped(f"{body.get('label') or voice} needs more memory than this machine has. Nothing was changed.",
                       f"Next: {command(app, 'light')}")
    if code == "voice-blocked":
        return stopped(f"{body.get('label') or voice} can't download here: {body.get('reason')}", "Nothing was changed.")
    return stopped(f"Fire refused this ({code}). Nothing was changed.")


def voice_lines(state: dict) -> None:
    download, label = state["download"], state["label"]
    if download["state"] == "failed":
        say(f"The {label} voice didn't download: {download['error']}")
        say("Chats work in text. The person can try the download again in Fire, under Settings, Voice.")
    elif download["state"] == "coming":
        doing = {"checking": "being checked", "setting-up": "being set up"}.get(download.get("step"))
        say((f"The {label} voice has downloaded and is {doing}." if doing and download["percent"] is None else
             f"The {label} voice is downloading ({download['percent']}%, {size(state['bytes'])} in all).")
            + (" Fire already listens, and speaks with the Light voice until then." if download["talks"]
               else " Until it is ready, chats work in text."))
        say("It carries on by itself. To look again, run the same command again.")
    else:
        say(f"The {label} voice is ready.")


def finished(state: dict, already: bool) -> int:
    name = state["app"]["name"]
    if already:
        say(f"Fire is already set up with {name}. Nothing was changed.")
        if state["connection"]["state"] != "connected":
            say(f"{name} isn't connected right now. The person can connect it again in Fire's own window.")
            return STOPPED
    else:
        say(f"{name} is connected to Fire.")
    if said := (state.get("tools") or {}).get("said"):
        say(said)
    voice_lines(state)
    say("The person can start a chat in Fire whenever they like.")
    if not already:
        say("If the system asks whether Fire may use the microphone, they press Allow.")
    return DONE


def unanswered(name: str, found: dict, app: str, voice: str) -> int:
    """The app didn't connect: Fire's own sentence for why, as setup shows it, and what setup's Copy takes with it. The
    button that sentence names is this command here."""
    why = found.get("reason") or f"{name} didn’t connect, and Fire doesn’t know why. Check that {name} opens by itself, then press Try again."
    why = why.replace("press Try again", "run the same command again")
    details = [f"  {line}" for line in str(found.get("details") or "").splitlines()]
    return stopped(why, *(["Details:", *details] if details else []), "The command:", f"  {command(app, voice)}")


def step(state: dict, app: str, voice: str) -> int:
    """The app needs something only the person can do."""
    name, found = state["app"]["name"], state["connection"]
    if found["action"] == "sign-in":
        how = f" Run this in a terminal: {found['command']}" if found.get("command") else ""
        return stopped(f"{name} isn't signed in, so Fire can't connect it yet.", f"The person does this: sign in to {name}.{how}", found.get("how") or "",
                       "Fire connects it by itself after that. Run the same command again to see it through:", f"  {command(app, voice)}")
    if found["action"] == "retry":
        return unanswered(name, found, app, voice)
    return stopped(f"{name} isn't connected yet: {found.get('reason') or 'it needs a step first.'}",
                   f"The person does that in {name}, then run the same command again:", f"  {command(app, voice)}")


# ── the command ─────────────────────────────────────────────────────────────


def patiently(deadline: float, ask):
    """``ask`` until Fire answers, or the deadline."""
    told = False
    while True:
        try:
            return ask()
        except NotReady:
            if time.monotonic() >= deadline:
                raise
            if not told:
                say("Waiting for Fire to get ready.")
                told = True
            time.sleep(LOOK_S)


def unready(rerun: str) -> int:
    say("Fire isn't answering yet. It may still be preparing, or it may be closed.")
    say("If its window isn't open, the person opens Fire. Wait 30 seconds, then run this again; nothing was changed by this run:")
    say(f"  {rerun}")
    return AGAIN


def show_voices(deadline: float) -> int:
    rerun = command().replace("--app <app id> --voice light|better", "--voice")
    try:
        _, body = patiently(deadline, lambda: call("GET", "/api/first-run/outside/voices", timeout=30))
    except NotReady:
        return unready(rerun)
    say("Fire's voices, each with everything it still downloads on this machine, Python packages included:")
    for row in body.get("voices") or []:
        why = {"voice-too-big": "needs more memory than this machine has"}.get(row.get("error"), row.get("error"))
        say(f"  {row['id']}: {why or (size(row['bytes']) if row['bytes'] else 'nothing to download')}")
    if found := body.get("languageAddOn"):
        adds = sorted({size(row["addOnBytes"]) if row.get("addOnBytes") else "no extra download"
                       for row in body.get("voices") or [] if not row.get("error")})
        say(f"The language add-on adds {', '.join(found['languages'])}: {' or '.join(adds) or 'no extra download'} on top of either voice.")
        say("  --language-add-on brings it, --no-language-add-on leaves it out. With neither, Fire "
            + ("brings it here." if found.get("ticked") else "leaves it out here."))
    say("Nothing was changed. The person chooses one, then run:")
    say(f"  {command()}")
    return DONE


def set_up(app: str, voice: str, deadline: float) -> int:
    body = {"app": app, "voice": voice, **({} if typed_add_on is None else {"addOn": typed_add_on})}
    try:
        before = patiently(deadline, lambda: call("GET", "/api/first-run/outside"))[1]
        status, state = patiently(deadline, lambda: call("POST", "/api/first-run/outside", body, timeout=30))
    except NotReady:
        return unready(command(app, voice))
    if status != 200:
        return refused(state, app, voice)
    if before.get("state") == "done":
        if state["voice"] != voice:
            say(f"The voice stays {state['label']}. The person can change it in Fire, under Settings, Voice.")
        return finished(state, already=True)
    name = state["app"]["name"]
    if state["voice"] != voice:
        say(f"The {state['label']} voice was chosen before and stays. The person can change it in Fire, under Settings, Voice.")
        voice = state["voice"]
    if typed_add_on is not None and state.get("addOn") != typed_add_on:
        say(f"The language add-on stays {'on' if state.get('addOn') else 'out'}, as first chosen. The person can change it in Fire, under Settings, Voice.")
    if state["state"] != "done":
        say(f"Fire is connecting {name}.")
    while True:
        found = state["connection"]["state"]
        # Connected: the app's own settings get Fire's window a moment later, and an app that refuses it is said.
        adding = (state.get("tools") or {}).get("state") == "coming" and time.monotonic() < deadline
        if state["state"] == "done" and not adding:
            return finished(state, already=False)
        if found == "step":
            return step(state, app, voice)
        if found == "failed":
            return unanswered(name, state["connection"], app, voice)
        if time.monotonic() >= deadline:
            say(f"{name} is still connecting. {state['connection'].get('reason') or ''}".strip())
            return again(app, voice)
        time.sleep(LOOK_S)
        try:
            _, state = call("GET", "/api/first-run/outside")
        except NotReady:
            if time.monotonic() >= deadline:
                return unready(command(app, voice))


def main(argv: list[str] | None = None) -> int:
    global typed_add_on
    parser = argparse.ArgumentParser(prog="setup", description="Set Fire up: connect one app and download a voice.",
                                     epilog="Exit codes: 0 done, 3 still under way (run it again), 1 stopped, 2 typed wrong.")
    parser.add_argument("--app", help="the app to connect: codex, claude-code, cursor (Grok Build), opencode, goose, hermes, pi, orca")
    parser.add_argument("--voice", nargs="?", const="", help="light or better; with no choice, show both and their downloads")
    parser.add_argument("--language-add-on", action=argparse.BooleanOptionalAction, default=None,
                        help="Danish, Hindi, Turkish and Swahili too, or not; left out, Fire goes by this machine's languages")
    asked = parser.parse_args(argv)
    typed_add_on = asked.language_add_on
    deadline = time.monotonic() + PATIENCE_S
    if asked.voice == "" or (asked.voice is None and asked.app):
        return show_voices(deadline)
    if not asked.app or not asked.voice:
        parser.print_usage(sys.stderr)
        say(f"Run: {command()}")
        return TYPED_WRONG
    return set_up(asked.app.strip().lower(), asked.voice.strip().lower(), deadline)


if __name__ == "__main__":
    sys.exit(main())
