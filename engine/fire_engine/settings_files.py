"""Scoped, allowlisted edits to settings files published by a connected CLI."""
from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass
from functools import partial
import hashlib
import json
import math
import os
from pathlib import Path
import re
import stat
import tempfile
import time

from fire_engine.desktop_platform import locked_file
from saint_elmo_kit.host import INVALID_PARAMS, RpcError

DESCRIPTIONS = Path(__file__).resolve().parents[2] / "packages/saint-elmo-contract/world/homes"
MISSING = object()
JSON = json.JSONDecoder()
SPACE = re.compile(r"\s*")
JSONC_SPACE = re.compile(r"(?:\s+|//[^\r\n]*|/\*[\s\S]*?\*/)*")
#: A lock folder nobody has touched this long was left by a program that ended: the locking library the apps use
#: (proper-lockfile) takes it over then, and so does Fire.
STALE_LOCK_S = 10
ENV_REFERENCE = re.compile(r"\$(?:[A-Za-z_]|\{)|\{(?:env|file):")


@dataclass
class Property:
    start: int
    value: Node
    comma: int | None


@dataclass
class Node:
    start: int
    end: int
    value: object
    properties: dict[str, Property] | None = None


class Document:
    """Parse JSON with source offsets, retaining untouched bytes on a property edit."""

    def __init__(self, text: str = "{}\n", jsonc: bool = False, *, trailing_commas=False):
        self.text = text
        self.trailing_commas = trailing_commas
        self.space = JSONC_SPACE if jsonc else SPACE
        self.root = self.parse(self.skip(int(text.startswith("\ufeff"))))
        if self.root.properties is None or self.skip(self.root.end) != len(text):
            raise ValueError("Expected a settings object")

    def skip(self, at):
        return self.space.match(self.text, at).end()

    def parse(self, at):
        text = self.text
        if text[at:at + 1] not in ("{", "["):
            value, end = JSON.raw_decode(text, at)
            return Node(at, end, value)
        is_object = text[at] == "{"
        end_char = "}" if is_object else "]"
        cursor = self.skip(at + 1)
        members = {}
        items = []
        while text[cursor:cursor + 1] != end_char:
            start = cursor
            if is_object:
                key, cursor = JSON.raw_decode(text, cursor)
                cursor = self.skip(cursor)
                if type(key) is not str or text[cursor:cursor + 1] != ":" or key in members:
                    raise ValueError("Invalid or duplicate settings property")
                cursor = self.skip(cursor + 1)
            node = self.parse(cursor)
            cursor = self.skip(node.end)
            comma = cursor if text[cursor:cursor + 1] == "," else None
            if is_object:
                members[key] = Property(start, node, comma)
            else:
                items.append(node.value)
            if comma is None:
                if text[cursor:cursor + 1] != end_char:
                    raise ValueError("Invalid settings delimiter")
                break
            cursor = self.skip(comma + 1)
            if text[cursor:cursor + 1] == end_char and not self.trailing_commas:
                raise ValueError("Unexpected trailing comma")
        value = {key: prop.value.value for key, prop in members.items()} if is_object else items
        return Node(at, cursor + 1, value, members if is_object else None)

    def lookup(self, parts):
        parent = self.root
        for key in parts:
            if parent.properties is None:
                return None, MISSING
            if key not in parent.properties:
                return parent, MISSING
            parent = parent.properties[key].value
        return parent, parent.value

    def edit(self, parts, value):
        text, parent = self.text, self.root
        for offset, key in enumerate(parts):
            if parent.properties is None:
                raise ValueError("A parent setting is not an object")
            prop = parent.properties.get(key)
            if prop is None:
                if value is None:
                    return text
                for part in reversed(parts[offset + 1:]):
                    value = {part: value}
                entry = json.dumps(key) + ": " + json.dumps(value, ensure_ascii=False)
                if parent.properties:
                    last = next(reversed(parent.properties.values()))
                    at = last.value.end
                    indent = text[text.rfind("\n", 0, last.start) + 1:last.start]
                    gap = "\n" + indent if not indent.strip() and "\n" in text[parent.start:at] else " "
                    return text[:at] + "," + gap + entry + text[at:]
                at = parent.start + 1
                return text[:at] + entry + text[at:]
            if offset < len(parts) - 1:
                parent = prop.value
                continue
            if value is not None:
                return text[:prop.value.start] + json.dumps(value, ensure_ascii=False) + text[prop.value.end:]
            previous = None
            for sibling in parent.properties.values():
                if sibling is prop:
                    break
                previous = sibling
            if prop.comma is None and previous and previous.comma is not None:
                comma = previous.comma
                if not text[comma + 1:prop.start].strip():
                    return text[:comma] + text[prop.value.end:]
            else:
                comma = prop.comma
            edits = [(prop.start, prop.value.end)]
            if comma is not None:
                edits.append((comma, comma + 1))
            for start, end in sorted(edits, reverse=True):
                text = text[:start] + text[end:]
            return text


@dataclass(frozen=True)
class SettingsScope:
    id: str
    label: str
    path: Path | None
    access: str = "editable"
    detail: str | None = None


def declared_fields(home, section="settings", *, reading_options=False):
    """The description's fields a file can hold. A choice whose options only the app knows (its models) comes along when
    the caller names them (`SettingsFiles(options=…)`)."""
    return fields_of(json.loads((DESCRIPTIONS / home / f"{section}.json").read_text(encoding="utf-8"))["groups"], reading_options=reading_options)


def fields_of(groups, *, reading_options=False):
    return [field for group in groups for field in group["fields"]
            if field["kind"] not in ("handoff", "records") and (reading_options or not field.get("optionsFromReading"))]


def form_of(groups) -> dict:
    """The settingsForm row of an app whose settings depend on what is installed: a page for each group, which has its name."""
    return {"origin": "files", "groups": [{key: value for key, value in group.items() if key != "label"} for group in groups],
            "pages": [{"id": group["id"], "label": group["label"], "groups": [group["id"]]} for group in groups]}


def valid(field, value):
    kind = field["kind"]
    if kind == "toggle":
        return type(value) is bool
    if kind == "choice":
        if any(type(value) is type(option["value"]) and value == option["value"] for option in field.get("options") or ()):
            return True
        if not field.get("allowCustom"):
            return False
    if kind == "number":
        if type(value) not in (int, float) or abs(value) > 2**53 - 1 or not math.isfinite(value):
            return False
        return (not field.get("integer") or value % 1 == 0) and field.get("minimum", -math.inf) <= value <= field.get("maximum", math.inf)
    if kind == "json":
        # Shown as written (a map, a list of objects, a union of types); never written through the form.
        return value is not None
    if kind == "list":
        return type(value) is list and len(value) <= 100 and all(type(item) is str and item.strip() and len(item) <= 4096 and "\0" not in item for item in value)
    return (type(value) is str and bool(value.strip()) and len(value) <= 4096 and "\0" not in value
            and ("pattern" not in field or re.fullmatch(field["pattern"], value) is not None))


def readable(field, value):
    """A stored value the page can show. A choice the app takes and the list doesn't name (a model of the user's own, a
    theme of theirs) is shown as it is written, and so is text the app would not take, to be corrected; only what is
    written from here must be right."""
    if "pattern" in field:
        field = {key: part for key, part in field.items() if key != "pattern"}
    return valid(field, value) or field["kind"] == "choice" and type(value) in (str, int, float, bool)


def _fail(message, status=400):
    return RpcError(INVALID_PARAMS, message, {"status": status})


def _read(path, jsonc=False, *, trailing_commas=False, document=None):
    """The file as ``document`` reads it (JSON, unless the caller has another reader); one that isn't there is empty, one
    that can't be read is None."""
    document = document or partial(Document, jsonc=jsonc, trailing_commas=trailing_commas)
    if path is None:
        return None
    try:
        if not stat.S_ISREG(path.stat().st_mode):
            return None
        with path.open("rb") as file:
            raw = file.read(4 * 1024 * 1024 + 1)
        if len(raw) > 4 * 1024 * 1024:
            return None
        return document(raw.decode("utf-8"))
    except FileNotFoundError:
        return document()
    except (OSError, ValueError, RecursionError):
        return None


class SettingsFiles:
    """`options`: what the app itself offers for a choice, by field (its models): on the reading, and all that is
    written. `overlays`: the files read over a scope's own; a value a "managed" one sets can't change in this scope.
    `lock_file`: the app locks `<file>.lock` through the operating system and leaves it there, where others make a folder
    of that name for as long as they write. `document`: what reads the file where it isn't JSON (`TomlDocument`)."""

    def __init__(self, home, fields, scopes, *, jsonc=False, overlays=None, trailing_commas=False, options=None, lock_file=False,
                 document=None):
        self.home = home
        self.lock_file = lock_file
        self.options = options or {}
        self.fields = {field["id"]: {**field, "options": self.options[field["id"]]} if field["id"] in self.options else field
                       for field in fields}
        self.scopes = scopes
        self.jsonc = jsonc
        self.document = document or partial(Document, jsonc=jsonc, trailing_commas=trailing_commas)
        self.overlays = overlays or {}

    def _documents(self, scope):
        scopes = (scope, *self.overlays.get(scope.id, ()))
        return [(layer, _read(layer.path, document=self.document)) for layer in scopes]

    def _revision(self, documents):
        digest = hashlib.sha256()
        for scope, document in documents:
            digest.update(json.dumps([scope.id, str(scope.path), scope.access,
                                      document.text if document else None]).encode())
        return digest.hexdigest()

    @staticmethod
    def _path(field):
        """Where the setting is in the file: its id, or the `key` its file has for it."""
        return field.get("key", field["id"]).split(".")

    def _value(self, field, documents):
        scope, current = documents[0]
        path = self._path(field)
        own = current.lookup(path)[1] if current else MISSING
        if current is None or any(document is None for _, document in documents[1:]):
            return {"state": "unavailable"}
        # A list every file adds to (permission rules) is each file's own; a file the app doesn't read this one from
        # says nothing about it.
        layers = documents[:1] if field.get("merged") else documents
        known = {other.id.split(":", 1)[0] for other in self.scopes}
        candidates = [(layer, document.lookup(path)[1]) for layer, document in layers
                      if layer is scope or "scopes" not in field or (name := layer.id.split(":", 1)[0]) not in known
                      or name in field["scopes"]]
        # null in a file is a setting left unset; only a value the page shows as written keeps it.
        candidates = [(layer, value) for layer, value in candidates if value is not MISSING and (value is not None or field["kind"] == "json")]
        managed = next(((layer, value) for layer, value in candidates if layer.access == "managed"), None)
        layer, value = managed or (candidates[0] if candidates else (None, field.get("default", MISSING)))
        if self.jsonc and (isinstance(value, str) and ENV_REFERENCE.search(value)
                           or isinstance(value, list) and any(isinstance(item, str) and ENV_REFERENCE.search(item) for item in value)):
            return {"state": "managed", "source": "Environment"}
        if value is not MISSING and not readable(field, value):
            return {"state": "unavailable"}
        locked = field.get("access") == "read-only" or scope.access != "editable"
        locked = locked or ("scopes" in field and scope.id.split(":", 1)[0] not in field["scopes"])
        state = "managed" if managed else "read-only" if locked else "unset" if own is MISSING else "set"
        return {"state": state, **({"stored": True} if own is not MISSING else {}),
                **({"value": value} if value is not MISSING else {}),
                **({"options": field["options"]} if field["id"] in self.options else {}),
                **({"source": layer.label} if layer is not None and layer != scope else {})}

    def rows(self):
        rows = []
        for scope in self.scopes:
            documents = self._documents(scope)
            rows.append({"kind": "settingsScope", "id": f"{self.home}~{scope.id}", "fields": {
                "label": scope.label, "revision": self._revision(documents), "access": scope.access,
                **({"detail": scope.detail} if scope.detail else {}),
                "values": {field_id: self._value(field, documents) for field_id, field in self.fields.items()},
            }})
        return rows

    def update(self, params):
        scope = next((scope for scope in self.scopes if params.get("target") == f"{self.home}~{scope.id}"), None)
        if params.get("operation") != "update" or scope is None or scope.path is None or scope.access != "editable":
            raise _fail("Choose an editable settings scope.")
        args = params.get("arguments")
        if not isinstance(args, dict) or set(args) != {"changes", "revision"} or not isinstance(args["changes"], dict) or not args["changes"]:
            raise _fail("Choose settings to change.")
        path = scope.path.resolve()
        try:
            path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
            with self._locked(path.with_name(path.name + ".lock")):
                self._save(scope, path, args)
        except BlockingIOError as exc:
            raise _fail("Settings are being edited. Try again.", 409) from exc
        except (OSError, ValueError, RecursionError) as exc:
            raise _fail("Settings could not be saved.", 503) from exc
        return {"saved": True}

    @contextmanager
    def _locked(self, lock):
        if self.lock_file:
            with locked_file(lock):
                yield
            return
        try:
            lock.mkdir()
        except FileExistsError as exc:
            if not lock.is_dir() or time.time() - lock.stat().st_mtime < STALE_LOCK_S:
                raise BlockingIOError(str(lock)) from exc
            lock.rmdir()
            lock.mkdir()
        try:
            yield
        finally:
            lock.rmdir()

    def _save(self, scope, path, args):
        documents = self._documents(scope)
        if self._revision(documents) != args["revision"] or scope.path.resolve() != path:
            raise _fail("Settings changed. Review the current values and try again.", 409)
        document = documents[0][1]
        if document is None:
            raise _fail("Settings could not be read.", 503)
        text = document.text
        for key, value in args["changes"].items():
            field = self.fields.get(key)
            if field is None or self._value(field, documents)["state"] not in ("set", "unset"):
                raise _fail("Choose an editable setting.")
            if value is not None and not valid(field, value):
                raise _fail(f"Enter a valid value for {field.get('label', key)}.")
            text = self.document(text).edit(self._path(field), value)
        self.document(text)
        if self._revision(self._documents(scope)) != args["revision"] or scope.path.resolve() != path:
            raise _fail("Settings changed. Review the current values and try again.", 409)
        if text != document.text:
            self._replace(path, text)
            # "Saved" is said of what the file says now, not of what was sent to it.
            written = _read(path, document=self.document)
            if written is None or any(written.lookup(self._path(self.fields[key]))[1] != (MISSING if value is None else value)
                                      for key, value in args["changes"].items()):
                raise _fail("The setting didn’t stay. Another program changed the file.", 409)

    @staticmethod
    def _replace(path, text):
        mode = stat.S_IMODE(path.stat().st_mode) if path.exists() else 0o600
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".settings-", delete=False) as file:
            staged = Path(file.name)
            try:
                os.chmod(staged, mode)
                file.write(text.encode("utf-8"))
                file.flush()
                os.fsync(file.fileno())
                # Close before replacing so Windows can move an open settings file.
                file.close()
                os.replace(staged, path)
            finally:
                staged.unlink(missing_ok=True)
