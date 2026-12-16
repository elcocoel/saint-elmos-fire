"""Read Nod's owner settings without forwarding opaque provider or memory data."""
from __future__ import annotations

import asyncio
from hashlib import sha256
import json
import re

from connections.nod.native import NodError
from saint_elmo_kit.host import INVALID_PARAMS, RpcError

PREFERENCES = "/api/preferences"
ACCOUNT = "/api/account"
SESSION = "/api/session"
MEMORY = "/api/memory"


def choice(*values):
    return lambda value: value in values


def boolean(value):
    return type(value) is bool


def clock(value):
    return isinstance(value, str) and re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", value)


def zone(value):
    return value is None or isinstance(value, str) and 0 < len(value) <= 100


def region(value):
    return value is None or isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9-]{2,35}", value)


WRITABLE = {
    "theme": (ACCOUNT, "theme", choice("system", "light", "dark")),
    "locale": (PREFERENCES, "locale", region),
    "hourCycle": (PREFERENCES, "hourCycle", choice("auto", "h12", "h23")),
    "timeZone": (PREFERENCES, "timeZone", zone),
    "quietHoursEnabled": (PREFERENCES, "quietHoursEnabled", boolean),
    "quietStart": (PREFERENCES, "quietStart", clock),
    "quietEnd": (PREFERENCES, "quietEnd", clock),
    "proactivePaused": (PREFERENCES, "proactivePaused", boolean),
    "speechReply": (PREFERENCES, "speechReply", choice("auto", "voice", "always", "never")),
    "memorySaving": (MEMORY, "saving", boolean),
}


def slot(values, key, *, read_only=False):
    if not isinstance(values, dict) or key not in values:
        return {"state": "unavailable"}
    value = values[key]
    if value is None:
        return {"state": "unset"}
    if not isinstance(value, (str, bool, int, float)) and not (
        isinstance(value, list) and all(isinstance(item, str) for item in value)
    ):
        return {"state": "unavailable"}
    return {"state": "read-only" if read_only else "set", "value": value}


async def writable_settings(read):
    session, preferences, memory = await asyncio.gather(read(SESSION), read(PREFERENCES), read(MEMORY))
    sources = {ACCOUNT: (session or {}).get("settings"), PREFERENCES: preferences, MEMORY: memory}
    values = {key: slot(sources[path], field) for key, (path, field, _) in WRITABLE.items()}
    revision = sha256(json.dumps(values, sort_keys=True).encode()).hexdigest()
    return values, revision, sources


def model_readings(data):
    if not isinstance(data, dict):
        return {}
    connections = {item["id"]: item for item in data.get("connections") or [] if isinstance(item.get("id"), str)}

    def model_name(value):
        if not isinstance(value, dict):
            return None
        connection = connections.get(value.get("connectionId")) or {}
        return next((model["name"] for model in connection.get("models") or []
                     if model.get("id") == value.get("modelId") and model.get("name")), value.get("modelId"))

    def lane(key):
        route = (data.get("routes") or {}).get(key)
        if route == "light":
            return model_name(data.get("light")) or "The light model"
        return model_name(route) or "The same model"

    names = [item["label"] for item in data.get("connections") or [] if isinstance(item.get("label"), str)]
    backups = [name for item in data.get("backups") or [] if (name := model_name(item))]
    return {
        "chatModel": model_name(data.get("selection")) or "No model yet", "backups": backups,
        "scheduleModel": lane("schedule"), "backgroundModel": lane("background"), "connections": names,
    }


async def settings_scope(read):
    (values, revision, sources), models, speech, computer = await asyncio.gather(
        writable_settings(read), read("/api/models"), read("/api/speech"), read("/api/computer-use"))
    for key, reading in model_readings(models).items():
        values[key] = slot({key: reading}, key, read_only=True)
    account, preferences, memory = sources[ACCOUNT], sources[PREFERENCES], sources[MEMORY]
    voice = (speech or {}).get("speechVoice") or (speech or {}).get("defaultVoice")
    voice_name = next((item.get("name") for item in (speech or {}).get("voices") or []
                       if item.get("id") == voice and item.get("name")), voice)
    values.update(
        voice=slot({"voice": voice_name}, "voice", read_only=True),
        sensitiveMemory=slot(memory, "sensitive", read_only=True),
        computerUse=slot(computer, "enabled", read_only=True),
        keptOut=slot(computer, "keptOut", read_only=True),
        usageData=slot(account, "usageData", read_only=True),
        traces=slot(account, "traces", read_only=True),
        localFilesEnabled=slot(preferences, "localFilesEnabled", read_only=True),
    )
    return {"label": "Account settings", "access": "editable", "revision": revision, "values": values}


class SettingsCommands:
    def __init__(self, native):
        self.native = native
        self.lock = asyncio.Lock()

    async def handle(self, _connection, params):
        args = params.get("arguments") or {}
        changes = args.get("changes")
        if (params.get("operation") != "update" or params.get("target") != "nod~account"
                or not isinstance(changes, dict) or len(changes) != 1):
            raise RpcError(INVALID_PARAMS, "Choose one setting in Nod.")
        key, value = next(iter(changes.items()))
        binding = WRITABLE.get(key)
        if binding is None or not binding[2](value):
            raise RpcError(INVALID_PARAMS, "Choose a valid value for this setting.")
        path, field, _ = binding

        async def read(resource):
            return await self.native.request("GET", resource)

        async with self.lock:
            try:
                values, revision, _ = await writable_settings(read)
                if revision != args.get("revision"):
                    raise RpcError(INVALID_PARAMS, "Settings changed in Nod. Refresh and try again.", {"status": 409})
                if values[key]["state"] == "unavailable":
                    raise RpcError(INVALID_PARAMS, "This setting is unavailable.")
                await self.native.request("PATCH", path, {field: value})
            except NodError as exc:
                raise RpcError(INVALID_PARAMS, str(exc), {"status": exc.status or 504}) from exc
        return {"saved": True}
