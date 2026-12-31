"""Owner HTTP and event-stream transport for Nod's self-host API."""
from __future__ import annotations

import asyncio
from base64 import b64encode
from contextlib import closing, suppress
from http.client import HTTPConnection, HTTPException, HTTPSConnection
import json
import socket
from urllib.parse import quote, urlsplit
from uuid import UUID, uuid4

from fire_engine.desktop_platform import download_tls_context


class NodError(Exception):
    def __init__(self, message, status=None):
        super().__init__(message)
        self.status = status


def uuid_text(value: object) -> bool:
    try:
        return isinstance(value, str) and str(UUID(value)) == value
    except ValueError:
        return False


class NodClient:
    def __init__(self, url: str, token: str):
        endpoint = urlsplit(url)
        if (not endpoint.hostname or endpoint.username is not None or endpoint.query or endpoint.fragment
                or endpoint.path not in ("", "/")
                or not (endpoint.scheme == "https" or (
                    endpoint.scheme == "http" and endpoint.hostname in {"127.0.0.1", "localhost", "::1"}))):
            raise NodError("Use a Nod HTTPS origin or a loopback HTTP origin.")
        if not token or not token.isascii() or any(c.isspace() for c in token):
            raise NodError("The Nod token file must contain its server access token.")
        self.endpoint = endpoint
        self.headers = {"Authorization": f"Bearer {token}"}

    def _connection(self, timeout):
        host, port = self.endpoint.hostname, self.endpoint.port
        if self.endpoint.scheme == "https":
            return HTTPSConnection(host, port, timeout=timeout, context=download_tls_context())
        return HTTPConnection(host, port, timeout=timeout)

    def _request(self, method, path, body, kind="application/json", timeout=8, raw=False):
        headers = self.headers
        if body is not None:
            headers = {**headers, "Content-Type": kind}
            body = json.dumps(body).encode("utf-8") if kind == "application/json" else body
        with closing(self._connection(timeout)) as connection:
            connection.request(method, path, body=body, headers=headers)
            with connection.getresponse() as response:
                data = response.read()
                if not 200 <= response.status < 300:
                    if 400 <= response.status < 500 and data:
                        error = json.loads(data)
                        if isinstance(error, dict) and isinstance(error.get("error"), str):
                            raise NodError(error["error"][:350], response.status)
                    raise HTTPException(str(response.status))
                return data if raw else json.loads(data) if data else None

    async def request(self, method, path, body=None):
        try:
            return await asyncio.to_thread(self._request, method, path, body)
        except (OSError, HTTPException, ValueError) as exc:
            if method == "GET":
                raise NodError(f"Nod did not return {path}.") from exc
            raise NodError("Nod did not confirm the change. Check its status before retrying.") from exc

    async def upload(self, name, kind, data):
        """One file into Nod, as its own window sends one (multipart, one part)."""
        mark = f"fire-{uuid4().hex}"
        head = (f'--{mark}\r\nContent-Disposition: form-data; name="file"; filename="{quote(name, safe=" ")}"; '
                f"filename*=UTF-8''{quote(name)}\r\nContent-Type: {kind}\r\n\r\n")
        body = head.encode("ascii") + data + f"\r\n--{mark}--\r\n".encode("ascii")
        try:
            return await asyncio.to_thread(self._request, "POST", "/api/uploads", body, f"multipart/form-data; boundary={mark}", 120)
        except (OSError, HTTPException, ValueError) as exc:
            raise NodError("Nod did not take the file.") from exc

    async def download(self, path):
        try:
            return await asyncio.to_thread(self._request, "GET", path, None, timeout=120, raw=True)
        except (OSError, HTTPException, ValueError) as exc:
            raise NodError("Nod did not return the file.") from exc

    def _app_logo(self, path):
        with closing(self._connection(2)) as connection:
            connection.request("GET", path, headers=self.headers)
            with connection.getresponse() as response:
                mime = response.headers.get_content_type()
                if response.status != 200 or mime not in {"image/png", "image/jpeg", "image/webp", "image/svg+xml"}:
                    return None
                data = response.read(16_385)
                if 0 < len(data) <= 16_384:
                    return f"data:{mime};base64," + b64encode(data).decode("ascii")
        return None

    async def app_logo(self, path):
        try:
            return await asyncio.to_thread(self._app_logo, path)
        except (OSError, HTTPException):
            return None

    async def state_read(self):
        state = await self.request("GET", "/api/state")
        if (not isinstance(state, dict) or not uuid_text(state.get("threadId"))
                or not isinstance(state.get("configuration"), dict)
                or not all(isinstance(state.get(k), list) and all(isinstance(v, dict) for v in state[k])
                           for k in ("turns", "messages"))
                or not all(uuid_text(t.get("id")) and isinstance(t.get("createdAt"), str)
                           and isinstance(t.get("status"), str) and isinstance(t.get("source"), str)
                           for t in state["turns"])
                or not all(uuid_text(m.get("id")) and isinstance(m.get("text"), str)
                           and m.get("role") in ("user", "assistant") for m in state["messages"])):
            raise NodError("Nod returned an unsupported conversation snapshot.")
        return state

    async def events(self):
        connection = self._connection(30)

        def open_stream():
            connection.request("GET", "/api/events", headers=self.headers)
            transport = connection.sock
            response = connection.getresponse()
            if response.status != 200 or response.headers.get_content_type() != "text/event-stream":
                response.close()
                raise NodError("Nod refused its live event stream.")
            return response, transport

        response = transport = None
        try:
            # Shield the open so cleanup gets the socket even if shutdown races the connection.
            opening = asyncio.create_task(asyncio.to_thread(open_stream))
            try:
                response, transport = await asyncio.shield(opening)
            except asyncio.CancelledError:
                with suppress(OSError, HTTPException, NodError):
                    response, transport = await opening
                raise
            data = []
            while raw := await asyncio.to_thread(response.readline):
                line = raw.decode("utf-8").rstrip("\r\n")
                if not line and data:
                    event = json.loads("\n".join(data))
                    data.clear()
                    if isinstance(event, dict):
                        yield event
                elif line.startswith("data:"):
                    data.append(line[5:].removeprefix(" "))
        except (OSError, HTTPException, ValueError) as exc:
            raise NodError("Nod’s live connection dropped.") from exc
        finally:
            if transport:
                with suppress(OSError):
                    transport.shutdown(socket.SHUT_RDWR)
            if response:
                response.close()
            connection.close()
