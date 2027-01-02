"""The browser comes with Fire: Chromium and the agents' helper are fetched by themselves, so that nobody waits for them.

Some time after Fire started (an install, an update, any start), once the voices and listeners setup asked for are here.
Quietly: it takes what the line has to spare (``download.GENTLE_WINDOW``) and rests while a voice downloads or somebody
opens the browser, who then has the whole line. It goes on where it was. Without a line, or room on the disk, it says
nothing and tries again later. A system that refuses the browser fetches nothing.

Nothing before the person's first press in setup, and nothing at all with ``FIRE_BOXES_ADOPT=0`` (the voices' own rule:
fire_engine/boxes/routes.py). An earlier version goes once this one has started here and nothing runs the earlier one.
"""
from __future__ import annotations

import asyncio
import contextlib
import logging
import shutil
from pathlib import Path

from fire_engine.boxes import routes as voices
from fire_engine.boxes.download import Aborted
from fire_engine.boxes.said import WrongFile
from fire_engine.browser.cdp import Refused
from fire_engine.browser.pages import Browser
from fire_engine.browser.programs import data

logger = logging.getLogger(__name__)
#: How often it looks whether its turn has come.
LOOK_S = 15
#: After a failure: this long, then twice as long each time, to LATER_S at most.
AGAIN_S, LATER_S = 600, 6 * 3600


def _pressed() -> bool:
    """The person began with this Fire: it has a voice, or setup's choice is kept."""
    from fire_engine import first_run

    return first_run.remembered() is not None or not voices.downloads().waits_for_press()


async def _rests_for_voices(browser: Browser) -> None:
    while True:
        await asyncio.sleep(1)
        if not voices.downloads().wait_idle(0):
            browser.programs.rest()


async def _fetch(browser: Browser) -> None:
    resting = asyncio.create_task(_rests_for_voices(browser))
    try:
        await asyncio.to_thread(browser.programs.bring, gently=True)
    finally:
        resting.cancel()


async def _bring(browser: Browser) -> None:
    failed = 0
    while not browser.programs.all_here():
        if not (await asyncio.to_thread(_pressed) and voices.downloads().wait_idle(0)):
            await asyncio.sleep(LOOK_S)
            continue
        try:
            await _fetch(browser)
            logger.info("browser: fetched")
        except Aborted:  # a voice downloads, or somebody waits for the browser and fetches it now
            await asyncio.sleep(LOOK_S)
        except Exception as exc:  # noqa: BLE001 - nobody asked for it: the log has why, and it is tried again
            wait = LATER_S if isinstance(exc, WrongFile) else min(LATER_S, AGAIN_S * 2 ** failed)
            failed += 1
            logger.info("browser: not fetched, again in %d minutes: %s", wait // 60, exc)
            await asyncio.sleep(wait)


async def _nothing_else_runs(browser: Browser) -> bool:
    """Whether this version is the one that runs, or none does: an engine that ended without a goodbye can have left one."""
    if browser.cdp is not None and not browser.cdp.closed.is_set():
        running = (await browser.cdp.command("Browser.getVersion"))["product"]
        return running.endswith("/" + data()["versions"]["chromium"])
    return await browser._left_running(browser.folder / "profile") is None


async def _starts(browser: Browser) -> bool:
    """This version, started once where nobody sees it, with nothing of the person's."""
    if browser.cdp is not None and not browser.cdp.closed.is_set():
        return True
    tried = Browser(browser.folder / ".tried")
    tried.programs = browser.programs
    try:
        await tried.start()
        return True
    except (Refused, OSError, RuntimeError) as exc:
        logger.info("browser: the new one doesn't start, the earlier one stays: %s", exc)
        return False
    finally:
        with contextlib.suppress(Refused, OSError):
            await tried.close()
        await asyncio.to_thread(shutil.rmtree, tried.folder, ignore_errors=True)


async def _clear(browser: Browser) -> None:
    while await asyncio.to_thread(browser.programs.earlier):
        if await _nothing_else_runs(browser) and await _starts(browser):
            await asyncio.to_thread(browser.programs.clear)
            return
        await asyncio.sleep(LATER_S)


async def come_along(state_root: Path) -> None:
    from fire_engine.browser.routes import browser_of

    if not voices._by_itself():
        return
    browser = browser_of(state_root)
    await asyncio.sleep(voices.ADOPT_DELAY_S)
    try:
        if await browser.can_run():
            await _bring(browser)
            await _clear(browser)
    except Exception:  # noqa: BLE001 - never the engine's trouble
        logger.exception("browser: it couldn't come along")
