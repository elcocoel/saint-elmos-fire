"""What a Codex chat may do: the user's own choice, sandbox and approvals together.

A new chat starts from the user's default, the first of:

1. Fire's own pin for Codex (``app_defaults.json``'s ``permissions``, beside model and effort; the engine passes it in
   ``createSession``'s config);
2. Orca's agent permission default, and its per-agent override for Codex, when Orca is on this machine (it may be the
   user's window for agents): Orca's ``settings`` document, ``agentPermissionDefault`` /
   ``agentPermissionOverrides.codex`` (``own`` means: the agent's own settings, so 3);
3. Codex's own default as Codex Desktop resolves it: its saved agent mode (``.codex-global-state.json``,
   ``agent-mode-by-host-id.local``); with none, nothing is sent and Codex applies config.toml and its own rule.

The modes are Codex Desktop's and Orca's, each with Codex's own arguments (Orca:
``out/shared/codex-permission-policy.js``; Codex Desktop: ``early-bootstrap.js``): Read only, Ask for approval,
Approve for me (Codex's own reviewer decides approvals, ``auto_review``), Full access (no sandbox, approval never).
The in-chat Permissions control sets the same pair, sandbox and approvals, for the rest of the chat.

A chat another app starts for a mission names that mission's folders (``x-saint-elmo/writableRoots``). They are only ever
added: a sandbox that already writes everywhere stays as it is; a workspace-write one keeps the user's own roots and
gains the mission's; a read-only one becomes workspace-write with the mission's folders alone. Network is never added.
"""
from __future__ import annotations
import json
import os
import sqlite3
from pathlib import Path

#: The modes, narrowest first (an app that starts chats widens only: a later mode is a wider one).
MODES = ['ask', 'workspace', 'auto', 'full-access']
LABELS = ['Read only', 'Ask for approval', 'Approve for me', 'Full access']
#: Each mode's thread/start arguments (Codex's own names).
POLICY = {
    'ask': {'sandbox': 'read-only', 'approvalPolicy': 'on-request', 'approvalsReviewer': 'user'},
    'workspace': {'sandbox': 'workspace-write', 'approvalPolicy': 'on-request', 'approvalsReviewer': 'user'},
    'auto': {'sandbox': 'workspace-write', 'approvalPolicy': 'on-request', 'approvalsReviewer': 'auto_review'},
    'full-access': {'sandbox': 'danger-full-access', 'approvalPolicy': 'never', 'approvalsReviewer': 'user'},
}
#: Codex Desktop's agent modes (``read-only``, ``auto``, ``granular``, ``guardian-approvals``, ``full-access``).
DESKTOP = {'read-only': 'ask', 'auto': 'workspace', 'granular': 'workspace', 'guardian-approvals': 'auto',
           'full-access': 'full-access'}
#: Orca's Codex modes (``ask``, ``auto``, ``full-access``; any other falls back to ask, as in Orca).
ORCA = {'ask': 'ask', 'auto': 'auto', 'full-access': 'full-access'}
GUARDIAN = ('auto_review', 'guardian_subagent')


def setting(default: str | None) -> dict:
    return {'type': 'string', 'title': 'Permissions', 'enum': MODES, 'enumLabels': LABELS, 'chatMutable': True,
            'default': default if default in MODES else 'workspace'}


async def users_config(rpc, cwd: str | None = None) -> dict:
    """The user's own Codex config, as Codex resolves it (config.toml and its active profile); {} if unreadable."""
    try:
        cfg = await rpc.call('config/read', {'cwd': cwd} if cwd else {})
    except Exception:
        return {}
    cfg = cfg.get('config', cfg) if isinstance(cfg, dict) else {}
    return cfg if isinstance(cfg, dict) else {}


# ── the user's default ──────────────────────────────────────────────────────────────────────────────────────────


def orca_folder(env: dict | None = None) -> Path:
    """Orca's data folder: where the engine's ``orca-runtime.json`` is (``FIRE_ORCA_RUNTIME`` for a scratch Orca)."""
    from fire_engine.orca_rpc import runtime_json_path
    return runtime_json_path(env).parent


def orca_mode(folder: Path | None = None) -> str | None:
    """Orca's permission default for Codex (its per-agent override first), or None: no Orca here, or ``own``."""
    folder = folder or orca_folder()
    try:
        index = json.loads((folder / 'orca-profile-index.json').read_text())
        profile = index.get('activeProfileId') or 'local-default'
        db = folder / 'profiles' / str(profile) / 'profile-state.db'
        if not db.is_file() or '/' in str(profile):
            return None
        with sqlite3.connect(f'file:{db}?mode=ro', uri=True, timeout=2) as conn:
            row = conn.execute("select payload from profile_state_documents where domain='settings'").fetchone()
        settings = json.loads(row[0]) if row else {}
    except (OSError, ValueError, sqlite3.Error, TypeError):
        return None
    chosen = (settings.get('agentPermissionOverrides') or {}).get('codex') or settings.get('agentPermissionDefault')
    if not isinstance(chosen, str) or chosen == 'own':
        return None
    return ORCA.get(chosen, 'ask')


def codex_home(env: dict | None = None) -> Path:
    source = os.environ if env is None else env
    return Path(source.get('CODEX_HOME') or Path(source.get('HOME') or Path.home()) / '.codex')


def desktop_mode(home: Path | None = None) -> str | None:
    """Codex Desktop's saved agent mode for this machine, as one of ours; None when it has none (or ``custom``)."""
    try:
        state = json.loads(((home or codex_home()) / '.codex-global-state.json').read_text())
    except (OSError, ValueError):
        return None
    for key, atoms in state.items() if isinstance(state, dict) else ():
        if key.startswith('electron-owner-atoms') and isinstance(atoms, dict):
            mode = (atoms.get('agent-mode-by-host-id') or {}).get('local')
            if mode in DESKTOP:
                return DESKTOP[mode]
    return None


def default_mode(pin: str | None = None, *, orca: Path | None = None, home: Path | None = None) -> tuple[str | None, str]:
    """The user's default and where it came from: (mode, 'fire' | 'orca' | 'codex'); (None, 'codex') leaves it to
    Codex's config.toml and its own rule."""
    if pin in MODES:
        return pin, 'fire'
    found = orca_mode(orca)
    if found:
        return found, 'orca'
    return desktop_mode(home), 'codex'


# ── a thread's arguments ────────────────────────────────────────────────────────────────────────────────────────


def _own(cfg: dict | None) -> tuple[str | None, list[str], bool]:
    """The user's config: its sandbox mode, its workspace-write roots, its workspace-write network."""
    cfg = cfg or {}
    ww = cfg.get('sandbox_workspace_write') if isinstance(cfg.get('sandbox_workspace_write'), dict) else {}
    roots = ww.get('writable_roots', cfg.get('sandbox_workspace_write.writable_roots')) or []
    network = ww.get('network_access', cfg.get('sandbox_workspace_write.network_access'))
    return cfg.get('sandbox_mode'), [str(r) for r in roots if isinstance(r, str)], bool(network)


def _closed(cfg: dict | None, name: str) -> bool:
    """Whether the user's config closes one of the two folders workspace-write opens by itself (``exclude_slash_tmp``: /tmp;
    ``exclude_tmpdir_env_var``: the temp folder). Codex takes a policy that leaves one out as open, so both are always said."""
    cfg = cfg or {}
    ww = cfg.get('sandbox_workspace_write') if isinstance(cfg.get('sandbox_workspace_write'), dict) else {}
    return ww.get(name, cfg.get('sandbox_workspace_write.' + name)) is True


def _roots(writable) -> list[str]:
    return list(dict.fromkeys(str(Path(p).resolve()) for p in writable or [] if p))


def widened(mode: str | None, writable, own: dict | None = None) -> tuple[str | None, list[str], bool | None]:
    """(sandbox, writable roots, network) for this mode with the mission's folders added; sandbox None: Codex's own.
    Never narrower than the mode, never with more network."""
    mission = _roots(writable)
    own_mode, own_roots, own_network = _own(own)
    sandbox = POLICY[mode]['sandbox'] if mode else own_mode
    if sandbox == 'danger-full-access':
        return sandbox, [], None
    if not mission:
        return (sandbox, own_roots, own_network) if sandbox == 'workspace-write' else (sandbox, [], False if sandbox else None)
    if sandbox == 'read-only':  # it wrote nowhere: now in the mission's folders only, still no network
        return 'workspace-write', mission, False
    # workspace-write (or Codex's own rule, which is at most that): the user's roots and the mission's
    return 'workspace-write', list(dict.fromkeys(own_roots + mission)), own_network


def thread_args(writable, *parts: dict, mode: str | None = None, own: dict | None = None) -> dict:
    """thread/start and thread/resume arguments: the mode's sandbox and approvals (the mission's folders added) and
    the thread's other per-thread arguments (Fire's window tools: native.window), their ``config`` overrides merged.
    A plain ``{**sandbox, **window}`` once let the window's config replace the mission's roots."""
    out = {k: v for k, v in (POLICY.get(mode) or {}).items()}
    sandbox, roots, network = widened(mode, writable, own)
    if sandbox:
        out['sandbox'] = sandbox
    if sandbox == 'workspace-write' and _roots(writable):
        out['config'] = {'sandbox_workspace_write.writable_roots': roots}
        if network is False and _own(own)[2]:  # never more network than the mode had
            out['config']['sandbox_workspace_write.network_access'] = False
    for part in parts:
        for key, value in (part or {}).items():
            out[key] = {**out.get(key, {}), **value} if key == 'config' else value
    return out


def sandbox_policy(mode: str | None, writable, own: dict | None = None) -> dict | None:
    """The same sandbox as a SandboxPolicy (thread/settings/update), for a change of mode in the chat."""
    sandbox, roots, network = widened(mode, writable, own)
    if sandbox == 'danger-full-access':
        return {'type': 'dangerFullAccess'}
    if sandbox == 'read-only':
        return {'type': 'readOnly', 'networkAccess': False}
    if sandbox == 'workspace-write':
        return {'type': 'workspaceWrite', 'writableRoots': roots, 'networkAccess': bool(network),
                'excludeSlashTmp': _closed(own, 'exclude_slash_tmp'), 'excludeTmpdirEnvVar': _closed(own, 'exclude_tmpdir_env_var')}
    return None


def turn_args(mode: str | None) -> dict:
    """What every turn states: the mode's approvals and reviewer (the sandbox is the thread's); nothing for Codex's own."""
    policy = POLICY.get(mode)
    return {'approvalPolicy': policy['approvalPolicy'], 'approvalsReviewer': policy['approvalsReviewer']} if policy else {}


def chosen(response: dict) -> str:
    """The mode a thread Codex just started or resumed runs in, read from what Codex says it applied."""
    response = response or {}
    sandbox = response.get('sandbox') if isinstance(response.get('sandbox'), dict) else {}
    kind = sandbox.get('type')
    if kind == 'dangerFullAccess' or (response.get('approvalPolicy') == 'never' and kind in (None, 'externalSandbox')):
        return 'full-access'
    if kind == 'readOnly':
        return 'ask'
    return 'auto' if response.get('approvalsReviewer') in GUARDIAN else 'workspace'


def answered(response: dict) -> dict:
    """What a thread Codex just resumed runs with, in the names of Fire's settings: only what Codex says."""
    out = {'model': response.get('model'), 'effort': response.get('reasoningEffort'), 'permissions': chosen(response)}
    return _said(out, response, 'serviceTier', response.get('collaborationMode'))


def recorded(said: dict) -> dict:
    """The same from the thread's own record, where Codex writes it with every turn (``turn_context``) and every change
    (``thread_settings_applied``)."""
    out = {'model': said.get('model'), 'effort': said.get('effort') or said.get('reasoning_effort')}
    if kind := _recorded_sandbox(said):
        out['permissions'] = chosen({'sandbox': {'type': kind}, 'approvalPolicy': said.get('approval_policy'),
                                     'approvalsReviewer': said.get('approvals_reviewer')})
    return _said(out, said, 'service_tier', said.get('collaboration_mode'))


def _said(out: dict, said: dict, tier: str, collaboration) -> dict:
    if tier in said:
        out['speed'] = 'fast' if said[tier] in ('priority', 'fast') else 'standard'
    if isinstance(collaboration, dict) and collaboration.get('mode') in ('default', 'plan'):
        out['mode'] = collaboration['mode']
    return {key: value for key, value in out.items() if isinstance(value, str) and value}


def _recorded_sandbox(said: dict) -> str | None:
    """Its kind as thread/resume names it: from the policy, else from what the profile lets the chat write."""
    policy, profile = said.get('sandbox_policy'), said.get('permission_profile')
    if isinstance(policy, dict):
        return {'read-only': 'readOnly', 'workspace-write': 'workspaceWrite', 'danger-full-access': 'dangerFullAccess',
                'external-sandbox': 'externalSandbox'}.get(policy.get('type'))
    if not isinstance(profile, dict):
        return None
    files = profile.get('file_system') if isinstance(profile.get('file_system'), dict) else {}
    if profile.get('type') == 'disabled' or files.get('type') == 'unrestricted':
        return 'dangerFullAccess'
    if profile.get('type') != 'managed':
        return 'externalSandbox' if profile.get('type') == 'external' else None
    writes = any(isinstance(entry, dict) and entry.get('access') == 'write' for entry in files.get('entries') or [])
    return 'workspaceWrite' if writes else 'readOnly'


def narrower(mode: str | None, than: str) -> bool:
    return mode in MODES and MODES.index(mode) < MODES.index(than)


def migrate(state: Path) -> bool:
    """Once: chats saved while the bridge forced 'untrusted' on every chat take the user's own setting instead.
    True when it ran (the caller then replaces those values)."""
    mark = state / 'permissions-own-settings'
    if mark.exists():
        return False
    mark.write_text(json.dumps({'from': 'untrusted forced by the bridge', 'to': "the user's Codex settings"}))
    return True
