"""Minimal Orca runtime RPC client over the local unix socket.

Port of tools/orca-client/orca_rpc.mjs (same framing as the orca
CLI): one connection per call, one newline-terminated JSON request
``{"id", "authToken", "method", "params"}``, frames carrying ``_keepalive`` are
skipped, and the first real frame (``{"id", "ok", "result"|"error"}``) is the
answer.

The runtime file is re-read on every call because an Orca restart rotates both
the socket path and the token. The token is held only in a local variable for
the duration of one call: it never appears in reprs, logs or exceptions.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import uuid
from pathlib import Path
from fire_engine import preview_mode
from fire_engine.desktop_platform import app_data, orca_endpoint, open_orca_pipe

logger = logging.getLogger(__name__)

DEFAULT_RUNTIME_JSON = app_data("orca") / "orca-runtime.json"
RUNTIME_ENV = "FIRE_ORCA_RUNTIME"  # a scratch Orca's runtime file; wins over HOME everywhere
_READ_LIMIT = 64 * 1024 * 1024  # history pages can be large; never cap a line by accident


def runtime_json_path(env: dict | None = None) -> Path:
    """The one place the engine decides which ``orca-runtime.json`` it reads: ``FIRE_ORCA_RUNTIME`` when set,
    else the one under HOME. Read at call time, so a scratch engine never falls back to the real Orca."""
    raw = (os.environ if env is None else env).get(RUNTIME_ENV)
    return Path(raw).expanduser() if raw else DEFAULT_RUNTIME_JSON


class OrcaUnavailable(RuntimeError):
    """The Orca runtime socket could not be reached or did not answer."""


class OrcaRpc:
    def __init__(self, runtime_json: Path | None = None) -> None:
        self.runtime_json = Path(runtime_json) if runtime_json else runtime_json_path()

    def __repr__(self) -> str:  # never show anything read from the runtime file
        return f"OrcaRpc(runtime_json={str(self.runtime_json)!r})"

    def _endpoint_and_token(self) -> tuple[str, str]:
        try:
            meta = json.loads(self.runtime_json.read_text())
        except FileNotFoundError:
            raise OrcaUnavailable("Orca runtime file not found (is Orca running?)") from None
        except Exception:
            raise OrcaUnavailable("Orca runtime file is unreadable") from None
        if not isinstance(meta, dict) or not isinstance(meta.get("transports"), list):
            raise OrcaUnavailable("Orca runtime file has no transports")
        endpoint = orca_endpoint(meta)
        token = meta.get("authToken")
        if not endpoint or not isinstance(token, str):
            raise OrcaUnavailable("Orca runtime file has no unix transport")
        return str(endpoint), token

    async def accepts_connections(self, *, timeout_s: float) -> bool:
        """Does the profile's socket take a connection? Nothing is sent, so Orca reads no state for it."""
        try:
            endpoint, _ = self._endpoint_and_token()
            async with asyncio.timeout(timeout_s):
                _, writer = await open_orca_pipe(endpoint, 8192)
                writer.close()
                await writer.wait_closed()
        except (OrcaUnavailable, TimeoutError, OSError, ValueError):
            return False
        return True

    async def call(self, method: str, params: dict | None = None, *, timeout_s: float = 8.0,
                   orchestration_contract_version: int | None = None, orchestration_request_id: str | None = None) -> dict:
        """One request, one answer frame. Raises OrcaUnavailable on transport failure."""
        if preview_mode.on() and not preview_mode.orca_method_allowed(method):
            preview_mode.refuse_orca(method)
            raise OrcaUnavailable(preview_mode.MESSAGE)
        endpoint, token = self._endpoint_and_token()
        envelope = {"id": str(uuid.uuid4()), "authToken": token, "method": method, "params": params or {}}
        if orchestration_contract_version is not None:
            envelope["orchestrationContractVersion"] = orchestration_contract_version
            envelope["orchestrationRequestId"] = orchestration_request_id or str(uuid.uuid4())
        request = json.dumps(envelope)
        del envelope
        del token
        writer = None
        try:
            async with asyncio.timeout(timeout_s):
                reader, writer = await open_orca_pipe(endpoint, _READ_LIMIT)
                writer.write(request.encode("utf-8") + b"\n")
                del request
                await writer.drain()
                while True:
                    line = await reader.readline()
                    if not line:
                        raise OrcaUnavailable(f"Orca closed the socket during {method}")
                    if not line.strip():
                        continue
                    frame = json.loads(line)
                    if isinstance(frame, dict) and frame.get("_keepalive"):
                        continue
                    return frame
        except OrcaUnavailable:
            raise
        except TimeoutError:
            raise OrcaUnavailable(f"Orca did not answer {method} within {timeout_s:g}s") from None
        except (OSError, ValueError) as exc:
            # Message names the failure class only; the request (with its token)
            # is never part of an exception.
            raise OrcaUnavailable(f"Orca runtime socket error during {method}: {type(exc).__name__}") from None
        finally:
            if writer is not None:
                writer.close()
                try:
                    await writer.wait_closed()
                except Exception:
                    pass
