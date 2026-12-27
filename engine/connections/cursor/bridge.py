"""Cursor in Fire: its chats over ACP, by the shared bridge; what differs is its row in engine/connections/acp/agents.json.
Its pages are read from the files Cursor keeps (cursor_files.py), as its ACP has methods for chats only."""
import asyncio
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

import cursor_files
from fire_engine.acp_home import main
from fire_engine.acp_pages import SETTINGS, PagedHome, profile_for

HERE = Path(__file__).parent
PROJECT = "cursor~project:"


class CursorHome(PagedHome):
    pages = json.loads((HERE / "pages.json").read_text(encoding="utf-8"))

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.host.requests[SETTINGS] = self.update_settings

    async def own_rows(self, kinds, params, failed):
        home, folder, files = Path.home(), self.looked_at(params.get("workspace")), self.pages["files"]
        readers = {**{kind: (cursor_files.listed, files, kind) for kind in files}, "hookScope": (cursor_files.hook_rows,),
                   "permissionScope": (cursor_files.permission_rows,), "settingsScope": (cursor_files.settings_rows,)}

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
            return await asyncio.to_thread(cursor_files.settings_update, Path.home(), folder, params)


if __name__ == "__main__":
    asyncio.run(main(home_type=CursorHome, profile=profile_for(HERE), features=HERE / "features.json"))
