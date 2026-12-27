"""The table of ACP agents (engine/connections/acp/agents.json): who they are, how ACP starts, how to find them.

One row per agent app. The shared bridge (``acp_home``), the client (``acp_client``), the finder (``connections``) and the
setup page (``connection_setup``) all read it; nothing else names an ACP agent. A snapshot of the ACP registry maps onto
the same shape (its schema: packages/saint-elmo-contract/world/schema/acp-agents.schema.json), so a later step can feed rows from it.

Only a row with ``"verified": true`` (earned by engine/tests/live/test_acp_live.py against the real program) reaches a
list the user sees: the "+" card's offers, the suggestions, the setup rows, an existing connection's card. The others
stay in the table, invisible.
"""
from __future__ import annotations

import functools
import json
import os
import re
import subprocess
from pathlib import Path

from fire_engine.settings_files import MISSING, _read

TABLE = Path(__file__).resolve().parents[1] / "connections" / "acp" / "agents.json"


@functools.lru_cache(maxsize=1)
def rows() -> dict[str, dict]:
    data = json.loads(TABLE.read_text(encoding="utf-8"))
    out = {}
    for row in data["agents"]:
        if row["id"] in out:
            raise ValueError(f"agents.json lists {row['id']} twice")
        out[row["id"]] = row
    return out


#: What an earlier program doesn't take from the present one's row.
OF_THE_PRESENT = ("dialect", "says", "modelDefault", "modelDefaultWhy", "chatsUnder", "earlier", "notA")


def row(agent_id: str, program: str | None = None) -> dict:
    """The app's row; as it holds for ``program`` when that is the one the app was before (``earlier``)."""
    spec = rows()[agent_id]
    return earlier(spec) if program is not None and spec.get("earlier") and not is_present(spec, program) else spec


def earlier(spec: dict) -> dict:
    """An app's row for the program it was before."""
    return {**{key: value for key, value in spec.items() if key not in OF_THE_PRESENT}, **spec["earlier"]}


def programs_of(agent_id: str) -> list[dict]:
    """The app's row, and the one for the program it was before."""
    spec = rows().get(agent_id) or {}
    return [spec, *([earlier(spec)] if spec.get("earlier") else [])]


def command_name(agent_id: str, program: str) -> str:
    """What a terminal calls this program: the row's first name, or the one of the program the app was before."""
    return row(agent_id, program)["programs"][0]


def answers_as(agent_id: str, program: str) -> str:
    """The name in its features.json that has the answers for this program: the app's, or the one of the program it was before."""
    spec = rows().get(agent_id) or {}
    return command_name(agent_id, program) if spec.get("earlier") and not is_present(spec, program) else agent_id


def is_present(spec: dict, program: str) -> bool:
    """Is this program the app as it is now (the row's ``says``)? What can't be told isn't: it is spoken to as the earlier one."""
    if not (says := spec.get("says")):
        return True
    path = os.path.realpath(program)
    if re.search(says["file"], path):
        return True
    if re.search(spec["earlier"]["file"], path):
        return False
    try:
        found = os.stat(path)
    except OSError:
        return False
    return bool(re.search(says["is"], _answer(program, tuple(says["args"]), found.st_size, found.st_mtime_ns)))


@functools.lru_cache(maxsize=32)
def _answer(program, args, _size, _changed) -> str:
    """What a program says to these arguments (asked once, until its file changes)."""
    from fire_engine.cli_launch import launch
    try:
        argv, env = launch([program, *args])
        said = subprocess.run(argv, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=10)
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return ""
    return said.stdout.decode(errors="replace").strip()


def names() -> dict[str, str]:
    """id -> display name, for every agent in the table."""
    return {key: value["name"] for key, value in rows().items()}


def launch_args(agent_id: str | None) -> list[str]:
    """The arguments after the program that start ACP over stdio (``acp`` when no agent is named)."""
    return list(row(agent_id)["launch"]) if agent_id else ["acp"]


def groups(agent_id: str | None) -> dict | None:
    """How the app keeps several separate agents of its own (Hermes' profiles), each its own ACP process, or None.

    ``{"title", "list": [args], "format", "launch": [args with {id}], "refreshS"}``: the bridge runs ``list`` (the app's
    own listing), reads it with ``read_groups``, starts one ACP process per group with ``launch``, and shows each group
    as a workspace (fire_engine/acp_home.py)."""
    spec = row(agent_id).get("groups") if agent_id else None
    return spec if isinstance(spec, dict) and spec.get("list") and spec.get("launch") else None


def group_launch_args(agent_id: str, group: str) -> list[str]:
    """The arguments that start ACP for one of the app's groups (``{id}`` replaced by the group's id)."""
    return [str(arg).replace("{id}", group) for arg in groups(agent_id)["launch"]]


_HERMES_ROW = re.compile(r"^\s*(?P<active>\u25c6)?\s*(?P<label>\S.*?)\s+(?P<model>\S+)\s+(?:running|stopped)(?:\s|$)")
_GROUP_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$")


def read_groups(spec: dict, text: str) -> list[dict]:
    """The groups in the app's own listing, in the app's order: ``[{id, name, active, model}]``.

    ``hermes-profile-table``: ``hermes profile list``'s table (a row per profile: the active one marked \u25c6, its label
    ``Display name (id)`` or the bare id, its model, its gateway)."""
    out: list[dict] = []
    if spec.get("format") != "hermes-profile-table":
        return out
    for line in text.splitlines():
        found = _HERMES_ROW.match(line)
        if not found or found["label"].startswith(("Profile", "\u2500")):
            continue
        label = found["label"].strip()
        inner = re.fullmatch(r"(?P<name>.+?)\s+\((?P<id>[^()\s]+)\)", label)
        group, name = (inner["id"], inner["name"].strip()) if inner and _GROUP_ID.match(inner["id"]) else (label, label)
        if not _GROUP_ID.match(group) or any(g["id"] == group for g in out):
            continue
        model = found["model"]
        out.append({"id": group, "name": name, "active": bool(found["active"]),
                    "model": None if model in ("\u2014", "-") else model})
    return out


def program_env(agent_id: str) -> str:
    """The recipe variable that carries the chosen program to the bridge."""
    return row(agent_id)["programEnv"]


def sign_in(agent_id: str, program: str | None = None) -> dict:
    return row(agent_id, program).get("signIn") or {}


def probe_env(agent_id: str, env: dict, program: str | None = None) -> dict | None:
    """What opening a session to see whether someone is signed in needs in its environment; None: the row doesn't ask for
    it, or not with the way to sign in chosen in the app (or a settings file that can't be read)."""
    spec = sign_in(agent_id, program)
    if spec.get("probe") != "session":
        return None
    when = spec.get("probeWhen")
    if when:
        document = _read(Path(env.get(when["home"]) or Path.home()).expanduser() / when["file"], jsonc=True)
        value = document.lookup(when["at"])[1] if document else MISSING
        if document is None or (None if value is MISSING else value) not in when["is"]:
            return None
    return spec.get("probeEnv") or {}


def link(agent_id: str, kind: str) -> str | None:
    return (row(agent_id).get("links") or {}).get(kind)


def program_names() -> set[str]:
    return {name for value in rows().values() for name in (*value["programs"], *(value.get("earlier") or {}).get("programs", ()))}


#: The rows being checked (engine/tests/live/test_acp_live.py): shown although their flag isn't earned yet.
#: A comma list of ids, or ``all``. Only the live check and the fixture tests set it.
TRY_ENV = "FIRE_ACP_TRY"


def verified(agent_id: str) -> bool:
    """Did this row pass the end-to-end check on a real program (``"verified": true``)?"""
    return row(agent_id).get("verified") is True


def shown(agent_id: str) -> bool:
    """Does any list the user sees show this agent: its row is verified (or it is being checked).
    An id that isn't an ACP row (Codex, Claude Code, Orca, an agent's own connection) is not this table's to hide."""
    if agent_id not in rows():
        return True
    trying = {part.strip() for part in (os.environ.get(TRY_ENV) or "").split(",") if part.strip()}
    return verified(agent_id) or agent_id in trying or "all" in trying


def hidden(agent_id: str) -> bool:
    """An ACP row no list shows (it stays in the table)."""
    return not shown(agent_id)
