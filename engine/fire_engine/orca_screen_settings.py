"""Orca's screen surfaces, host preferences and native-shell data."""

from __future__ import annotations

import asyncio
import json
from functools import lru_cache
from pathlib import Path
from urllib.parse import quote

from fastapi import Request
from fastapi.responses import JSONResponse, StreamingResponse

from fire_engine import orca_world

CONTRACT = Path(__file__).resolve().parents[2] / "packages" / "saint-elmo-contract" / "world"
KEYBINDINGS = CONTRACT / "orca-1.4.301" / "keybindings.json"
CALLS = "/api/orca/world-calls/"
STREAMS = "/api/orca/world-stream/"
STANDARD_BODY_LIMIT = 64 * 1024
KINDS = {
    "machine": "Machine",
    "credentialStatus": "CredentialStatus",
    "skillCatalog": "SkillCatalog",
    "skill": "Skill",
    "mobileRelay": "MobileRelay",
    "screen": "Screen",
    "screenHost": "ScreenHost",
    "browserProfile": "BrowserProfile",
    "workspacePort": "WorkspacePort",
    "speechModel": "SpeechModel",
    "appSettings": "AppSettings",
    "keybinding": "Keybinding",
    "hostStatus": "HostStatus",
    "hostNotice": "HostNotice",
}
# Host-wide inventories, credential status and skill discovery are explicit owner reads.
EXPLICIT_KINDS = {"workspacePort", "hostNotice", "credentialStatus", "skillCatalog", "skill", "machine", "mobileRelay"}
MAX_CALL_BODY = 1024 * 1024
MAX_NATIVE_CHUNKS = {"clipboard.appendImageUploadChunk", "clipboard.saveImageAsTempFile", "speech.dictation.chunk", "skills.uploadChunk"}
STREAM_CONTROLS = {
    "browser.screencast.ack", "browser.screencast.unsubscribe", "notifications.unsubscribe",
    "accounts.unsubscribe", "runtime.clientEvents.unsubscribe",
}
MISSING = object()
DESKTOP_PROFILE_FIELDS = {
    "showGitIgnoredFiles": bool,
    "primarySelectionMiddleClickPaste": bool,
    "editorAutoSave": bool,
    "editorAutoSaveDelayMs": int,
    "richMarkdownSpellcheckEnabled": bool,
    "markdownReviewToolsEnabled": bool,
    "diffDefaultView": str,
    "combinedDiffFileTreeVisibleByDefault": bool,
    "diffWordWrap": bool,
    "diffShowWhitespace": bool,
    "diffCollapseUnchangedRegions": bool,
    "pluginAppThemeLight": (str, type(None)),
    "pluginAppThemeDark": (str, type(None)),
    "pluginIconTheme": (str, type(None)),
    "uiLanguage": str,
    "windowMaterial": str,
    "windowBackgroundBlur": bool,
    "minimizeToTrayOnClose": bool,
    "showMenuBarIcon": bool,
    "floatingTerminalEnabled": bool,
    "floatingTerminalCwd": str,
    "floatingTerminalTriggerLocation": str,
    "experimentalAgentDashboardPopout": bool,
    "experimentalAgentDashboardMode": str,
    "computerAwakeMode": str,
    "keepComputerAwakeWhileAgentsRun": bool,
    "updateDelayDays": int,
    "terminalFontFamily": str,
    "terminalFontSize": int,
    "terminalFontWeight": int,
    "terminalFontWeightBold": int,
    "terminalLineHeight": (int, float),
    "terminalLigatures": str,
    "terminalUseSeparateLightTheme": bool,
    "terminalThemeLight": str,
    "terminalThemeDark": str,
    "terminalDividerColorLight": str,
    "terminalDividerColorDark": str,
    "terminalBackgroundOpacity": (int, float),
    "terminalPaddingX": int,
    "terminalPaddingY": int,
    "terminalMouseHideWhileTyping": bool,
    "terminalCursorStyle": str,
    "terminalCursorBlink": bool,
    "terminalCursorOpacity": (int, float),
    "terminalInactivePaneOpacity": (int, float),
    "terminalDividerThicknessPx": int,
    "terminalGpuAcceleration": str,
    "terminalInlineImages": bool,
    "terminalScrollSensitivity": (int, float),
    "terminalFastScrollSensitivity": (int, float),
    "terminalTuiScrollSensitivity": (int, float),
    "terminalRightClickToPaste": bool,
    "terminalFocusFollowsMouse": bool,
    "terminalClipboardOnSelect": bool,
    "terminalAllowOsc52Clipboard": bool,
    "terminalScrollbackRows": int,
    "terminalWordSeparator": str,
    "terminalMacOptionAsAlt": str,
    "skipDeleteWorktreeConfirm": bool,
    "skipDeleteAutomationConfirm": bool,
    "skipDeleteArtifactConfirm": bool,
    "machineName": str,
    "showMobileButton": bool,
    "mobilePairingConnectionMode": str,
    "mobilePairingCustomAddress": (str, type(None)),
    "wslHostOfferDismissed": bool,
    "nestWorkspaces": bool,
    "artifactSharingEnabled": bool,
}


async def desktop_preferences(rpc) -> dict:
    from fire_engine.home_sections import orca_profile_documents
    from fire_engine.open_in_apps import native_apps

    documents = await asyncio.to_thread(orca_profile_documents, getattr(rpc, "runtime_json", None), "settings", "ui")
    settings = documents.get("settings")
    values = {}
    ui = documents.get("ui")
    channel = ui.get("releaseChannelOverride") if isinstance(ui, dict) else None
    if channel in ("stable", "rc", "hourly", "daily", "adhoc"):
        values["releaseChannel"] = channel
    if not isinstance(settings, dict):
        return values
    for key, expected in DESKTOP_PROFILE_FIELDS.items():
        value = settings.get(key)
        if key in settings and type(value) in (expected if isinstance(expected, tuple) else (expected,)):
            values[key] = value
    ui = documents.get("ui")
    if isinstance(ui, dict) and isinstance(ui.get("statusBarItems"), list):
        values["statusBarItems"] = [item for item in ui["statusBarItems"] if isinstance(item, str)]
    colors = {
        "foreground", "background", "cursor", "cursorAccent", "selectionBackground", "selectionForeground", "bold",
        "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white", "brightBlack", "brightRed",
        "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
    }
    def color_values(palette: dict) -> dict:
        return {key: value for key, value in palette.items() if key in colors and isinstance(value, str)}

    for slot in ("terminalColorOverrides", "terminalColorOverridesLight"):
        if isinstance(palette := settings.get(slot), dict):
            values[slot] = color_values(palette)
    appearance = settings.get("nativeChatAppearance")
    if isinstance(appearance, dict) and isinstance(matching := appearance.get("matchTerminalInterface"), bool):
        values["nativeChatAppearance"] = {"matchTerminalInterface": matching}
    custom_themes = settings.get("terminalCustomThemes")
    if isinstance(custom_themes, list):
        values["terminalCustomThemes"] = [
            {
                **{key: theme[key] for key in ("id", "name", "mode", "source") if isinstance(theme.get(key), str)},
                **({"terminal": color_values(theme["terminal"])} if isinstance(theme.get("terminal"), dict) else {}),
            }
            for theme in custom_themes if isinstance(theme, dict) and isinstance(theme.get("id"), str)
        ]
    addresses = settings.get("mobilePairingCustomAddresses")
    if isinstance(addresses, list) and all(isinstance(address, str) for address in addresses):
        values["mobilePairingCustomAddresses"] = addresses
    if (applications := native_apps(settings.get("openInApplications"))) is not None:
        values["openInApplications"] = applications
    return values



def redact_result(method: str, result):
    if method in {"settings.get", "settings.update"} and isinstance(result, dict):
        settings = result.get("settings")
        if isinstance(settings, dict):
            # The launch settings include the names. Neither discovery nor readback
            # sends the saved environment values.
            return {**result, "settings": {key: value for key, value in settings.items() if key != "agentDefaultEnv"}}
    return result


def project(result, spec: dict, *, screen_app: str | None = None) -> list[dict]:
    """Project a native result using the fields documented in its family."""
    records = spec["records"]["result"]
    if records.endswith("[]"):
        rows = result if records == "[]" else result.get(records[:-2]) if isinstance(result, dict) else None
    else:
        rows = [result if not records else result.get(records)] if isinstance(result, dict) else []
    entities = []
    for row in rows if isinstance(rows, list) else []:
        if not isinstance(row, dict):
            continue
        entity = dict(spec.get("const", {}))
        for field, path in spec["fields"].items():
            value = row
            for key in path.split("."):
                value = value.get(key, MISSING) if isinstance(value, dict) else MISSING
            if value is MISSING or (value is None and not spec.get("keepNull")):
                continue
            parent, _, leaf = field.rpartition(".")
            if parent:
                entity.setdefault(parent, {})[leaf] = value
            else:
                entity[leaf] = value
        if spec.get("screenApp") and screen_app:
            window_id = entity.get("windowId")
            selector = f"id:{window_id}" if window_id is not None else f"index:{entity.get('index')}"
            if window_id is not None or entity.get("index") is not None:
                entity["id"] = f"desktop:{quote(screen_app, safe='')}:{selector}"
                entity["appSelector"] = screen_app
        elif entity.get("id") and spec.get("idPrefix"):
            entity["id"] = spec["idPrefix"] + str(entity["id"])
        if entity.get("kind") == "browser" and entity.get("title") == "about:blank":
            entity.pop("title")
        if entity.get("id"):
            entities.append(entity)
    return entities


@lru_cache(maxsize=1)
def keybindings() -> dict:
    return json.loads(KEYBINDINGS.read_text())


async def snapshot(app, kinds: set[str] | None, at: int, projections: list[tuple[str, dict]],
                   *, screen_app: str | None = None, workspace: str | None = None,
                   refresh: bool = False) -> tuple[list, list]:
    entities, failures = [], []
    rpc = orca_world.rpc_for(app)

    def add(kind: str, entity: dict, method: str, runtime_id: str | None = None) -> None:
        source = ({"via": "engine", "name": "GET /api/world", "at": at} if kind == "keybinding"
                  else orca_world.source(method, at, runtime_id))
        entity = {**entity, "source": source}
        entities.append({"ref": {"home": entity["home"], "kind": kind, "id": str(entity["id"])}, "entity": entity})

    if kinds is None or "keybinding" in kinds:
        for binding in keybindings()["keybindings"]:
            add("keybinding", {"home": "orca", **binding}, "orca-1.4.301/keybindings.json")
    if rpc is not None and kinds is not None and "appSettings" in kinds:
        values = await desktop_preferences(rpc)
        if values:
            entity = {"id": "desktop-profile", "home": "orca", "scope": "desktop-profile", "values": values,
                      "source": {"via": "engine", "name": "GET /api/world", "at": at}}
            entities.append({"ref": {"home": "orca", "kind": "appSettings", "id": entity["id"]}, "entity": entity})
    if rpc is None and kinds is None:
        return entities, failures
    selected = set(KINDS) - EXPLICIT_KINDS if kinds is None else kinds
    wanted = [(kind, spec) for kind, spec in projections if kind in selected and (screen_app or not spec.get("screenApp"))]
    reads = {spec["stream"]: ({"app": screen_app} if spec.get("screenApp") else spec.get("arguments", {}))
             for _, spec in wanted}
    if "skills.discover" in reads:
        reads["skills.discover"] = {**({"worktreeId": workspace.removeprefix("id:")} if workspace else {}),
                                    **({"refresh": True} if refresh else {})}
    if workspace and "workspacePorts.scan" in reads:
        selector = workspace if workspace.startswith(("id:", "folder:")) else f"id:{workspace}"
        reads["workspacePorts.scan"] = {"worktree": selector}

    async def read(method: str, params: dict):
        if method == "workspacePorts.scan" and "worktree" in params:
            method = "workspacePorts.scanHost"
        try:
            result, runtime_id = await orca_world.call(rpc, method, params, timeout=5)
        except orca_world.CallFailed as exc:
            failures.append({"home": "orca", "source": method, "status": exc.status, "reason": str(exc)[:400],
                             **({"homeCode": exc.home_code} if exc.home_code else {})})
            return None, None
        return redact_result(method, result), runtime_id

    results = dict(zip(reads, await asyncio.gather(*(read(method, params) for method, params in reads.items()))))
    for kind, spec in wanted:
        method = spec["stream"]
        result, runtime_id = results[method]
        if result is not None:
            for entity in project(result, spec, screen_app=screen_app):
                if kind == "skill" and workspace:
                    entity["workspace"] = workspace  # the one it was looked up from: a project's skill is found only there
                add(kind, entity, method, runtime_id)
    return entities, failures


async def arguments(request: Request, limit: int) -> dict | None:
    raw = await request.body()
    if len(raw) > limit:
        return None
    try:
        body = json.loads(raw or b"{}")
    except ValueError:
        return None
    return body if isinstance(body, dict) else None


def mount(app, commands, agent_refused) -> None:
    @app.post(CALLS + "{name}")
    async def world_call(name: str, request: Request):
        entry = commands().get(name)
        if entry is None or entry.get("engine") != "POST " + CALLS + name:
            return JSONResponse({"error": "Unknown Orca command."}, status_code=404)
        if "authorization" in request.headers and agent_refused(entry):
            return JSONResponse({"error": "This Orca command requires the owner's session."}, status_code=403)
        method = entry.get("orca", {}).get("method")
        limit = MAX_CALL_BODY if method in MAX_NATIVE_CHUNKS else STANDARD_BODY_LIMIT
        params = await arguments(request, limit)
        if not isinstance(params, dict):
            return JSONResponse({"error": "Orca arguments must be a JSON object within the request size limit."},
                                status_code=400)
        if name == "runtime.clientEvents.subscribe" and params.get("browserHostRequests"):
            return JSONResponse({"error": "Browser host requests require an attached desktop renderer."}, status_code=400)
        if name == "settings.keybindings":
            return JSONResponse(keybindings())
        if entry.get("subscribe"):
            from fire_engine import orca_live

            live = orca_live.hub()
            if live is None or not live.connected:
                return JSONResponse({"error": "Orca's paired live connection is unavailable."}, status_code=503)
            return JSONResponse({"subscribe": entry["subscribe"], "arguments": params})
        if method in STREAM_CONTROLS:
            from fire_engine import orca_live
            live = orca_live.hub()
            if live is None:
                status, result = 503, {"code": "not_supported", "error": "Orca's paired live connection is off."}
            else:
                status, result = await live.world_stream_control(method, params)
            return JSONResponse(result, status_code=status)
        return JSONResponse({"error": "Unknown Orca command."}, status_code=404)

    @app.post(STREAMS + "{name}")
    async def world_stream(name: str, request: Request):
        from fire_engine import orca_live

        entry = commands().get(name)
        if entry is None or not entry.get("subscribe") or name not in orca_live.WORLD_STREAMS:
            return JSONResponse({"error": "Unknown Orca stream."}, status_code=404)
        if "authorization" in request.headers and agent_refused(entry):
            return JSONResponse({"error": "This Orca stream requires the owner's session."}, status_code=403)
        params = await arguments(request, STANDARD_BODY_LIMIT)
        if not isinstance(params, dict):
            return JSONResponse({"error": "Orca stream arguments must be an object within the request size limit."},
                                status_code=400)
        if name == "runtime.clientEvents.subscribe" and params.get("browserHostRequests"):
            return JSONResponse({"error": "Browser host requests require an attached desktop renderer."}, status_code=400)
        live = orca_live.hub()
        if live is None or not live.connected:
            return JSONResponse({"error": "Orca's paired live connection is unavailable."}, status_code=503)
        if len(live.world_watchers) >= orca_live.MAX_WORLD_STREAMS:
            return JSONResponse({"error": "Too many open Orca streams."}, status_code=429)
        key, queue = live.watch_world_stream(name, params)

        async def stream():
            try:
                while True:
                    try:
                        frame = await asyncio.wait_for(queue.get(), orca_live.SSE_KEEPALIVE_S)
                    except TimeoutError:
                        if await request.is_disconnected():
                            return
                        yield b": keepalive\n\n"
                        continue
                    yield orca_live._sse({k: v for k, v in frame.items() if k != "key"})
                    if frame.get("t") in ("down", "close"):
                        return
            finally:
                live.unwatch_world_stream(key)

        return StreamingResponse(stream(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
