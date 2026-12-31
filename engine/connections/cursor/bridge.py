"""Grok Build in Fire: its chats over ACP, by the shared bridge; what differs is its row in engine/connections/acp/agents.json.
Its pages come from what it says it uses (grok_files.py). Where only cursor-agent is here, the program it was before, they
are read from the files that one keeps (cursor_files.py): its ACP has methods for chats only, and no command lists them."""
import asyncio
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

import cursor_files
import grok_files
import grok_usage
from fire_engine.acp_home import AcpHome, main
from fire_engine.acp_pages import SETTINGS, UNANSWERED, PagedHome, profile_for, row
from fire_engine.settings_files import form_of
from saint_elmo_kit import usage as shape
from saint_elmo_kit.attached import named
from saint_elmo_kit.notice import notice_part

HERE = Path(__file__).parent
PROJECT = "cursor~project:"
#: How a chat's shortening ended (``/compact``, or by itself when it is full), in Grok Build's own words. It says so in an
#: update of its own; the turn has no other answer.
COMPACTION = {"auto_compact_completed": "Context compacted", "auto_compact_failed": "Compaction failed.",
              "auto_compact_cancelled": "Compaction cancelled."}


class CursorHome(PagedHome):
    pages = json.loads((HERE / "pages.json").read_text(encoding="utf-8"))

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.host.requests[SETTINGS] = self.update_settings
        #: The program that leads says whose pages these are: with both here, the present one's.
        self.own_files = grok_files if self.primary.key else cursor_files
        if self.primary.key:
            self.host.requests["x-saint-elmo/accountUsage"] = self.account_usage

    @staticmethod
    async def prompt_blocks(message, *, images, folder=None):
        """Grok Build reads a file named with ``@`` itself, up to the next space. One in quotes (its path has a space), or with
        a sentence's sign right after it, goes along."""
        if folder is not None and "@" in (text := message.get("text") or ""):
            missed = [{"uri": Path(path).as_uri()} for start, end, path in await asyncio.to_thread(named, text, folder)
                      if text[start + 1] in "\"'" or text[end:end + 1].strip()]
            message = {**message, "attachments": [*(message.get("attachments") or []), *missed]}
        return await AcpHome.prompt_blocks(message, images=images)

    def own_update(self, lane, params):
        kind, chat = (params.get("update") or {}).get("sessionUpdate"), self.by_vendor.get((lane.key, params.get("sessionId")))
        if kind in COMPACTION and chat is not None and (active := self.state_of(chat).get("activeTurn")):
            return self.emit(chat, "responsePart", active["id"], part=notice_part(COMPACTION[kind], "compaction"))
        return super().own_update(lane, params)

    async def account_usage(self, _conn, _params):
        """What is used of the plan; signed out, Grok Build says so."""
        try:
            return shape.account(grok_usage.plan_limits(await self.read_own(grok_usage.METHOD)))
        except UNANSWERED as exc:
            return shape.account(refused=str(exc) or "Grok Build gave no usage.")

    def summary_metadata(self, chat, writable):
        """The program's own id of the chat. Nothing asks for one of cursor-agent's."""
        return {"saint-elmo/agentRef": {"agent": self.agent, "id": chat.vendor_id, "transport": "acp"}} if chat.lane and chat.vendor_id else {}

    async def own_rows(self, kinds, params, failed):
        home, folder = Path.home(), self.looked_at(params.get("workspace"))
        found = []
        if "settingsScope" in kinds:
            try:
                found = await asyncio.to_thread(self.own_files.settings_rows, home, folder)
            except OSError as exc:
                failed("settingsScope", exc)
        if "settingsForm" in kinds:  # the page of the program that is here, and not the other's
            found.append(row("settingsForm", "cursor~settings", **form_of(self.own_files.SETTINGS)))
        read = self.inspected if self.primary.key else self.from_files
        return [*found, *await read(kinds, home, folder, failed)]

    async def inspected(self, kinds, home, folder, failed):
        """What Grok Build says it uses in the folder, or in the home folder where none is looked at."""
        if not (asked := [kind for kind in grok_files.READERS if kind in kinds]):
            return []
        said = await asyncio.to_thread(self.program_says, self.primary, grok_files.INSPECT, folder or home)
        if not isinstance(said, dict):
            failed("grok inspect", "no list")
            return []
        return await asyncio.to_thread(lambda: [record for kind in asked for record in grok_files.rows(said, kind, folder)])

    async def from_files(self, kinds, home, folder, failed):
        files = self.pages["files"]
        readers = {**{kind: (cursor_files.listed, files, kind) for kind in files}, "hookScope": (cursor_files.hook_rows,),
                   "permissionScope": (cursor_files.permission_rows,)}

        async def read(kind):
            try:
                return await asyncio.to_thread(*readers[kind], home, folder)
            except OSError as exc:
                failed(kind, exc)
                return []

        return [record for rows in await asyncio.gather(*(read(kind) for kind in readers if kind in kinds)) for record in rows]

    async def update_settings(self, _conn, params):
        """The user's own change to a setting. An agent never reaches this (settings.cursor.update is `userOnly`)."""
        folder = self.looked_at(f"cursor~{str(params.get('target')).removeprefix(PROJECT)}")
        async with self.settings_lock:
            return await asyncio.to_thread(self.own_files.settings_update, Path.home(), folder, params)


if __name__ == "__main__":
    asyncio.run(main(home_type=CursorHome, profile=profile_for(HERE), features=HERE / "features.json"))
