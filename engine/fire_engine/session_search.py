"""The owner's opt-in index of conversation text from connected homes."""
from __future__ import annotations

import asyncio
from contextlib import closing
from dataclasses import dataclass
import os
from pathlib import Path
import re
import sqlite3
import time
from typing import Literal

from fastapi import FastAPI, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from fire_engine import orca_world
from fire_engine.homes.supervisor import split_chat_id
from fire_engine.orca_chat import OrcaCallError
from fire_engine.orca_rpc import OrcaUnavailable

ROUTE = "/api/settings/session-search"
PAGE_SIZE = 200
STALE_SECONDS = 60
DEFAULT = {"enabled": False, "revision": 0, "sessions": 0, "indexedAt": None}
TABLE = """CREATE VIRTUAL TABLE IF NOT EXISTS sessions USING fts5(
    home UNINDEXED, host UNINDEXED, id UNINDEXED, title, text, chat UNINDEXED, closed UNINDEXED)"""


@dataclass(frozen=True)
class Record:
    home: str
    host: str
    id: str
    title: str
    text: str
    chat: str | None = None
    closed: bool = False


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
                db.execute(TABLE)
                db.execute("UPDATE settings SET indexed_at=NULL WHERE id=1")
            db.execute("UPDATE settings SET enabled=?, revision=revision+1 WHERE id=1", (action == "enable",))
            return self.state(db)

    def replace(self, revision: int, records: list[Record]) -> dict:
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            state = self.state(db)
            if not state["enabled"] or revision != state["revision"]:
                return state
            db.execute("DELETE FROM sessions")
            db.executemany("INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?)",
                           ((row.home, row.host, row.id, row.title, row.text, row.chat, row.closed) for row in records))
            db.execute("UPDATE settings SET indexed_at=? WHERE id=1", (int(time.time()),))
            return self.state(db)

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


async def native_sessions(app) -> list:
    try:
        value, _ = await orca_world.call(orca_world.rpc_for(app), "aiVault.listSessions", {"unlimited": True}, timeout=30)
        return (value.get("sessions") or []) if isinstance(value, dict) else []
    except orca_world.CallFailed:
        return []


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


async def collect_sessions(app) -> list[Record]:
    lane = app.state.lane

    async def open_chats():
        try:
            return await lane.list_chats()
        except OrcaUnavailable:
            return []

    records, chats = await asyncio.gather(native_sessions(app), open_chats())
    sources = {}
    layers = getattr(lane, "layers", None)
    for chat in chats:
        if layers is not None and layers.is_helper(chat.session_id):  # no row of the list, and none here
            continue
        home = split_chat_id(chat.session_id)
        sources[chat.session_id] = (home[0] if home else "orca", "local", chat.title, "", False)
    if layers:
        homes = list(layers.homes.homes)
        linked = await asyncio.gather(*(layers.closed(home) for home in homes))
        for home, workspaces in zip(homes, linked):
            for closed in workspaces.values():
                for row in closed:
                    sources[row["sessionId"]] = (home, "local", row["title"], "", True)
    saved = []
    for record in records:
        if not isinstance(record, dict) or not isinstance(record.get("id"), str):
            continue
        messages = record.get("previewMessages") or []
        preview = "\n\n".join(item["text"] for item in messages if isinstance(item, dict) and
                              item.get("role") in ("user", "assistant") and isinstance(item.get("text"), str))
        title = record["title"] if isinstance(record.get("title"), str) else record["id"]
        host = record["executionHostId"] if isinstance(record.get("executionHostId"), str) else "local"
        structured = record.get("structuredSession")
        chat = structured.get("sessionId") if isinstance(structured, dict) else None
        if isinstance(chat, str) and chat:
            sources[chat] = ("orca", host, title, preview, chat not in sources)
        else:
            saved.append(Record("orca", host, record["id"], title, preview))

    parallel = asyncio.Semaphore(5)

    async def read(chat: str, home: str, host: str, title: str, preview: str, closed: bool) -> Record:
        try:
            async with parallel:
                text = await chat_text(lane, chat)
        except (OrcaCallError, OrcaUnavailable):
            text = ""
        return Record(home, host, chat, title, text or preview, chat, closed)

    return saved + list(await asyncio.gather(*(read(chat, *source) for chat, source in sources.items())))


def mount(app: FastAPI, root: Path, *, collect=collect_sessions) -> None:
    index = SearchIndex(root)
    indexing = asyncio.Lock()

    def owner(request: Request) -> None:
        lane = getattr(app.state, "lane", None)
        if "authorization" in request.headers or getattr(lane, "allowed", None) is not None:
            raise HTTPException(403, "Open Agent Session Search in Fire Settings.")

    async def refresh(*, force: bool) -> dict:
        async with indexing:
            state = await asyncio.to_thread(index.status)
            if not state["enabled"]:
                raise HTTPException(409, "Turn on search inside sessions.")
            if force or not state["indexedAt"] or time.time() - state["indexedAt"] >= STALE_SECONDS:
                records = await collect(app)
                state = await asyncio.to_thread(index.replace, state["revision"], records)
            return state

    @app.get(ROUTE)
    async def status(request: Request):
        owner(request)
        return await asyncio.to_thread(index.status)

    @app.post(ROUTE)
    async def change(request: Request, body: Change):
        owner(request)
        return await asyncio.to_thread(index.update, body.revision, body.action)

    @app.post(ROUTE + "/refresh")
    async def rebuild(request: Request):
        owner(request)
        return await refresh(force=True)

    @app.post(ROUTE + "/query")
    async def search(request: Request, body: Search):
        owner(request)
        state = await refresh(force=False)
        kept, native = await asyncio.gather(asyncio.to_thread(index.query, body.query, body.scope),
                                            native_hits(app, body.query, body.scope))
        fresh = await asyncio.to_thread(index.status)
        if not fresh["enabled"] or fresh["revision"] != state["revision"]:
            raise HTTPException(409, "Search settings changed. Try again.")
        unique = {}
        for hit in kept + native:
            unique.setdefault((hit["home"], hit["host"], hit["chat"] or hit["id"]), hit)
        return {"hits": list(unique.values())[:40], "index": fresh}
