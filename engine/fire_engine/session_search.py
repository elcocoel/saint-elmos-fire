"""The owner's opt-in index of conversation text from connected homes.

It is filled beside everything else, a batch of chats at a time and the newest first; a search never waits for more than the
first batch of an empty index. A chat is read again only when it was used since. What isn't in the index yet is looked for in
the apps themselves, by the words."""
from __future__ import annotations

import asyncio
from contextlib import closing, suppress
from dataclasses import dataclass, replace
import logging
import os
from pathlib import Path
import re
import sqlite3
import time
from typing import Literal

from fastapi import FastAPI, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from fire_engine import orca_world
from fire_engine.homes.client import HomeRpcError
from fire_engine.homes.supervisor import chat_id, short_title, split_chat_id
from fire_engine.orca_chat import OrcaCallError
from fire_engine.orca_rpc import OrcaUnavailable
from fire_engine.orca_saved import EVERY, chat_of, sessions
from saint_elmo_kit.ahp_reducers import IS_ARCHIVED
from saint_elmo_kit.helper_chats import is_helper

logger = logging.getLogger(__name__)

ROUTE = "/api/settings/session-search"
PAGE_SIZE = 200
STALE_SECONDS = 60
DEFAULT = {"enabled": False, "revision": 0, "sessions": 0, "indexedAt": None}
TABLE = """CREATE VIRTUAL TABLE IF NOT EXISTS sessions USING fts5(
    home UNINDEXED, host UNINDEXED, id UNINDEXED, title, text, chat UNINDEXED, closed UNINDEXED)"""
#: Where a chat is in the index, and when it was last used as it was read.
READ = """CREATE TABLE IF NOT EXISTS read (home, host, id, used, row INTEGER, PRIMARY KEY (home, host, id)) WITHOUT ROWID"""
#: How long one search waits for the apps' own answers, and how many it opens among them.
LOOK_S, HITS = 8.0, 40
#: How many chats are read before they are searchable, and how long somebody waits for the newest to be.
BATCH, WAIT_S = 20, 5.0


@dataclass(frozen=True)
class Record:
    home: str
    host: str
    id: str
    title: str
    text: str
    chat: str | None = None
    closed: bool = False
    used: str = ""  # when it was last used, as its app says it; "": not known, so it is read again every time


class Change(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["enable", "disable", "clear"]
    revision: int = Field(ge=0)


class Search(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: str = Field(min_length=1, max_length=512)
    scope: Literal["local", "all"]


class SearchIndex:
    def __init__(self, root: Path):
        self.path = root.absolute() / "session-search.sqlite3"

    def connect(self, *, create: bool = False):
        if create:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            fd = os.open(self.path, os.O_CREAT | os.O_WRONLY, 0o600)
            os.close(fd)
        db = sqlite3.connect(self.path.as_uri() + "?mode=rw", uri=True)
        db.execute("PRAGMA secure_delete=ON")
        if create:
            db.execute("BEGIN IMMEDIATE")
            db.execute("CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id=1), enabled, revision, indexed_at)")
            db.execute("INSERT OR IGNORE INTO settings VALUES (1, 0, 0, NULL)")
            db.execute(TABLE)
            if db.execute("SELECT 1 FROM sqlite_schema WHERE name='read'").fetchone() is None:
                db.execute("DELETE FROM sessions")  # an index from before chats were read one by one: it fills anew
                db.execute(READ)
            db.commit()
        return db

    @staticmethod
    def state(db) -> dict:
        enabled, revision, last = db.execute("SELECT enabled, revision, indexed_at FROM settings WHERE id=1").fetchone()
        sessions = db.execute("SELECT count(*) FROM sessions").fetchone()[0]
        return {"enabled": bool(enabled), "revision": revision, "sessions": sessions, "indexedAt": last}

    def status(self) -> dict:
        if not self.path.exists():
            return DEFAULT.copy()
        with closing(self.connect()) as db, db:
            db.execute("BEGIN")
            if db.execute("SELECT 1 FROM sqlite_schema WHERE name='settings'").fetchone() is None:
                return DEFAULT.copy()
            return self.state(db)

    def update(self, revision: int, action: str) -> dict:
        with closing(self.connect(create=True)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            state = self.state(db)
            if revision != state["revision"]:
                raise HTTPException(409, "Search settings changed. Try again.")
            if action == "clear":
                db.execute("DROP TABLE sessions")
                db.execute("DROP TABLE read")
                db.execute(TABLE)
                db.execute(READ)
                db.execute("UPDATE settings SET indexed_at=NULL WHERE id=1")
            db.execute("UPDATE settings SET enabled=?, revision=revision+1 WHERE id=1", (action == "enable",))
            return self.state(db)

    def unread(self, records: list[Record]) -> list[Record]:
        """Those that aren't in the index as they are now."""
        with closing(self.connect(create=True)) as db:
            kept = {row.id: db.execute("SELECT used FROM read WHERE home=? AND host=? AND id=?", (row.home, row.host, row.id)).fetchone()
                    for row in records}
        return [row for row in records if not row.used or kept[row.id] is None or kept[row.id][0] != row.used]

    def put(self, revision: int, records: list[Record]) -> dict:
        """These chats as they are now. Nothing is written once the user turned search off or cleared it."""
        with closing(self.connect(create=True)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            state = self.state(db)
            if not state["enabled"] or revision != state["revision"]:
                return state
            for row in records:
                key = (row.home, row.host, row.id)
                if (old := db.execute("SELECT row FROM read WHERE home=? AND host=? AND id=?", key).fetchone()) is not None:
                    db.execute("DELETE FROM sessions WHERE rowid=?", old)
                at = db.execute("INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?)",
                                (*key, row.title, row.text, row.chat, row.closed)).lastrowid
                db.execute("INSERT OR REPLACE INTO read VALUES (?, ?, ?, ?, ?)", (*key, row.used, at))
            db.execute("UPDATE settings SET indexed_at=? WHERE id=1", (int(time.time()),))
            return self.state(db)

    def forget(self, gone: list[tuple[str, str, str]]) -> None:
        with closing(self.connect(create=True)) as db, db:
            for key in gone:
                if (old := db.execute("SELECT row FROM read WHERE home=? AND host=? AND id=?", key).fetchone()) is not None:
                    db.execute("DELETE FROM sessions WHERE rowid=?", old)
                    db.execute("DELETE FROM read WHERE home=? AND host=? AND id=?", key)

    def query(self, query: str, scope: str) -> list[dict]:
        terms = re.findall(r"[^\W_]+", query)[:24]
        with closing(self.connect()) as db, db:
            db.execute("BEGIN")
            if not self.state(db)["enabled"]:
                raise HTTPException(409, "Turn on search inside sessions.")
            if not terms:
                return []
            expression = " ".join(f'"{term}"' for term in terms)
            hits = db.execute("""
                SELECT home, host, id, title, snippet(sessions, 4, '', '', '…', 32), chat, closed
                FROM sessions WHERE sessions MATCH ? AND (? = 'all' OR host = 'local')
                ORDER BY rank LIMIT 40
                """, (expression, scope)).fetchall()
            return [{"home": home, "host": host, "id": record, "title": title, "snippet": snippet, "chat": chat,
                     "closed": bool(closed)} for home, host, record, title, snippet, chat, closed in hits]


def message_text(item) -> list[str]:
    if not isinstance(item, dict):
        return []
    body = item.get("body", item)
    if not isinstance(body, dict) or body.get("kind") != "message" or body.get("role") not in ("user", "assistant"):
        return []
    if "body" not in item and isinstance(text := item.get("text"), str) and text.strip():
        return [text]
    return [block["text"] for block in body.get("blocks") or [] if isinstance(block, dict)
            and block.get("type") == "text" and isinstance(block.get("text"), str) and block["text"].strip()]


async def chat_text(lane, chat: str) -> str:
    page = await lane.history(chat, PAGE_SIZE)
    batches = []
    last = None
    while True:
        items = page.get("items") or []
        batches.append([text for item in items for text in message_text(item)])
        first = min((item["sequence"] for item in items if isinstance(item, dict)
                     and type(item.get("sequence")) is int), default=None)
        if not page.get("hasOlder") or first is None or (last is not None and first >= last):
            break
        last = first
        page = await lane.older_history(chat, first, PAGE_SIZE)
    return "\n\n".join(text for batch in reversed(batches) for text in batch)


async def native_hits(app, query: str, scope: str) -> list[dict]:
    """A connected Orca may already have fuller text for saved, unstructured sessions."""
    try:
        value, _ = await orca_world.call(orca_world.rpc_for(app), "aiVault.searchSessions", {
            "query": query, "scope": "conversation", "limit": 40,
        }, timeout=5)
    except orca_world.CallFailed:
        return []
    hits = []
    for item in value.get("hits", []) if isinstance(value, dict) else []:
        if not isinstance(item, dict) or not isinstance(item.get("sessionId"), str):
            continue
        host = item.get("executionHostId") or "local"
        if scope == "local" and host != "local":
            continue
        structured = item.get("structuredSession")
        chat = structured.get("sessionId") if isinstance(structured, dict) else None
        evidence = item.get("evidence")
        snippet = evidence.get("snippet") if isinstance(evidence, dict) else None
        hits.append({"home": "orca", "host": host, "id": item["sessionId"], "title": item.get("title") or item["sessionId"],
                     "snippet": snippet or "", "chat": chat})
    return hits


async def orca_batches(app):
    """Orca's sessions (``orca_saved.py``): its chats, and the terminal sessions it keeps."""
    try:
        open_ids = {chat.session_id for chat in await app.state.lane.list_chats()}
        value, _ = await orca_world.call(orca_world.rpc_for(app), "aiVault.listSessions", EVERY, timeout=30)
    except (orca_world.CallFailed, OrcaUnavailable, OrcaCallError) as exc:
        logger.info("session search: Orca's sessions didn't read (%s)", exc)
        return
    entries = sessions(value) if isinstance(value, dict) else []
    for start in range(0, len(entries), BATCH):
        yield [record for entry in entries[start:start + BATCH] if (record := orca_record(entry, open_ids)) is not None]


def orca_record(entry: dict, open_ids: set[str]) -> Record | None:
    if not isinstance(entry.get("id"), str) and not chat_of(entry):
        return None
    preview = "\n\n".join(item["text"] for item in entry.get("previewMessages") or [] if isinstance(item, dict) and
                          item.get("role") in ("user", "assistant") and isinstance(item.get("text"), str))
    host = entry["executionHostId"] if isinstance(entry.get("executionHostId"), str) else "local"
    chat = chat_of(entry) or None
    ident = chat or entry["id"]
    return Record("orca", host, ident, str(entry.get("title") or ident), preview, chat, chat is not None and chat not in open_ids,
                  str(entry.get("modifiedAt") or entry.get("updatedAt") or ""))


async def home_batches(home_id: str, link):
    """One connected app's chats, a batch at a time; none of them is put on screen for it."""
    step = ""
    while True:
        try:
            items, step = await link.walk(step)
        except (ConnectionError, TimeoutError, HomeRpcError) as exc:
            logger.info("session search: %s's chats didn't read (%s)", home_id, exc)
            return
        for start in range(0, len(items), BATCH):
            yield [Record(home_id, "local", chat, str(item.get("title") or "Chat"), "", chat, False, str(item.get("modifiedAt") or ""))
                   for item in items[start:start + BATCH] if (chat := chat_id(home_id, item["resource"]))]
        if not step:
            return


async def read_chat(app, row: Record) -> Record:
    """The chat's own words. One nobody has open is let go again: the copy is on disk, not in memory."""
    lane = app.state.lane
    home = split_chat_id(row.id)
    found = lane.layers.homes.connected(home[0]) if home and getattr(lane, "layers", None) else None
    link = found.link if found is not None else None
    before = set(link.client.states) if link is not None else set()
    text, title, closed = "", row.title, row.closed
    try:
        text = await chat_text(lane, row.id)
        if link is not None and (summary := link.sessions.get(home[1])) is not None:
            title = short_title(summary.get("title"))
            closed = bool(int(summary.get("status") or 0) & IS_ARCHIVED)
    except (OrcaCallError, OrcaUnavailable, TimeoutError, ConnectionError):
        pass
    finally:
        if link is not None:
            state = link.client.states.get(home[1]) or {}
            for channel in {home[1], state.get("defaultChat")} & (link.client.states.keys() - before):
                with suppress(Exception):
                    await link.client.unsubscribe(channel)
    return replace(row, text=text or row.text, title=title, closed=closed)


def sources(app) -> list:
    """Every place chats are read from, each a run of batches."""
    layers = getattr(app.state.lane, "layers", None)
    homes = [(home_id, home.link) for home_id in list(layers.homes.homes)
             if (home := layers.homes.connected(home_id)) is not None] if layers is not None else []
    return [orca_batches(app), *(home_batches(home_id, link) for home_id, link in homes)]


async def app_hits(app, words: str) -> list[dict]:
    """The apps' own answer for chats the index hasn't come to: they are in the list from then on, and open from there."""
    layers = getattr(app.state.lane, "layers", None)
    if layers is None:
        return []
    asked = [home_id for home_id in list(layers.homes.homes) if layers.homes.connected(home_id) is not None]

    async def ask(home_id: str) -> list[dict]:
        link = layers.homes.connected(home_id).link
        return [{"home": home_id, "host": "local", "id": chat, "title": short_title(summary.get("title")), "snippet": "",
                 "chat": chat, "closed": bool(int(summary.get("status") or 0) & IS_ARCHIVED)}
                for resource in await link.find(words) if (summary := link.sessions.get(resource)) is not None
                and (chat := chat_id(home_id, resource))]

    found = await asyncio.gather(*(asyncio.wait_for(ask(home_id), LOOK_S) for home_id in asked), return_exceptions=True)
    return [hit for hits in found if isinstance(hits, list) for hit in hits]


class Filling:
    """The index being filled, one run at a time, beside whatever else goes on."""

    def __init__(self, app, index: SearchIndex, sources, read) -> None:
        self.app, self.index, self.sources, self.read = app, index, sources, read
        self.task: asyncio.Task | None = None
        self.first = asyncio.Event()  # something of this run is in the index
        self.whole = False  # one run came to the end: from then on it is enough to read down to what is known

    def start(self, revision: int) -> None:
        if self.task is None or self.task.done():
            self.first = asyncio.Event()
            self.task = asyncio.create_task(self._run(revision), name="fire-session-search")

    async def ready(self, *, some: bool) -> None:
        """Until this run is over, for a moment; with ``some``, until there is anything to search in at all."""
        await asyncio.wait({self.task}, timeout=WAIT_S)
        if some and not self.task.done():
            first = asyncio.ensure_future(self.first.wait())
            await asyncio.wait({self.task, first}, return_when=asyncio.FIRST_COMPLETED)
            first.cancel()

    async def _run(self, revision: int) -> None:
        going = self.sources(self.app)
        gate = asyncio.Semaphore(5)

        async def words(row: Record) -> Record:
            if row.chat is None:
                return row
            async with gate:
                return await self.read(self.app, row)

        try:
            while going:
                for batches in list(going):  # every app's newest before any app's second newest
                    batch = await anext(batches, None)
                    if batch is None:
                        going.remove(batches)
                        continue
                    news = await asyncio.to_thread(self.index.unread, batch)
                    if news:
                        state = await asyncio.to_thread(self.index.put, revision, list(await asyncio.gather(*map(words, news))))
                        if not state["enabled"] or state["revision"] != revision:
                            return  # turned off, or cleared
                        self.first.set()
                    elif self.whole and batch:
                        going.remove(batches)
                        await batches.aclose()
            self.whole = True
            await asyncio.to_thread(self.index.put, revision, [])  # read to the end, now
        except Exception:  # noqa: BLE001 - the next search starts another run
            logger.exception("session search: the index didn't fill")
        finally:
            for batches in going:
                with suppress(Exception):
                    await batches.aclose()


def mount(app: FastAPI, root: Path, *, sources=sources, read=read_chat) -> None:
    index = SearchIndex(root)
    filling = Filling(app, index, sources, read)

    def owner(request: Request) -> None:
        lane = getattr(app.state, "lane", None)
        if "authorization" in request.headers or getattr(lane, "allowed", None) is not None:
            raise HTTPException(403, "Open Agent Session Search in Fire Settings.")

    async def refresh(*, force: bool) -> dict:
        state = await asyncio.to_thread(index.status)
        if not state["enabled"]:
            raise HTTPException(409, "Turn on search inside sessions.")
        if force or not state["indexedAt"] or time.time() - state["indexedAt"] >= STALE_SECONDS:
            filling.start(state["revision"])
            await filling.ready(some=not state["sessions"])
            state = await asyncio.to_thread(index.status)
        return state

    async def still_there(hits: list[dict]) -> list[dict]:
        """A chat its app doesn't have any more is no result, and leaves the index."""
        layers = getattr(getattr(app.state, "lane", None), "layers", None)
        if layers is None:
            return hits

        async def there(hit: dict) -> bool:
            home = split_chat_id(hit["chat"] or "")
            found = layers.homes.connected(home[0]) if home else None
            if found is None:
                return True
            try:
                if home[1] not in found.link.sessions and not await asyncio.wait_for(found.link.reach(home[1]), LOOK_S):
                    return False
                return not is_helper(found.link.sessions.get(home[1]))  # one of the app's own, indexed before Fire knew
            except TimeoutError:
                return True
        kept = await asyncio.gather(*(there(hit) for hit in hits))
        if gone := [(hit["home"], hit["host"], hit["id"]) for hit, there_ in zip(hits, kept) if not there_]:
            await asyncio.to_thread(index.forget, gone)
        return [hit for hit, there_ in zip(hits, kept) if there_]

    @app.get(ROUTE)
    async def status(request: Request):
        owner(request)
        return await asyncio.to_thread(index.status)

    @app.post(ROUTE)
    async def change(request: Request, body: Change):
        owner(request)
        if body.action == "clear":
            filling.whole = False
        return await asyncio.to_thread(index.update, body.revision, body.action)

    @app.post(ROUTE + "/refresh")
    async def rebuild(request: Request):
        owner(request)
        return await refresh(force=True)

    @app.post(ROUTE + "/query")
    async def search(request: Request, body: Search):
        owner(request)
        state = await refresh(force=False)
        kept, native, apps = await asyncio.gather(asyncio.to_thread(index.query, body.query, body.scope),
                                                  native_hits(app, body.query, body.scope), app_hits(app, body.query))
        fresh = await asyncio.to_thread(index.status)
        if not fresh["enabled"] or fresh["revision"] != state["revision"]:
            raise HTTPException(409, "Search settings changed. Try again.")
        unique = {}
        for hit in await still_there(kept) + native + apps:
            unique.setdefault((hit["home"], hit["host"], hit["chat"] or hit["id"]), hit)
        return {"hits": list(unique.values())[:HITS], "index": fresh}
