"""The page a program opens to sign in, handed to Fire's window to open.

Claude Code and Cursor open their sign-in page themselves. On Linux the desktop then leaves a browser that is already open
behind Fire: only the window the person just pressed in may bring another one forward. So there the program finds Fire's
own ``xdg-open`` first on its PATH, which keeps the link; the engine answers the press with it, as it does with Codex's, and
the window opens it. A link that comes later than the press waits for, or a second one, opens as before.
"""
from __future__ import annotations

import asyncio
import contextlib
import os
import shlex
import tempfile
from pathlib import Path

from fire_engine import desktop_platform as desktop

#: How long a press waits for the program to come with its page, and how often the engine looks.
WAIT_S = 12.0
LOOK_S = 0.1


class Catcher:
    def __init__(self, open_url, opener=None):
        self.open_url = open_url
        self.opener = desktop.link_opener() if opener is None else opener
        self.found = asyncio.get_running_loop().create_future()
        self.waiting = True

    async def link(self, job):
        """The program's page, or None: this system needs no help, the program ended (``job``), or it takes too long."""
        if self.opener:
            await asyncio.wait((self.found, job), timeout=WAIT_S, return_when=asyncio.FIRST_COMPLETED)
        self.waiting = False
        return self.found.result() if self.found.done() else None

    @contextlib.asynccontextmanager
    async def environment(self, search):
        """What the program runs with. ``search``: the PATH it would have had."""
        if not self.opener:
            yield {}
            return
        with tempfile.TemporaryDirectory(prefix="fire-sign-in-") as folder:
            kept, program = Path(folder) / "link", Path(folder) / "xdg-open"
            part = shlex.quote(str(kept) + ".") + "$$"
            program.write_text(f'#!/bin/sh\ncase "$1" in\n  https://*) umask 077; printf %s "$1" > {part} && '
                               f'mv {part} {shlex.quote(str(kept))} ;;\n  *) exec {shlex.quote(self.opener)} "$@" ;;\nesac\n',
                               encoding="utf-8")
            program.chmod(0o700)
            looking = asyncio.create_task(self._look(kept))
            try:
                yield {"PATH": folder + os.pathsep + search}
            finally:
                looking.cancel()
                await asyncio.gather(looking, return_exceptions=True)

    async def _look(self, kept):
        while True:
            await asyncio.sleep(LOOK_S)
            if not kept.is_file():
                continue
            url = kept.read_text(encoding="utf-8")
            kept.unlink()
            if self.waiting and not self.found.done():
                self.found.set_result(url)
            else:
                with contextlib.suppress(OSError, RuntimeError):
                    await self.open_url(url)
