"""The Orca sidebar joins host workspaces and writes host metadata only when live."""
import pytest

from fire_engine.orca_chat import build_tree
from fire_engine.workspace_sidebar import WorkspaceSidebar, _preferences, _prefs


def test_fire_sidebar_omits_orca_workspace_card_properties():
    card = {"worktreeCardProperties": ["status", "unread"]}
    assert "worktreeCardProperties" not in _prefs(card)
    with pytest.raises(ValueError, match="Choose a sidebar preference"):
        _preferences(card)


def test_workspace_inventory_includes_empty_nested_rows_and_host_facts():
    root, child = 'repo::/project', 'repo::/child'
    rows = [
        {'id': root, 'repoId': 'repo', 'displayName': 'Main', 'isMainWorktree': True},
        {'id': child, 'repoId': 'repo', 'displayName': 'Child', 'parentWorktreeId': root,
         'hostId': 'local', 'path': '/child', 'branch': 'refs/heads/topic', 'comment': 'Next pass',
         'isPinned': True, 'creatorProvenance': {'kind': 'cli'}},
    ]
    repos = [{'id': 'repo', 'path': '/project', 'displayName': 'Project'}]
    assert build_tree([], rows, repos)['projects'] == []
    tree = build_tree([], rows, repos, sidebar=True)
    parent, = tree['projects'][0]['workspaces']
    nested, = parent['children']
    assert parent['defaultBranch'] is True
    assert nested['comment'] == 'Next pass'
    assert nested['branch'] == 'topic'
    assert nested['pinned'] is True and nested['sleeping'] is True


@pytest.mark.anyio
async def test_workspace_write_dispatches_by_kind_and_only_changes_requested_field():
    calls = []

    async def result(method, params):
        calls.append((method, params))
        return {'worktrees': [
            {'id': 'repo::/project', 'identity': {'key': 'stable'}, 'hostId': 'local'},
        ]} if method == 'worktree.list' else {'folderWorkspaces': [{'id': 'child'}]}

    sidebar = WorkspaceSidebar(result)
    await sidebar.set_workspace('repo::/project', 'pinned', False)
    await sidebar.set_workspace('folder:child', 'name', 'Renamed')
    assert calls[1] == ('worktree.set', {'worktree': 'identity:stable', 'isPinned': False})
    assert calls[3] == ('folderWorkspace.update', {
        'folderWorkspaceId': 'child', 'updates': {'name': 'Renamed'},
    })


@pytest.mark.anyio
async def test_activation_selects_the_hosts_active_chat_and_respects_the_door_allowlist():
    calls = []

    async def result(method, params):
        calls.append((method, params))
        if method == 'worktree.list':
            return {'worktrees': [{'id': 'repo::/project'}]}
        if method == 'session.tabs.list':
            return {'activeTabId': 'one', 'tabs': [
                {'id': 'one', 'type': 'agent-session', 'sessionId': 'hidden'},
                {'id': 'two', 'type': 'agent-session', 'sessionId': 'allowed'},
            ]}
        return {}

    sidebar = WorkspaceSidebar(result)
    assert await sidebar.activate('repo::/project', {'allowed'}) == {'chat': 'allowed'}
    assert calls[-1] == ('session.tabs.activate', {
        'worktree': 'id:repo::/project', 'tabId': 'two', 'notifyClients': False,
    })


def test_workspace_metadata_stream_publishes_only_sidebar_changes():
    from fire_engine.orca_live import LiveState

    state = LiveState()
    event = {"t": "frame", "stream": "runtime.clientEvents.subscribe", "key": "workspaces"}
    assert state.apply({**event, "result": {"type": "terminalSideEffects"}}) == []
    changed = {"type": "worktreesChanged"}
    assert state.apply({**event, "result": changed}) == [{"type": "workspaces", "change": changed}]
    assert state.workspace_revision == 1



def test_registry_passes_one_typed_workspace_target_to_the_route():
    from fire_engine.world_routes import build_call, load_commands

    entry = load_commands()["workspaces.markRead"]
    assert build_call(entry, {"read": True}, {"home": "orca", "kind": "workspace", "id": "r::/scratch"}) == (
        "POST", "/api/orca/sidebar/read", {"workspace": "r::/scratch", "read": True},
    )


def test_parked_terminal_handle_does_not_make_a_workspace_awake():
    from fire_engine.workspace_sidebar import workspace_facts

    tab = {"type": "terminal", "ptyId": "retained", "status": "pending-handle", "terminal": None}
    assert workspace_facts({}, {}, {"tabs": [tab]})["sleeping"] is True
    assert workspace_facts({}, {}, {"tabs": [{**tab, "terminal": "live"}]})["sleeping"] is False


def test_rail_facts_follow_orca_profile_and_runtime_ownership(tmp_path):
    import json
    import sqlite3

    from fire_engine.home_sections import orca_rail_profile, ssh_port_scope

    (tmp_path / "orca-profile-index.json").write_text('{"activeProfileId":"scratch"}')
    profile = tmp_path / "profiles" / "scratch"
    profile.mkdir(parents=True)
    with sqlite3.connect(profile / "profile-state.db") as conn:
        conn.execute("create table profile_state_documents (domain text, payload text)")
        conn.execute("insert into profile_state_documents values ('settings', ?)", (
            json.dumps({"showTasksButton": False, "showSkillsButton": True, "agentDefaultEnv": {"private": "test"}}),
        ))
    (tmp_path / "orca-environments.json").write_text(json.dumps({"version": 1, "environments": [
        {"id": "managed", "orcadDeployment": {}}, {"id": "paired"},
    ]}))
    flags, managed = orca_rail_profile(tmp_path / "orca-runtime.json")
    assert flags == {"showTasksButton": False, "showSkillsButton": True}
    assert managed == {"managed"}
    assert ssh_port_scope({"hostId": "ssh:lab"}, {}, managed)
    assert ssh_port_scope({"hostId": "nested:paired/lab"}, {}, managed)
    assert not ssh_port_scope({"hostId": "nested:paired/"}, {}, managed)
    assert ssh_port_scope({"hostId": "runtime:managed"}, {}, managed)
    assert ssh_port_scope({"hostId": "runtime:paired"}, {"executionHostId": "runtime:paired", "connectionId": "nested"}, managed)
    assert not ssh_port_scope({"hostId": "runtime:paired"}, {}, managed)
    assert not ssh_port_scope({"hostId": "local"}, {"connectionId": "stale"}, managed)
    assert orca_rail_profile(None) == ({}, set())


@pytest.mark.anyio
async def test_open_folder_persists_orcas_workspace_selection():
    calls = []

    async def result(method, params):
        calls.append((method, params))
        if method == "folderWorkspace.list":
            return {"folderWorkspaces": [{"id": "notes", "name": "Notes", "folderPath": "/tmp/notes"}]}
        return {}

    assert await WorkspaceSidebar(result).activate("folder:notes", None) == {"chat": None}
    assert calls == [
        ("folderWorkspace.list", {}),
        ("session.tabs.list", {"worktree": "folder:notes"}),
        ("ui.set", {"lastActiveWorktreeId": "folder:notes", "lastActiveRepoId": None}),
    ]


@pytest.mark.anyio
async def test_a_bot_home_in_orcas_hidden_bots_group_is_not_drawn_as_a_nameless_project():
    """Orca 1.4.301 homes each bot in a folder workspace of a "Bots" project group that projectGroup.list leaves
    out. The folder is still in folderWorkspace.list; Fire marks it hidden in Orca, outside any project."""
    async def result(method, params):
        return {
            "ui.get": {"ui": {}},
            "project.list": {"projects": []},
            "projectGroup.list": {"groups": [{"id": "work", "name": "Work", "parentPath": "/work"}]},
            "folderWorkspace.list": {"folderWorkspaces": [
                {"id": "notes", "name": "Notes", "folderPath": "/work/notes", "projectGroupId": "work"},
                {"id": "scout", "name": "Scout", "folderPath": "/home/.orca/bots/scout", "projectGroupId": "bots"},
            ]},
        }[method]

    _sidebar, projects, folders = await WorkspaceSidebar(result).view()
    by_id = {row["id"]: row for row in folders}
    assert by_id["folder:notes"]["projectId"] == "group:work" and "hiddenInOrca" not in by_id["folder:notes"]
    assert by_id["folder:scout"]["projectId"] == "other" and by_id["folder:scout"]["hiddenInOrca"] is True
    assert [p["id"] for p in projects] == ["group:work"]

    home = {"worktree": "folder:scout", "tabs": [{"type": "agent-session", "sessionId": "home-chat", "id": "t"}]}
    tree = build_tree([home], folders, [], sidebar=True, host_projects=projects,
                      hidden={row["id"] for row in folders if row.get("hiddenInOrca")})
    names = {p["id"]: p["name"] for p in tree["projects"]}
    assert names == {"group:work": "Work", "other": "Other"}  # no nameless "Project"
    workspace, = next(p for p in tree["projects"] if p["id"] == "other")["workspaces"]
    assert workspace["name"] == "Scout" and workspace["hiddenInOrca"] is True
    assert workspace["chats"][0]["hiddenInOrca"] is True


@pytest.mark.anyio
async def test_agents_read_and_clear_go_to_orca_as_its_paired_clients_send_them():
    calls = []

    async def result(method, params):
        calls.append((method, params))
        return {'applied': True}

    sidebar = WorkspaceSidebar(result)
    await sidebar.agent_activity({'method': 'setRead', 'paneKeys': ['t1:p1'], 'read': True, 'upToTimestamp': 1700})
    await sidebar.agent_activity({'method': 'setRead', 'paneKeys': ['t1:p1'], 'read': False, 'upToTimestamp': 1700})
    await sidebar.agent_activity({'method': 'clear', 'paneKeys': ['t1:p1', 't2:p2']})
    assert calls == [
        ('agentActivity.setRead', {'paneKeys': ['t1:p1'], 'read': True, 'upToTimestamp': 1700}),
        ('agentActivity.setRead', {'paneKeys': ['t1:p1'], 'read': False}),
        ('agentActivity.clear', {'paneKeys': ['t1:p1', 't2:p2']}),
    ]
    for bad in ({'method': 'clear', 'paneKeys': []}, {'method': 'setRead', 'paneKeys': ['a']},
                {'method': 'delete', 'paneKeys': ['a'], 'read': True}, {'method': 'clear', 'paneKeys': [3]}):
        with pytest.raises(ValueError):
            await sidebar.agent_activity(bad)
    assert len(calls) == 3


@pytest.mark.anyio
async def test_workspace_options_go_to_orca_as_its_own_setters_send_them_and_per_device_fields_never_do():
    calls = []

    async def result(method, params):
        calls.append((method, params))
        return {'ui': {**params, 'groupBy': params.get('groupBy', 'repo')}} if method == 'ui.set' else {'settings': params}

    sidebar = WorkspaceSidebar(result)
    answer = await sidebar.set_sidebar_settings({'ui': {'hideDetachedHeadWorkspaces': True}})
    assert answer == {'ok': True, 'ui': {'hideDetachedHeadWorkspaces': True}}
    await sidebar.set_sidebar_settings({'ui': {'groupBy': 'workspace-status', 'collapsedGroups': []}})
    # A fold, as Orca's toggleCollapsedGroup sends it: the whole set, alone.
    answer = await sidebar.set_sidebar_settings({'ui': {'collapsedGroups': ['project:repo:r2', 'lineage:wt1']}})
    assert answer['ui'] == {'collapsedGroups': ['project:repo:r2', 'lineage:wt1']}
    # Card layout: the setting first, then the card properties, as Orca's setWorktreeCardMode sends both.
    await sidebar.set_sidebar_settings({'settings': {'compactWorktreeCards': True},
                                        'ui': {'worktreeCardProperties': ['status', 'unread'],
                                               '_worktreeCardModeDefaulted': True}})
    assert [method for method, _ in calls] == ['ui.set', 'ui.set', 'ui.set', 'settings.update', 'ui.set']
    for bad in ({}, {'ui': {}}, {'ui': {'showAgentModels': True}}, {'ui': {'hideWorkspacesFromOtherDevices': True}},
                {'ui': {'agentsGroupBy': 'none'}}, {'ui': {'groupBy': 'host'}}, {'ui': {'collapsedGroups': [3]}},
                {'ui': {'collapsedGroups': ['x'], 'groupBy': 'repo'}}, {'ui': {'sidebarWidth': 3}},
                {'ui': {'worktreeCardProperties': ['nope']}}, {'ui': {'filterRepoIds': [3]}},
                {'settings': {'showPinnedWorktreesInGroups': True}}, {'settings': {'compactWorktreeCards': 'yes'}},
                {'ui': {'hideDetachedHeadWorkspaces': True}, 'other': 1}):
        with pytest.raises(ValueError):
            await sidebar.set_sidebar_settings(bad)
    assert len(calls) == 5
