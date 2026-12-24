"""An ACP app's pages in Fire, read through the app's own methods.

ACP has words for chats only. What else an app has (its extensions, skills, recipes, settings) it answers by methods of its
own. Which method fills which of Fire's rows, and what each word of the answer is called there, is data: ``pages.json`` in
the connection's folder. How a page looks is data too, in packages/saint-elmo-contract/world/homes/<app>/. So a page of
another app needs no code here, and none on the page.

``pages.json``:

- ``rows``: ``{kind: {"method", "params", "folder", "at", "id", "always", "fields"}}``. ``params`` are sent as they stand,
  ``always`` is in every row, unless the app says otherwise; ``folder`` names the parameter that takes the folder being looked at; ``at`` is where the list stands in the answer; ``id`` and each of
  ``fields`` say where a value stands in one of its rows: a path, or several to try in order. ``{"at": path, "words": {value:
  word}}`` puts a word for a value (``true``/``false`` for yes and no). A field the row doesn't have is left out. Nothing
  else of an answer leaves the bridge: an extension's environment can hold keys;
- ``settings``: ``{"id", "label", "read", "at", "save", "clear"}``: the methods that read all settings, write one (``key``,
  ``value``) and take one away (``key``). Which settings, and what each may be, is the page's own list (``settings.json``);
- ``actions``: ``{"<request> <operation>": {"kind", "method", "target", "arguments"}}``: a press on a row. ``target`` names
  the parameter that takes the row's id, ``arguments`` what is passed on under the same name.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
from functools import partial
from pathlib import Path

from fire_engine import settings_files
from fire_engine.acp_client import AcpError
from fire_engine.acp_dialect import at
from fire_engine.acp_home import AcpHome
from saint_elmo_kit.host import INVALID_PARAMS, RpcError

MIRROR = "x-saint-elmo/world"
SETTINGS = "x-saint-elmo/settings"
UNANSWERED = (AcpError, OSError, TimeoutError)


def row(kind, ident, /, **fields):
    return {"kind": kind, "id": ident, "fields": fields}


def value_at(record, where):
    """What a row of the app's holds at ``where``: a path, several to try, or a path with words for its values."""
    if isinstance(where, dict):
        value = value_at(record, where["at"])
        return where["words"].get(json.dumps(value) if not isinstance(value, str) else value)
    paths = where if where and isinstance(where[0], list) else [where]
    return next((value for path in paths if (value := at(record, path)) not in (None, "")), None)


def rows_from(kind, spec, answer):
    listed = at(answer, spec.get("at")) if spec.get("at") else answer
    for record in listed if isinstance(listed, list) else ():
        ident = value_at(record, spec["id"])
        if isinstance(ident, str) and ident:
            found = {name: value_at(record, where) for name, where in spec["fields"].items()}
            yield row(kind, ident, **{**(spec.get("always") or {}),
                                      **{name: value for name, value in found.items() if value is not None}})


def profile_for(folder: Path) -> dict:
    """What the bridge says of itself for its pages to show: its sections, in the order the file has them."""
    return {"world": 1, "userWritesOnly": True,
            "sections": json.loads((folder / "sections.json").read_text(encoding="utf-8"))}


class PagedHome(AcpHome):
    """The shared ACP bridge, with the app's pages. ``pages``: its pages.json, read."""

    pages: dict = {}

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.settings_lock = asyncio.Lock()
        self.host.requests[MIRROR] = self.world
        if self.pages.get("settings"):
            self.host.requests[SETTINGS] = self.update_settings
        for name in self.pages.get("actions") or {}:
            request = name.split(" ", 1)[0]
            self.host.requests[request] = partial(self.act, request)

    async def read_own(self, method, params=None):
        return await self.primary.client.call(method, params or {})

    def looked_at(self, workspace) -> Path | None:
        """The folder whose rows are asked for; None for one this app has no chat in."""
        return next((chat.folder for chat in self.chats.values() if f"{self.agent}~{chat.folder}" == workspace), None)

    async def own_rows(self, kinds, params, failed):
        """Rows the app has no list for; its own bridge adds them."""
        return []

    async def world(self, _conn, params):
        kinds = {kind for kind in params.get("kinds") or [] if isinstance(kind, str)}
        unavailable = []

        def failed(source, exc):
            unavailable.append({"source": source, "reason": f"{self.name} did not answer: {exc}"[:300]})

        async def listed(kind, spec):
            asked = dict(spec.get("params") or {})
            folder = self.looked_at(params.get("workspace"))
            if spec.get("folder") and folder is not None:
                asked[spec["folder"]] = str(folder)
            try:
                return list(rows_from(kind, spec, await self.read_own(spec["method"], asked)))
            except UNANSWERED as exc:
                failed(spec["method"], exc)
                return []

        async def settings():
            try:
                return [self.settings_row(await self.stored_settings())]
            except UNANSWERED as exc:
                failed(self.pages["settings"]["read"], exc)
                return []

        calls = [listed(kind, spec) for kind, spec in (self.pages.get("rows") or {}).items() if kind in kinds]
        if self.pages.get("settings") and "settingsScope" in kinds:
            calls.append(settings())
        calls.append(self.own_rows(kinds, params, failed))
        found = [{**record, "id": self.addressed(record["id"])} for rows in await asyncio.gather(*calls) for record in rows]
        return {"rows": [*self.places(kinds), *found], "unavailable": unavailable}

    def addressed(self, ident: str) -> str:
        """The app's own id with its home in front: Fire runs a command only on an address of the home it names."""
        return ident if ident.startswith(f"{self.agent}~") else f"{self.agent}~{ident}"

    def places(self, kinds):
        """The folders its chats are in."""
        for folder in sorted({chat.folder for chat in self.chats.values()}):
            name, project = folder.name or str(folder), f"{self.agent}~{folder.as_uri()}"
            if "project" in kinds:
                yield row("project", project, name=name, path=str(folder), kind="folder")
            if "workspace" in kinds:
                yield row("workspace", f"{self.agent}~{folder}", name=name, path=str(folder), project=project,
                          parent=None, flags={}, kind="cwd")

    # ── settings ──

    async def stored_settings(self) -> dict:
        """The app's own values for the settings the page lists; no other leaves this function."""
        spec = self.pages["settings"]
        stored = at(await self.read_own(spec["read"]), spec["at"])
        stored = stored if isinstance(stored, dict) else {}
        return {field["id"]: stored[field["id"]] for field in settings_files.declared_fields(self.agent)
                if field["id"] in stored}

    @staticmethod
    def revision(stored) -> str:
        return hashlib.sha256(json.dumps(stored, sort_keys=True).encode()).hexdigest()

    def settings_row(self, stored):
        spec, values = self.pages["settings"], {}
        for field in settings_files.declared_fields(self.agent):
            key, value = field["id"], stored.get(field["id"])
            if value is None:
                values[key] = {"state": "unset", **({"value": field["default"]} if "default" in field else {})}
            elif settings_files.valid(field, value):
                values[key] = {"state": "set", "stored": True, "value": value}
            else:
                values[key] = {"state": "unavailable"}
        return row("settingsScope", f"{self.agent}~{spec['id']}", label=spec["label"], access="editable",
                   revision=self.revision(stored), values=values)

    async def update_settings(self, _conn, params):
        spec, arguments = self.pages["settings"], params.get("arguments")
        changes = arguments.get("changes") if isinstance(arguments, dict) else None
        if params.get("operation") != "update" or params.get("target") != f"{self.agent}~{spec['id']}" \
                or not isinstance(changes, dict) or not changes:
            raise refused("Choose settings to change.")
        fields = {field["id"]: field for field in settings_files.declared_fields(self.agent)}
        for key, value in changes.items():
            if key not in fields:
                raise refused("Choose an editable setting.")
            if value is not None and not settings_files.valid(fields[key], value):
                raise refused(f"Enter a valid value for {fields[key]['label']}.")
        async with self.settings_lock:
            try:
                if self.revision(await self.stored_settings()) != arguments.get("revision"):
                    raise refused("Settings changed. Review the current values and try again.", 409)
                for key, value in changes.items():
                    await (self.read_own(spec["clear"], {"key": key}) if value is None else
                           self.read_own(spec["save"], {"key": key, "value": value}))
            except UNANSWERED as exc:
                raise refused(f"{self.name} did not save the setting: {exc}"[:300], 503) from None
        return {"saved": True}

    # ── a press on a row ──

    async def act(self, request, _conn, params):
        target, given = params.get("target"), params.get("arguments")
        spec = self.pages["actions"].get(f"{request} {params.get('operation')}")
        if spec is None or not isinstance(given, dict) or set(given) != set(spec["arguments"]):
            raise refused("Choose one of this app's own actions.")
        rows = self.pages["rows"][spec["kind"]]
        async with self.settings_lock:
            try:
                known = rows_from(spec["kind"], rows, await self.read_own(rows["method"], rows.get("params")))
                own = next((record["id"] for record in known if self.addressed(record["id"]) == target), None)
                if own is None:
                    raise refused(f"{self.name} does not list this any more.", 404)
                await self.read_own(spec["method"], {spec["target"]: own, **given})
            except UNANSWERED as exc:
                raise refused(f"{self.name} did not save the change: {exc}"[:300], 503) from None
        return {"saved": True}


def refused(message, status=400):
    return RpcError(INVALID_PARAMS, message, {"status": status})
