"""Goose in Fire: its chats over ACP, by the shared bridge; what differs is its row in engine/connections/acp/agents.json.
Its pages are its own lists, by pages.json; the two rows it has no plain list for are made here."""
import asyncio
from datetime import datetime
import json
import os
from pathlib import Path
import re
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from fire_engine.acp_agents import program_env
from fire_engine.acp_home import main
from fire_engine.acp_pages import UNANSWERED, PagedHome, profile_for, row
from fire_engine.cli_launch import launch
from fire_engine.homes.supervisor import chat_id
from saint_elmo_kit import usage as shape
from saint_elmo_kit.host import INVALID_PARAMS, RpcError

HERE = Path(__file__).parent
EXTENSIONS = "_goose/unstable/config/extensions/list"
CONTEXT = "_goose/unstable/context/report"
#: The names its own window gives the parts of the context (ui/desktop, ContextXrayDialog).
PARTS = {"system_prompt": "System prompt", "additional_instructions": "Instructions & hints",
         "extension_instructions": "Extension instructions", "tool_definitions": "Tool definitions", "turn_context": "Turn context",
         "compaction_summary": "Compaction summary", "messages": "Conversation"}


def data_folder(program) -> Path | None:
    """Where this Goose keeps its data, by its own word: it differs by system and by GOOSE_PATH_ROOT."""
    argv, env = launch([program, "info"], app="goose")
    said = subprocess.run(argv, env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=15).stdout.decode("utf-8", "replace")
    found = re.search(r":\s+(\S.*?[\\/]sessions)[\\/]sessions\.db\b", said)
    return Path(found[1]).parent if found else None


def schedule_rows(folder: Path):
    """Its schedules, from the file it keeps them in. Goose tells them over ACP only to a process that may also run them, and
    each such process runs every one: Fire's must not run them beside the app's own window."""
    try:
        jobs = json.loads((folder / "schedule.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        return []
    rows = []
    for job in jobs if isinstance(jobs, list) else ():
        if not isinstance(job, dict) or not isinstance(job.get("id"), str) or not isinstance(job.get("cron"), str):
            continue
        state = "Running" if job.get("currently_running") else "Paused" if job.get("paused") else "Scheduled"
        last = job.get("last_run")
        rows.append(row("automation", job["id"], name=job["id"], schedule=job["cron"], state=state,
                        lastRunAt=int(datetime.fromisoformat(last).timestamp() * 1000) if isinstance(last, str) else None))
    return rows


def context_row(chat, report):
    parts = {}
    for segment in report.get("segments") or []:
        parts[segment["category"]] = parts.get(segment["category"], 0) + segment["tokenCount"]
    model = report["model"]
    metrics = [shape.metric("contextTokens", report["totalTokens"], total=model["contextLimit"]),
               *({"id": part, "name": PARTS.get(part, part.replace("_", " ").capitalize()), "value": tokens, "unit": "tokens"}
                 for part, tokens in parts.items())]
    return row("sessionContext", chat, chat=chat, state="ready", category="", title=model["modelName"], machineTitle=True,
               metrics=metrics)


class GooseHome(PagedHome):
    pages = json.loads((HERE / "pages.json").read_text(encoding="utf-8"))
    folder = None

    def summary_metadata(self, chat, writable):
        return {"saint-elmo/agentRef": {"agent": "goose", "id": chat.vendor_id, "transport": "acp"}}

    async def mcp_names(self):
        try:
            listed = await self.read_own(EXTENSIONS)
        except UNANSWERED as exc:
            raise RpcError(INVALID_PARAMS, f"{self.name} did not answer: {exc}"[:300]) from None
        return [name for entry in listed.get("extensions") or () if isinstance(name := entry.get("configKey"), str)]

    async def own_rows(self, kinds, params, failed):
        rows = []
        if "automation" in kinds:
            try:
                self.folder = self.folder or await asyncio.to_thread(data_folder, os.environ[program_env(self.agent)])
                if self.folder is None:
                    raise ValueError("it did not say where it keeps them")
                rows.extend(await asyncio.to_thread(schedule_rows, self.folder))
            except (OSError, ValueError, subprocess.SubprocessError) as exc:
                failed("schedule.json", exc)
        if "sessionContext" in kinds:
            chat = next((c for c in self.chats.values() if chat_id(self.agent, c.session) == params.get("chat")), None)
            lane = self.lane_of(chat) if chat is not None and not chat.listed else None
            if lane is not None:
                try:
                    report = await lane.client.call(CONTEXT, {"sessionId": chat.vendor_id})
                    if not report.get("providerManagesContext"):
                        rows.append(context_row(params["chat"], report))
                except UNANSWERED as exc:
                    failed(CONTEXT, exc)
        return rows


if __name__ == "__main__":
    asyncio.run(main(home_type=GooseHome, profile=profile_for(HERE), features=HERE / "features.json"))
