"""A client for OpenCode's leased, loopback V2 HTTP server."""
from __future__ import annotations

import asyncio
import base64
from codecs import BOM_UTF8
from contextlib import aclosing, asynccontextmanager, suppress
from http.client import HTTPConnection, HTTPException
import json
import os
from pathlib import Path
import secrets
from urllib.parse import urlencode, urlsplit
import httpx
from websockets.asyncio.client import connect
from websockets.exceptions import WebSocketException

from fire_engine.cli_launch import launch
from fire_engine.fire_folder import fire_folder

MAX_RESPONSE = 16 * 1024 * 1024
PAGE_LIMIT = 10
INVENTORY_EVENTS = (
    "server.connected", "session.created", "session.renamed", "session.moved", "session.metadata.updated",
    "session.archived", "session.unarchived", "session.deleted", "session.forked", "project.updated",
)


class NativeError(RuntimeError):
    pass


class NativeHttpError(NativeError):
    """``said``: OpenCode's own words for it. A route this version doesn't have is a 404 without any."""
    def __init__(self, path, status, said=None):
        super().__init__(f"OpenCode {path} returned HTTP {status}.")
        self.status = status
        self.said = said


class Native:
    def __init__(self, url, password):
        parsed = urlsplit(url)
        if (parsed.scheme != "http" or parsed.hostname != "127.0.0.1" or not parsed.port
                or parsed.netloc != f"127.0.0.1:{parsed.port}" or parsed.path not in ("", "/")
                or parsed.query or parsed.fragment):
            raise NativeError("OpenCode did not start a loopback V2 server.")
        self.port = parsed.port
        self.terminal_lease = secrets.token_hex(16)
        self._headers = {"Authorization": "Basic " + base64.b64encode(f"opencode:{password}".encode()).decode()}

    def _request(self, path, params, *, binary=False, payload=None, method="GET", expected=200, extra_headers=None, timeout=4):
        conn = HTTPConnection("127.0.0.1", self.port, timeout=timeout)
        try:
            query = "?" + urlencode(params) if params else ""
            headers = {**self._headers, **(extra_headers or {})}
            if payload is not None:
                headers["Content-Type"] = "application/json"
            conn.request(method, path + query,
                         body=json.dumps(payload) if payload is not None else None, headers=headers)
            response = conn.getresponse()
            if response.status != expected and not (expected is None and response.status in (200, 204)):
                raise NativeHttpError(path, response.status, _said(response))
            if response.status == 204:
                return None
            body = response.read(MAX_RESPONSE + 1)
            if len(body) > MAX_RESPONSE:
                raise NativeError(f"OpenCode {path} exceeded the response limit.")
            return body if binary else json.loads(body)
        except (OSError, HTTPException, ValueError) as exc:
            raise NativeError(f"OpenCode {path} did not return a readable V2 response.") from exc
        finally:
            conn.close()

    async def get(self, path, **params):
        return await asyncio.to_thread(self._request, path, params)

    async def get_bytes(self, path, **params):
        return await asyncio.to_thread(self._request, path, params, binary=True)

    async def ask(self, method, path, payload=None, *, timeout=30, **params):
        """Any request of a chat: its JSON answer, or None for one that answers with nothing. ``timeout`` None: it takes as
        long as it takes, and hangs up when it is cancelled."""
        if timeout is None:
            return await self._ask_patiently(method, path, payload)
        return await asyncio.to_thread(self._request, path, params, method=method, payload=payload, expected=None, timeout=timeout)

    async def _ask_patiently(self, method, path, payload):
        try:
            async with httpx.AsyncClient(trust_env=False, timeout=httpx.Timeout(30, read=None)) as client:
                response = await client.request(method, f"http://127.0.0.1:{self.port}{path}", json=payload, headers=self._headers)
            if response.status_code not in (200, 204):
                raise NativeHttpError(path, response.status_code, _said(response))
            return response.json() if response.content else None
        except (httpx.HTTPError, ValueError) as exc:
            raise NativeError(f"OpenCode {path} did not return a readable V2 response.") from exc

    async def routes(self):
        """What this server offers, by its own description: {path: its methods}."""
        described = await self.ask("GET", "/openapi.json", timeout=8)
        paths = described.get("paths") if isinstance(described, dict) else None
        return {path: set(methods) for path, methods in paths.items() if isinstance(methods, dict)} if isinstance(paths, dict) else {}

    async def post(self, path, payload):
        return await asyncio.to_thread(self._request, path, {}, method="POST", payload=payload)

    async def rename_session(self, path, title):
        await asyncio.to_thread(self._request, path, {}, method="PATCH", expected=204, payload={"title": title})

    async def delete_session(self, path):
        await asyncio.to_thread(self._request, path, {}, method="DELETE", expected=204)

    async def remove_terminal(self, path):
        await asyncio.to_thread(self._request, path, {}, method="DELETE", expected=204)

    async def terminal_ticket(self, path):
        answer = await asyncio.to_thread(self._request, f"{path}/connect-token", {}, method="POST",
                                         extra_headers={"x-opencode-ticket": "1"})
        ticket = answer["data"]["ticket"]
        if not isinstance(ticket, str) or not ticket:
            raise NativeError("OpenCode did not issue a terminal ticket.")
        return ticket

    async def send_terminal(self, path, text, cursor):
        ticket = await self.terminal_ticket(path)
        query = urlencode({"ticket": ticket, "role": "controller", "cursor": cursor})
        try:
            async with asyncio.timeout(4):
                async with connect(f"ws://127.0.0.1:{self.port}{path}/connect?{query}",
                                   proxy=None, close_timeout=1, max_size=MAX_RESPONSE) as stream:
                    attached = json.loads(await stream.recv())
                    if (attached.get("type") != "attached" or attached.get("role") != "controller"
                            or attached.get("info", {}).get("status") != "running"):
                        raise NativeError("OpenCode did not grant terminal input.")
                    await stream.send(text.encode())
                    pong = await stream.ping()
                    await pong
        except (WebSocketException, ValueError) as exc:
            raise NativeError("OpenCode did not accept terminal input.") from exc

    async def session_page(self, cursor=None, *, limit=100, **filters):
        """One page of the sessions, last changed first, and the cursor of the next one or None."""
        page = await self.get("/api/session", **filters, limit=limit, **({"cursor": cursor} if cursor else {"order": "desc"}))
        edges = page.get("cursor") if isinstance(page, dict) else None
        upcoming = edges.get("next") if isinstance(edges, dict) else None
        return records(page, envelope=True), upcoming if isinstance(upcoming, str) and upcoming else None

    async def sessions(self, **filters):
        rows, cursor = [], None
        for _ in range(PAGE_LIMIT):
            page, upcoming = await self.session_page(cursor, **filters)
            rows.extend(page)
            if upcoming is None:
                return rows, False
            if cursor == upcoming:
                break
            cursor = upcoming
        return rows, True

    async def inventory_events(self):
        """The companion's volatile same-server events. Each attach requests a fresh catalogue."""
        async with aclosing(self.events(INVENTORY_EVENTS)) as stream:
            async for payload in stream:
                if payload is None or payload.get("type") in INVENTORY_EVENTS[1:]:
                    yield payload

    async def events(self, types=()):
        """The server's events as they happen (all of them, or ``types``); None first, once it is listening. They are
        live only: what happens while nobody listens is in the lists alone."""
        try:
            async with httpx.AsyncClient(trust_env=False, timeout=httpx.Timeout(4, read=None)) as client:
                async with client.stream("GET", f"http://127.0.0.1:{self.port}/api/event",
                                         params=[("types", kind) for kind in types],
                                         headers={**self._headers, "Accept": "text/event-stream"}) as response:
                    if response.status_code != 200:
                        raise NativeHttpError("/api/event", response.status_code)
                    if "text/event-stream" not in response.headers.get("content-type", ""):
                        raise NativeError("OpenCode did not serve V2 inventory events.")
                    yield None
                    async for data in event_data(response.aiter_bytes()):
                        try:
                            event = json.loads(data)
                        except ValueError:
                            continue
                        payload = event.get("payload", event) if isinstance(event, dict) else None
                        if isinstance(payload, dict) and isinstance(payload.get("type"), str):
                            yield payload
        except httpx.HTTPError as exc:
            raise NativeError("OpenCode's V2 event stream disconnected.") from exc


async def event_data(chunks):
    """What each event of a text/event-stream carries. Its lines end at CRLF, LF or CR and nowhere else, which is how
    ``bytes`` are cut; httpx cuts text, also at U+2028, U+2029 and U+0085, which JSON has as they are inside a string."""
    pieces, data, begun, returned = [], [], False, False
    async for chunk in chunks:
        for piece in chunk.splitlines(keepends=True):
            half, returned = returned and piece == b"\n", False
            if half:  # of a CRLF that came in two chunks
                continue
            pieces.append(piece)
            if not piece.endswith((b"\r", b"\n")):
                continue
            returned = piece.endswith(b"\r")
            line = b"".join(pieces).rstrip(b"\r\n")
            pieces.clear()
            if not begun:
                begun, line = True, line.removeprefix(BOM_UTF8)
            name, _, value = line.partition(b":")
            if name == b"data":
                data.append(value.removeprefix(b" "))
            elif not line and data:
                yield b"\n".join(data).decode("utf-8", "replace")
                data.clear()


def _said(response):
    try:
        body = json.loads((response.content if isinstance(response, httpx.Response) else response.read(64 * 1024)) or b"null")
    except (OSError, HTTPException, ValueError):
        return None
    return str(body.get("message") or body.get("_tag") or "") or None if isinstance(body, dict) else None


def records(value, *, envelope=False):
    if envelope:
        value = value.get("data") if isinstance(value, dict) else None
    if not isinstance(value, list) or not all(isinstance(record, dict) for record in value):
        raise NativeError("OpenCode returned an unexpected V2 list.")
    return value


async def start_server(program):
    """A server of Fire's own: ``(client, process)``. It stops when its stdin closes, also when Fire ends abruptly."""
    password = secrets.token_urlsafe(32)
    command, env = launch([program, "serve", "--stdio", "--hostname", "127.0.0.1", "--port", "0"], app="opencode")
    env["OPENCODE_PASSWORD"] = password
    proc = await asyncio.create_subprocess_exec(*command, env=env, cwd=fire_folder(),
                                               stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                                               stderr=asyncio.subprocess.DEVNULL)
    try:
        ready = json.loads(await asyncio.wait_for(proc.stdout.readline(), 8))
        if not isinstance(ready, dict) or not isinstance(ready.get("url"), str):
            raise NativeError("The installed OpenCode did not offer a V2 read companion.")
        client = Native(ready["url"], password)
        info = await client.get("/api/info")
        if not isinstance(info, dict) or not str(info.get("version", "")).startswith("2."):
            raise NativeError("OpenCode V2 is required for native inventory.")
        return client, proc
    except BaseException:
        await stop_server(proc)
        raise


async def stop_server(proc):
    """Closing its stdin releases the server; one that stays is ended."""
    proc.stdin.close()
    try:
        await asyncio.wait_for(proc.wait(), 2)
    except TimeoutError:
        with suppress(ProcessLookupError):
            proc.terminate()
        try:
            await asyncio.wait_for(proc.wait(), 2)
        except TimeoutError:
            with suppress(ProcessLookupError):
                proc.kill()
            await proc.wait()


@asynccontextmanager
async def companion(program):
    """Close stdin to release the server, even when the host exits abruptly."""
    client, proc = await start_server(program)
    try:
        yield client, proc
    finally:
        await stop_server(proc)


def service_file():
    """Where OpenCode's terminal writes down the background service all its windows share."""
    root = os.environ.get("XDG_STATE_HOME")
    return Path(root if root else Path.home() / ".local" / "state") / "opencode" / "service.json"


async def shared_service():
    """The background service the user's own OpenCode uses, when it is running: Fire only ever joins it. None otherwise."""
    try:
        written = json.loads(await asyncio.to_thread(service_file().read_text, "utf-8"))
        client = Native(written["url"], written.get("password") or "")
        info = await client.get("/api/info")
        return client if info["pid"] == written["pid"] else None  # an old note, and another program on its port
    except (NativeError, OSError, ValueError, KeyError, TypeError):
        return None
