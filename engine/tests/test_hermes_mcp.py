import asyncio
import json
from types import SimpleNamespace

import pytest

from fire_engine import mcp_connectors, mcp_registration


def test_selected_profile_drives_inventory_and_removal(tmp_path):
    root = tmp_path / "hermes"
    picked = root / "profiles" / "scratch"
    picked.mkdir(parents=True)
    (root / "active_profile").write_text("scratch\n")
    (root / "config.yaml").write_text("mcp_servers: {other: {command: /usr/bin/false}}\n")
    (picked / "config.yaml").write_text("mcp_servers: {notes: {command: /usr/bin/true}}\n")
    environment = {"HERMES_HOME": str(root)}
    storage = mcp_registration.Registrations(tmp_path)
    app = SimpleNamespace(state=SimpleNamespace(mcp_registrations=storage))
    scope = mcp_registration.hermes_mcp.selected_profile(environment).scope
    state = storage.read()
    state["copies"][mcp_registration.copy_key("hermes", "notes", scope)] = mcp_registration.digest(
        {"command": "/usr/bin/true"})
    storage.save(state)

    pairs = mcp_connectors.declared_servers(app, "hermes", [], environment, [])
    assert [(row["name"], row["removable"]) for row, _ in pairs] == [("notes", True)]
    (root / "active_profile").write_text("default\n")
    pairs = mcp_connectors.declared_servers(app, "hermes", [], environment, [])
    assert [(row["name"], row["removable"]) for row, _ in pairs] == [("other", False)]
    assert mcp_registration.hermes_mcp.selected_profile({"HERMES_HOME": str(picked)}).scope == scope


def test_hermes_first_confirmation_and_every_removal_are_bound_to_the_profile(tmp_path):
    storage = mcp_registration.Registrations(tmp_path)
    source = {"home": "fire", "id": "notes"}
    config = {"command": "/usr/bin/true"}
    scope, other_scope = "1" * 64, "2" * 64
    writes = []

    async def native(params):
        writes.append(params)
        return {"registered": not params["remove"]}

    async def exercise():
        add = {"app": "hermes", "source": source, "registrationScope": scope}
        confirmation = await storage.change(add, ("notes", config), native)
        assert not writes and not storage.path.exists()
        with pytest.raises(ValueError, match="confirmation changed"):
            await storage.change({**add, "registrationScope": other_scope, **confirmation}, ("notes", config), native)
        confirmation = await storage.change(add, ("notes", config), native)
        assert await storage.change({**add, **confirmation}, ("notes", config), native) == {"registered": True}
        assert writes[-1]["registrationScope"] == scope

        remove = {**add, "remove": True, "source": {"home": "hermes", "id": "notes"}}
        with pytest.raises(ValueError, match="original copy"):
            await storage.change({**remove, "registrationScope": other_scope}, ("notes", config), native)
        confirmation = await storage.change(remove, ("notes", config), native)
        assert len(writes) == 1
        assert await storage.change({**remove, **confirmation}, ("notes", config), native) == {"registered": False}
        assert storage.read()["copies"] == {}
        assert await storage.change(add, ("second", config), native) == {"registered": True}

    asyncio.run(exercise())


@pytest.mark.parametrize("raw", [
    {"url": "https://example.invalid/mcp", "auth": "oauth"},
    {"url": "https://example.invalid/mcp", "oauth": {"client_secret": "secret"}},
    {"url": "https://example.invalid/mcp?token=secret"},
    {"url": "https://user:secret@example.invalid/mcp"},
    {"url": "https://example.invalid/mcp", "headers": {"Authorization": "secret"}},
    {"command": "/usr/bin/true", "env": {"TOKEN": "secret"}},
    {"command": "/usr/bin/true", "cwd": "/tmp"},
])
def test_hermes_dims_credentials_and_unsupported_settings(raw):
    adapter = mcp_registration.hermes_mcp
    portable = mcp_registration.portable_config(raw)
    assert not adapter.source_supported(raw) or adapter.native_config("notes", portable) is None


def test_hermes_preserves_exact_stdio_coordinates_and_filters():
    adapter = mcp_registration.hermes_mcp
    raw = {"command": "/usr/bin/true", "args": ["--flag", "on", ""], "enabled_tools": [], "disabled_tools": ["admin"]}
    assert adapter.source_supported(raw)
    assert adapter.native_config("Notes", mcp_registration.portable_config(raw)) == {
        "command": "/usr/bin/true", "args": ["--flag", "on", ""], "tools": {"include": [], "exclude": ["admin"]}}


def test_hermes_applies_exclusions_to_fires_explicit_allowlist():
    adapter = mcp_registration.hermes_mcp
    portable = {"command": "/usr/bin/true", "enabled_tools": ["read", "write"], "disabled_tools": ["write"]}
    assert adapter.native_config("Notes", portable)["tools"]["include"] == ["read"]
    assert adapter.native_config("Notes", {**portable, "disabled_tools": ["w*"]}) is None


def test_hermes_refuses_redirected_or_stale_profiles(tmp_path):
    root = tmp_path / "hermes"
    (root / "profiles").mkdir(parents=True)
    offsite = tmp_path / "elsewhere"
    offsite.mkdir()
    (root / "profiles" / "redirected").symlink_to(offsite, target_is_directory=True)
    for name in ("missing", "redirected", "../outside"):
        (root / "active_profile").write_text(name)
        assert mcp_registration.hermes_mcp.selected_profile({"HERMES_HOME": str(root)}) is None


def test_owner_route_checks_the_selected_profile_before_writing(tmp_path, monkeypatch):
    from fire_engine import mcp_inventory, world_routes

    root = tmp_path / "hermes"
    (root / "profiles" / "other").mkdir(parents=True)
    environment = {"HERMES_HOME": str(root)}
    scope = mcp_registration.hermes_mcp.selected_profile(environment).scope
    store = mcp_registration.Registrations(tmp_path)
    config = {"command": "/usr/bin/true"}
    store.save({**store.read(), "mcpServers": {"notes": config}})
    [(row, _)] = mcp_inventory.declarations("fire", [], [], fire_path=store.path)
    sent = []

    async def request(method, params, **kwargs):
        sent.append((method, params))
        return {"registered": True}

    async def homes(*_):
        return 200, {"homes": [{"id": "hermes", "state": "connected"}]}

    app = SimpleNamespace(state=SimpleNamespace(lane=SimpleNamespace(allowed=None), mcp_registrations=store))
    connection = SimpleNamespace(entry={"recipe": {"env": environment}},
                                 link=SimpleNamespace(client=SimpleNamespace(request=request)))
    monkeypatch.setattr(world_routes.world_home, "_home", lambda *_: connection)
    monkeypatch.setattr(world_routes, "call_route", homes)

    async def exercise():
        arguments = {"app": "hermes", "registrationScope": scope,
                     "source": {"home": "fire", "id": row["id"], "identity": row["identity"]}}
        answer = await world_routes._register_mcp(SimpleNamespace(app=app), None, arguments, None)
        ticket = json.loads(answer.body)["result"]["view"]["confirmation"]
        assert sent == []
        (root / "active_profile").write_text("other\n")
        answer = await world_routes._register_mcp(SimpleNamespace(app=app), None, {**arguments, "confirmation": ticket}, None)
        assert answer.status_code == 409
        assert sent == []
        (root / "active_profile").write_text("default\n")
        answer = await world_routes._register_mcp(SimpleNamespace(app=app), None, {**arguments, "confirmation": ticket}, None)
        assert answer.status_code == 200
        assert sent == [(mcp_registration.NATIVE_METHOD, {"name": "notes", "config": config,
                                                          "remove": False, "registrationScope": scope})]

    asyncio.run(exercise())
