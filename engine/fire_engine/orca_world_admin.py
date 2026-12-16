"""Headless Orca administration behind the world and command routes."""

from __future__ import annotations

import asyncio
import json
import uuid
from functools import lru_cache

from fire_engine import orca_live, orca_world
from fire_engine.orca_rpc import OrcaUnavailable


# Classify RPCs here as well as in the contract. A catalog typo must never
# turn an owner mutation into a read for a caller with an agent token.
READ_METHODS = frozenset({
    "worktree.ps", "worktree.list", "worktree.listRetiredNames", "worktree.detectedList",
    "worktree.lineageList", "worktree.resolveCallerParent", "worktree.show", "worktree.resolvePrBase",
    "worktree.resolveMrBase", "folderWorkspace.list", "folderWorkspace.getPathStatus",
    "repo.list", "repo.sparsePresets", "repo.gitAvailable", "repo.checkCloneTarget", "repo.show",
    "repo.baseRefDefault", "repo.searchRefs", "repo.hooks", "repo.hooksCheck", "repo.setupScriptImports",
    "repo.issueCommandRead", "project.list", "projectGroup.list", "projectGroup.scanNested",
    "projectHostSetup.list", "aiVault.searchSessions", "aiVault.searchStatus",
    "aiVault.resolveSessionTitles", "aiVault.listSessions", "orchestration.callerShow",
    "orchestration.sessionAddress", "orchestration.partyLocation", "orchestration.gateList",
    "orchestration.federationFleetSnapshot", "orchestration.federationShow", "orchestration.federationRead",
    "orchestration.federationReadOutput", "orchestration.federationPull", "orchestration.workerShow",
    "orchestration.workerRead", "orchestration.workerList", "orchestration.inbox", "orchestration.taskList",
    "orchestration.dispatchShow", "orchestration.requestShow", "orchestration.runCurrent",
    "orchestration.runList", "orchestration.runShow",
})
WRITE_METHODS = frozenset({
    "worktree.adoptProvisionedRoot", "worktree.set", "worktree.sleep", "worktree.teardownMissingTerminals",
    "worktree.runApprovedSetup", "worktree.activate", "worktree.create", "worktree.prefetchCreateBase",
    "worktree.persistSortOrder", "worktree.rm", "worktree.forceDeleteBranch", "agentSession.sleepWorkspace",
    "folderWorkspace.create", "folderWorkspace.update", "folderWorkspace.delete", "repo.saveSparsePreset",
    "repo.add", "repo.addRemote", "repo.create", "repo.clone", "repo.update", "repo.rm", "repo.reorder",
    "repo.setBaseRef", "repo.issueCommandWrite", "project.update", "projectGroup.create",
    "projectGroup.update", "projectGroup.delete", "projectGroup.moveProject", "projectGroup.importNested",
    "projectHostSetup.create", "projectHostSetup.setupExistingFolder", "projectHostSetup.clone",
    "projectHostSetup.update", "projectHostSetup.delete", "aiVault.setSearchEnabled",
    "aiVault.prepareSessionResume", "aiVault.deleteSession", "orchestration.partyOpen",
    "orchestration.reset", "orchestration.gateCreate", "orchestration.gateResolve",
    "orchestration.federationRelease", "orchestration.federationRetain", "orchestration.federationStop",
    "orchestration.federationAck", "orchestration.federationImport", "orchestration.federationAttachStart",
    "orchestration.workerAbandon", "orchestration.workerAutoClose", "orchestration.workerKeepOpen",
    "orchestration.workerTerminalUserInput", "orchestration.workerChatTouch", "orchestration.workerRelease",
    "orchestration.workerRetain", "orchestration.workerStop", "orchestration.workerStart",
    "orchestration.ask", "orchestration.check", "orchestration.taskCreate", "orchestration.taskUpdate",
    "orchestration.reply", "orchestration.send", "orchestration.dispatch", "orchestration.runCreate",
    "orchestration.runUse",
})

FAMILY_NAMES = ("workspaces", "history", "orchestration")
DIRECT_ROUTE = "POST /api/commands"
KINDS = {
    "repo": "Repo", "project": "Project", "workspace": "Workspace", "projectGroup": "ProjectGroup",
    "projectHostSetup": "ProjectHostSetup", "workspaceProcess": "WorkspaceProcess",
    "workspaceLineage": "WorkspaceLineage", "sparsePreset": "SparsePreset",
    "retiredWorkspaceNames": "RetiredWorkspaceNames", "vaultRecord": "VaultRecord",
    "vaultSearchIndex": "VaultSearchIndex", "vaultSearchHit": "VaultSearchHit",
    "run": "Run", "task": "Task", "dispatch": "Dispatch", "worker": "Worker",
    "message": "Message", "gate": "Gate", "crew": "Crew", "party": "Party",
    "federationWorker": "FederationWorker", "orchestrationReceipt": "OrchestrationReceipt",
}
# Each source projects through its family's from.fields mapping. Top-level
# reads can run in parallel. The remaining reads use IDs from these catalogs.
CATALOGS = {
    "worktree.list": {"workspace"}, "folderWorkspace.list": {"workspace"}, "repo.list": {"repo"},
    "project.list": {"project"}, "projectGroup.list": {"projectGroup"},
    "projectHostSetup.list": {"projectHostSetup"}, "worktree.ps": {"workspaceProcess"},
    "worktree.lineageList": {"workspaceLineage"}, "aiVault.listSessions": {"vaultRecord"},
    "aiVault.searchStatus": {"vaultSearchIndex"}, "orchestration.runList": {"run"},
    "orchestration.workerList": {"worker", "dispatch"}, "orchestration.inbox": {"message"},
}
_MISSING = object()
def is_direct(entry: dict) -> bool:
    return entry.get("orcaCall") and entry["engine"] == DIRECT_ROUTE and entry["family"] in FAMILY_NAMES


def method_for(entry: dict) -> str | None:
    if not is_direct(entry) or entry["authority"] != "home":
        return None
    method = entry.get("orca", {}).get("method")
    allowed = READ_METHODS if entry["effect"] == "read" else WRITE_METHODS
    return method if method in allowed else None


def rpc_for(app):
    # A door explicitly fenced to selected chats cannot use the host-wide APIs.
    lane = getattr(app.state, "lane", None)
    return None if getattr(lane, "allowed", None) is not None else orca_world.rpc_for(app)


async def call(rpc, method: str, params: dict, *, operation_id: str | None = None) -> tuple[object, str | None]:
    if method == "aiVault.setSearchEnabled":
        live = orca_live.hub()
        home = getattr(rpc, "home", None)
        if rpc is None or live is None or not live.connected or (home is not None and home.quiet()):
            raise orca_world.CallFailed("Changing Vault search consent requires a paired Orca connection.",
                                        code="not_supported", status=503)
        try:
            return orca_world.parse_frame(await live.set_vault_search(params))
        except OrcaUnavailable as exc:
            raise orca_world.CallFailed(str(exc), code="outcome_unknown", status=504) from exc

    writes = method in WRITE_METHODS
    envelope = {}
    if writes and method.startswith("orchestration."):
        request_id = operation_id or str(uuid.uuid4())
        envelope = {"orchestration_contract_version": 1, "orchestration_request_id": request_id}
    try:
        result, runtime_id = await orca_world.call(rpc, method, params, timeout=25 if writes else 8,
                                                  writes=writes, **envelope)
    except orca_world.CallFailed as exc:
        if exc.code == "outcome_unknown" and envelope:
            exc.view = {"requestId": request_id}
        raise
    # Dispatch context includes server-side credential verifiers on some Orca paths.
    if method == "orchestration.dispatchShow" and isinstance(result, dict) and isinstance(result.get("dispatch"), dict):
        result = {**result, "dispatch": {key: value for key, value in result["dispatch"].items()
                                       if key not in ("launch_token_hash", "capability_hash")}}
    return result, runtime_id


def path_value(value, path: str, default=None):
    for key in path.split(".") if path else ():
        if not isinstance(value, dict) or key not in value:
            return default
        value = value[key]
    return value


@lru_cache(maxsize=1)
def _projections(folder) -> dict[str, list[tuple[str, dict]]]:
    by_method: dict[str, list[tuple[str, dict]]] = {}
    kinds = {name: kind for kind, name in KINDS.items()}
    for family in FAMILY_NAMES:
        for entity in json.loads((folder / f"{family}.json").read_text())["entities"]:
            kind = kinds.get(entity["name"])
            if not kind:
                continue
            for spec in entity.get("from", []):
                if "result" in spec["records"]:
                    by_method.setdefault(spec["stream"], []).append((kind, spec))
    return by_method


def _rows(result, path: str) -> list[dict]:
    if path.endswith("[]"):
        value = path_value(result, path[:-2])
        return [row for row in value if isinstance(row, dict)] if isinstance(value, list) else []
    value = path_value(result, path)
    return [value] if isinstance(value, dict) else []


def _json_array(value) -> list[str] | None:
    try:
        decoded = json.loads(value)
    except (TypeError, ValueError):
        return None
    return decoded if isinstance(decoded, list) and all(isinstance(v, str) for v in decoded) else None


def _entity(kind, row, spec, source, params) -> dict | None:
    raw = {k: v for k, v in row.items() if k not in spec.get("ignore", [])}
    entity = {**spec.get("const", {}), "raw": raw, "source": source}
    for field, path in spec["fields"].items():
        value = path_value(row, path, _MISSING)
        if value is _MISSING:
            continue
        if "." in field:
            parent, child = field.split(".", 1)
            entity.setdefault(parent, {})[child] = value
        else:
            entity[field] = value
    if kind == "workspace":
        if row.get("removalError") and not row.get("removing"):
            entity["removalFailed"] = True
        entity.setdefault("name", entity.get("path") or entity.get("id"))
        if not entity.get("id"):
            return None
        if entity.get("kind") == "folder":
            entity["id"] = "folder:" + entity["id"]
            entity["project"] = "group:" + entity["group"] if entity.get("group") else "other"
        elif not entity.get("project") or entity["project"] == "other":
            entity["project"] = "repo:" + entity["repo"] if entity.get("repo") else "other"
    elif kind == "projectGroup":
        from fire_engine.workspace_sidebar import local_workspace

        entity["hasLocalFolder"] = bool(row.get("parentPath")) and local_workspace(row)
    elif kind == "task" and (deps := _json_array(entity.get("depsJson"))) is not None:
        entity["deps"] = deps
    elif kind == "gate" and (options := _json_array(entity.get("optionsJson"))) is not None:
        entity["options"] = options
    elif kind == "retiredWorkspaceNames":
        entity["id"] = params["repo"].removeprefix("id:")
    elif kind == "party":
        entity["id"] = params["address"]
    elif kind == "vaultSearchHit":
        entity["id"] = json.dumps([row.get("executionHostId") or "local", row.get("agent"), row.get("sessionId"),
                                   path_value(row, "source.filePath")], separators=(",", ":"))
    return entity if isinstance(entity.get("id"), str) and entity["id"] else None


def mark_folder_attachments(entries: list[dict], folder: str) -> None:
    from fire_engine.orca_checks import attached_worktrees

    owner = next((row["entity"]["raw"] for row in entries
                  if row["ref"]["kind"] == "workspace" and row["ref"]["id"] == folder), None)
    if owner is None:
        return
    lineage = next((row["entity"] for row in entries if row["ref"]["kind"] == "workspaceLineage"), {})
    worktrees = [row["entity"] for row in entries
                 if row["ref"]["kind"] == "workspace" and row["entity"]["source"]["name"] == "worktree.list"]
    members = {item["id"] for item in attached_worktrees([row["raw"] for row in worktrees], lineage, owner)}
    for worktree in worktrees:
        if worktree["id"] in members:
            worktree["attachedTo"] = folder


def merge(entries: list[dict], admin: list[dict]) -> list[dict]:
    """Merge typed fields at the same Ref and preserve the tree's panel-only facts."""
    by_ref = {(row["ref"]["kind"], row["ref"]["home"], row["ref"]["id"]): row for row in entries}
    for row in admin:
        ref, new = row["ref"], row["entity"]
        key = (ref["kind"], ref["home"], ref["id"])
        if key in by_ref:
            old = by_ref[key]["entity"]
            if "flags" in new:
                new["flags"] = {**old.get("flags", {}), **new["flags"]}
            if isinstance(old.get("raw"), dict) and isinstance(new.get("raw"), dict):
                new["raw"] = {**old["raw"], **new["raw"]}
            if ref["kind"] == "workspace":
                if new.get("project") == "other":
                    new["project"] = old["project"]
                if old.get("kind") == "folder":
                    new["kind"] = "folder"
            row = {"ref": ref, "entity": {**old, **new}}
        by_ref[key] = row
    return list(by_ref.values())


async def snapshot(rpc, folder, wants, at: int, *, scope: dict) -> tuple[list[dict], list[dict]]:
    projections = _projections(folder)
    entries: list[dict] = []
    unavailable: list[dict] = []
    reads = asyncio.Semaphore(8)

    async def collect(method, params):
        try:
            async with reads:
                result, runtime_id = await call(rpc, method, params)
        except orca_world.CallFailed as exc:
            unavailable.append({"home": "orca", "source": method, "status": exc.status, "reason": str(exc)[:400],
                                **({"arguments": params} if params else {})})
            return {}
        if method == "aiVault.searchSessions" and isinstance(result, dict) and result.get("kind") != "results":
            unavailable.append({"home": "orca", "source": method, "status": 503,
                                "reason": result.get("reason") or result.get("kind") or "Search unavailable"})
            return result
        src = {"via": "orca-call", "name": method, "at": at}
        if isinstance(runtime_id, str):
            src["runtimeId"] = runtime_id
        for kind, spec in projections.get(method, []):
            if not wants(kind):
                continue
            for row in _rows(result, spec["records"]["result"]):
                entity = _entity(kind, row, spec, src, params)
                if entity is not None:
                    entries.append({"ref": {"home": "orca", "kind": kind, "id": entity["id"]}, "entity": entity})
        return result if isinstance(result, dict) else {}

    run = scope.get("run")
    repo = (scope.get("repo") or "").removeprefix("id:")
    catalog = {}
    for method, kinds in CATALOGS.items():
        if any(wants(kind) for kind in kinds):
            params = {}
            if method == "orchestration.workerList" and run:
                params = {"run": run}
            if method == "orchestration.runList" and run:
                method, params = "orchestration.runShow", {"id": run}
            if method == "orchestration.inbox" and scope.get("party"):
                params = {"terminal": scope["party"]}
            if method == "repo.list" and repo:
                method, params = "repo.show", {"repo": "id:" + repo}
            if method == "worktree.list" and repo:
                params = {"repo": "id:" + repo}
            if method == "aiVault.listSessions" and scope.get("scopePaths"):
                params = {"scopePaths": list(scope["scopePaths"]), "scopeOnly": True}
            catalog[method] = params

    if wants("task") or wants("gate") or wants("dispatch"):
        if not run:
            catalog.setdefault("orchestration.runList", {})
    if wants("sparsePreset") or wants("retiredWorkspaceNames"):
        if not repo:
            catalog.setdefault("repo.list", {})

    results = dict(zip(catalog, await asyncio.gather(*(collect(method, params) for method, params in catalog.items()))))
    runs = [run] if run else [r["id"] for r in _rows(results.get("orchestration.runList"), "runs[]") if r.get("id")]
    repos = [repo] if repo else [r["id"] for r in _rows(results.get("repo.list"), "repos[]") if r.get("id")]
    party = scope.get("party")
    run_caller = {"callerTerminalHandle": party} if party else {}
    gate_caller = {"from": party} if party else {}
    scoped = []
    if party and wants("party"):
        scoped.append(("orchestration.partyLocation", {"address": party}))
    if repo and wants("workspace"):
        scoped.append(("worktree.detectedList", {"repo": "id:" + repo}))
    if scope.get("query") and wants("vaultSearchHit"):
        scoped.append(("aiVault.searchSessions", {"query": scope["query"]}))
    if scope.get("receipt") and wants("orchestrationReceipt"):
        scoped.append(("orchestration.requestShow", {"request": scope["receipt"]}))
    if wants("gate"):
        scoped.extend(("orchestration.gateList", {"run": run_id, **gate_caller}) for run_id in runs)
    if wants("sparsePreset"):
        scoped.extend(("repo.sparsePresets", {"repo": "id:" + repo_id}) for repo_id in repos)
    if wants("retiredWorkspaceNames"):
        scoped.extend(("worktree.listRetiredNames", {"repo": "id:" + repo_id}) for repo_id in repos)
    task_lists, _ = await asyncio.gather(
        asyncio.gather(*(collect("orchestration.taskList", {"run": run_id, **run_caller})
                         for run_id in runs if wants("task") or wants("dispatch"))),
        asyncio.gather(*(collect(method, params) for method, params in scoped)),
    )
    if wants("dispatch"):
        await asyncio.gather(*(collect("orchestration.dispatchShow", {"task": task["id"]})
                               for result in task_lists for task in _rows(result, "tasks[]")
                               if task.get("dispatch_id") and task.get("id")))
    if scope.get("dispatch"):
        dispatch = scope["dispatch"]
        if wants("worker") or wants("dispatch"):
            await collect("orchestration.workerShow", {"dispatch": dispatch})
        if wants("federationWorker"):
            await collect("orchestration.federationShow", {"dispatchId": dispatch})
    return entries, unavailable
