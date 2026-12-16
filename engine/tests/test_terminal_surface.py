from contextlib import asynccontextmanager
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect


def test_terminal_socket_rejects_authenticated_agents_and_chat_limited_doors_before_attach(monkeypatch):
    from fire_engine.app import HostOriginGuard
    from fire_engine.terminal_routes import ADAPTERS, mount

    app = FastAPI()
    app.state.lane = SimpleNamespace(allowed=None)
    mount(app)

    def never_attach(*args):
        pytest.fail('The native adapter received an unauthorized attachment')

    monkeypatch.setitem(ADAPTERS, 'orca', never_attach)
    monkeypatch.setenv('FIRE_SESSION_SECRET', 'owner-session')
    guard = HostOriginGuard(app, port=8848)
    guard.agent_token = b'agent-token'
    origin = 'http://127.0.0.1:8848'
    socket = 'ws://127.0.0.1:8848/api/terminals/ws?home=orca&terminal=one'
    with TestClient(guard, base_url=origin) as client:
        with pytest.raises(WebSocketDisconnect) as agent:
            with client.websocket_connect(socket, headers={'Authorization': 'Bearer agent-token'}):
                pass
        assert agent.value.code == 1008 and agent.value.reason == ''
        app.state.lane.allowed = {'chat'}
        with pytest.raises(WebSocketDisconnect) as restricted:
            with client.websocket_connect(socket, headers={'Origin': origin, 'Cookie': 'fire_session=owner-session'}):
                pass
        assert restricted.value.code == 1008 and restricted.value.reason == ''


def test_terminal_socket_streams_binary_and_forwards_input_and_resize_in_order(monkeypatch):
    from fire_engine import terminal_routes

    calls = []
    app = FastAPI()
    app.state.lane = SimpleNamespace(allowed=None)
    terminal_routes.mount(app)

    class Terminal:
        async def output(self):
            yield {'type': 'ready'}
            yield b'\x1b[31mred'
            import anyio
            await anyio.sleep_forever()

        async def input(self, keys):
            calls.append(keys)

        async def resize(self, cols, rows):
            calls.append((cols, rows))

    @asynccontextmanager
    async def attach(app, handle):
        calls.append(handle)
        try:
            yield Terminal()
        finally:
            calls.append('detached')

    monkeypatch.setitem(terminal_routes.ADAPTERS, 'orca', attach)
    with TestClient(app) as client:
        with client.websocket_connect('/api/terminals/ws?home=orca&terminal=one') as socket:
            assert socket.receive_json() == {'type': 'ready'}
            assert socket.receive_bytes() == b'\x1b[31mred'
            socket.send_json({'type': 'resize', 'cols': 110, 'rows': 40})
            socket.send_bytes(b'\x1b[A\r')
            socket.send_json({'type': 'resize', 'cols': 999999, 'rows': 40})
            assert socket.receive_json() == {'type': 'unavailable'}
    assert calls == ['one', (110, 40), b'\x1b[A\r', 'detached']
