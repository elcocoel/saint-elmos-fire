"""Every app Fire connects, found by itself, and the stand-in each one is played with: a recording of the real app, or a
fake that speaks its protocol. A new folder in ``engine/connections``, or a new verified row in ``acp/agents.json``, is in
``apps()`` at once; without a stand-in its checks fail until it has one.

``test_message_box_row.py`` (the engine) and ``apps/fire/tests/e2e/test_message_box_row_page.py`` (the page) play them all, for
the message box's row; ``test_app_behaviours.py`` and ``apps/fire/tests/e2e/test_app_behaviours_page.py`` for Fire's own
behaviours in ``app_behaviours.json``.
"""
from __future__ import annotations

import json
import os
import shlex
import sys
from pathlib import Path

import opencode_worlds
import real_acp_apps
from fire_engine import acp_agents, connection_features
from fire_engine.connections import LIBRARY_DIR, SHIPPED, Library

HERE = Path(__file__).resolve().parent
ROW = json.loads((HERE / "message_box_row.json").read_text(encoding="utf-8"))
BEHAVIOURS = json.loads((HERE / "app_behaviours.json").read_text(encoding="utf-8"))["behaviours"]


def folder(app: str) -> Path:
    app = home_of(app)
    return Library(HERE).bridge(app).parent if app in SHIPPED else LIBRARY_DIR / app


def apps() -> list[str]:
    """Each app with a bridge of its own, and each one the user can connect over the shared ACP bridge."""
    mine = [app for app in SHIPPED if folder(app).name != "acp" or acp_agents.row(app).get("verified")]
    shown = {folder(app).name for app in mine}
    return sorted([*mine, *(path.parent.name for path in LIBRARY_DIR.glob("*/bridge.py") if path.parent.name not in {*shown, "acp"})])


def programs() -> list[str]:
    """Each app, and each program one of them was before, for people who still have only that."""
    return [*apps(), *real_acp_apps.BEFORE]


def home_of(name: str) -> str:
    """The app whose connection plays this program."""
    return real_acp_apps.BEFORE.get(name, name)


def shown() -> list[str]:
    """The apps users can see: Fire offers to connect them."""
    return [app for app in apps() if app in SHIPPED and acp_agents.shown(app)]


def unverified() -> list[str]:
    """The rows of ``acp/agents.json`` no check here plays: nobody ran them against the real app yet."""
    return sorted({app for app in acp_agents.rows() if not acp_agents.verified(app)} - set(apps()))


def left_out() -> str | None:
    """Said at the end of every run of a check over all apps (both conftest.py files), so a pass is not taken for theirs."""
    names = unverified()
    return f"Not checked, as no one has run them against the real app yet (acp/agents.json, verified): {', '.join(names)}" if names else None


def features(app: str) -> dict:
    return connection_features.load(folder(app) / "features.json", app)


def install(app: str, home: Path, work: Path, model: str = "http://127.0.0.1:9") -> tuple[Path, dict[str, str]]:
    """The program Fire connects for ``app``, and what its bridge runs with. ``home``: a scratch folder of its own. ``model``:
    the made-up model, for a real app (``REAL_ACP_APPS``)."""
    if app == "opencode":
        real = real_acp_apps.real().get(app, {}).get("program")
        return opencode_worlds.install(opencode_worlds.FULL[-1], home, work, model, real)[:2]
    fake = {"codex": "scratch_codex.py", "claude-code": "fake_claude.py"}.get(app)
    if fake is None:
        if app not in real_acp_apps.real() and not real_acp_apps.recording(app).is_file():
            raise LookupError(f"{app} has no stand-in: record the real app into {real_acp_apps.recording(app).relative_to(HERE)} (real_acp_apps.py)")
        return real_acp_apps.install(app, home, work, model)[:2]
    own = home / "home"
    env = {"HOME": str(own), **({"CODEX_HOME": str(own / ".codex")} if app == "codex" else
                                {"CLAUDE_CONFIG_DIR": str(own / ".claude"), "FAKE_CLAUDE_TRANSCRIPTS": "1"})}
    for name in (".codex", ".claude"):
        (own / name).mkdir(parents=True, exist_ok=True)
    program = home / app
    given = " ".join(shlex.quote(f"{key}={value}") for key, value in env.items())
    program.write_text(f'#!/bin/sh\nexec env {given} {shlex.quote(sys.executable)} {shlex.quote(str(HERE / "fake_apps" / fake))} "$@"\n', encoding="utf-8")
    program.chmod(0o700)
    return program, env


def reasons(app: str, moment: str, said: dict | None = None) -> dict[str, str]:
    """place -> why it is empty at ``moment``, as features.json has it. "Not known" is no reason: nobody looked."""
    said, out = said or features(app), {}
    answers = {**said["capabilities"], **said["behaviours"]}
    for place, rule in ROW["places"].items():
        answer, why = answers.get(rule["feature"], ("not-built", "Not known."))
        why = said["messageBox"].get(moment, {}).get(rule["feature"]) or (answer != "yes" and connection_features.reason(why))
        if why and "not known" not in why.lower():
            out[place] = why
    return out


def wrong(app: str, moment: str, filled: dict[str, bool], said: dict | None = None) -> list[str]:
    """What is wrong with the row of ``app`` at ``moment``: a place that is empty and nobody wrote why, or a reason that is no
    longer true. ``filled``: place -> is there something in it."""
    said = said or features(app)
    answers, why, out = {**said["capabilities"], **said["behaviours"]}, reasons(app, moment, said), []
    for place, rule in ROW["places"].items():
        name = rule["feature"]
        if filled[place] and (name in said["messageBox"].get(moment, {}) or answers.get(name, ("",))[0] == "app-cant"):
            out.append(f"{app}, {moment}: {place} is there, and features.json says it isn't ({name})")
        elif not filled[place] and place not in why and moment not in rule.get("notIn", {}):
            out.append(f"{app}, {moment}: {place} is empty, and features.json doesn't say why ({name})")
    return out


def missing(app: str, seen: dict[str, bool | str], said: dict | None = None) -> list[str]:
    """What is wrong with Fire's own behaviours in ``app``. ``seen``: behaviour -> True, or in words what was missing."""
    said, out = said or features(app), []
    answers = {**said["capabilities"], **said["behaviours"]}
    for name, works in seen.items():
        answer, why = answers.get(name, ("not-built", "Not known."))
        if works is True and answer != "yes":
            out.append(f"{app}: {name} works, and features.json says it doesn't")
        elif works is not True and answer == "yes":
            out.append(f"{app}: {name} is missing: {works}")
        elif works is not True and "not known" in connection_features.reason(why).lower():
            out.append(f"{app}: {name} is missing, and features.json doesn't say why: {works}")
    return out


__all__ = ["BEHAVIOURS", "ROW", "apps", "features", "folder", "home_of", "install", "left_out", "missing", "programs", "reasons", "shown", "unverified", "wrong"]
