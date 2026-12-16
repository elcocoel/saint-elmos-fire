"""A client for OpenCode's leased, loopback V2 HTTP server."""
from __future__ import annotations

import asyncio
import base64
from contextlib import asynccontextmanager, suppress
from http.client import HTTPConnection, HTTPException
import json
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
    def __init__(self, path, status):
        super().__init__(f"OpenCode {path} returned HTTP {status}.")
        self.status = status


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

    def _request(self, path, params, *, binary=False, payload=None, method="GET", expected=200, extra_headers=None):
        conn = HTTPConnection("127.0.0.1", self.port, timeout=4)
        try:
            query = "?" + urlencode(params) if params else ""
            headers = {**self._headers, **(extra_headers or {})}
            if payload is not None:
                headers["Content-Type"] = "application/json"
            conn.request(method, path + query,
                         body=json.dumps(payload) if payload is not None else None, headers=headers)
            response = conn.getresponse()
            if response.status != expected:
                raise NativeHttpError(path, response.status)
            if expected == 204:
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

    async def sessions(self, **filters):
        rows, cursor = [], None
        for _ in range(PAGE_LIMIT):
            query = {**filters, "limit": 100, **({"cursor": cursor} if cursor else {})}
            page = await self.get("/api/session", **query)
            rows.extend(records(page, envelope=True))
            edges = page.get("cursor")
            upcoming = edges.get("next") if isinstance(edges, dict) else None
            if not isinstance(upcoming, str) or not upcoming:
                return rows, False
            if cursor == upcoming:
                break
            cursor = upcoming
        return rows, True

    async def inventory_events(self):
        """The companion's volatile same-server events. Each attach requests a fresh catalogue."""
        try:
            async with httpx.AsyncClient(trust_env=False, timeout=httpx.Timeout(4, read=None)) as client:
                async with client.stream("GET", f"http://127.0.0.1:{self.port}/api/event",
                                         params=[("types", kind) for kind in INVENTORY_EVENTS],
                                         headers={**self._headers, "Accept": "text/event-stream"}) as response:
                    if response.status_code != 200:
                        raise NativeHttpError("/api/event", response.status_code)
                    if "text/event-stream" not in response.headers.get("content-type", ""):
                        raise NativeError("OpenCode did not serve V2 inventory events.")
                    yield None
                    async for line in response.aiter_lines():
                        if not line.startswith("data:"):
                            continue
                        try:
                            event = json.loads(line[5:])
                        except ValueError:
                            continue
                        payload = event.get("payload", event) if isinstance(event, dict) else None
                        if isinstance(payload, dict) and payload.get("type") in INVENTORY_EVENTS[1:]:
                            yield payload
        except httpx.HTTPError as exc:
            raise NativeError("OpenCode's V2 inventory stream disconnected.") from exc


def records(value, *, envelope=False):
    if envelope:
        value = value.get("data") if isinstance(value, dict) else None
    if not isinstance(value, list) or not all(isinstance(record, dict) for record in value):
        raise NativeError("OpenCode returned an unexpected V2 list.")
    return value


@asynccontextmanager
async def companion(program):
    """Close stdin to release the server, even when the host exits abruptly."""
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
        yield client, proc
    finally:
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
