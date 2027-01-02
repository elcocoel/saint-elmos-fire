"""The world check: one line per family, so a missing feature is a to-do, not a hand count.

Part of the Saint Elmo contract (profile saint-elmo/1.1). Runs on a clean checkout: no .gate, no running Orca, no network.

Reads, all inside packages/saint-elmo-contract/
  world/orca-1.4.301/catalog.md       Orca 1.4.301's method catalog (1,295 names, 1,280 shipped), by family
  world/orca-1.4.301/types/*.json     Orca's result and stream-frame schemas
  world/schema/*.schema.json          the world, commands and events schemas
  world/families/*.json               one file per family
  world/fixtures/*.jsonl              frames recorded from scratch Orca profiles (no real-profile data)
  schema/saint-elmo.schema.json        the contract's schema, which world.schema refs
  ../../engine, ../../apps            to see whether the engine and the UI already use a command (skipped if absent)

Checks, per family
  claims     every Orca method belongs to exactly one family (longest prefix)
  engine RPC every Orca method named in the engine and its live sidecar is in the pinned catalog and has a family
  known      every Orca name a family maps exists in the catalog; a typo or a removed method is an error
  schema     every mapped method has a result schema (else: "no Orca schema yet")
  missing    claimed methods neither mapped nor put in later/out with a reason
  project    each entity's `from` projection, run over the fixture frames, gives values world.schema accepts;
             every Orca field it neither maps nor ignores is listed (the field-level to-do)
  events     a host-only stream has a pinned frame schema and a reason in the capability catalog.
             For a done or partial event, the engine reads its Orca stream and its consumer or data route exists.
             An event with no status is still in the model (a to-do).
  engine/ui  a command marked done or partial: the engine serves it and its `uses` is in its UI file. With an engine
             named (--engine URL, or SAINT_ELMO_ENGINE_URL) that answers, "serves it" is its GET /api/commands
             discover list; otherwise (a clean checkout, no engine) the text search: its Orca method in engine/

Only a family with "gate": true fails on its to-do (missing, unmapped fields, absent engine/UI evidence, a command still
in the model, a method without a schema). A family without it reports the to-do and passes. What always fails, gated or
not, is a broken file: a schema that is not valid JSON Schema, an unclaimed Orca method, a name Orca does not have, an
entity that does not resolve, a command entry that does not fit commands.schema, a fixture record the world rejects.

  python3 tools/world_check.py [--family chats] [--json] [--gate] [--recordings DIR_OR_FILE ...] [--engine URL]

--recordings adds recorded frames (JSONL, one {stream, payload} per line, as .gate/headless-orca/recordings/ has them) to the fixture.
For a non-Orca home, validate a scratch snapshot and optionally a decoded event stream and command receipts:
  python3 tools/world_check.py --home HOME --snapshot SNAPSHOT.json [--events EVENTS.jsonl] [--receipts ANSWERS.json]

Needs the jsonschema and referencing packages (the repo's .venv has them).
"""
from __future__ import annotations

import argparse
import functools
from collections import Counter
import json
import os
import re
import sys
import urllib.error
import urllib.request
from urllib.parse import urlencode
from pathlib import Path

from jsonschema import Draft202012Validator
from referencing import Registry, Resource

PKG = Path(__file__).resolve().parent.parent
WORLD = PKG / "world"
REPO = PKG.parent.parent
ORCA = WORLD / "orca-1.4.301"
ORCA_VERSION = ORCA.name.removeprefix("orca-")
TYPES = ORCA / "types"
RECORDINGS = sorted((WORLD / "fixtures").glob("*.jsonl"))
CONTRACT_SCHEMA = PKG / "schema" / "saint-elmo.schema.json"


# ---------------------------------------------------------------- Orca's catalog

def orca_catalog() -> dict[str, dict]:
    """name -> {family, cls, stream, fire, dark, schema}. From catalog.md §1 plus the type files."""
    text = (ORCA / "catalog.md").read_text()
    section = text.split("## 1. Method inventory by family", 1)[1].split("## 2.", 1)[0]
    out: dict[str, dict] = {}
    for line in section.splitlines():
        if not line.startswith("| `"):
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        family, cls, names = cells[0].strip("`"), cells[1], cells[4]
        head = family.split(".")[0] + "."
        for raw in names.split(","):
            raw = raw.strip()
            m = re.match(r"^([A-Za-z0-9_.]+)\s*((?:\([SFD]\)\s*)*)$", raw)
            if not m:
                continue
            short, flags = m.group(1), m.group(2)
            # The inventory groups this session RPC with the terminal implementations.
            qualified = short.startswith(head) or short == "session.readTerminalScrollback"
            name = short if qualified else f"{family}.{short}"
            out[name] = {"family": family, "cls": cls, "stream": "(S)" in flags, "fire": "(F)" in flags,
                         "dark": "(D)" in flags, "schema": None}
    for f in sorted(TYPES.glob("*.schema.json")):
        defs = json.loads(f.read_text())["$defs"]
        for k, v in defs.items():
            if isinstance(v, dict) and "x-kind" in v:
                entry = out.setdefault(k, {"family": f.name.split(".schema")[0], "cls": "?", "stream": v["x-kind"] == "stream-frame",
                                           "fire": False, "dark": False, "schema": None})
                entry["schema"] = f"{f.name}#/$defs/{k}"
                entry["seenLive"] = "seen-live" in str(v.get("x-evidence", ""))
    return out


# ---------------------------------------------------------------- schemas

def registry() -> Registry:
    reg = Registry()
    for f in list((WORLD / "schema").glob("*.json")) + [CONTRACT_SCHEMA] + list(TYPES.glob("*.schema.json")):
        doc = json.loads(f.read_text())
        reg = reg.with_resource(f.name, Resource.from_contents(doc, default_specification=__import__("referencing.jsonschema").jsonschema.DRAFT202012))
    for f in (ORCA / "params").glob("*.schema.json"):
        reg = reg.with_resource(str(f.relative_to(PKG)), Resource.from_contents(
            json.loads(f.read_text()), default_specification=__import__("referencing.jsonschema").jsonschema.DRAFT202012))
    return reg


def validator(reg: Registry, pointer: str) -> Draft202012Validator:
    return Draft202012Validator({"$ref": pointer}, registry=reg)


def resolve(reg: Registry, pointer: str) -> dict | None:
    try:
        return reg.resolver().lookup(pointer).contents
    except Exception:
        return None


def props_of(reg: Registry, schema: dict, base: str, depth: int = 0) -> dict[str, tuple[dict, str]]:
    """All property schemas reachable through $ref / anyOf / oneOf / allOf, with the file they live in."""
    out: dict[str, tuple[dict, str]] = {}
    if depth > 12 or not isinstance(schema, dict):
        return out
    if "$ref" in schema:
        ref = schema["$ref"]
        ptr = ref if not ref.startswith("#") else base + ref
        target = resolve(reg, ptr)
        if target is not None:
            out.update(props_of(reg, target, ptr.split("#")[0], depth + 1))
    for key in ("anyOf", "oneOf", "allOf"):
        for sub in schema.get(key, []):
            out.update(props_of(reg, sub, base, depth + 1))
    for name, sub in (schema.get("properties") or {}).items():
        out.setdefault(name, (sub, base))
    return out


def schema_at(reg: Registry, schema: dict, base: str, path: str) -> list[tuple[dict, str]]:
    """The schemas a path like 'sessions[]' or 'snapshot.rateLimits{}' reaches, in every union branch."""
    found = [(schema, base)]
    for seg in [s for s in re.split(r"\.", path) if s]:
        step = re.match(r"^([A-Za-z0-9_]+)?(\[\]|\{\})?$", seg)
        name, many = step.group(1), step.group(2)
        nxt = []
        for sch, b in found:
            cand = [(sch, b)]
            if name:
                p = props_of(reg, sch, b)
                cand = [p[name]] if name in p else []
            for s, bb in cand:
                if many:
                    for inner, ib in _branches(reg, s, bb):
                        if many == "[]" and "items" in inner:
                            nxt.append((inner["items"], ib))
                        if many == "{}" and isinstance(inner.get("additionalProperties"), dict):
                            nxt.append((inner["additionalProperties"], ib))
                        if many == "{}":  # a record keyed by name (rateLimits.claude, .codex, …): every value
                            nxt += [(v, ib) for v in (inner.get("properties") or {}).values() if isinstance(v, dict)]
                else:
                    nxt.append((s, bb))
        found = nxt
    return found


def _branches(reg, schema, base, depth=0):
    if depth > 12 or not isinstance(schema, dict):
        return []
    out = [(schema, base)]
    if "$ref" in schema:
        ref = schema["$ref"]
        ptr = ref if not ref.startswith("#") else base + ref
        t = resolve(reg, ptr)
        if t is not None:
            out += _branches(reg, t, ptr.split("#")[0], depth + 1)
    for key in ("anyOf", "oneOf", "allOf"):
        for sub in schema.get(key, []):
            out += _branches(reg, sub, base, depth + 1)
    return out


# ---------------------------------------------------------------- recordings

def frames(stream: str) -> list[dict]:
    out = []
    for f in RECORDINGS:
        if not f.exists():
            continue
        for line in f.open():
            try:
                rec = json.loads(line)
            except ValueError:
                continue
            if rec.get("kind") == "poll" and rec.get("what") == stream:
                payload = rec.get("payload")
                if isinstance(payload, dict):
                    out.append(dict(payload, type="result", _request=rec.get("request") or {}))  # a one-off result, as Fire's poll stored it
                elif isinstance(payload, list):
                    out.append({"type": "result", "$array": payload})
                continue
            if rec.get("stream") != stream or not isinstance(rec.get("payload"), dict):
                continue
            result = rec["payload"].get("result", rec["payload"])
            if isinstance(result, dict) and "type" in result:
                out.append(result)
    return out


def at(value, path: str) -> list:
    vals = [value]
    for seg in [s for s in path.split(".") if s]:
        step = re.match(r"^([A-Za-z0-9_]+)?(\[\]|\{\})?$", seg)
        name, many = step.group(1), step.group(2)
        nxt = []
        for v in vals:
            if name:
                if not isinstance(v, dict) or name not in v:
                    continue
                v = v[name]
            if many == "[]":
                nxt += [x for x in v] if isinstance(v, list) else []
            elif many == "{}":
                nxt += [dict(x, **{"$key": k}) for k, x in v.items() if isinstance(x, dict)] if isinstance(v, dict) else []
            else:
                nxt.append(v)
        vals = nxt
    return vals


def project(record: dict, spec: dict) -> dict:
    out: dict = dict(spec.get("const", {}))
    for world_field, orca_field in spec["fields"].items():
        got = at(record, orca_field) if orca_field != "$key" else [record.get("$key")]
        if not got or (got[0] is None and not spec.get("keepNull")):
            continue
        value = got[0]
        value = spec.get("map", {}).get(world_field, {}).get(str(value), value) if spec.get("map", {}).get(world_field) else value
        node = out
        parts = world_field.split(".")
        for p in parts[:-1]:
            node = node.setdefault(p, {})
        node[parts[-1]] = value
    return out


# ---------------------------------------------------------------- the engine and the UI

# The engine passes literals to the RPC wrappers and also dispatches from method tables.
LITERAL_NAME = r"""(?P<quote>['"])(?P<method>[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+)(?P=quote)"""
METHOD_LITERAL = re.compile(LITERAL_NAME)
RPC_ARGUMENT = re.compile(
    r"(?:\.(?:call|result|_result|_mutate|_attachment_call)\(\s*|\bsubscribe\(\s*|\b_?call\(\s*[\w.]+\s*,\s*)"
    r"(?:method\s*=\s*)?" + LITERAL_NAME
)


#: Orca methods newer than the pinned catalog, each read in Orca's own source (1.4.309, orca_chat_history.py). The next
#: catalog has them: then they go from here into a family.
NEWER = {"agentSession.mcpAppCallTool", "agentSession.mcpAppDocument", "agentSession.mcpAppReadResource",
         "workspaceCleanup.deleteOldOrcaChats", "workspaceCleanup.oldOrcaChats", "workspaceCleanup.orcaChatHistoryDiskUsage"}
#: A quoted name that ends like this is a file's.
FILES = (".js", ".json", ".jsonl", ".lock", ".txt")


def check_engine_calls(engine: Path, catalog: dict, owner: dict, families: dict) -> list[str]:
    """Check direct RPCs (including new namespaces) and method literals used for indirect dispatch."""
    if not engine.is_dir():  # the contract package can also be checked on its own
        return []
    namespaces = {method.split(".")[0] for method in catalog}
    world_commands = {c["name"] for family in families.values() for c in family.get("commands", [])}
    # A file, two sites, the speech program Fish runs on, and ONNX Runtime's own option names.
    other_names = (world_commands - catalog.keys()) | {"orchestration.db", "github.com", "google.com", "speech.cpp",
                                                       "session.force_spinning_stop", "session.intra_op.allow_spinning",
                                                       "session.dynamic_block_base"}
    errors = []
    for path in sorted(engine.rglob("*")):
        if path.suffix not in {".py", ".cjs"}:
            continue
        source = path.read_text()
        methods = {name for _, name in METHOD_LITERAL.findall(source)
                   if name.split(".")[0] in namespaces and name not in other_names and not name.endswith(FILES)}
        methods.update(name for _, name in RPC_ARGUMENT.findall(source))
        for name in sorted(methods - owner.keys() - NEWER):
            errors.append(f"{path.relative_to(engine)}: {name} has no claimed method in the pinned Orca catalog")
    return errors


@functools.cache
def _source(folder: Path) -> str:
    """The code in a folder (or one file) as one text: every command is looked for in it, and it is read once."""
    files = [folder] if folder.is_file() else sorted(p for p in folder.rglob("*") if p.suffix in {".py", ".ts", ".tsx"} and p.is_file())
    return "\n".join(p.read_text(encoding="utf-8", errors="ignore") for p in files)


def grep(needle: str, where: list[Path]) -> bool:
    return any(needle in _source(folder) for folder in where)


def discover_catalogue(url: str | None, home: str | None = None) -> tuple[dict | None, str]:
    """The names a running engine's POST /api/commands serves (its GET discover), or None and why not. Only asked when
    an engine is named: the check never reaches for a port on its own. SAINT_ELMO_ENGINE_TOKEN, if set, is sent as the
    agent token for an engine behind the shell's guard."""
    if not url:
        return None, "no engine named: text search"
    query = "?" + urlencode({"home": home}) if home else ""
    request = urllib.request.Request(url.rstrip("/") + "/api/commands" + query, headers={"Accept": "application/json"})
    token = os.environ.get("SAINT_ELMO_ENGINE_TOKEN", "").strip()
    if token:
        request.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(request, timeout=3) as answer:
            body = json.loads(answer.read().decode("utf-8"))
        commands = {c["name"]: c for c in body["result"]["commands"] if isinstance(c, dict) and isinstance(c.get("name"), str)}
    except (OSError, ValueError, KeyError, TypeError, urllib.error.URLError) as exc:
        return None, f"engine at {url} did not answer discover ({exc}): text search"
    return commands, f"engine at {url}: discover lists {len(commands)} commands"


def engine_discover(url: str | None, home: str | None = None) -> tuple[set[str] | None, str]:
    commands, evidence = discover_catalogue(url, home)
    return (set(commands) if commands is not None else None), evidence


DISCOVER: dict = {"names": None, "how": "no engine named: text search"}


# ---------------------------------------------------------------- the check

def check_home(home: str, snapshots: list[dict], events: list[dict], receipts: list[dict]) -> tuple[dict, list]:
    """Validate another home's exported Fire snapshots, stream frames and command answers."""
    reg = registry()
    ref_schema = validator(reg, "world.schema.json#/$defs/Ref")
    source_schema = validator(reg, "world.schema.json#/$defs/Source")
    event_schema = validator(reg, "events.schema.json#/$defs/Event")
    command_schema = validator(reg, "commands.schema.json#/$defs/Answer")
    counts = Counter()
    errors = []

    def validate(check, value, subject):
        errors.extend(f"{subject}: {error.message}" for error in check.iter_errors(value))

    def entity(kind, value):
        counts[kind] += 1
        name = kind[0].upper() + kind[1:]
        pointer = f"world.schema.json#/$defs/{name}"
        if resolve(reg, pointer) is None:
            errors.append(f"{kind}: no world entity schema")
            return
        validate(validator(reg, pointer), value, f"{kind}/{value.get('id')}")
        validate(source_schema, value.get("source"), f"{kind}/{value.get('id')} source")

    for snapshot in snapshots:
        entries = snapshot.get("entities")
        if snapshot.get("ok") is not True or not isinstance(entries, list) or not entries:
            errors.append("Snapshot has no successful entity census")
            continue
        seen = set()
        for row in entries:
            ref, value = row["ref"], row["entity"]
            validate(ref_schema, ref, f"Snapshot ref {ref}")
            ident = (ref["kind"], ref["id"])
            if ref["home"] != home or value.get("home") != home or value.get("id") != ref["id"]:
                errors.append(f"{ref['kind']}/{ref['id']}: snapshot identity differs from the selected home")
            if ident in seen:
                errors.append(f"{ref['kind']}/{ref['id']}: duplicate entity in snapshot")
            seen.add(ident)
            entity(ref["kind"], value)
    last_seq = 0
    for event in events:
        validate(event_schema, event, "Stream event")
        if event.get("type") == "snapshot":
            last_seq = 0
        if event.get("seq", 0) <= last_seq:
            errors.append("Stream sequence did not advance")
        last_seq = event.get("seq", 0)
        scope = event.get("scope") or event.get("ref")
        if scope and scope.get("home") != home:
            errors.append("Stream frame belongs to another home")
        for put in event.get("entities", [event["put"]] if "put" in event else []):
            if put["value"].get("home") != home:
                errors.append("Stream put belongs to another home")
            entity(put["kind"], put["value"])
    for answer in receipts:
        validate(command_schema, answer, "Command answer")
    return dict(sorted(counts.items())), errors


def declared_commands(families: dict, home: str = "orca") -> dict:
    """Offline copy of the discovery contract, checked against the served catalogue with --engine."""
    home_file = WORLD / "homes" / (home + ".json")
    allowed = None if home == "orca" else {
        name for family in json.loads(home_file.read_text())["families"].values()
        for name in family.get("commands", [])
    } if home_file.is_file() else set()
    return {c["name"]: {**c, "family": family} for family, value in families.items()
            for c in value.get("commands", []) if c.get("status") in ("partial", "done")
            and c.get("engine") and (allowed is None or c["name"] in allowed)}


def field_types(reg, choices):
    types = set()
    for schema, base in choices:
        for branch, _ in _branches(reg, schema, base):
            values = branch.get("type", [])
            types.update([values] if isinstance(values, str) else values)
            for value in branch.get("enum", [branch["const"]] if "const" in branch else []):
                types.add({str: "string", bool: "boolean", int: "integer", float: "number",
                           type(None): "null"}.get(type(value), "object"))
    return types


def check_changes_description(reg, families, spec, commands, kind, root, base, problems):
    """Check that each change operation names a real target and uses its own subject."""
    collection = spec["collections"][0]
    row = collection["row"]
    groups = collection["groups"]
    actions = spec["actions"]
    diff = spec["diff"]
    history = spec.get("history")
    compose = spec["header"].get("input")
    scalar = {"string", "number", "integer", "boolean", "null"}
    slots = {
        "workspace": {"entity", "summary", "input"},
        "workspace-menu": {"entity", "summary"},
        "group": {"entity", "summary", "group"},
        "file": {"entity", "summary", "row"},
        "file-menu": {"entity", "summary", "row"},
        "selection": {"entity", "summary", "row"},
        "hunk": {"entity", "summary", "row", "hunk"},
        "lines": {"entity", "summary", "row", "lines"},
        "history-action": {"entity", "commit", "input"},
        "history-link": {"commit"},
        "history-graph": {"page"} if history and history["graph"].get("page") else set(),
        "history-commit": {"commit"},
        "history-diff": {"comparison", "commitFile"},
    }

    def need(condition, message):
        if not condition:
            problems.append(message)

    def field(path, owner=root, prefix="", uri=base):
        found = [] if path.split(".")[0] in {"raw", "source"} else schema_at(reg, owner, uri, prefix + path)
        need(found, f"{kind}.{prefix}{path} is not a safe field")
        return found

    def expect(found, types, label):
        actual = field_types(reg, found) - {"null"}
        need(not found or actual and actual <= types, f"{label} has incompatible field type")

    workspace_field = field(collection["workspace"])
    need(any(s.get("x-world-kind") == "workspace" for s, _ in workspace_field),
         "collection scope needs a typed workspace reference")
    items = collection["items"]
    expect(field(items), {"array"}, "collection items")
    for name in ("path", "area", "status", "priorPath", "added", "removed"):
        if name in row:
            expect(field(row[name], prefix=items + "[]."),
                   {"integer", "number"} if name in {"added", "removed"} else {"string"}, name)

    for field_spec in [spec["header"]["scope"], spec["header"].get("revision"), *spec["header"].get("summary", [])]:
        if field_spec:
            expect(field(field_spec["field"]), {"number", "integer"} if field_spec["format"] in {"ahead", "behind"}
                   else {"string"}, field_spec["field"])

    area_values = {v for schema, _ in field(row["area"], prefix=items + "[].") for v in schema.get("enum", [])}
    grouped_areas = [value for group in groups for value in group["areas"]]
    group_ids = {group["id"] for group in groups}
    need(len(group_ids) == len(groups), "duplicate group id")
    need(len(set(grouped_areas)) == len(grouped_areas), "duplicate group area")
    need(not area_values or set(grouped_areas) <= area_values, "unknown group area")
    need(len({a["id"] for a in actions}) == len(actions), "duplicate action id")
    selection = [a for a in actions if a["slot"] == "selection"]
    need([a["id"] for a in selection] == [diff["action"]], "diff must bind one selection action")
    for slot, binding in (("history-graph", history and history["graph"]["action"]),
                          ("history-commit", history and history["files"]["action"]),
                          ("history-diff", history and history["diff"]["action"])):
        need([a["id"] for a in actions if a["slot"] == slot] == ([binding] if binding else []),
             f"{slot} must have exactly its described action")
    if compose:
        submit = next((a for a in actions if a["id"] == compose["action"]), None)
        need(submit and submit["slot"] == "workspace"
             and any(value == {"from": "input", "field": compose["id"]}
                     for value in submit.get("arguments", {}).values()), "composer needs a workspace submit action")

    history_fields = {}
    if history:
        def result_pointer(action_id):
            action = next((action for action in actions if action["id"] == action_id), {})
            return commands.get(action.get("command"), {}).get("result")

        def check_history_fields(pointer, world_scope=False):
            owner = resolve(reg, pointer) if pointer else None
            need(owner, "history needs a typed entity and graph result")
            uri = pointer.split("#")[0] if pointer else ""
            if world_scope:
                found = field(history["workspace"], owner or {}, uri=uri)
                need(any(s.get("x-world-kind") == "workspace" for s, _ in found),
                     "history needs a typed workspace reference")
            for key, types in (("items", {"array"}), ("hasMore", {"boolean"}), ("head", {"string"})):
                expect(field(history[key], owner or {}, uri=uri), types, key)
            prefix = history["items"] + "[]."
            fields = history["row"]
            for key in ("id", "subject", "message", "author"):
                expect(field(fields[key], owner or {}, prefix, uri), {"string"}, key)
            expect(field(fields["time"], owner or {}, prefix, uri), {"number", "integer"}, "time")
            expect(field(fields["parents"], owner or {}, prefix, uri), {"array"}, "parents")
            expect(field(fields["parents"] + "[]", owner or {}, prefix, uri), {"string"}, "parent")
            expect(field(fields["references"], owner or {}, prefix, uri), {"array"}, "references")
            for key in ("refId", "refName"):
                expect(field(fields[key], owner or {}, prefix + fields["references"] + "[].", uri), {"string"}, key)
            return owner or {}, prefix, uri

        family = history["family"]
        need(family in spec["families"], f"history uses undeclared family {family}")
        entry = next((entry for entry in families.get(family, {}).get("entities", [])
                      if history["entity"] == entry["name"][:1].lower() + entry["name"][1:]), {})
        history_fields["commit"] = check_history_fields(entry.get("schema"), world_scope=True)
        graph_pointer = result_pointer(history["graph"]["action"])
        graph_owner, _, graph_uri = check_history_fields(graph_pointer)
        if page := history["graph"].get("page"):
            expect(field(page["token"], graph_owner, uri=graph_uri), {"string"}, "history cursor")
        if colors := history["graph"].get("colors"):
            for key in ("currentRef", "remoteRef", "baseRef"):
                expect(field(colors[key], graph_owner, uri=graph_uri), {"string"}, key)
        files = history["files"]
        pointer = result_pointer(files["action"])
        owner = resolve(reg, pointer) if pointer else None
        need(owner, "commit files need a typed comparison result")
        uri = pointer.split("#")[0] if pointer else ""
        expect(field(files["items"], owner or {}, uri=uri), {"array"}, "commit files")
        prefix = files["items"] + "[]."
        for key in ("path", "oldPath", "status", "added", "removed"):
            expect(field(files[key], owner or {}, prefix, uri),
                   {"number", "integer"} if key in {"added", "removed"} else {"string"}, key)
        history_fields.update(comparison=(owner or {}, "", uri), commitFile=(owner or {}, prefix, uri))

    def source_types(source, allowed, name, result=None, action_input=None):
        origin, path = source["from"], source["field"]
        need(origin in allowed, f"{name}: cannot bind {origin} in this slot")
        if origin == "entity":
            found = field(path)
        elif origin == "row":
            found = field(path, prefix=items + "[].")
        elif origin == "result":
            found = field(path, owner=resolve(reg, result) or {}, uri=result.split("#")[0]) if result else []
        elif origin in {"commit", "comparison", "commitFile"}:
            found = field(path, *history_fields[origin]) if origin in history_fields else []
        else:
            types = {
                "group": {"id": "string", "count": "integer", "paths": "array"},
                "hunk": {**dict.fromkeys(("oldStart", "oldLines", "newStart", "newLines"), "integer"),
                         "version": "string", "edits": "array"},
                "lines": {"version": "string", "edits": "array"},
                "summary": dict.fromkeys(group_ids, "integer"),
                "input": {action_input["id"]: "string"} if action_input else {},
                "page": {"skip": "integer", "token": "string"},
            }
            value_type = types[origin].get(path)
            found = [({"type": value_type}, "")] if value_type else []
        need(found, f"{name}: {origin}.{path} is not a safe field")
        return field_types(reg, found)

    def predicate_types(predicate, allowed, name, result=None):
        types = source_types(predicate["source"], allowed, name, result)
        if "greaterThan" in predicate:
            need(types - {"null"} and types <= {"number", "integer", "null"},
                 f"{name}: greaterThan needs a number")
        if "in" in predicate:
            need(types - {"null"} <= scalar, f"{name}: in needs a scalar")
        if "maxItems" in predicate:
            need(types - {"null"} == {"array"}, f"{name}: maxItems needs a list")

    for action in actions:
        name, slot = action["command"], action["slot"]
        allowed = slots[slot]
        action_input = action.get("input") or (compose if compose and action["id"] == compose["action"] else None)
        if not action_input:
            allowed = allowed - {"input"}
        if action.get("input"):
            need(slot == "history-action" and any(value == {"from": "input", "field": action_input["id"]}
                                                  for value in action.get("arguments", {}).values()),
                 f"{name}: action input needs a history action binding")
        for predicate in [*action.get("when", []), *action.get("enabledWhen", [])]:
            predicate_types(predicate, allowed, name)
        if "members" in action:
            need(slot == "group", f"{name}: members require a group action")
            for predicate in action["members"]:
                predicate_types(predicate, {"entity", "summary", "row"}, name)

        command = commands.get(name)
        need(command is not None, f"{name}: not in the command catalogue")
        if command is None:
            continue
        need(command.get("family") in spec["families"], f"{name}: command family is not declared")
        need(not command.get("subscribe"), f"{name}: streaming commands are not change actions")
        need((command.get("effect") == "read") == (slot == "selection" or (slot.startswith("history-") and slot != "history-action")),
             f"{name}: selection must read and visible actions must write")
        need(command.get("effect") != "destructive" or command.get("confirm") == "human",
             f"{name}: destructive commands must confirm with the user")
        expected = "workspace" if action["target"] == "workspace" else kind
        need(command.get("target") == expected, f"{name}: target must be {expected}")
        args, result = command.get("params"), command.get("result")
        params = resolve(reg, args) if args else None
        need(params, f"{name}: change actions require typed parameters")
        if slot == "history-link":
            link = action.get("link")
            need(link is not None and result, f"{name}: a history link needs a typed result")
            if link is not None and result:
                owner, uri = resolve(reg, result), result.split("#")[0]
                found = field(link, owner, uri=uri) if link else [(owner, uri)]
                expect(found, {"string"}, "history link")
        bindings = action.get("arguments", {})
        target_arg = command.get("targetArgument")
        need(target_arg not in bindings, f"{name}: arguments cannot override the target")
        properties = props_of(reg, params or {}, args.split("#")[0] if args else "")
        for required in (params or {}).get("required", []):
            need(required in bindings or required == target_arg, f"{name}: missing required argument {required}")
        for arg, value in bindings.items():
            need(arg in properties, f"{name}: unknown argument {arg}")
            if arg not in properties:
                continue
            schema, uri = properties[arg]
            accepted = field_types(reg, [(schema, uri)])
            if "number" in accepted:
                accepted.add("integer")
            if "literal" in value:
                valid = Draft202012Validator(schema, registry=reg, _resolver=reg.resolver(uri)).is_valid(value["literal"])
            elif "test" in value:
                predicate_types(value["test"], allowed, name)
                valid = "boolean" in accepted
            else:
                found_types = source_types(value, allowed, name, action_input=action_input) - {"null"}
                valid = bool(found_types and found_types <= accepted)
                if value == {"from": "group", "field": "paths"} or value.get("from") in {"hunk", "lines"} and value.get("field") == "edits":
                    valid = valid and schema.get("items", {}).get("type") == "string"
            need(valid, f"{name}: incompatible value for argument {arg}")
        if success := action.get("success"):
            predicate_types(success, {"result"}, name, result)
        action_diff = diff if slot == "selection" else history["diff"] if slot == "history-diff" and history else None
        if action_diff:
            need(result, f"{name}: diff needs a typed result")
            for key in ("before", "after"):
                actual = source_types({"from": "result", "field": action_diff[key]}, {"result"}, name, result)
                need(actual - {"null"} == {"string"}, f"{name}: diff {key} must be text")
            if version := action_diff.get("selectionVersion"):
                types = source_types({"from": "result", "field": version}, {"result"}, name, result)
                need(types - {"null"} == {"string"}, f"{name}: selection version must be text")
            for predicate in action_diff.get("when", []):
                predicate_types(predicate, {"result"}, name, result)
    return problems


def check_status_description(reg, spec, commands, kind, root, base, problems):
    """Check typed scope, row fields and read-only detail bindings."""
    collection = spec["collections"][0]
    row = collection["row"]
    prefix = collection["items"] + "[]."

    def need(condition, message):
        if not condition:
            problems.append(message)

    def field(path, expected, owner=root, uri=base):
        found = [] if path.split(".")[0] in {"raw", "source"} else schema_at(reg, owner, uri, path)
        need(found, f"{kind}.{path} is not a safe field")
        types = field_types(reg, found) - {"null"}
        need(not found or not types or types <= expected, f"{kind}.{path} must be {', '.join(sorted(expected))}")
        return found

    text, number, flag, obj, seq = {"string"}, {"integer", "number"}, {"boolean"}, {"object"}, {"array"}
    scope = field(collection["scope"], text)
    scope_kind = collection.get("scopeKind", "workspace")
    typed_scope = collection["scope"] == "home" if scope_kind == "home" else any(
        schema.get("x-world-kind") == scope_kind for schema, _ in scope)
    need(typed_scope, f"checks need a typed {scope_kind} scope")
    if collection["mode"] == "metrics":
        need(not any(spec.get(key) for key in ("details", "reviewControls", "fullDetails", "actions")),
             "metric groups cannot use check actions")
    field(collection["items"], seq)
    if grid := collection.get("dayGrid"):
        need(collection["mode"] == "metrics", "day grids require metrics")
        field(grid["field"], seq)
        field(grid["field"] + "[]." + grid["date"], text)
        field(grid["field"] + "[]." + grid["count"], number)
        if dates := grid.get("range"):
            for path in dates.values():
                field(path, text)
    if headline := collection.get("headline"):
        need(collection["mode"] == "metrics" and headline["primary"] not in headline["supporting"],
             "headline requires metrics with distinct primary and supporting IDs")
    for key, path in collection["fields"].items():
        field(path, obj if key == "target" else number if key == "reviewNumber"
              else flag if key in {"stale", "hasUpstream", "machineTitle", "expandable"} else text)
    for key, path in row.items():
        if key == "summaryOnly":
            need(not path or not spec.get("details"), "summary rows cannot have expandable details")
        elif key in {"id", "marks"}:
            for candidate in path:
                field(prefix + candidate, text | number)
        elif key == "value":
            field(prefix + path["field"], number)
            if path.get("total"):
                field(prefix + path["total"], number)
            for key in ("unitField", "resets"):
                if path.get(key):
                    field(prefix + path[key], text)
        else:
            field(prefix + path, flag if key in {"machineTitle", "machineValue"} else text)

    if link := spec.get("openChat"):
        found = field(prefix + link["field"], text)
        command = commands.get(link["command"]) or {}
        need(collection["mode"] != "metrics" and not row.get("summaryOnly")
             and any(schema.get("x-world-kind") == "chat" for schema, _ in found), "check links need a typed row chat")
        need(command.get("target") == "chat" and command.get("family") in spec["families"]
             and command.get("effect") == "read" and command.get("confirm", "none") == "none",
             "check chat links need a direct chat read")

    vocabulary = spec["vocabulary"]
    totals = {total["id"] for total in vocabulary["totals"]}
    need(len(totals) == len(vocabulary["totals"]), "duplicate status total")
    for name, word in vocabulary["statuses"].items():
        need("total" not in word or word["total"] in totals, f"{name} names an unknown status total")
    groups = [state for group in vocabulary.get("groups", []) for state in group["states"]]
    need(len(groups) == len(set(groups)), "duplicate grouped status")
    need(all(state in vocabulary["statuses"] for state in groups), "unknown grouped status")

    presentation = spec.get("presentation")
    if presentation:
        need(presentation["failure"]["total"] in totals, "failure strip names an unknown status total")
        for mark in presentation["detail"]["marks"]:
            field(prefix + mark["field"], text | number)
    need(not spec.get("details") or presentation, "check details need presentation labels")

    def inspect_review(binding, effect, input_types):
        name = binding["command"]
        command = commands.get(name)
        if not command:
            problems.append(f"{name} is not in the command catalogue")
            return None
        need(command["effect"] == effect and command.get("target") == binding["target"],
             f"{name} must be a {effect} to {binding['target']}")
        need(effect != "write" or command.get("confirm") == "human", f"{name} must require human confirmation")
        need(command["family"] in spec["families"], f"{name} uses an undeclared family")
        if target_field := binding.get("targetField"):
            found = field(target_field, text)
            need(any(schema.get("x-world-kind") == binding["target"] for schema, _ in found),
                 f"{name} needs a typed {binding['target']} ID")
        else:
            target = collection["fields"].get("target")
            need(target and all(schema_at(reg, root, base, target + "." + part) for part in ("home", "kind", "id")),
                 f"{name} needs a World reference target")
        params_pointer = command.get("params") or ""
        params = resolve(reg, params_pointer) or {}
        properties = params.get("properties", {})
        required = set(params.get("required", []))
        for key in required - binding["arguments"].keys() - {command.get("targetArgument")}:
            problems.append(f"{name} is missing required argument {key}")
        for key, source in binding["arguments"].items():
            need(key in properties, f"{name} uses unknown argument {key}")
            definition = properties.get(key, {})
            expected = field_types(reg, [(definition, params_pointer.split("#")[0])]) - {"null"}
            if "literal" in source:
                need(Draft202012Validator(definition).is_valid(source["literal"]), f"{name} argument {key} has an incompatible literal")
            elif source["from"] == "input":
                types = input_types.get(source["field"])
                need(types and (not expected or types <= expected), f"{name} argument {key} has an incompatible input")
            else:
                need(not source.get("optional") or key not in required, f"{name} cannot omit required argument {key}")
                field((prefix if source["from"] == "row" else "") + source["field"], expected or text | number | flag | obj | seq)
        return command.get("result")

    controls = spec.get("reviewControls", {})
    if merge := controls.get("autoMerge"):
        field(merge["enabled"], flag)
        field(merge["allowed"], flag)
        inspect_review(merge["binding"], "write", {"enabled": flag})
    if comments := controls.get("comments"):
        pointer = inspect_review(comments["read"], "read", {})
        result = resolve(reg, pointer) if pointer else None
        need(result, "comments need a typed result")
        if result:
            uri = pointer.split("#")[0]
            for label, path in comments["fields"].items():
                field("[]." + path, text | number if label == "id" else text, result, uri)
        if write := comments.get("write"):
            inspect_review(write, "write", {"body": text})

    if full := spec.get("fullDetails"):
        field(prefix + full["rowUrl"], text)
        need(presentation and not row.get("summaryOnly"), "full details need expandable check rows")
    for action in spec.get("actions", []):
        need(not row.get("summaryOnly"), "check actions need expandable rows")
        need(action["placement"] != "detail" or bool(full), "detail actions need full details")
        need("commandUncertain" in spec["states"], "check actions need a message for unknown outcomes")
        for path in action.get("requiresAny", []):
            field(prefix + path, text | number)
        need(set(action.get("statuses", [])) <= vocabulary["statuses"].keys(), "check action names an unknown status")
        if custom := action.get("customize"):
            draft = inspect_review({**action, "command": custom["command"]}, "read", {})
            shape = resolve(reg, draft) if draft else None
            if shape:
                for path in ("agents[].value", "agents[].label", "agent", "commandInput"):
                    field(path, text, shape, draft.split("#")[0])
            else:
                problems.append("customizable actions need a typed draft")
            input_types = {"agent": text, "commandInput": text}
            inputs = {key: {"from": "input", "field": key} for key in input_types}
            inspect_review({**action, "arguments": {**action["arguments"], **inputs}}, "write", input_types)
        pointer = inspect_review(action, "write", {})
        if chat := action.get("openChat"):
            result = resolve(reg, pointer) if pointer else None
            need(result, "check action chat needs a typed result")
            if result:
                field(chat, text, result, pointer.split("#")[0])

    targets = set()
    for detail in spec.get("details", []):
        name, target = detail["command"], detail["target"]
        need(target not in targets, f"duplicate detail target {target}")
        targets.add(target)
        target_path = collection["fields"].get("target")
        need(target_path and all(schema_at(reg, root, base, target_path + "." + part) for part in ("home", "kind", "id")),
             f"{name} needs a World reference target")
        command = commands.get(name)
        if not command:
            problems.append(f"{name} is not in the command catalogue")
            continue
        need(command["effect"] == "read" and command.get("target") == target, f"{name} must read from a {target} target")
        need(command["family"] in spec["families"], f"{name} uses an undeclared family")
        params = resolve(reg, command.get("params", "")) or {}
        properties = params.get("properties", {})
        args = detail["arguments"]
        for key in set(params.get("required", [])) - args.keys() - {command.get("targetArgument")}:
            problems.append(f"{name} is missing required argument {key}")
        for candidate in detail["requiresAny"]:
            field(prefix + candidate, text | number)
            need({"from": "row", "field": candidate} in args.values(), f"{name} does not bind {candidate}")
        for key, binding in [*args.items(), *detail.get("fullArguments", {}).items()]:
            need(key in properties, f"{name} uses unknown argument {key}")
            expected = field_types(reg, [(properties.get(key, {}), command.get("params", "").split("#")[0])]) - {"null"}
            if "literal" in binding:
                declared_type = {str: "string", bool: "boolean", int: "integer", float: "number"}[type(binding["literal"])]
                need(not expected or declared_type in expected or declared_type == "integer" and "number" in expected,
                     f"{name} argument {key} has an incompatible literal")
            else:
                path = (prefix if binding["from"] == "row" else "") + binding["field"]
                field(path, expected or text | number | flag | obj | seq)

        pointer = command.get("result")
        result = resolve(reg, pointer) if pointer else None
        need(result, f"{name} needs a typed result")
        if not result:
            continue
        uri = pointer.split("#")[0]

        def detail_fields(fields, parent=""):
            for key, value in fields.items():
                if isinstance(value, dict):
                    detail_fields(value, parent + value["items"] + "[].")
                elif key == "urls":
                    for path in value:
                        field(parent + path, text, result, uri)
                elif key == "items":
                    path = parent.removesuffix("[].")
                    field(path, seq, result, uri)
                else:
                    field(parent + value, number if key == "line" else text, result, uri)

        detail_fields(detail["result"])
    return problems


def check_tree_description(reg, families, spec, commands, problems):
    def need(condition, message):
        if not condition:
            problems.append(message)

    def command(name, target, effects):
        entry = commands.get(name, {})
        need(entry.get("family") in spec["families"] and entry.get("target") == target
             and entry.get("effect") in effects and entry.get("support", {}).get("state", "supported") == "supported",
             f"{name}: expected a declared {target} command ({', '.join(effects)})")
        return entry

    def unique(items, label):
        ids = [item["id"] for item in items]
        need(len(ids) == len(set(ids)), f"duplicate tree {label} id")

    header, source, actions = spec["header"], spec["source"], spec["actions"]
    unique(header["tools"], "tool")
    unique(actions, "action")
    if source["kind"] == "directory":
        unique(header["queries"], "query")
        for name in source["commands"].values():
            command(name, "workspace", ("read",))
        for action in actions:
            if name := action.get("command"):
                command(name, action["target"], ("write", "destructive"))
        return problems

    def entity(name):
        entry = next((e for family in spec["families"] for e in families.get(family, {}).get("entities", [])
                      if e["name"][:1].lower() + e["name"][1:] == name), {})
        pointer = entry.get("schema", "")
        need(pointer, f"{name}: expected an entity from the declared families")
        return resolve(reg, pointer) or {} if pointer else {}, pointer.split("#")[0]

    def field(path, allowed, owner, name):
        schema, uri = owner
        choices = [] if path.split(".")[0] in {"raw", "source"} else schema_at(reg, schema, uri, path)
        types = field_types(reg, choices) - {"null"}
        need(types and types <= allowed, f"{name}.{path}: expected a safe field of type {', '.join(sorted(allowed))}")
        return types

    roots, nodes = header.get("root"), spec["nodes"]
    root_kind, node_kind = roots["entity"] if roots else None, source["entity"]
    node_entity = entity(node_kind)
    need((root_kind or "home") == source["scope"], "tree scope must target its root entity")
    if roots:
        field(roots["field"], {"string"}, entity(root_kind), root_kind)

    def node_field(path, allowed):
        return field(path, allowed, node_entity, node_kind)

    def reference(path, kind, owner, name):
        need((name == kind and path == "id")
             or any(s.get("x-world-kind") == kind for s, _ in schema_at(reg, *owner, path)),
             f"{name}.{path}: expected a typed {kind} reference")

    def predicates(conditions, owner, name):
        for condition in conditions:
            path = condition["field"]
            value = condition.get("equals", condition.get("notEquals"))
            field(path, {"boolean"} if isinstance(value, bool) else {"string"}, owner, name)

    if roots:
        predicates(roots.get("where", []), entity(root_kind), root_kind)
    if source.get("chat"):
        reference(source["chat"], "chat", node_entity, node_kind)
    if buckets := source.get("buckets"):
        unique(buckets, "bucket")
        need("bucket" in nodes and not source.get("group"), "tree buckets require a node rule and cannot also use a group entity")

    for key in ("key", "parent", "title", "type", "tag", "membership"):
        if key in source:
            node_field(source[key], {"string"})
    if chat_field := source.get("chat"):
        node_field(chat_field, {"string"})
    for key in ("active", "current"):
        if key in source:
            node_field(source[key], {"boolean"})
    group = source.get("group")
    group_owner = None
    if group:
        need(group["entity"] != node_kind and group["type"] in nodes, "tree needs a distinct, declared group kind")
        group_owner = entity(group["entity"])
        field(group["title"], {"string"}, group_owner, group["entity"])
        predicates(group.get("where", []), group_owner, group["entity"])
    predicates(source.get("where", []), node_entity, node_kind)
    if source.get("time"):
        node_field(source["time"], {"number", "integer", "string"})
    for mark in (source.get("mark"), source.get("dot")):
        if mark:
            node_field(mark["field"], {"string"})
    for path in header.get("query", {}).get("fields", []):
        node_field(path, {"string"})
    filters = header.get("filter", {}).get("modes", [])
    unique(filters, "filter")
    for mode in filters:
        predicates(mode.get("where", []), node_entity, node_kind)

    opening = spec.get("open")
    if opening and opening["placement"] == "file":  # the window's file viewer opens the row's path; the app is asked nothing
        need(set(opening["slots"]) <= nodes.keys(), "tree file rows need a declared node kind")
        node_field(opening["path"], {"string"})
        if folder := opening.get("folder"):
            need(roots, "a file inside a folder needs the tree's root")
            field(folder, {"string"}, entity(root_kind), root_kind)
        opening = None
    opens_workspace = opening and opening["placement"] == "workspace"
    opens_chat = opening and opening["placement"] == "chat"
    targets = {"root": root_kind, "node": node_kind, "none": "none", "workspace": "workspace"}
    need(not opening or any(action["id"] == opening["action"] for action in actions), "tree open action must be declared")
    for action in actions:
        slots = set(action["slots"])
        in_header = slots == {"header"}
        name = action["command"]
        is_open = opening and action["id"] == opening["action"]
        target = action["target"]
        owners = []
        if group and group["type"] in slots:
            owners.append((group["entity"], group_owner))
        if not group or slots - {group["type"]}:
            owners.append((node_kind, node_entity))
        if isinstance(target, dict):
            for owner_kind, owner_schema in owners:
                reference(target["field"], target["entity"], owner_schema, owner_kind)
        target_kind = target["entity"] if isinstance(target, dict) else owners[0][0] if target == "node" else targets[target]
        need(target != "node" or len(owners) == 1, f"{name}: node targets must use one kind")
        need(in_header or slots <= nodes.keys(), f"{name}: unknown node action slot")
        need(not action.get("inline") or not in_header and "icon" in action,
             f"{name}: inline actions need a node slot and icon")
        if in_header:
            need("icon" in action and target in ("root", "none", "workspace")
                 and all("literal" in value for value in action.get("arguments", {}).values()),
                 f"{name}: a header action needs an icon and cannot bind a node")
        opening_effect = "write" if opens_workspace else "read"
        entry = command(name, target_kind, (opening_effect,) if is_open else ("read", "write", "destructive"))
        params = entry.get("params", "")
        schema = resolve(reg, params) or {} if params else {}
        properties = props_of(reg, schema, params.split("#")[0])
        supplied = set()
        if target_arg := entry.get("targetArgument"):
            supplied.add(target_arg)
        for argument, binding in action.get("arguments", {}).items():
            accepted = field_types(reg, [properties[argument]]) if argument in properties else set()
            need(argument not in supplied and accepted, f"{name}: invalid argument {argument}")
            if "field" in binding:
                for owner_kind, owner_schema in owners:
                    field(binding["field"], accepted, owner_schema, owner_kind)
            elif argument in properties:
                arg_schema, uri = properties[argument]
                need(Draft202012Validator(arg_schema, registry=reg, _resolver=reg.resolver(uri)).is_valid(binding["literal"]),
                     f"{name}: invalid literal for argument {argument}")
            supplied.add(argument)
        if form := action.get("form"):
            need(in_header and entry.get("effect") == "write" and entry.get("confirm", "none") == "none",
                 f"{name}: forms require a direct header write")
            need(form.keys() <= {"submitLabel", "title", "fields"}, f"{name}: a tree's form has fields and nothing else")
            unique(form["fields"], "form field")
            for item in form["fields"]:
                argument = item["id"]
                need(argument in properties and argument not in supplied and ("boolean" if item["kind"] == "checkbox" else "string")
                     in field_types(reg, [properties[argument]]), f"{name}: invalid form argument {argument}")
                need(argument not in schema.get("required", []) or item.get("required"), f"{name}: form field {argument} must be required")
                supplied.add(argument)
        if action.get("dialog") == "add-project":  # Fire's own dialog asks for the folder
            need(in_header and target == "none" and "form" not in action and "folder" in properties,
                 f"{name}: Add a project is a header action without a form, and its command takes a folder")
            supplied.add("folder")
        for argument in schema.get("required", []):
            need(argument in supplied, f"{name}: missing required argument {argument}")
        pointer = entry.get("result", "")
        result = (resolve(reg, pointer) or {} if pointer else {}, pointer.split("#")[0])
        if result_chat := action.get("resultChat"):
            reference(result_chat, "chat", result, name)
        if is_open:
            need(not in_header and entry.get("confirm", "none") == "none", f"{name}: open requires a direct node command")
            if opens_workspace:
                need(action["target"] == "node" and node_kind == "workspace", f"{name}: opening a workspace requires a workspace node")
                if result_chat := opening.get("resultChat"):
                    found = schema_at(reg, *result, result_chat)
                    need(any(s.get("x-world-kind") == "chat" for s, _ in found), f"{name}: resultChat needs a typed chat reference")
            elif opens_chat:
                need(target_kind == "chat" or action.get("resultChat"), f"{name}: opening a chat requires a typed chat reference")
            else:
                collection = opening["collection"]
                field(collection, {"array"}, result, name)
                for key in ("text", "type"):
                    field(collection + "[]." + opening[key], {"string"}, result, name)
    return problems


def check_board_description(reg, families, spec, commands, problems):
    def need(condition, message):
        if not condition:
            problems.append(message)

    entities = {entity["name"][:1].lower() + entity["name"][1:]: entity["schema"]
                for family in spec["families"] for entity in families.get(family, {}).get("entities", [])}

    def field(entity, path, types=None, uri=None):
        uri = uri or entities.get(entity)
        found = []
        if uri and (schema := resolve(reg, uri)) and path.split(".")[0] not in {"raw", "source"}:
            for branch, base in _branches(reg, schema, uri.split("#")[0]):
                found.extend(schema_at(reg, branch, base, path))
        need(found, f"{entity}.{path} is not a safe field")
        if found and types:
            need(bool(field_types(reg, found) & types), f"{entity}.{path} needs {sorted(types)}")

    def binding(action, target, effect):
        name = action["command"]
        command = commands.get(name, {})
        need(command.get("family") in spec["families"] and command.get("target") == target
             and command.get("effect") == effect and not command.get("subscribe")
             and command.get("confirm", "none") == "none" and command.get("agency") is not True
             and command.get("support", {}).get("state", "supported") == "supported",
             f"{name}: expected a supported {effect} for {target}")
        for arg in action.get("arguments", {}).values():
            if isinstance(arg, dict) and "field" in arg:
                field(kind, arg["field"], {"string", "boolean"})
        return command

    header, cards, opening = spec["header"], spec["collection"], spec["open"]
    kind = cards["entity"]
    for path in [cards["title"], cards["status"], *header["search"]["fields"],
                 *(slot["field"] for slot in cards.get("meta", []))]:
        field(kind, path, {"string"})
    for key, types in (("excerpt", {"string"}), ("attention", {"boolean"}), ("glyph", {"string"}), ("callout", {"string"}), ("stateMark", {"string"})):
        if key in cards:
            field(kind, cards[key], types)
    for excerpt in cards.get("excerpts", []):
        field(kind, excerpt["field"], {"string"})
        for key in ("labelField", "fallback"):
            if key in excerpt:
                field(kind, excerpt[key], {"string"})
    if disclosure := cards.get("disclosure"):
        field(kind, disclosure["field"], {"array"})
        for key in ("id", "title", "state"):
            field(kind, disclosure["field"] + "[]." + disclosure[key], {"string"})
    if owner := cards.get("owner"):
        field(kind, owner["field"], {"string"})
    for mark in cards.get("marks", []):
        fmt = mark["format"]
        allowed = {"warning": {"boolean"}, "age": {"number", "integer"}, "count": {"number", "integer"}}
        field(kind, mark["field"], allowed.get(fmt, {"string"}) if fmt != "review" else {"integer"})
        if fmt == "review":
            field(kind, mark["state"], {"string"})
        if fmt == "badge":
            field(mark["entity"], mark["title"], {"string"})
            field(mark["entity"], mark["color"], {"string"})
        for key in ("markerOnly", "inferred", "total"):
            if key in mark:
                field(kind, mark[key], {"number", "integer"} if key == "total" else {"boolean"})
    for rule in [*cards.get("where", []), *cards.get("order", []), *spec.get("move", {}).get("where", []),
                 *spec.get("pin", {}).get("where", [])]:
        field(kind, rule["field"])
    if manual := cards.get("manualOrder"):
        field(manual["entity"], manual["field"], {"string"})
        for path in manual["fields"]:
            field(kind, path, {"number", "integer"})
    for item in header.get("filters", []):
        field(kind, item["field"], {"string"})
    scope = header.get("scope")
    if scope:
        field(kind, scope["field"], {"string"})
        field(scope["entity"], scope["title"], {"string"})
        if scope.get("initial"):
            field(scope["entity"], scope["initial"], {"boolean"})
    if create := header.get("create"):
        command = binding(create, scope["entity"] if scope else "none", "write")
        fields = [slot["id"] for slot in create["form"]["fields"]] + ([create["keyArgument"]] if create.get("keyArgument") else [])
        need(len(fields) == len(set(fields)), "duplicate create field")
        for path in fields:
            field("create arguments", path, uri=(command.get("params") or "").removeprefix("world/schema/"))
    if lanes := spec.get("lanes"):
        ids = {lane["id"] for lane in lanes["order"]}
        need(len(ids) == len(lanes["order"]), "duplicate lane id")
        for lane in lanes["order"]:
            if lane.get("color") and lane["color"] != "neutral":
                need(lane["color"] in lanes.get("palette", {}), f"unknown lane colour {lane['color']}")
        if create := lanes.get("create"):
            binding(create, create["entity"], "write")
            field(create["entity"], create["title"], {"string"})
            for rule in create.get("where", []):
                field(create["entity"], rule["field"])
            if "scopeField" in create and scope:
                field(scope["entity"], create["scopeField"], {"array"})
            names = [slot["id"] for slot in create["form"]["fields"]] + list(create.get("arguments", {})) + [create["laneArgument"]]
            if create.get("keyArgument"):
                names.append(create["keyArgument"])
            need(len(names) == len(set(names)), "duplicate lane create argument")
        for lane in (lanes.get("default"), lanes.get("archived", {}).get("id"), lanes.get("optional", {}).get("id")):
            need(lane is None or lane in ids, f"unknown lane {lane}")
        if source := lanes.get("from"):
            field(source["entity"], source["field"], {"array"})
            need(source.get("id") or (scope and scope["entity"] == source["entity"]), "lanes need a scope or a fixed row")
    if pin := spec.get("pin"):
        binding(pin, kind, "write")
        field(kind, pin["field"], {"boolean"})
        need(pin["argument"] not in pin["arguments"], "duplicate pin argument")
    if move := spec.get("move"):
        binding(move, kind, "write")
        need(bool(spec.get("lanes")), "a move needs lanes")
        if move.get("eligible"):
            field(kind, move["eligible"], {"array"})
    command = binding(opening, kind, "read" if opening["destination"] == "detail" else "write")
    if opening["destination"] == "surface":
        need(cards.get("source") == "window" and command.get("authority") == "door",
             f"{opening['command']}: a surface opening needs a window source and a door command")
    if opening["destination"] == "detail":
        response = (command.get("result") or "").removeprefix("world/schema/")
        for slot in opening["fields"]:
            field(kind, slot["field"], {"string"})
        for section in opening["sections"]:
            field("detail result", section["path"], {"array"} if section.get("fields") else {"string"}, uri=response)
    return problems


def check_option_source(reg, families, declared, source, label, commands=None, form_fields=()):
    unknown = [f"{label}: options follow an unknown form field {key}" for key in (*source.get("match", {}).values(), *source.get("send", {}).values()) if key not in form_fields]
    if name := source.get("command"):
        command = (commands or {}).get(name, {})
        pointer = command.get("result") or ""
        if (command.get("effect") != "read" or command.get("target") != "none" or command.get("family") not in declared
                or command.get("subscribe") or not pointer):
            return [*unknown, f"{label}: {name} is not a typed read command without a target"]
        prefix = source["items"] + "[]."
        taken = (resolve(reg, command.get("params") or "") or {}).get("properties", {})
        unknown += [f"{label}: {name} takes no argument {key}" for key in source.get("send", {}) if key not in taken]
        return [*unknown, *(f"{label}: unsafe option field {path}" for path in
                            (source["label"], source["value"], *source.get("match", {}))
                            if "string" not in field_types(reg, schema_at(reg, resolve(reg, pointer) or {}, pointer.split("#")[0], prefix + path)))]
    entity = next((entry for family in declared for entry in families.get(family, {}).get("entities", [])
                   if entry["name"][:1].lower() + entry["name"][1:] == source["entity"]), {})
    schema = entity.get("schema", "")
    values = resolve(reg, schema) if schema else {}
    fields = [(source["label"], "string"), (source["value"], "string")]
    if preferred := source.get("preferred"):
        fields.append((preferred, "boolean"))
    if where := source.get("where"):
        literal_types = {str: "string", bool: "boolean", int: "integer", float: "number"}
        fields.append((where["field"], literal_types[type(where["equals"])]))
    fields += [(path, "string") for path in source.get("match", {})]
    problems = unknown
    for path, expected in fields:
        found = [] if path.split(".")[0] in {"raw", "source"} else schema_at(reg, values, schema.split("#")[0], path)
        if expected not in field_types(reg, found):
            problems.append(f"{label}: unsafe option field {path}")
    return problems


#: What a form calls a folder it asks for.
FOLDER_FIELDS = {"folder", "path", "cwd", "directory", "root", "roots", "parent", "parentPath"}


def own_project_forms(spec) -> list[str]:
    """Adding a project or a folder is one dialog for every app (Add a project, chat-lifecycle/AddProject.tsx): the
    actions of an app's description that ask for one in a form of their own. Orca's New folder workspace is the one
    exception: it is a step of that dialog."""
    found = []

    def look(value, command=""):
        if isinstance(value, dict):
            command = value["command"] if isinstance(value.get("command"), str) else command
            if isinstance(form := value.get("form"), dict):
                fields = {str(form.get("argument"))} | {str(slot.get("id")) for slot in form.get("fields") or []
                                                        if isinstance(slot, dict)}
                if fields & FOLDER_FIELDS or command.startswith("projects."):
                    found.append(f"{command}: a project or folder is added in Fire's own dialog "
                                 '("dialog": "add-project"), never in a form of the description')
            for part in value.values():
                look(part, command)
        elif isinstance(value, list):
            for part in value:
                look(part, command)

    if isinstance(spec, dict) and spec.get("kind") != "workspace-navigator":
        look(spec)
    return found


def check_description(reg, families, spec, commands) -> list[str]:
    if forms := own_project_forms(spec):
        return forms
    kind_name = spec.get("kind") if isinstance(spec, dict) else None
    schemas = {"list-with-details": "list-with-details.schema.json", "changes-and-diff": "changes-and-diff.schema.json",
               "checks-and-status": "checks-and-status.schema.json", "tree": "tree.schema.json",
               "settings-form": "settings-form.schema.json", "thread": "thread.schema.json", "board": "board.schema.json", "gallery": "gallery.schema.json",
               "workspace-navigator": "workspace-navigator.schema.json"}
    schema = schemas.get(kind_name, "section.schema.json") if isinstance(kind_name, str) else "section.schema.json"
    problems = [f"{'.'.join(map(str, e.path))}: {e.message}"
                for e in validator(reg, schema).iter_errors(spec)]
    if problems:
        return problems

    def need(condition, message):
        if not condition:
            problems.append(message)

    def unique(rows, label):
        need(len({row["id"] for row in rows}) == len(rows), f"duplicate {label} id")

    declared = set(spec["families"])
    for family in sorted(declared - families.keys()):
        problems.append(f"unknown family {family}")
    if kind_name == "workspace-navigator":
        create = spec["create"]
        for name, target in ((create["command"], "none"), (spec["open"], "workspace"), (spec["start"], "workspace")):
            command = commands.get(name, {})
            need(command.get("target") == target and command.get("effect") == "write"
                 and command.get("family") in declared and command.get("confirm", "none") == "none"
                 and command.get("authority") == "home" and command.get("agency") is not True,
                 f"{name}: expected an owner-only {target} workspace command")
        command = commands.get(create["command"], {})
        params = command.get("params")
        schema = resolve(reg, params) if params else None
        fields = create["form"]["fields"]
        unique(fields, "workspace form field")
        keys = {field["id"] for field in fields}
        properties = props_of(reg, schema or {}, params.split("#")[0] if params else "")
        need(set((schema or {}).get("required", [])) <= keys, "workspace form must supply required arguments")
        for field in fields:
            name = field["id"]
            need(name in properties and "string" in field_types(reg, [properties[name]])
                 and field["kind"] in {"text", "select"}, f"{name}: invalid workspace form argument")
            need(name not in (schema or {}).get("required", []) or field.get("required"),
                 f"{name}: workspace form argument must be required")
            if source := field.get("source"):
                problems.extend(check_option_source(reg, families, declared, source, name))
        pointer = command.get("result")
        results = schema_at(reg, resolve(reg, pointer) or {}, pointer.split("#")[0], create["resultWorkspace"]) if pointer else []
        need(any(schema.get("x-world-kind") == "workspace" for schema, _ in results),
             "workspace navigator creation needs a typed workspace result")
        return problems
    if kind_name == "thread":
        def binding(name, target, effect, result=None):
            command = commands.get(name, {})
            need(command.get("target") == target and command.get("effect") == effect
                 and command.get("family") in declared and command.get("confirm", "none") == "none"
                 and not command.get("subscribe"), f"{name}: expected an available {target} {effect} command")
            if result:
                need(command.get("result") == f"thread.schema.json#/$defs/{result}",
                     f"{name}: expected the thread {result} result")
            if effect == "write":
                need(command.get("agency") is not True, f"{name}: composer must be owner-only")
        if history := spec.get("history"):
            binding(history, "chat", "read", "Page")
        if inbox := spec.get("inbox"):
            binding(inbox["command"], "none", "read", "Inbox")
            unique(inbox["groups"], "group")
            if reopen := inbox.get("reopen"):
                binding(reopen, "chat", "write")
        if composer := spec.get("composer"):
            binding(composer["command"], "chat", "write")
        return problems
    if kind_name == "board":
        return check_board_description(reg, families, spec, commands, problems)
    if kind_name == "tree":
        return check_tree_description(reg, families, spec, commands, problems)
    if kind_name == "settings-form":
        unique(spec["groups"], "settings group")
        fields = [field for group in spec["groups"] for field in group["fields"]]
        unique(fields, "setting")
        if pages := spec.get("pages"):
            unique(pages, "settings page")
            need(spec.get("defaultPage", pages[0]["id"]) in {page["id"] for page in pages},
                 "default page is not declared")
            page_groups = [group for page in pages for group in page["groups"]]
            groups = {group["id"] for group in spec["groups"]}
            need(len(page_groups) == len(groups) and set(page_groups) == groups,
                 "each settings group must appear on exactly one page")
        exclusions = spec.get("excludedSettings", [])
        unique(exclusions, "excluded setting")
        field_ids = {field["id"] for field in fields}
        need(not field_ids.intersection(row["id"] for row in exclusions),
             "excluded settings must not render as settings fields")
        if commit := spec.get("commit"):
            name = commit["command"]
            command = commands.get(name, {})
            support = command.get("support", {}).get("state", "supported")
            need(command.get("family") == "settings" and command.get("target") in ("settingsScope", "permissionScope")
                 and command.get("effect") == "write" and support == "supported"
                 and not command.get("subscribe") and command.get("agency") is not True,
                 f"{name}: expected an owner-only settings write to a settingsScope or permissionScope")
            need(command.get("params") == "world/schema/settings-form.schema.json#/$defs/Update"
                 and command.get("result") == "world/schema/settings-form.schema.json#/$defs/Saved",
                 f"{name}: settings revision, changes and save receipt must match the form contract")
        if batch := spec.get("batch"):
            name = batch["command"]
            action = commands.get(name, {})
            need(action.get("family") == "settings" and action.get("target") == "settingsScope"
                 and action.get("effect") == "destructive" and action.get("confirm") == "human"
                 and action.get("authority") == "home" and action.get("agency") is not True and not action.get("subscribe")
                 and action.get("support", {}).get("state", "supported") == "supported"
                 and action.get("result") == "world/schema/settings-form.schema.json#/$defs/Saved",
                 f"{name}: expected a confirmed owner-only batch with a settings save receipt")
        if inventory := spec.get("inventory"):
            entry = next((entity for entity in families["settings"]["entities"]
                          if entity["name"][:1].lower() + entity["name"][1:] == inventory), {})
            pointer = entry.get("schema", "")
            schema = resolve(reg, pointer) if pointer else None
            need(schema and {"label", "revision", "access", "values"} <= props_of(reg, schema, pointer.split("#")[0]).keys(),
                 f"{inventory}: expected a settings inventory with typed scope values")
        for field in fields:
            if field.get("access") == "batch":
                need(spec.get("batch"), f"{field['id']}: batch field requires a batch command")
            if condition := field.get("visibleWhen"):
                need(condition["field"] in field_ids,
                     f"{field['id']}: conditional visibility requires a declared setting")
            if launch := field.get("launch"):
                action = commands.get(launch["command"], {})
                need(spec.get("inventory") and action.get("target") == spec["inventory"]
                     and action.get("family") == "settings" and action.get("effect") == "write"
                     and action.get("agency") is not True and not action.get("subscribe")
                     and action.get("confirm", "none") == "none"
                     and action.get("support", {}).get("state", "supported") == "supported",
                     f"{launch['command']}: expected a user-owned native handoff on the settings inventory")
            if field["kind"] == "choice":
                options = field.get("options", [])
                values = {json.dumps(option["value"]) for option in options}
                need(len(values) == len(options), f"{field['id']}: duplicate option value")
                need("default" not in field or field.get("optionsFromReading") or json.dumps(field["default"]) in values,
                     f"{field['id']}: default is not a choice")
            if field["kind"] == "number":
                need(field.get("minimum", float("-inf")) <= field.get("maximum", float("inf")),
                     f"{field['id']}: minimum exceeds maximum")
        return problems
    if kind_name == "gallery":
        layout = spec["gallery"]
        if installed := layout.get("installed"):
            alternate = {key: value for key, value in spec.items() if key != "gallery"}
            alternate.update({key: installed[key] for key in ("collections", "actions", "detail", "states")}, kind="list-with-details")
            problems.extend(check_description(reg, families, alternate, commands))
            choices = {option["value"] for option in spec["header"].get("filter", {}).get("options", [])}
            need(set(installed.get("tabs", [])) <= choices, "gallery mode requires declared filter tabs")
        need(spec["detail"].get("placement") == "center", "gallery detail belongs in the centre")
        if remote := layout.get("remote"):
            facets = {facet["id"] for facet in spec["header"].get("facets", [])}
            need(set(remote.values()) <= facets, "remote gallery filters require declared facets")
            need(spec["header"].get("search", {}).get("server") and layout.get("pageSize"),
                 "remote galleries need server search and a page size")
    if kind_name in ("list-with-details", "gallery"):
        collections = spec["collections"]
        unique(collections, "collection")
        unique(spec["actions"], "action")
        ids = {item["id"] for item in collections}
        if quick := spec["header"].get("search", {}).get("quickActions"):
            need(set(quick["actions"]) <= {action["id"] for action in spec["actions"] if action["slot"] == "header"},
                 "quick actions require declared header actions")
        need(set(spec["detail"].get("variants", {})) <= ids, "detail variants require a collection")
        need(len({item["entity"] for item in collections}) == len(collections), "duplicate collection entity")
        if len(collections) > 1:
            need(all(item.get("label") for item in collections), "mixed collections require group labels")
            need(not spec["header"].get("group"), "mixed collections already define their groups")
        for action in spec["actions"]:
            assigned = action.get("collection")
            if assigned or len(collections) > 1 and action["slot"] != "header":
                need(assigned in ids and action["slot"] != "header", f"{action['id']}: select a row collection")
        for collection in collections:
            actions = [action for action in spec["actions"] if action.get("collection", collection["id"]) == collection["id"]]
            if opening := collection.get("open"):
                opening_ids = {opening} if isinstance(opening, str) else set(opening)
                need(opening_ids <= {action["id"] for action in actions if action["slot"] == "row"},
                     f"{collection['id']}: opening requires row actions")
            problems.extend(check_collection_description(reg, families, spec, commands, collection, actions))
        return problems
    return check_collection_description(reg, families, spec, commands, spec["collections"][0], [], problems)


def check_collection_description(reg, families, spec, commands, collection, actions, problems=None):
    problems = [] if problems is None else problems
    declared = set(spec["families"])

    def need(condition, message):
        if not condition:
            problems.append(message)

    def unique(rows, label):
        need(len({row["id"] for row in rows}) == len(rows), f"duplicate {label} id")

    kind, family = collection["entity"], collection["family"]
    need(family in declared, f"collection uses undeclared family {family}")
    entry = next((e for e in families.get(family, {}).get("entities", [])
                  if kind == e["name"][:1].lower() + e["name"][1:]), None)
    if not entry or not (root := resolve(reg, entry["schema"])):
        return [*problems, f"unknown entity {kind} in {family}"]
    base = entry["schema"].split("#")[0]
    if spec["kind"] == "changes-and-diff":
        return check_changes_description(reg, families, spec, commands, kind, root, base, problems)
    if spec["kind"] == "checks-and-status":
        return check_status_description(reg, spec, commands, kind, root, base, problems)

    def typed_field(path, types, schema, uri, entity_name):
        found = [] if path.split(".")[0] in {"raw", "source"} else schema_at(reg, schema, uri, path)
        need(found, f"{entity_name}.{path} is not a safe field")
        values = field_types(reg, found) - {"null"}
        if found and types:
            need(values and values <= types, f"{entity_name}.{path} must be {', '.join(sorted(types))}")
        return found

    def field(path, types=None):
        return typed_field(path, types, root, base, kind)

    def option_source(source, label, form_fields=()):
        problems.extend(check_option_source(reg, families, declared, source, label, commands, form_fields))

    formats = {"text": {"string"}, "mark": {"string"}, "provider": {"string"}, "project": {"string"}, "location": {"string"}, "folder-mark": {"string"},
               "time": {"string", "number", "integer"}, "date": {"string", "number", "integer"},
               "relative-time": {"string", "number", "integer"}, "relative-time-long": {"string", "number", "integer"},
               "relative-time-compact": {"string", "number", "integer"}, "text-list": {"array"},
               "workspace-name": {"string"}, "workspace-project": {"string"}, "count": {"number", "integer"}, "boolean": {"boolean"}}

    def display(item, read=field):
        read(item["field"], formats[item.get("format", "text")])
        if "fallback" in item:
            read(item["fallback"], formats[item["format"]])
        if "suffix" in item:
            need(item["format"] == "count", "display suffix requires count format")
        if "values" in item:
            need(item["format"] in ("text-list", "text"), "display values require text")
        if item.get("format") == "text-list":
            read(item["field"] + "[]", {"string"})
            if fallback := item.get("fallback"):
                read(fallback + "[]", {"string"})
        if when := item.get("when"):
            read(when["field"], {"integer", "number"} if "greaterThan" in when else set())

    if gallery := spec.get("gallery"):
        card = gallery["card"]
        for path in (card.get("source"), card.get("image"), gallery.get("featured", {}).get("artwork"),
                     gallery.get("shelves", {}).get("field")):
            if path:
                field(path, {"string"})
        if rank := gallery.get("featured", {}).get("rank"):
            field(rank, {"integer", "number"})
        for badge in card.get("badges", []):
            field(badge["when"]["field"], {"number", "integer"} if "greaterThan" in badge["when"] else None)

    row = collection["row"]
    for name in ("title", "excerpt"):
        if name in row:
            field(row[name], {"string"})
    choice = row.get("choice")
    if choice:
        field(choice["field"], {"boolean"})
    if path := row.get("currentChatField"):
        field(path, {"string"})
        need(row.get("currentChat") and any(item.get("x-world-kind") == "chat"
             for item, _ in schema_at(reg, root, base, path)), "currentChatField requires a typed chat reference and label")
    if suffix := row.get("titleSuffix"):
        display(suffix)
    title_mark = row.get("titleMark")
    if isinstance(title_mark, dict):
        field(title_mark["field"], {"integer", "number"} if "greaterThan" in title_mark else None)
    header = spec["header"]
    if create := header.get("search", {}).get("create"):
        action = next((action for action in spec["actions"] if action["id"] == create["action"]), {})
        need(action.get("slot") == "header" and any(
            item["id"] == create["argument"] and item["kind"] == "text"
            for item in action.get("form", {}).get("fields", [])
        ), "query creation requires a header action with a matching text field")
    for path in collection.get("search", header.get("search", {}).get("fields", [])):
        field(path, {"string"})
    if recent := collection.get("recent"):
        field(recent["field"], {"integer", "number"})
    for predicate in collection.get("where", []):
        field(predicate["field"], {"number", "integer"} if "greaterThan" in predicate else None)
    if value_filter := header.get("filter"):
        if value_filter.get("presentOnly"):
            need(value_filter.get("all") and value_filter.get("field") and not value_filter.get("query"),
                 "present-only filters require a local field and an All option")
        if value_filter.get("by") == "collection":
            ids = {item["id"] for item in spec["collections"]}
            need(all(option["value"] in ids for option in value_filter["options"]), "filter must name a collection")
        else:
            field(value_filter["field"], {"string"})
        source = value_filter.get("source", {})
        if source:
            option_source(source, "filter")
        choices = value_filter.get("options", [])
        need(len({option["value"] for option in choices}) == len(choices), "duplicate filter option")
        if value_filter.get("query") == "repo":
            need(source.get("entity") == "repo" and source.get("value") == "id",
                 "repository scope requires repository IDs")
    facets = header.get("facets", [])
    unique(facets, "facet")
    for facet in facets:
        path = facet["field"]
        found = field(path, {"string", "array"})
        if "array" in field_types(reg, found):
            field(path + "[]", {"string"})
        if tab := facet.get("tab"):
            value_filter = header.get("filter", {})
            need(value_filter.get("tabs") and any(option["value"] == tab for option in value_filter.get("options", [])),
                 f"{facet['id']}: facet tab must name a declared tab")
    if scope := header.get("scope"):
        unique(scope["options"], "scope")
        field(scope["field"], {"string"})
        if "host" in scope:
            field(scope["host"], {"string"})
        if "aliases" in scope:
            field(scope["aliases"], {"array"})
            members = schema_at(reg, root, base, scope["aliases"] + "[]")
            need(field_types(reg, members) == {"string"}, "scope aliases must contain strings")
        need(any(o["id"] == "all" for o in scope["options"]), "scope requires an All option")
    if workspace := header.get("workspace"):
        source = workspace["source"]
        need(source["entity"] == "workspace" and source["value"] == "id", "workspace picker requires workspace IDs")
        option_source(source, "workspace picker")
    for control in ("group", "sort"):
        options = header.get(control, [])
        unique(options, control)
        for option in options:
            if "field" in option:
                display(option)
            if control == "sort" and "parent" in option:
                field(option["parent"], {"string"})
                need(option["format"] == "time" and option["direction"] == "desc", "threaded sort needs newest-first timestamps")
    if fixed_group := header.get("fixedGroup"):
        if fixed_group.get("format") == "calendar-day":
            field(fixed_group["field"], {"string", "number", "integer"})
        else:
            display(fixed_group)
    for item in row.get("meta", []):
        display(item)
    if dot := row.get("dot"):
        field(dot["field"], {"string"})
    detail = {**spec["detail"], **spec["detail"].get("variants", {}).get(collection["id"], {})}
    detail_root, detail_base = {}, base
    if data := detail.get("data"):
        command = commands.get(data["command"], {})
        pointer = command.get("result", "")
        detail_root = resolve(reg, pointer) or {}
        detail_base = pointer.split("#")[0]
        for read in [data, *data.get("alternatives", [])]:
            command = commands.get(read["command"], {})
            params = resolve(reg, command.get("params", "")) or {}
            need(command.get("target") == kind and command.get("effect") == "read" and command.get("result") == pointer
                 and command.get("family") in declared and not command.get("subscribe") and detail_root
                 and not (set(params.get("required", [])) - {command.get("targetArgument")}),
                 "detail data requires a typed read command with only the row target and a shared result")
            for condition in read.get("when", []):
                field(condition["field"], {"integer", "number"} if "greaterThan" in condition else None)

    def detail_field(path, types=None):
        if schema_at(reg, detail_root, detail_base, path):
            return typed_field(path, types, detail_root, detail_base, kind)
        return field(path, types)

    if heading := detail.get("heading"):
        need(detail.get("placement") == "center" or spec.get("placement") == "page", "detail heading requires center or page placement")
        if "mark" in heading:
            detail_field(heading["mark"], {"string"})
        if attribution := heading.get("attribution"):
            detail_field(attribution["author"], {"string"})
            detail_field(attribution["updated"], {"string", "number", "integer"})
        if link := heading.get("link"):
            detail_field(link["field"], {"string"})
            if fallback := link.get("fallback"):
                detail_field(fallback, {"string"})
    if groups := detail.get("groups"):
        need(spec.get("placement") == "page", "grouped fields require page placement")
        unique(groups, "field group")
    for item in [*detail.get("fields", []), *(field for group in groups or [] for field in group["fields"])]:
        display(item, detail_field)
    if own_group := collection.get("group"):
        field(own_group["field"], {"string"})
    if own_sort := collection.get("sort"):
        field(own_sort["field"], {"string"} if own_sort["format"] == "text" else {"string", "number", "integer"} if own_sort["format"] == "time" else {"number", "integer"})
    badges = detail.get("badges", [])
    unique(badges, "detail badge")
    for badge in badges:
        condition = badge["when"]
        detail_field(condition["field"], {"integer", "number"} if "greaterThan" in condition else None)
    place = row.get("workspace")
    if place:
        field(place["field"], {"string"})
        if "branch" in place:
            field(place["branch"], {"string"})

    blocks = detail["blocks"]
    unique(blocks, "detail block")
    previews = [block for block in blocks if block["kind"] == "messages"]
    need(len(previews) <= 1, "detail supports one messages block")
    roles = previews[0]["roles"] if previews else {}
    for block in blocks:
        if block["kind"] == "workspace":
            need(place, "workspace detail requires a row workspace binding")
        elif block["kind"] == "link":
            detail_field(block["field"], {"string"})
            if "fallback" in block:
                detail_field(block["fallback"], {"string"})
        elif block["kind"] == "text":
            if "field" in block:
                detail_field(block["field"], {"string"})
            if role := block.get("fallbackRole"):
                need(role in roles, f"{block['id']}: unknown message role {role}")
            if "copy" in block:
                need("field" in block or "fallbackRole" in block, f"{block['id']}: copy needs a text source")
        elif block["kind"] == "records":
            command = commands.get(block["command"], {})
            pointer = command.get("result", "")
            result = resolve(reg, pointer) if pointer else None
            need(command.get("target") == kind and command.get("effect") == "read"
                 and command.get("family") in declared and not command.get("subscribe") and result,
                 f"{block['id']}: records require a typed read command for {kind}")
            if not result:
                continue
            params = resolve(reg, command.get("params", "")) or {}
            need(not (set(params.get("required", [])) - {command.get("targetArgument")}),
                 f"{block['id']}: records read requires a row target only")
            uri = pointer.split("#")[0]
            items = block["items"]
            need(field_types(reg, schema_at(reg, result, uri, items)) == {"array"},
                 f"{block['id']}: {items} must be a result array")

            def record_field(path, types):
                found = schema_at(reg, result, uri, f"{items}[].{path}") if path.split(".")[0] not in {"raw", "source"} else []
                actual = field_types(reg, found) - {"null"}
                need(actual and (not types or actual <= types), f"{block['id']}: invalid result field {path}")

            for name in ("key", "title"):
                record_field(block[name], {"string"})
            if fallback := block.get("titleFallback"):
                record_field(fallback, {"string"})
            need(block.get("opens") is None or any(item["id"] == block["opens"] for item in spec["collections"]),
                 f"{block['id']}: records open a declared collection")
            if leading := block.get("leading"):
                display(leading, record_field)
            for item in block["fields"]:
                display(item, record_field)
            disclosure = block.get("disclosure", {})
            if text := disclosure.get("text"):
                record_field(text, {"string"})
            for item in disclosure.get("fields", []):
                display(item, record_field)
        else:
            detail_field(block["field"], {"array"})
            for condition in block.get("when", []):
                detail_field(condition["field"], {"integer", "number"} if "greaterThan" in condition else None)
            if role := block.get("omitTitleFor"):
                need(role in block["roles"], f"{block['id']}: unknown message role {role}")
            for key in ("role", "text", "author"):
                if key in block:
                    detail_field(block["field"] + "[]." + block[key], {"string"})

    choices = [action for action in actions if action["slot"] == "choice"]
    need(len(choices) == int(bool(choice)), "Choice rows require exactly one choice action")
    if choice:
        need(spec["detail"] == {"blocks": []} and all(action["slot"] != "detail" for action in actions),
             "Choice rows cannot expand details")
    for action in choices:
        need(action["onResult"] == "refresh" and action["target"]["kind"] != "none" and not action.get("form"),
             "Choice actions require a row target, no form and a refresh")
    supplement = spec.get("supplement")
    supplemental_kind = supplemental_root = supplemental_base = None
    if supplement:
        supplemental_kind = supplement["entity"]
        family = supplement["family"]
        if supplement.get("scope") == "workspace":
            source = header.get("filter", {}).get("source", {})
            need(source.get("entity") == "workspace" and source.get("value") == "id",
                 "Workspace-scoped supplement requires a workspace id filter")
        entry = next((entity for entity in families.get(family, {}).get("entities", [])
                      if entity["name"][:1].lower() + entity["name"][1:] == supplemental_kind), None)
        need(family in declared and entry, "Supplement requires a declared World entity")
        start = next((action for action in actions if action["id"] == supplement["startAction"]), {})
        variant = next((action for action in actions if action["id"] == supplement["action"]), {})
        need(start.get("slot") == "header" and start.get("form") and variant.get("slot") == "row"
             and variant.get("target", {}).get("kind") == "row" and variant.get("form"),
             "Supplement requires a header form and a row form")
        if entry:
            supplemental_root = resolve(reg, entry["schema"])
            supplemental_base = entry["schema"].split("#")[0]
            for key in ("title", "excerpt", "caption"):
                if key in supplement:
                    typed_field(supplement[key], {"string"}, supplemental_root, supplemental_base, supplemental_kind)
    for action in actions:
        name, target, header_action = action["command"], action["target"], action["slot"] == "header"
        command = commands.get(name)
        extra = supplement and action["id"] == supplement["action"]
        action_root, action_base, action_kind = (supplemental_root, supplemental_base, supplemental_kind) if extra else (root, base, kind)

        def action_field(path, types=None):
            if action["slot"] == "detail":
                return detail_field(path, types)
            return typed_field(path, types, action_root or {}, action_base or base, action_kind)

        need(not action.get("headerText") or header_action, f"{name}: header text needs a header action")
        if position := action.get("detailPosition"):
            need(action["slot"] == "detail" and ("area" in position or any(
                field["label"] == position["field"] for field in detail.get("fields", []))),
                f"{name}: detail action must name a field or the footer")
        for predicate in [*action.get("when", []), *([action["needs"]] if "needs" in action else [])]:
            action_field(predicate["field"], {"number", "integer"} if "greaterThan" in predicate else None)
        bindings = action.get("arguments", {})
        for value in bindings.values():
            if "field" in value:
                action_field(value["field"])
        need(not header_action or (target["kind"] in {"none", "workspace", "chat"} and not action.get("when")
                                  and all("literal" in value for value in bindings.values())),
             f"{name}: header actions cannot bind row data")
        need(target["kind"] not in {"workspace", "chat"} or header_action, f"{name}: context targets are available only to header actions")
        need(command is not None, f"{name}: not in the command catalogue")
        if command is None:
            continue
        need(command.get("family") in declared, f"{name}: command family is not declared")
        need(not command.get("subscribe"), f"{name}: streaming commands are not list actions")
        if action["slot"] == "choice":
            need(command.get("effect") == "write", f"{name}: a choice action needs a write command")
        if toggle := action.get("toggle"):
            action_field(toggle, {"boolean"})
            need(action["slot"] == "row" and command.get("effect") == "write" and action["onResult"] == "refresh"
                 and target["kind"] in {"row", "reference"} and not action.get("form") and not action.get("dialog"),
                 f"{name}: a switch requires a row write, refresh and no dialog")
        need(command.get("effect") != "destructive" or command.get("confirm") == "human",
             f"{name}: destructive commands must confirm with the user")
        expected = {"row": action_kind, "reference": target.get("entity"), "none": "none", "workspace": "workspace", "chat": "chat"}[target["kind"]]
        need(command.get("target") == expected, f"{name}: expected target {expected}, catalogue has {command.get('target')}")
        if target["kind"] == "reference":
            found = action_field(target["field"], {"string"})
            need(any(s.get("x-world-kind") == expected for s, _ in found), f"{name}: target requires a typed reference")
        if action.get("requiresWorkspace"):
            need(not header_action and not extra and "workspace" in row, f"{name}: requires a row workspace binding")
        result_command = command
        if dialog := action.get("dialog"):
            result_command = commands.get(dialog["submit"], {})
            need(action["slot"] == "detail" and command.get("effect") == "read"
                 and result_command.get("family") in declared and result_command.get("target") == expected
                 and result_command.get("effect") == "write" and result_command.get("confirm", "none") == "none"
                 and not result_command.get("subscribe"), f"{name}: dialog needs a read and a matching write command")
        if result_chat := action.get("resultChat"):
            pointer = result_command.get("result")
            found = schema_at(reg, resolve(reg, pointer) or {}, pointer.split("#")[0], result_chat) if pointer else []
            need(action["onResult"] in {"open-chat", "open-workspace"} and any(s.get("x-world-kind") == "chat" for s, _ in found),
                 f"{name}: resultChat needs a typed chat reference in the result")
        elif action["onResult"] == "open-chat":
            need(expected == "chat", f"{name}: open-chat needs a chat target or result")
        if result_workspace := action.get("resultWorkspace"):
            pointer = result_command.get("result")
            found = schema_at(reg, resolve(reg, pointer) or {}, pointer.split("#")[0], result_workspace) if pointer else []
            need(action["onResult"] == "open-workspace" and any(s.get("x-world-kind") == "workspace" for s, _ in found),
                 f"{name}: resultWorkspace needs a typed workspace reference in the result")
        elif action["onResult"] == "open-workspace":
            need(expected == "workspace", f"{name}: open-workspace needs a workspace target or result")
        terminal = action.get("terminal")
        need(bool(terminal) == (action["onResult"] == "open-terminal"),
             f"{name}: open-terminal needs terminal bindings")
        if terminal:
            pointer = result_command.get("result")
            handle = schema_at(reg, resolve(reg, pointer) or {}, pointer.split("#")[0], terminal["handle"]) if pointer else []
            need(any(schema.get("x-world-kind") == "terminal" for schema, _ in handle),
                 f"{name}: terminal handle needs a typed terminal result")
            for key, effect, confirm in (("read", "read", "none"), ("send", "write", "none"),
                                         ("stop", "destructive", "human")):
                if key == "stop" and key not in terminal:
                    continue
                entry = commands.get(terminal[key], {})
                need(entry.get("target") == "terminal" and entry.get("effect") == effect
                     and entry.get("confirm", "none") == confirm and entry.get("family") in declared
                     and not entry.get("subscribe") and (effect == "read" or entry.get("agency") is not True),
                     f"{name}: expected a {effect} terminal command for {key}")

        browser = action.get("browser")
        need((action["onResult"] == "open-browser") == (browser is not None), f"{name}: open-browser needs a browser binding")
        if browser is not None:
            need(command.get("effect") == "write" and command.get("agency") is not True,
                 f"{name}: browser activation must be an owner write")
            if result_id := browser.get("resultId"):
                pointer = result_command.get("result")
                found = schema_at(reg, resolve(reg, pointer) or {}, pointer.split("#")[0], result_id) if pointer else []
                need(any(s.get("x-world-kind") == "screen" for s, _ in found), f"{name}: browser needs a typed screen in the result")
            else:
                need(expected == "screen", f"{name}: browser needs a screen target")
        params = command.get("params")
        arg_schema = resolve(reg, params) if params else None
        need(not params or arg_schema is not None, f"{name}: catalogue params do not resolve")
        properties = props_of(reg, arg_schema or {}, params.split("#")[0] if params else "")
        supplied = set(bindings)
        if context := action.get("confirmContext"):
            action_field(context["field"], {"string"})
        if notice := action.get("resultNotice"):
            pointer = result_command.get("result")
            found = schema_at(reg, resolve(reg, pointer) or {}, pointer.split("#")[0], notice["field"]) if pointer else []
            need(field_types(reg, found) == {"boolean"}, f"{name}: a result notice needs a boolean result field")
        if review := action.get("review"):
            reader = commands.get(review["command"], {})
            read_params = resolve(reg, reader["params"]) if reader.get("params") else {}
            read_result = resolve(reg, reader["result"]) if reader.get("result") else {}
            need(command.get("effect") == "write" and command.get("confirm") == "human"
                 and command.get("userOnly") and reader.get("userOnly")
                 and reader.get("effect") == "read" and reader.get("target") == command.get("target")
                 and reader.get("family") in declared and not reader.get("subscribe")
                 and not any(action.get(key) for key in ("choices", "dialog", "form", "workspaceArgument")),
                 f"{name}: review requires a matching owner read and confirmed owner write")
            read_properties = (read_params or {}).get("properties", {})
            result_receipt = (read_result or {}).get("properties", {}).get("receipt")
            need(set((read_params or {}).get("required", [])) <= supplied <= read_properties.keys(),
                 f"{name}: review read arguments must match the action bindings")
            need("receipt" not in supplied and "receipt" in properties and result_receipt == properties["receipt"][0],
                 f"{name}: reviewed writes must consume the read result's receipt")
            supplied.add("receipt")
        if target["kind"] != "none" and command.get("targetArgument"):
            supplied.add(command["targetArgument"])
        if workspace_argument := action.get("workspaceArgument"):
            need(bool(row.get("workspace")) and workspace_argument not in supplied
                 and workspace_argument in properties
                 and properties[workspace_argument][0].get("x-world-kind") == "workspace",
                 f"{name}: workspace argument needs a matched workspace and a typed argument")
            supplied.add(workspace_argument)
        if form := action.get("form"):
            confirm = "human" if form.get("inline") else "none"
            need(not action.get("dialog") and command["effect"] == "write" and command.get("confirm", "none") == confirm,
                 f"{name}: a form needs a matching write command")
            need(not form.get("uses") or name.startswith("automations.") and not form.get("inline"),
                 f"{name}: the automation form is for a scheduled job")
            if form.get("inline"):
                need(action.get("detailPosition", {}).get("area") == "footer" and not form.get("rowFields")
                     and len(form["fields"]) == 1 and form["fields"][0]["kind"] == "textarea",
                     f"{name}: an inline form needs one textarea in the detail footer")
            need(not form.get("markdown") or form.get("inline"), f"{name}: toolbar needs an inline form")
            if dynamic := form.get("rowFields"):
                key = dynamic["argument"]
                need(key in properties and key not in supplied
                     and field_types(reg, [properties[key]]) == {"object"}, f"{name}: row form fields need an object argument")
                supplied.add(key)
                path = dynamic["field"]
                action_field(path, {"array"})
                for member in ("id", "label", "kind"):
                    action_field(f"{path}[].{member}", {"string"})
            unique(form["fields"], "form field")
            for item in form["fields"]:
                key = item["id"]
                expected_type = "boolean" if item["kind"] == "checkbox" else "string"
                need(key in properties and key not in supplied, f"{name}: invalid form argument {key}")
                if key in properties:
                    need(expected_type in field_types(reg, [properties[key]]), f"{name}: incompatible form field {key}")
                need(key not in (arg_schema or {}).get("required", []) or item.get("required") or expected_type == "boolean",
                     f"{name}: form field {key} must be required")
                supplied.add(key)
                if path := item.get("defaultField"):
                    need(action["slot"] != "header", f"{name}: defaults require a row field")
                    action_field(path, {expected_type})
                if source := item.get("source"):
                    option_source(source, name, {field["id"] for field in form["fields"]})
                if bounds := item.get("range"):
                    need(bounds["min"] <= bounds["max"], f"{name}: invalid select bounds")
            for item in form["fields"]:
                if when := item.get("when"):
                    need(when["field"] in supplied and when["field"] != item["id"],
                         f"{name}: field condition needs a different supplied argument")
            if preview := form.get("preview"):
                read = commands.get(preview["command"], {})
                need(read.get("effect") == "read" and read.get("target") == expected
                     and read.get("family") in declared and not read.get("subscribe") and not form.get("inline"),
                     f"{name}: preview requires a matching read command")
                args = set(preview["arguments"])
                necessary = set(preview["required"])
                need(necessary <= args <= supplied and (not preview.get("timezoneField") or preview["timezoneField"] in args),
                     f"{name}: invalid preview arguments")
                preview_schema = resolve(reg, read["params"]) if read.get("params") else {}
                names = {key for key in args if schema_at(reg, preview_schema, read["params"].split("#")[0], key)} if preview_schema else set()
                need(args <= names, f"{name}: preview takes undeclared arguments")
                result = read.get("result")
                found = schema_at(reg, resolve(reg, result) or {}, result.split("#")[0], preview["field"]) if result else []
                need("string" in field_types(reg, found), f"{name}: preview needs a timestamp result")
        if choices := action.get("choices"):
            path, argument = choices["field"], choices["argument"]
            position = action.get("detailPosition", {})
            need(action["slot"] == "detail" and position.get("menu") and not action.get("form")
                 and command.get("confirm") == "human", f"{name}: choice lists need a confirmed field menu")
            action_field(path, {"array"})
            for member in ("label", "value"):
                action_field(f"{path}[].{member}", {"string"})
            need(argument in properties and argument not in supplied
                 and "string" in field_types(reg, [properties[argument]]), f"{name}: invalid choice argument")
            supplied.add(argument)
        for required in (arg_schema or {}).get("required", []):
            need(required in supplied, f"{name}: missing required argument {required}")
        for arg, value in bindings.items():
            need(arg in properties, f"{name}: unknown argument {arg}")
            if arg not in properties:
                continue
            schema, uri = properties[arg]
            if "literal" in value:
                resolver = reg.resolver(uri)
                valid = Draft202012Validator(schema, registry=reg, _resolver=resolver).is_valid(value["literal"])
            else:
                source = field_types(reg, action_field(value["field"])) - {"null"}
                accepted = field_types(reg, [(schema, uri)])
                if "number" in accepted:
                    accepted.add("integer")
                valid = bool(source and source <= accepted)
            need(valid, f"{name}: incompatible value for argument {arg}")
        if success := action.get("success"):
            result = command.get("result")
            found = [choice for branch, base_uri in _branches(reg, resolve(reg, result) or {}, result.split("#")[0])
                     for choice in schema_at(reg, branch, base_uri, success["field"])] if result else []
            need(any(Draft202012Validator(schema, registry=reg, _resolver=reg.resolver(uri))
                     .is_valid(success["equals"]) for schema, uri in found), f"{name}: invalid result condition")

    return problems


def section_descriptions(reg, families, engine, selected_family=None):
    checked = []
    failures = []
    catalogues = {}
    for path in sorted((WORLD / "homes").glob("*/*.json")):
        label = str(path.relative_to(WORLD))
        try:
            spec = json.loads(path.read_text())
        except (OSError, ValueError) as exc:
            failures.append(f"{label}: {exc}")
            continue
        home = path.parent.name
        if not isinstance(spec, dict) or (spec.get("home"), spec.get("section")) != (home, path.stem):
            failures.append(f"{label}: home and section must match the file path")
            continue
        endpoint = engine if not selected_family or selected_family in spec.get("families", []) else None
        key = (home, endpoint)
        if key not in catalogues:
            catalogue, evidence = discover_catalogue(endpoint, home)
            if endpoint and catalogue is None:
                failures.append(f"{label}: {evidence}")
            catalogues[key] = declared_commands(families, home) if catalogue is None else catalogue
        failures.extend(f"{label}: {error}" for error in check_description(reg, families, spec, catalogues[key]))
        checked.append(label)
    return checked, failures


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--family")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--gate", action="store_true", help="treat --family as gated: its to-do list fails")
    ap.add_argument("--recordings", nargs="*", default=[], help="more recorded frames: a JSONL file or a folder of them (optional; the check does not need them)")
    ap.add_argument("--engine", default=os.environ.get("SAINT_ELMO_ENGINE_URL") or None,
                    help="a running engine (http://127.0.0.1:PORT): its /api/commands discover is the engine evidence")
    ap.add_argument("--home", help="validate recorded world API data for a selected home")
    ap.add_argument("--snapshot", action="append", type=Path, default=[], help="a GET /api/world JSON result")
    ap.add_argument("--events", action="append", type=Path, default=[], help="world SSE data decoded to JSONL")
    ap.add_argument("--receipts", action="append", type=Path, default=[], help="JSON array of world command answers")
    args = ap.parse_args()
    if args.home:
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", args.home):
            ap.error("--home must be a home ID")
        if not args.snapshot:
            ap.error("--home requires at least one --snapshot")
        snapshots = [json.loads(p.read_text()) for p in args.snapshot]
        events = [json.loads(line) for p in args.events for line in p.read_text().splitlines() if line.strip()]
        receipts = [row for p in args.receipts for row in json.loads(p.read_text())]
        kinds, errors = check_home(args.home, snapshots, events, receipts)
        report = {"home": args.home, "snapshots": len(snapshots), "events": len(events), "receipts": len(receipts),
                  "entityKinds": kinds, "fails": errors}
        catalog = WORLD / "homes" / (args.home + ".json")
        if args.engine and catalog.is_file():
            declared = json.loads(catalog.read_text())["families"]
            names = {name for family in declared.values() for name in family.get("commands", [])}
            served, evidence = engine_discover(args.engine, args.home)
            report["engineEvidence"] = evidence
            if served is None:
                errors.append(evidence)
            else:
                errors.extend(f"Discover does not list {name}" for name in sorted(names - served))
        print(json.dumps(report, indent=2))
        return bool(errors)
    DISCOVER["names"], DISCOVER["how"] = engine_discover(args.engine)

    for extra in args.recordings:
        p = Path(extra)
        RECORDINGS.extend(sorted(p.rglob("*.jsonl")) if p.is_dir() else [p])
    catalog = orca_catalog()
    reg = registry()
    families = {f.stem: json.loads(f.read_text()) for f in sorted((WORLD / "families").glob("*.json"))}
    if args.gate and args.family in families:
        families[args.family]["gate"] = True
    fails: list[str] = []
    report: dict = {"orca": {"methods": len(catalog), "withSchema": sum(1 for v in catalog.values() if v["schema"])}, "families": {},
                    "engineEvidence": DISCOVER["how"]}

    for name in ("world", "commands", "events", "section", "history-arguments"):
        try:
            Draft202012Validator.check_schema(json.loads((WORLD / "schema" / f"{name}.schema.json").read_text()))
        except Exception as e:  # noqa: BLE001
            fails.append(f"schema/{name}.schema.json: {e}")

    report["sectionDescriptions"], description_errors = section_descriptions(reg, families, args.engine, args.family)
    fails.extend(description_errors)

    # claims: longest prefix wins, and every method must be claimed
    claims = sorted(((p, fam) for fam, d in families.items() for p in d.get("claims", [])), key=lambda x: -len(x[0]))
    owner: dict[str, str] = {}
    for m in catalog:
        for p, fam in claims:
            if m == p or m.startswith(p if p.endswith(".") else p + "."):
                owner[m] = fam
                break
    unclaimed = sorted(m for m in catalog if m not in owner)
    for m in unclaimed:
        fails.append(f"claims: {m} ({catalog[m]['family']}) belongs to no family")

    fails.extend(check_engine_calls(REPO / "engine" / "fire_engine", catalog, owner, families))

    entry_cmd = validator(reg, "commands.schema.json#/$defs/Entry")
    mapped_by: dict[str, set[str]] = {}

    def note(fam, method, where):
        if method not in catalog:
            fails.append(f"{fam}: {where} names {method}, which Orca {ORCA_VERSION} does not have")
            return
        mapped_by.setdefault(method, set()).add(fam)

    for fam, d in families.items():
        if args.family and fam != args.family:
            continue
        r = {"status": d.get("status"), "gate": bool(d.get("gate")), "claimed": 0, "mapped": 0, "later": 0, "out": 0,
             "missing": [], "noSchema": [], "outReasons": dict(d.get("out", {})), "entities": {}, "commands": {}, "events": {}}
        gate = bool(d.get("gate"))
        for e in d.get("entities", []):
            if resolve(reg, e["schema"]) is None:
                fails.append(f"{fam}: entity {e['name']} points at {e['schema']}, which does not resolve")
            for src in e.get("orca", {}).get("reads", []) + e.get("orca", {}).get("streams", []):
                note(fam, src, f"entity {e['name']}")
            for spec in e.get("from", []):
                note(fam, spec["stream"], f"entity {e['name']}")
                r["entities"].setdefault(e["name"], []).append(check_projection(reg, catalog, fam, e, spec, gate, fails))
        for c in d.get("commands", []):
            for err in entry_cmd.iter_errors(c):
                fails.append(f"{fam}: command {c.get('name')}: {err.message}")
            for m in [c.get("orca", {}).get("method")] + c.get("orca", {}).get("methods", []):
                if m:
                    note(fam, m, f"command {c['name']}")
            r["commands"][c["name"]] = check_command(fam, c, gate, fails)
        for ev in d.get("events", []):
            note(fam, ev["orca"], f"event {ev['name']}")
            if ev.get("status") == "host-only":
                method = ev["orca"]
                if (not d.get("out", {}).get(method) or not ev.get("schema")
                        or not resolve(reg, ev["schema"]) or ev["schema"] != catalog.get(method, {}).get("schema")
                        or ev.get("engine") != "GET /api/world?home=orca&kind=orcaCapability"):
                    fails.append(f"{fam}: {method} needs a native frame schema and a published host-only reason")
                r["events"][ev["name"]] = {"status": "host-only", "engine": None, "ui": None, "todo": []}
            else:
                r["events"][ev["name"]] = check_event(fam, ev, gate, fails)
        for m, why in {**d.get("later", {}), **d.get("out", {})}.items():
            if m.endswith("*"):
                continue
            if m not in catalog:
                fails.append(f"{fam}: later/out names {m}, which Orca {ORCA_VERSION} does not have")
        report["families"][fam] = r

    for fam, d in families.items():
        if args.family and fam != args.family:
            continue
        r = report["families"][fam]
        later, out = d.get("later", {}), d.get("out", {})
        wild_later = [k[:-1] for k in later if k.endswith("*")]
        wild_out = [k[:-1] for k in out if k.endswith("*")]
        for m, o in owner.items():
            if o != fam:
                continue
            r["claimed"] += 1
            if m in mapped_by:
                r["mapped"] += 1
                if not catalog[m]["schema"]:
                    r["noSchema"].append(m)
            elif m in later:
                r["later"] += 1
            elif m in out or any(m.startswith(w) for w in wild_out):
                r["out"] += 1
            elif any(m.startswith(w) for w in wild_later):
                r["later"] += 1
            elif catalog[m]["dark"]:
                r["out"] += 1
            else:
                r["missing"].append(m)
        if d.get("gate"):
            for m in r["missing"]:
                fails.append(f"{fam}: {m} is claimed, not mapped, and not put later or out")
            for m in r["noSchema"]:
                fails.append(f"{fam}: {m} is mapped but has no Orca result schema yet")

    report["fails"] = fails
    if args.json:
        print(json.dumps(report, indent=1))
    else:
        print_report(report, unclaimed)
    return 1 if fails else 0


def check_projection(reg, catalog, fam, e, spec, gate, fails) -> dict:
    stream = spec["stream"]
    world = validator(reg, e["schema"])
    out = {"stream": stream, "frames": 0, "records": 0, "valid": 0, "unmapped": [], "notInOrca": []}
    schema_ptr = catalog.get(stream, {}).get("schema")
    if schema_ptr:
        top = resolve(reg, schema_ptr) or {}
        base = schema_ptr.split("#")[0]
        targets = []
        for path in spec["records"].values():
            targets += schema_at(reg, top, base, path)
        orca_fields: set[str] = set()
        for sch, b in targets:
            orca_fields |= set(props_of(reg, sch, b))
        used = {v.split(".")[0].rstrip("[]{}") for v in spec["fields"].values() if v != "$key"} | set(spec.get("ignore", []))
        out["unmapped"] = sorted(orca_fields - used)
        out["notInOrca"] = sorted(u for u in used - orca_fields if orca_fields)
        for u in out["notInOrca"]:
            fails.append(f"{fam}: {e['name']} reads {u} from {stream}, which Orca's schema does not declare")
        if gate:
            for u in out["unmapped"]:
                fails.append(f"{fam}: {e['name']} ignores {stream} field {u} without saying so")
    else:
        if gate:
            fails.append(f"{fam}: {e['name']} projects from {stream}, which has no Orca schema")
    for frame in frames(stream):
        path = spec["records"].get(frame.get("type"))
        if path is None:
            continue
        out["frames"] += 1
        for rec in at(frame.get("$array", frame), path):
            if not isinstance(rec, dict):
                continue
            out["records"] += 1
            value = project(rec, spec)
            for field, request_field in spec.get("context", {}).items():
                request_values = at(frame.get("_request"), request_field)
                if request_values:
                    value[field] = request_values[0]
            errs = list(world.iter_errors(value))
            if errs:
                fails.append(f"{fam}: {e['name']} from a recorded {stream} {frame.get('type')}: {errs[0].message[:160]}")
            else:
                out["valid"] += 1
    return out


def check_command(fam, c, gate, fails) -> dict:
    status = c.get("status", "model")
    res = {"status": status, "engine": None, "ui": None, "todo": []}
    methods = [m for m in [c.get("orca", {}).get("method")] + c.get("orca", {}).get("methods", []) if m]
    if DISCOVER["names"] is not None:  # a running engine answered: it serves the command, or it does not
        res["engine"] = c["name"] in DISCOVER["names"] if (methods or c.get("engine")) else None
    elif c.get("orcaCall"):
        res["engine"] = len(methods) == 1 and c.get("engine") == "POST /api/commands" and grep(
            "orca_world.invoke(", [REPO / "engine"])
    elif c.get("engine") == f'POST /api/orca/world-calls/{c["name"]}':
        res["engine"] = grep('CALLS = "/api/orca/world-calls/"', [REPO / "engine"])
    elif methods:
        res["engine"] = all(grep(f'"{m}"', [REPO / "engine"]) for m in methods)
    elif c.get("engine"):
        route = c["engine"].split(" ", 1)[-1].split("{")[0].rstrip("/")
        res["engine"] = grep(route, [REPO / "engine"])
    if DISCOVER["names"] is None and res["engine"] is not None and not (REPO / "engine").is_dir():
        res["engine"] = None  # no engine beside the contract: no evidence either way
    ui = c.get("ui")
    if ui:
        f = REPO / ui["file"]
        res["ui"] = f.exists() and ui["uses"] in f.read_text()
    if status in ("done", "partial"):
        if res["engine"] is False:
            res["todo"].append(f"{c['name']} is {status} but the engine's discover does not list it"
                               if DISCOVER["names"] is not None else
                               f"{c['name']} is {status} but the engine does not call {', '.join(methods) or c.get('engine')}")
        if status == "done" and res["ui"] is not True and (REPO / "apps").is_dir():
            res["todo"].append(f"{c['name']} is done but its UI ({(ui or {}).get('file', 'none named')}) does not use it")
    if status in ("model", "later"):
        res["todo"].append(f"{c['name']} is still {status}")
    if gate:
        fails.extend(f"{fam}: {t}" for t in res["todo"])
    return res


def check_event(fam, ev, gate, fails) -> dict:
    """A pushed event: data-only events have an engine consumer and their own route."""
    status = ev.get("status", "model")
    res = {"status": status, "engine": None, "ui": None, "todo": []}
    if (REPO / "engine").is_dir():
        res["engine"] = grep(f'"{ev["orca"]}"', [REPO / "engine"])
    ui = ev.get("ui")
    if ui:
        f = REPO / ui["file"]
        res["ui"] = f.exists() and ui["uses"] in f.read_text()
    if status in ("done", "partial"):
        if res["engine"] is False:
            res["todo"].append(f"event {ev['name']} is {status} but the engine does not read {ev['orca']}")
        if ev.get("dataOnly"):
            route = ev.get("engine", "").partition(" ")[2]
            if route.startswith("/api/orca/world-stream/"):
                route = route.rsplit("/", 1)[0] + "/"
            if not route or not grep(route, [REPO / "engine"]):
                res["todo"].append(f"event {ev['name']} has no data route")
        elif res["ui"] is not True and (REPO / "apps").is_dir():
            res["todo"].append(f"event {ev['name']} is {status} but its UI ({(ui or {}).get('file', 'none named')}) does not use it")
    else:
        res["todo"].append(f"event {ev['name']} is still {status}")
    if gate:
        fails.extend(f"{fam}: {t}" for t in res["todo"])
    return res


def print_report(report: dict, unclaimed: list[str]) -> None:
    o = report["orca"]
    print(f"Orca {ORCA_VERSION}: {o['methods']} names, {o['withSchema']} with a result or frame schema")
    print(f"Engine evidence: {report.get('engineEvidence')}")
    print(f"{'family':15} {'claimed':>7} {'mapped':>6} {'later':>5} {'out':>4} {'missing':>7} {'noSchema':>8}  commands done/partial/model  events done/partial/model/host  entities projected")
    for fam, r in report["families"].items():
        cs = [c["status"] for c in r["commands"].values()]
        es = [e["status"] for e in r["events"].values()]
        ents = ", ".join(f"{n} {sum(p['valid'] for p in ps)}/{sum(p['records'] for p in ps)}" for n, ps in r["entities"].items())
        print(f"{fam + (' (gate)' if r['gate'] else ''):15} {r['claimed']:>7} {r['mapped']:>6} {r['later']:>5} {r['out']:>4} {len(r['missing']):>7} {len(r['noSchema']):>8}  "
              f"{cs.count('done'):>4}/{cs.count('partial')}/{cs.count('model') + cs.count('later'):<12} "
              f"{es.count('done'):>4}/{es.count('partial')}/{es.count('model') + es.count('later')}/{es.count('host-only'):<17} {ents}")
    for fam, r in report["families"].items():
        for name, ps in r["entities"].items():
            for p in ps:
                if p["unmapped"]:
                    print(f"  {fam}.{name} from {p['stream']}: Orca fields not in the model yet: {', '.join(p['unmapped'])}")
        for name, e in r["events"].items():
            for t in e["todo"]:
                print(f"  {fam}: {t}")
        for method, reason in r["outReasons"].items():
            print(f"  {fam}: {method} — {reason}")
        if r["missing"]:
            print(f"  {fam}: not mapped yet ({len(r['missing'])}): {', '.join(r['missing'][:12])}{' …' if len(r['missing']) > 12 else ''}")
    if report["fails"]:
        print(f"\nFAIL ({len(report['fails'])})")
        for f in report["fails"][:60]:
            print("  " + f)
        if len(report["fails"]) > 60:
            print(f"  … {len(report['fails']) - 60} more")
    else:
        print("\nPASS")


if __name__ == "__main__":
    sys.exit(main())
