"""Hermes' profiles, chats and inventory in Fire: its chats on its own gateway, or its ACP where it has none."""
import asyncio
from contextlib import aclosing, suppress
import json
import logging
import os
from pathlib import Path
from secrets import token_urlsafe
import sqlite3
import sys
from time import monotonic
from urllib.parse import quote, unquote

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from fire_engine import mcp_inventory, mcp_registration
from fire_engine.acp_home import main, started
from fire_engine.cli_launch import launch
from fire_engine.homes.supervisor import chat_id
from fire_engine.store_watch import OpenFileChanges, store_changes
from saint_elmo_kit import schedule_form
from saint_elmo_kit.host import RpcError, INVALID_PARAMS
from saint_elmo_kit.plain_error import app_reason
from catalogue import PAGE_SIZE, browse, download, install_offer
from gateway_client import MODELS_KEPT_S, HermesClient
from hermes_mcp import native_config, selected_profile, valid_name
from hermes_schema import hermes_form
from hermes_settings import settings_rows
import hermes_usage
import native_python
from live_chats import GatewayChats
from world import (BLUEPRINT_PREFIX, JOB_PREFIX, KANBAN_KINDS, artifact_rows, blueprint_rows, capability_rows, capability_target, children_for, cron_runs, data_root,
                   inventory, job_target, kanban_arguments, kanban_target, messaging_rows, profile_folder, profile_rows,
                   project_tree_rows, row, search_rows, session_navigation_rows, skill_target)


#: How long a chat that opens, or ends a turn, waits for its helpers' rows.
CHILDREN_S = 1.0
CRON_OPERATIONS = {"schedule", "setEnabled", "remove", "trigger", "runs", "instantiate"}


class HermesHome(GatewayChats):
    def __init__(self, host, *args, **kwargs):
        self.data_root = data_root()
        self.child_state = {}
        super().__init__(host, *args, **kwargs)
        self.child_lock = asyncio.Lock()
        host.requests["x-saint-elmo/world"] = self.read_inventory
        host.requests["x-saint-elmo/cron"] = self.cron
        host.requests["x-saint-elmo/kanban"] = self.kanban
        host.requests["x-saint-elmo/settings"] = self.settings
        host.requests["x-saint-elmo/capability"] = self.capability
        host.requests["x-saint-elmo/profile"] = self.profile_detail
        host.requests[mcp_registration.NATIVE_METHOD] = self.register_mcp
        self.settings_lock = asyncio.Lock()
        self.settings_schema = None
        self.settings_model_lists = {}
        self.native_runtime = None
        self.native_runtime_lock = asyncio.Lock()
        self.capability_reviews = {}
        self.catalogues = {}
        self.catalogue_locks = {"skills": asyncio.Lock(), "plugins": asyncio.Lock()}

    def profiles(self):
        return {lane.key or "default": lane.name for lane in self.lanes.values() if lane.alive}

    async def native_program(self):
        async with self.native_runtime_lock:
            if self.native_runtime:
                return self.native_runtime
            if brought := await asyncio.to_thread(native_python.brought, os.environ["HERMES_CLI"]):
                self.native_runtime = brought
                return brought
            argv, env = launch([os.environ["HERMES_CLI"], "--print-runtime-command"],
                               {**os.environ, "HERMES_HOME": str(self.data_root)})
            proc = await asyncio.create_subprocess_exec(*argv, env=env, stdout=asyncio.subprocess.PIPE,
                                                        stderr=asyncio.subprocess.DEVNULL)
            try:
                stdout, _ = await asyncio.wait_for(proc.communicate(), 10)
            finally:
                if proc.returncode is None:
                    proc.kill()
                    await proc.wait()
            try:
                native = json.loads(stdout)
            except ValueError:  # a Hermes from pip has no launcher of its own to answer this
                self.native_runtime = await native_python.runtime(argv[0])
                return self.native_runtime
            entry = "runpy.run_module('hermes_cli.main', run_name='__main__', alter_sys=True)"
            if (proc.returncode or not isinstance(native, list) or len(native) != 4
                    or not all(isinstance(arg, str) for arg in native) or native[1:3] != ["-I", "-c"]
                    or not Path(native[0]).is_absolute() or not native[-1].endswith(entry)):
                raise OSError("Hermes did not report a usable runtime.")
            # The scripts ship as source inside Fire's payload: Hermes's Python (isolated, so no PYTHONDONTWRITEBYTECODE)
            # must not leave its own bytecode there.
            bootstrap = native[-1].removesuffix(entry) + (
                "sys.dont_write_bytecode = True; sys.path.append(os.path.dirname(sys.argv[1])); "
                "runpy.run_path(sys.argv[1], run_name='__main__')")
            self.native_runtime = [*native[:-1], bootstrap]
            return self.native_runtime

    async def cron(self, _connection, params):
        operation = params.get("operation")
        args = params.get("arguments", {})
        if not isinstance(operation, str) or operation not in CRON_OPERATIONS or not isinstance(args, dict):
            raise RpcError(INVALID_PARAMS, "Unknown scheduled job command.")
        profiles = self.profiles()
        choice = args.get("profile")
        prefix = "hermes~group/"
        profile = choice.removeprefix(prefix) if isinstance(choice, str) and choice.startswith(prefix) else None
        native = None
        try:
            if operation == "schedule":
                if (not isinstance(profile, str) or profile not in profiles
                        or not all(isinstance(args.get(key), str) and args[key].strip() for key in ("name", "prompt"))
                        or args.keys() - {"profile", "name", "prompt", "paused"} - schedule_form.FIELDS
                        or not isinstance(args.get("paused", False), bool)):
                    raise ValueError("Choose a profile and enter a name, schedule and prompt.")
                # What isn't one of the form's presets is Hermes' to read: it knows more than cron ("every 2h").
                schedule = schedule_form.cron(args, custom=str.strip)
                if not schedule:
                    raise ValueError("Choose a profile and enter a name, schedule and prompt.")
                args = {**{key: args[key] for key in ("name", "prompt", "paused") if key in args}, "schedule": schedule}
            elif operation == "instantiate":
                profile, native = job_target(params.get("target"), profiles, BLUEPRINT_PREFIX)
                values = args.get("values")
                if (not isinstance(values, dict) or any(not isinstance(value, str) for value in values.values())
                        or args.keys() - {"values", "paused"} or not isinstance(args.get("paused", False), bool)):
                    raise ValueError("Fill the blueprint fields before creating the job.")
            else:
                profile, native = job_target(params.get("target") or "", profiles)
                if operation == "setEnabled":
                    if args.keys() != {"enabled"} or not isinstance(args["enabled"], bool):
                        raise ValueError("Choose whether to enable or pause the job.")
                elif args:
                    raise ValueError("This command takes only a scheduled job.")
            folder = profile_folder(self.data_root, profile)
            if not folder.is_dir():
                raise ValueError("This Hermes profile no longer exists.")
            jobs_file = folder / "cron" / "jobs.json"
            if jobs_file.resolve() != jobs_file:
                raise ValueError("The Hermes schedule directory is redirected.")
        except ValueError as exc:
            raise RpcError(INVALID_PARAMS, str(exc)) from exc

        result = await self.cron_call(operation, profile, native, args)
        if operation in {"schedule", "instantiate"}:
            return {"id": f"{JOB_PREFIX}{profile}/{result['id']}"}
        if operation == "runs":
            return {"runs": cron_runs(params["target"], result["runs"])}
        return result

    async def cron_call(self, operation, profile, native, args):
        return await self.native_call("cron", operation, profile, native, args,
                                      timeout=900 if operation == "trigger" else 15)

    async def native_call(self, api, operation, profile, native, args, *, timeout=15, home=None):
        try:
            command, given = native_python.call(await self.native_program(), Path(__file__).with_name(f"{api}_api.py"))
            environment = {**os.environ, "HERMES_HOME": str(home or self.data_root), **given}
            if api in {"mcp", "desktop"}:
                environment["HERMES_DISABLE_LAZY_INSTALLS"] = "1"
            proc = await asyncio.create_subprocess_exec(*command,
                env=environment, stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
            query = {"operation": operation, "profile": profile, "native": native, "arguments": args}
            try:
                output, _ = await asyncio.wait_for(proc.communicate(json.dumps(query).encode()), timeout)
            finally:
                if proc.returncode is None:
                    proc.kill()
                    await proc.wait()
            answer = json.loads(output)
        except native_python.NotFound as exc:
            raise RpcError(-32603, str(exc)) from exc
        except (OSError, ValueError) as exc:
            raise RpcError(-32603, f"Hermes could not supply its {api.title()} API.") from exc
        except TimeoutError as exc:
            raise RpcError(-32603, f"Hermes did not confirm the {api.title()} outcome.", {"status": 504}) from exc
        if "status" in answer:
            raise RpcError(INVALID_PARAMS, app_reason(answer.get("said"), answer["message"]), {"status": answer["status"]})
        return answer["result"]

    async def register_mcp(self, _connection, params):
        name, config, remove = params.get("name"), params.get("config"), params.get("remove")
        if not valid_name(name) or not isinstance(config, dict) or type(remove) is not bool:
            raise RpcError(INVALID_PARAMS, "Choose a valid Hermes MCP registration.")
        entry = config if remove else native_config(name, config)
        if entry is None:
            raise RpcError(INVALID_PARAMS, "Hermes could not copy this configuration.")

        async with self.settings_lock:
            profile = selected_profile(os.environ)
            if not profile or params.get("registrationScope") != profile.scope:
                raise RpcError(INVALID_PARAMS, "The selected Hermes profile changed.", {"status": 409})
            result = await self.native_call("mcp", "remove" if remove else "add", profile.name, name,
                                            {"config": entry}, home=profile.config.parent)
            issues = []
            doc = await asyncio.to_thread(mcp_inventory.read, profile.config, issues)
            servers = doc.get("mcp_servers", {})
            if (issues or not isinstance(servers, dict)
                    or (remove and name in servers) or (not remove and servers.get(name) != entry)
                    or result.get("registered") is not (not remove)):
                raise RpcError(INVALID_PARAMS, "Hermes could not verify the saved registration.")
        return result

    async def kanban(self, _connection, params):
        operation, args = params.get("operation"), params.get("arguments", {})
        try:
            if operation not in ("move", "detail", "create") or not isinstance(args, dict):
                raise ValueError("Choose a board action.")
            slug, task = kanban_target(params.get("target"), card=operation != "create")
            kanban_arguments(operation, args)
        except ValueError as exc:
            raise RpcError(INVALID_PARAMS, str(exc)) from exc
        return await self.native_call("kanban", operation, slug, task, args)

    async def settings(self, _connection, params):
        target, args = params.get("target"), params.get("arguments")
        profile = target.removeprefix("hermes~settings/") if isinstance(target, str) and target.startswith("hermes~settings/") else ""
        changes = args.get("changes") if isinstance(args, dict) else None
        if (params.get("operation") != "update" or profile not in self.profiles() or not isinstance(changes, dict)
                or args.keys() != {"revision", "changes"} or not isinstance(args["revision"], str)
                or len(args["revision"]) != 64 or not 0 < len(changes) <= 1000 or not all(isinstance(key, str) for key in changes)):
            raise RpcError(INVALID_PARAMS, "Choose a connected profile and its settings.")
        try:
            self.desktop_profile_folder(profile, "config.yaml", ".env")
        except (OSError, ValueError) as exc:
            raise RpcError(INVALID_PARAMS, "The Hermes profile configuration is unavailable.") from exc
        if "model" in changes:
            chosen = next((model for model in await self.settings_models(profile, wait=20)
                           if model["value"] == changes["model"]), None)
            if chosen is None:
                raise RpcError(INVALID_PARAMS, "Choose a model Hermes offers.")
            changes = {**changes, "model": {key: chosen[key] for key in ("provider", "model", "baseUrl") if key in chosen}}
        async with self.settings_lock:
            return await self.native_call("desktop", "updateSettings", profile, None, {**args, "changes": changes}, timeout=40)

    async def settings_models(self, profile, wait=4):
        """The models Hermes offers this profile, kept a while. Hermes may ask its providers for them, so the page
        waits a moment at most: the list is there the next time it is read."""
        kept = self.settings_model_lists.get(profile)
        if kept is None or monotonic() - kept[0] > MODELS_KEPT_S or (
                kept[1].done() and (kept[1].cancelled() or kept[1].exception())):
            kept = (monotonic(), asyncio.ensure_future(self.native_call("desktop", "models", profile, None, {}, timeout=60)))
            self.settings_model_lists[profile] = kept
        try:
            return (await asyncio.wait_for(asyncio.shield(kept[1]), wait))["models"]
        except (RpcError, TimeoutError, KeyError, TypeError):
            return []

    async def profile_detail(self, _connection, params):
        target = params.get("target")
        profile = target.removeprefix("hermes~profile/") if isinstance(target, str) and target.startswith("hermes~profile/") else ""
        if params.get("operation") != "soul" or params.get("arguments") or profile not in self.profiles():
            raise RpcError(INVALID_PARAMS, "Choose a profile from Hermes.")
        try:
            self.desktop_profile_folder(profile, "SOUL.md")
        except (OSError, ValueError) as exc:
            raise RpcError(INVALID_PARAMS, "The profile’s SOUL.md is unavailable.") from exc
        return await self.native_call("desktop", "soul", profile, None, {})

    async def capability(self, _connection, params):
        args = params.get("arguments")
        if params.get("operation") in {"reviewInstall", "install", "reviewPlugin", "setPluginEnabled",
                                       "uninstallPlugin", "uninstallSkill"}:
            return await self.manage_capability(params.get("operation"), params.get("target"), args)
        if (params.get("operation") != "setSkillEnabled" or not isinstance(args, dict)
                or args.keys() != {"enabled"} or not isinstance(args["enabled"], bool)):
            raise RpcError(INVALID_PARAMS, "Choose whether to enable the skill.")
        try:
            profile, name = skill_target(params.get("target"), self.profiles())
            self.desktop_profile_folder(profile, "config.yaml", ".env")
        except (OSError, ValueError) as exc:
            raise RpcError(INVALID_PARAMS, str(exc)) from exc
        async with self.settings_lock:
            return await self.native_call("desktop", "setSkillEnabled", profile, name, args)

    async def manage_capability(self, operation, target, args):
        profiles = self.profiles()
        if not isinstance(args, dict):
            raise RpcError(INVALID_PARAMS, "Choose a Hermes capability action.")
        if operation in {"reviewInstall", "install"}:
            parts = target.split("/") if isinstance(target, str) else []
            if len(parts) != 5 or parts[2] not in self.catalogue_locks or parts[1] not in profiles:
                raise RpcError(INVALID_PARAMS, "Choose an offer in the selected Hermes profile.")
            profile = parts[1]
            category = parts[2]
            offer = await self.catalogue_feed(category)
            offer = install_offer(target, profiles, offer)
            if not offer:
                raise RpcError(INVALID_PARAMS, "This item is no longer available in Discover.")
            native = offer["identifier"]
        else:
            offer = None
            category = "skills" if operation == "uninstallSkill" else "plugins"
            try:
                profile, native = capability_target(target, profiles, category)
            except ValueError as exc:
                raise RpcError(INVALID_PARAMS, str(exc)) from exc
        expected = {
            "reviewInstall": set(), "install": {"receipt"}, "reviewPlugin": {"enabled"},
            "setPluginEnabled": {"enabled", "receipt"}, "uninstallPlugin": set(), "uninstallSkill": set(),
        }[operation]
        if args.keys() != expected or ("enabled" in args and type(args["enabled"]) is not bool):
            raise RpcError(INVALID_PARAMS, "Review the Hermes capability before continuing.")
        async with self.settings_lock:
            try:
                paths = ("skills", "skills/.hub", "skills/.hub/lock.json") if category == "skills" else ("plugins",)
                folder = self.desktop_profile_folder(profile, "config.yaml", ".env", *paths)
                if category == "plugins":
                    self.desktop_profile_folder("default", "desktop-plugins")
                stat = folder.stat()
                home_identity = (stat.st_dev, stat.st_ino)
            except (OSError, ValueError) as exc:
                raise RpcError(INVALID_PARAMS, "The Hermes profile directory is unavailable.") from exc

            now = monotonic()
            self.capability_reviews = {key: review for key, review in self.capability_reviews.items() if review[0] > now}
            identity = (target, home_identity, args.get("enabled"), offer)
            native_args = {key: value for key, value in args.items() if key != "receipt"}
            if offer:
                native_args["offer"] = offer
            if operation in {"install", "setPluginEnabled"}:
                receipt = args.get("receipt")
                previous = self.capability_reviews.get(receipt) if isinstance(receipt, str) else None
                if not previous or previous[1] != identity:
                    raise RpcError(INVALID_PARAMS, "The Hermes review expired or the selection changed. Review it again.",
                                   {"status": 409})
                native_args["reviewed"] = self.capability_reviews.pop(receipt)[2]
            result = await self.native_call("desktop", operation, profile, native, native_args, timeout=85)
            if operation not in {"reviewInstall", "reviewPlugin"}:
                return result
            details = result["review"]
            details["fields"].insert(0, {"label": "Hermes profile", "value": profile})
            if not details["blocked"]:
                if len(self.capability_reviews) >= 32:
                    self.capability_reviews.pop(next(iter(self.capability_reviews)))
                receipt = token_urlsafe(24)
                self.capability_reviews[receipt] = (monotonic() + 600, identity, result["reviewed"])
                details["receipt"] = receipt
            return details

    async def catalogue_feed(self, tab):
        async with self.catalogue_locks[tab]:
            now = monotonic()
            cached = self.catalogues.get(tab)
            if cached and now - cached[0] < 1200:
                return cached[1]
            feed = await asyncio.to_thread(download, tab)
            self.catalogues[tab] = (monotonic(), feed)
            return feed

    async def catalogue_inventory(self, result, params, profiles):
        options = params.get("gallery") or {}
        if not isinstance(options, dict) or type(options.get("page", 0)) is not int:
            raise RpcError(INVALID_PARAMS, "Choose a gallery page.")
        selected_tab = options.get("tab") or "skills"
        if selected_tab not in ("skills", "plugins"):
            raise RpcError(INVALID_PARAMS, "Choose Skills or Plugins.")
        scope = params.get("workspace")
        profile = next((key for key in profiles if not scope or scope == f"hermes~group/{key}"), None)
        if profile is None:
            return
        try:
            self.desktop_profile_folder(profile, "config.yaml", ".env", "skills", "skills/.hub", "skills/.hub/lock.json")
            feed, state = await asyncio.gather(self.catalogue_feed(selected_tab), self.native_call(
                "desktop", "catalogueState", profile, None, {"tab": selected_tab}))
            facets = {field: options[name] for field, name in (("skillCategory", "category"), ("origin", "source"))
                      if options.get(name)}
            result["rows"].extend(browse(feed, profile, state, set(state.get("official", [])),
                                         params.get("query") or "", options.get("shelf") or "",
                                         PAGE_SIZE if options.get("shelf") or params.get("query") or facets else 12,
                                         options.get("page", 0), facets))
        except (RpcError, OSError, ValueError, KeyError, TypeError):
            result["unavailable"].append({"source": "Discover", "reason": "Hermes could not load its catalogue."})

    async def read_inventory(self, _connection, params):
        kinds = set(params.get("kinds") or [])
        profiles = self.profiles()
        hosted = {}
        for chat in self.chats.values():
            hosted.setdefault(chat.lane or "default", {})[chat.vendor_id] = chat_id("hermes", chat.session)
        navigation = "sessionNavigationNode" in kinds
        inventory_kinds = kinds | {"vaultRecord"} if navigation else kinds
        result = await asyncio.to_thread(inventory, self.data_root, profiles, inventory_kinds, hosted, grouped=self.grouped)
        if "workspace" in kinds:
            selected = await asyncio.to_thread(selected_profile, os.environ)
            if selected:
                for record in result["rows"]:
                    if record["kind"] == "workspace" and record["id"] == f"hermes~group/{selected.name}":
                        record["fields"]["selectedProfile"] = True
        saved = {}
        if navigation:
            for record in result["rows"]:
                if record["kind"] == "vaultRecord":
                    saved.setdefault(record["fields"]["workspace"], []).append(record)
            if "vaultRecord" not in kinds:
                result["rows"] = [record for record in result["rows"] if record["kind"] != "vaultRecord"]
        query = params.get("query")
        if "vaultRecord" in kinds and isinstance(query, str) and query.strip():
            if len(query) > 512:
                raise RpcError(INVALID_PARAMS, "Search sessions with at most 512 characters.")
            result = await self.search_inventory(result, profiles, hosted, query.strip())
        if "profile" in kinds:
            try:
                facts = await self.native_call("desktop", "profiles", None, None, {})
                result["rows"].extend(profile_rows(profiles, facts["profiles"]))
            except (RpcError, OSError, ValueError, KeyError, TypeError):
                result["unavailable"].append({"source": "Profiles", "reason": "Hermes could not load its profiles."})
        if "projectTreeNode" in kinds or navigation:
            scope = params.get("workspace")
            for profile in (key for key in profiles if not scope or scope == f"hermes~group/{key}"):
                projects = []
                try:
                    self.desktop_profile_folder(profile, "state.db", "projects.db")
                    facts = await self.native_call("desktop", "projects", profile, None, {})
                    projects = facts["projects"]
                    if "projectTreeNode" in kinds:
                        result["rows"].extend(project_tree_rows(profile, projects, hosted.get(profile, {})))
                except (RpcError, OSError, ValueError, KeyError, TypeError):
                    result["unavailable"].append({"source": f"Projects · {profile}", "reason": "Hermes could not load this project tree."})
                if navigation:
                    result["rows"].extend(session_navigation_rows(profile, saved.get(f"hermes~group/{profile}", []),
                                                                  projects, hosted.get(profile, {})))
        if "capabilityListing" in kinds:
            await self.catalogue_inventory(result, params, profiles)
        if "usageReport" in kinds:
            counted = []
            for profile in profiles:
                try:
                    if (self.desktop_profile_folder(profile, "state.db") / "state.db").is_file():
                        counted.append(await self.native_call("desktop", "usage", profile, None, {}))
                except (RpcError, OSError, ValueError, KeyError, TypeError):
                    result["unavailable"].append({"source": f"Usage · {profile}", "reason": "Hermes could not count this profile's usage."})
            result["rows"].extend(row("usageReport", ident, **fields) for ident, fields in hermes_usage.reports(counted))
        if "capability" in kinds:
            await self.desktop_inventory(result, params, profiles, "Capabilities", "capabilities", capability_rows)
        if "messagingPlatform" in kinds:
            await self.desktop_inventory(result, params, profiles, "Messaging", "messaging", messaging_rows)
        if "artifact" in kinds:
            await self.desktop_inventory(result, params, profiles, "Artifacts", "artifacts",
                                         lambda profile, facts: artifact_rows(profile, facts["artifacts"], hosted.get(profile, {})))
        if "settingsScope" in kinds or "settingsForm" in kinds:
            ordered = dict(sorted(profiles.items(), key=lambda item: item[0] != "default"))

            lists = dict(zip(ordered, await asyncio.gather(*(self.settings_models(profile) for profile in ordered)))
                         ) if "settingsScope" in kinds else {}

            def remember(profile, facts):
                # Hermes's own list of settings comes with the values: the settingsForm row is the default profile's.
                if profile == next(iter(ordered)):
                    self.settings_schema = facts
                return settings_rows(profile, profiles[profile], facts, lists.get(profile, ()))

            if "settingsScope" in kinds:
                await self.desktop_inventory(result, params, ordered, "Settings", "settings", remember)
            elif ordered and self.settings_schema is None:
                await self.desktop_inventory(result, {}, dict(list(ordered.items())[:1]), "Settings", "settings",
                                             lambda profile, facts: remember(profile, facts) and [])
            if "settingsForm" in kinds and self.settings_schema is not None:
                result["rows"].append(row("settingsForm", "hermes~settings", **hermes_form(self.settings_schema)))
        if kinds & KANBAN_KINDS:
            try:
                slug, _ = kanban_target(params["workspace"]) if "workspace" in params else (None, None)
                board = await self.native_call("kanban", "list", slug, None, {"kinds": sorted(kinds & KANBAN_KINDS)})
                for key in ("rows", "unavailable"):
                    result[key].extend(board[key])
            except (RpcError, TypeError, ValueError, KeyError):
                result["unavailable"].append({"source": "Kanban", "reason": "The Hermes board is unavailable."})
        if "automationBlueprint" in kinds and profiles:
            workspace = params.get("workspace")
            if workspace is None:
                profile = "default" if "default" in profiles else next(iter(profiles))
            else:
                profile = next((key for key in profiles if workspace == f"hermes~group/{key}"), None)
                if profile is None:
                    result["unavailable"].append({"source": "Cron Blueprints", "status": 404,
                                                  "reason": "The selected Hermes profile is unavailable."})
                    return result
            try:
                entries = await self.cron_call("blueprints", profile, None, {})
                result["rows"].extend(blueprint_rows(profile, profiles[profile], entries["blueprints"]))
            except (RpcError, TypeError, ValueError, KeyError):
                result["unavailable"].append({"source": "Cron Blueprints", "reason": "The blueprint catalogue is unavailable."})
        return result

    def desktop_profile_folder(self, profile, *files):
        folder = profile_folder(self.data_root, profile)
        if any((folder / name).resolve() != folder / name for name in files):
            raise ValueError("A Hermes profile file is redirected.")
        return folder

    async def desktop_inventory(self, result, params, profiles, label, operation, project):
        scope = params.get("workspace")
        choices = [key for key in profiles if not scope or scope == f"hermes~group/{key}"]
        for profile in choices:
            try:
                files = ("state.db",) if operation == "artifacts" else ("config.yaml", ".env")
                self.desktop_profile_folder(profile, *files)
                facts = await self.native_call("desktop", operation, profile, None, {})
                result["rows"].extend(project(profile, facts))
                if facts.get("incomplete"):
                    result["unavailable"].append({"source": f"{label} · {profile}", "status": 206,
                                                 "reason": f"Hermes returned partial {label.lower()} for this profile."})
            except (RpcError, OSError, ValueError, KeyError, TypeError):
                result["unavailable"].append({"source": f"{label} · {profile}",
                                              "reason": f"Hermes could not load {label.lower()} for this profile."})

    async def natives_with(self, profile, words):
        """The chats with these words in their messages, by Hermes' own search of them."""
        try:
            folder = self.desktop_profile_folder(profile, "state.db")
            if not (folder / "state.db").is_file():
                return []
            found = await self.native_call("desktop", "search", profile, None, {"query": words})
            return list(dict.fromkeys(match.get("lineage_root") or match["session_id"] for match in found["results"]))
        except (RpcError, OSError, ValueError, KeyError, TypeError):  # a Hermes without that search finds by title
            return []

    async def search_inventory(self, result, profiles, hosted, query):
        terms = query.casefold().split()
        local = [row for row in result["rows"] if row["kind"] != "vaultRecord" or all(
            term in row["fields"]["title"].casefold() for term in terms)]
        found = {(row["kind"], row["id"]): row for row in local}
        for profile in profiles:
            try:
                folder = self.desktop_profile_folder(profile, "state.db")
                if not (folder / "state.db").is_file():
                    continue
                matches = await self.native_call("desktop", "search", profile, None, {"query": query})
                for row in search_rows(profile, matches["results"], hosted.get(profile, {})):
                    key = (row["kind"], row["id"])
                    if key in found:
                        row["fields"] = {**found[key]["fields"], **row["fields"]}
                    found[key] = row
            except (RpcError, OSError, ValueError, KeyError, TypeError):
                result["unavailable"].append({"source": f"Search sessions · {profile}",
                                              "reason": "Hermes could not search this profile."})
        return {**result, "rows": list(found.values())}

    def summary_metadata(self, chat, writable):
        return {"saint-elmo/agentRef": {"agent": "hermes", "id": chat.vendor_id, "transport": "acp",
                                      "accountScope": chat.lane or "default"},
                "saint-elmo/interactivity": "full" if writable and not self.read_only(chat) else "read-only"}

    def _readable(self, path):
        return not path.resolve().is_relative_to(self.data_root) and super()._readable(path)

    async def read_children(self, chat, *, active=False):
        """A chat never waits long for its helpers: they come when Hermes' store has answered."""
        await asyncio.wait({self.host.spawn(self._read_children(chat.lane or "default", [(chat, active)]))}, timeout=CHILDREN_S)

    async def _read_children(self, profile, chats):
        async with self.child_lock:
            try:
                found = await self.disk.run("helpers", children_for, self.data_root, profile,
                                            {chat.vendor_id: active for chat, active in chats})
            except (OSError, ValueError, sqlite3.Error):
                return
            for chat, _ in chats:
                children = found[chat.vendor_id]
                with suppress(OSError, ValueError, sqlite3.Error):
                    await self.join_helpers(chat, children)
                if chat.session in self.host.sessions and children != self.child_state.get(chat.key, {}):
                    self.child_state[chat.key] = children
                    self.host.update_session(chat.session, {"_meta": {"saint-elmo/childWork": children}})

    async def follow_app(self):
        """Hermes' own store: what another program writes there."""
        root = self.data_root
        profiles = root / "profiles"
        databases = {"state.db", "state.db-wal"}
        def relevant(path):
            return ((path.name in databases and (path.parent == root or path.parent.parent == profiles))
                    or path == profiles or path.parent == profiles or path == root / "active_profile")

        pending: set[Path] = set()
        full = False
        changed = asyncio.Event()

        def mark(paths):
            nonlocal full
            if paths is None:
                full = True
            else:
                pending.update(paths)
            changed.set()

        async def follow_paths():
            async with aclosing(store_changes(root, accept=relevant, inside=("profiles",))) as changes:
                async for paths in changes:
                    mark(paths)

        files = OpenFileChanges(mark)
        path_watch = asyncio.create_task(follow_paths())
        try:
            while True:
                await changed.wait()
                await asyncio.sleep(0.05)  # the final SQLite frame can follow the first write in a transaction
                paths = None if full else pending.copy()
                pending.clear()
                full = False
                changed.clear()
                folders = {}
                for profile in self.profiles():
                    with suppress(ValueError):
                        folders[profile] = profile_folder(root, profile)
                files.follow({folder / name for folder in folders.values() for name in databases})
                if (paths is None or any(path.name not in databases for path in paths)) and self.grouped:
                    self.groups_changed.set()
                touched = {path.parent for path in paths or () if path.name in databases}
                for lane in tuple(self.lanes.values()):
                    if lane.alive and (paths is None or folders.get(lane.key or "default") in touched):
                        self.store_changed(lane)
                groups = {}
                for chat in tuple(self.chats.values()):
                    previous = self.child_state.get(chat.key, {})
                    if chat.task is None and not chat.loaded and not previous:
                        continue
                    profile = chat.lane or "default"
                    if paths is None or folders.get(profile) in touched:
                        groups.setdefault(profile, []).append((chat, chat.task is not None))
                for profile, chats in groups.items():
                    await self._read_children(profile, chats)
        finally:
            files.close()
            path_watch.cancel()
            await asyncio.gather(path_watch, return_exceptions=True)

    def drop(self, chat):
        self.child_state.pop(chat.key, None)
        super().drop(chat)

    async def load(self, chat):
        await super().load(chat)
        await self.read_children(chat, active=chat.task is not None)

    async def prompt(self, chat, turn, message):
        try:
            await super().prompt(chat, turn, message)
        finally:
            await self.read_children(chat, active=chat.task is not None)


async def connect(program, **which):
    return await started(HermesClient(), program, **which)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    sections = json.loads(Path(__file__).with_name("sections.json").read_text(encoding="utf-8"))
    asyncio.run(main(home_type=HermesHome, connect=connect, profile={"world": 1, "userWritesOnly": True, "sections": sections},
                     features=Path(__file__).with_name("features.json")))
