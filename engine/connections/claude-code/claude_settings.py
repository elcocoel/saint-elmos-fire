"""Claude Code's settings, as its own files and its own /config hold them.

`~/.claude/settings.json` and a project's `.claude/settings*.json` are the user's to edit and are read live: they are
written where they are, one value at a time, everything else in them as it was. A field with an `appKey` lives in a store
Claude Code writes for itself (`~/.claude.json`), so Claude Code is asked to set it, by the name /config gives it, and
that file is only ever read here.
"""
from __future__ import annotations

import asyncio
import hashlib
import json

from claude_sections import cli_run, read_object, settings_sources
from fire_engine.settings_files import SettingsFiles, SettingsScope, declared_fields, valid
from saint_elmo_kit.host import CONFLICT, INVALID_PARAMS, RpcError

HOME = "claude-code"
#: What counts now, whichever file says it. A change here goes to the user's own settings, as it does from /config.
EFFECTIVE = "local-settings"


def _policy(runtime):
    """What an organization's policy sets in the running program (a policy need not be a file here)."""
    values = {}
    for source in (runtime or {}).get("sources") or ():
        if isinstance(source, dict) and source.get("source") == "policySettings" and isinstance(source.get("settings"), dict):
            values.update(source["settings"])
    return values


def _at(data, path):
    for part in path.split("."):
        data = data.get(part) if isinstance(data, dict) else None
    return data


class ClaudeSettings:
    def __init__(self, config, folder, managed, *, runtime=None, options=None):
        fields = declared_fields(HOME, reading_options=True)
        self.config = config
        self.policy = _policy(runtime)
        self.asked = {field["id"]: field for field in fields if "appKey" in field or field.get("access") == "read-only"
                      and field["id"] != "sourceFile"}
        in_files = [field for field in fields if field["id"] not in self.asked and field["id"] != "sourceFile"]
        policies = [SettingsScope("managed", "Managed settings", path, "managed")
                    for path in (managed, *sorted(managed.parent.glob("managed-settings.d/*.json"), reverse=True))]
        scopes, projects = [], []
        for key, label, path, root in settings_sources(config, folder):
            if key == "user":
                user = path
                scopes += [SettingsScope(EFFECTIVE + (f":{folder}" if folder else ""), "Local settings", path),
                           SettingsScope("user", label, path)]
            elif path.is_file():
                # A project's file that points out of the project is another's file: shown, never written.
                inside = path.resolve().is_relative_to(root.resolve())
                scopes.append(SettingsScope(f"{key}:{folder}", label, path, "editable" if inside else "read-only"))
                projects.insert(0, SettingsScope(f"{key}:{folder}", label, path, "managed"))
        self.user = user
        self.files = SettingsFiles(HOME, in_files, tuple(scopes), options=options,
                                   overlays={scope.id: (*policies, *projects) if scope.id.startswith(EFFECTIVE) else policies
                                             for scope in scopes})

    def rows(self):
        own = read_object(self.config / ".claude.json", self.config)
        for scope, row in zip(self.files.scopes, self.files.rows()):
            fields, kind = row["fields"], scope.id.split(":", 1)[0]
            values = {}
            for key, reading in fields["values"].items():
                field = self.files.fields[key]
                if kind not in field.get("scopes", (kind,)):
                    if "stored" not in reading:
                        continue  # Claude Code doesn't read this one from here
                    reading = {**reading, "state": "read-only"}
                ruled = _at(self.policy, key)
                if ruled is not None and valid(field, ruled):
                    reading = {**reading, "state": "managed", "value": ruled, "source": "Managed settings"}
                elif reading["state"] == "unset" and kind in (EFFECTIVE, "user") and type(own.get(key)) in (str, bool):
                    reading = {**reading, "value": own[key]}  # an older version kept it there; it still counts
                values[key] = reading
            if kind in (EFFECTIVE, "user"):
                for key, field in self.asked.items():
                    value = own.get(key)
                    known = valid(field, value)
                    values[key] = {"state": "read-only" if field.get("access") == "read-only" else "set" if known else "unset",
                                   "value": value if known else field.get("default")}
            if kind != EFFECTIVE:
                values["sourceFile"] = {"state": "read-only", "value": str(scope.path)}
            revision = hashlib.sha256(json.dumps([fields["revision"], values], sort_keys=True).encode()).hexdigest()
            yield {**row, "fields": {**fields, "revision": revision, "values": values}}, fields["revision"]

    async def update(self, params, program, folder):
        args = params.get("arguments")
        changes = args.get("changes") if isinstance(args, dict) else None
        known = await asyncio.to_thread(lambda: list(self.rows()))
        found = next(((row, revision) for row, revision in known if row["id"] == params.get("target")), None)
        if params.get("operation") != "update" or found is None or not isinstance(changes, dict) or not changes:
            raise RpcError(INVALID_PARAMS, "Choose settings to change.")
        row, revision = found
        if args.get("revision") != row["fields"]["revision"]:
            raise RpcError(CONFLICT, "Settings changed. Review the current values and try again.", {"status": 409})
        for key, value in changes.items():
            state = row["fields"]["values"].get(key, {}).get("state")
            if state not in ("set", "unset") or key in self.asked and not valid(self.asked[key], value):
                raise RpcError(INVALID_PARAMS, "Choose an editable setting.")
        asked = {key: changes[key] for key in changes if key in self.asked}
        filed = {key: changes[key] for key in changes if key not in self.asked}
        if filed:
            await asyncio.to_thread(self.files.update, {**params, "arguments": {"revision": revision, "changes": filed}})
        if asked:
            words = " ".join(f"{self.asked[key]['appKey']}={json.dumps(value)}" for key, value in asked.items())
            # Its own command, in a run of its own: no message to a model, no session kept, none of the user's hooks.
            await cli_run(program, folder, "--bare", "--no-session-persistence", "-p", f"/config {words}")
            own = read_object(self.config / ".claude.json", self.config)
            if any(own.get(key) != value for key, value in asked.items()):
                raise RpcError(CONFLICT, "Claude Code did not confirm the change.", {"status": 409})
        return {"saved": True}
