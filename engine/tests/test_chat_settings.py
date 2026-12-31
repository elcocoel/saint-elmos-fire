"""Per-chat settings (agentSession.setOption) and where a chat works.

The write carries the same envelope as send: the fence re-read from history, a fresh
client operation id, and the fingerprint over {method, sessionId, fields:{key, value}}.
"""

from __future__ import annotations

import re

import pytest
from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeOrcaChat, FakeResources, run
from fire_engine import orca_live
from fire_engine.orca_chat import (
    OptionRefused,
    OrcaChat,
    option_refusal,
    options_view,
    payload_fingerprint,
    where_view,
)

# Orca's chat ids are plain UUIDs now (and were `claude_…` / `codex_…` before): the agent comes from Orca's records.
CLAUDE_TEST = "3e0498c3-b531-4f7a-9d1e-25e1e0f9dc89"
CODEX_UUID = "ba17d6c1-0c3e-4b8e-9d0a-6f4e2a1b7c55"
OTHER = "opencode_00000000_0000_0000_0000_000000000000"
TABS = {"snapshots": [{"worktree": "r1::/x/Fire", "tabs": [
    {"type": "agent-session", "sessionId": THROWAWAY, "agent": "opencode"},
    {"type": "agent-session", "sessionId": CLAUDE_TEST, "agent": "claude"},
    {"type": "agent-session", "sessionId": CODEX_UUID, "agent": "codex"},
    {"type": "agent-session", "sessionId": "codex_example", "agent": "codex"},
]}]}
PORT = 8848
BASE = f"http://127.0.0.1:{PORT}"
ORIGIN = {"Origin": BASE}


class FakeRpc:
    """Answers OrcaChat's calls from a table; records every call."""

    def __init__(self, answers: dict) -> None:
        self.answers = answers
        self.calls: list[tuple[str, dict]] = []

    async def call(self, method: str, params: dict | None = None, *, timeout_s: float = 8.0) -> dict:
        self.calls.append((method, params or {}))
        answer = self.answers.get(method)
        if callable(answer):
            answer = answer(params or {})
        if answer is None:
            return {"ok": False, "error": {"code": "method_not_found", "message": method}}
        return {"ok": True, "result": answer}


OPTIONS = {"current": {"model": "m1", "permissionMode": "ask"},
           "models": [{"id": "m1", "label": "Model one", "efforts": []}]}


def _chat(**extra) -> tuple[OrcaChat, FakeRpc]:
    rpc = FakeRpc({
        "agentSession.history": {"page": {"fence": 49, "items": []}},
        "agentSession.options": OPTIONS,
        "session.tabs.listAll": TABS,
        "agentSession.setOption": lambda p: {"ok": True, "replayed": False, "fence": 49,
                                             "value": {"key": p["key"], "value": p["value"]}},
        **extra,
    })
    return OrcaChat(rpc), rpc


# ── what Fire sends, and refuses to send ───────────────────────────────


def test_option_refusal_follows_orcas_tables():
    assert option_refusal("claude", "permissionMode", "accept-edits") is None
    assert option_refusal("codex", "permissionMode", "auto") is None
    assert "not a permission mode" in option_refusal("opencode", "permissionMode", "auto")
    assert "no permission modes" in option_refusal("pi", "permissionMode", "ask")
    assert option_refusal("claude", "interactionMode", "plan") is None
    assert "no plan mode" in option_refusal("opencode", "interactionMode", "plan")
    assert "not an interaction mode" in option_refusal("codex", "interactionMode", "build")
    assert "not a chat setting" in option_refusal("claude", "personality", "pragmatic")
    assert "needs a value" in option_refusal("claude", "model", "  ")
    assert option_refusal("opencode", "model", "omlx/any") is None  # Orca checks the model itself


def test_set_option_sends_the_send_envelope():
    chat, rpc = _chat()
    answer = run(chat.set_chat_option(THROWAWAY, "permissionMode", "full-access"))
    assert answer["ok"] is True and answer["options"]["permissionMode"] == "ask"
    method, params = next(c for c in rpc.calls if c[0] == "agentSession.setOption")
    envelope = params["envelope"]
    assert (params["key"], params["value"]) == ("permissionMode", "full-access")
    assert envelope["sessionId"] == THROWAWAY and envelope["expectedRuntimeFence"] == 49
    assert re.fullmatch(r"\d{13}-[0-9a-f]{32}", envelope["clientOperationId"])
    assert envelope["payloadFingerprint"] == payload_fingerprint(
        "agentSession.setOption", THROWAWAY, {"key": "permissionMode", "value": "full-access"})
    # Re-read after the write, so the picker shows what Orca holds.
    assert [c[0] for c in rpc.calls][-1] == "agentSession.options"


def test_set_option_refused_locally_never_reaches_orca():
    chat, rpc = _chat()
    with pytest.raises(OptionRefused) as refused:
        run(chat.set_chat_option(THROWAWAY, "interactionMode", "plan"))
    assert refused.value.by_orca is False and [c[0] for c in rpc.calls] == ["session.tabs.listAll"]  # a read only


def test_a_chats_agent_comes_from_orcas_records_never_its_id(monkeypatch):
    chat, rpc = _chat()
    monkeypatch.setattr(orca_live, "_hub", None)
    assert run(chat.chat_agent(CLAUDE_TEST)) == "claude" and run(chat.chat_agent(CODEX_UUID)) == "codex"
    assert run(chat.chat_agent(THROWAWAY)) == "opencode"
    reads = [c[0] for c in rpc.calls].count("session.tabs.listAll")
    run(chat.chat_agent(CLAUDE_TEST))  # a chat never changes agent: asked once
    assert [c[0] for c in rpc.calls].count("session.tabs.listAll") == reads
    # A prefixed id whose tab says otherwise: the tab wins; no tab and no status: no agent, not a guess.
    liar, _ = _chat(**{"session.tabs.listAll": {"snapshots": [{"worktree": "r", "tabs": [
        {"type": "agent-session", "sessionId": "claude_1", "agent": "codex"}]}]}})
    assert run(liar.chat_agent("claude_1")) == "codex" and run(liar.chat_agent("claude_2")) == ""
    view = run(chat.chat_options(CLAUDE_TEST))
    assert view["agent"] == "claude" and view["permissionModes"] == ["ask", "accept-edits", "auto", "full-access"]
    assert view["planSupported"] is True
    with pytest.raises(OptionRefused) as unknown:
        run(liar.set_chat_option("claude_2", "permissionMode", "full-access"))
    assert "names no agent" in str(unknown.value)


def test_the_live_status_record_names_the_agent(monkeypatch):
    live = orca_live.OrcaLive(None)
    live.state.status[CODEX_UUID] = {"sessionId": CODEX_UUID, "agent": "codex"}
    monkeypatch.setattr(orca_live, "_hub", live)
    chat, rpc = _chat(**{"session.tabs.listAll": {"snapshots": []}})
    assert run(chat.chat_agent(CODEX_UUID)) == "codex" and not rpc.calls


def test_set_option_refused_by_orca():
    chat, _ = _chat(**{"agentSession.setOption": {"ok": False, "refusal": {
        "code": "agent_session_operation_invalid", "message": "optionRejected"}}})
    with pytest.raises(OptionRefused) as refused:
        run(chat.set_chat_option(CLAUDE_TEST, "model", "m1"))
    assert refused.value.by_orca is True and "optionRejected" in str(refused.value)


def test_unlisted_model_or_effort_never_reaches_orca():
    # Orca stores any model string it is given, so Fire holds to the chat's own lists.
    chat, rpc = _chat()
    with pytest.raises(OptionRefused) as model:
        run(chat.set_chat_option(CLAUDE_TEST, "model", "no-such-model"))
    assert "not one of this chat's models" in str(model.value)
    with pytest.raises(OptionRefused) as effort:
        run(chat.set_chat_option(CLAUDE_TEST, "effort", "max"))
    assert "not an effort" in str(effort.value)
    assert not any(c[0] == "agentSession.setOption" for c in rpc.calls)
    run(chat.set_chat_option(CLAUDE_TEST, "model", "m1"))  # a listed model goes through
    assert [c[0] for c in rpc.calls].count("agentSession.setOption") == 1


def test_fast_mode_only_for_claude_models_that_have_it():
    assert "no fast mode" in option_refusal("opencode", "fastMode", "true")
    assert "'true' or 'false'" in option_refusal("claude", "fastMode", "on")
    chat, rpc = _chat()  # m1 has no supportsFastMode
    with pytest.raises(OptionRefused) as refused:
        run(chat.set_chat_option(CLAUDE_TEST, "fastMode", "true"))
    assert "no fast mode" in str(refused.value) and not any(c[0] == "agentSession.setOption" for c in rpc.calls)
    run(chat.set_chat_option(CLAUDE_TEST, "fastMode", "false"))  # switching it off is always allowed
    assert [c[0] for c in rpc.calls].count("agentSession.setOption") == 1
    fast, rpc = _chat(**{"agentSession.options": {"current": {"model": "opus", "fastMode": False}, "models": [
        {"id": "opus", "label": "Opus", "description": "For complex work", "supportsFastMode": True, "efforts": []}]}})
    view = run(fast.set_chat_option(CLAUDE_TEST, "fastMode", "true"))["options"]
    assert view["models"][0]["description"] == "For complex work" and view["models"][0]["supportsFastMode"] is True


def test_options_view_for_opencode_has_no_plan():
    view = options_view(THROWAWAY, {"current": {"permissionMode": "own", "reportedPermissionMode": "ask"}}, "opencode")
    assert view["permissionModes"] == ["ask", "full-access"] and view["planSupported"] is False
    assert (view["permissionMode"], view["reportedPermissionMode"]) == ("own", "ask")


# ── where a chat works (Orca's composer footer) ─────────────────────────────


WORKTREES = [
    {"id": "r1::/x/Fire", "repoId": "r1", "displayName": "Fire", "path": "/x/Fire",
     "branch": "refs/heads/wave-2", "head": "0123456789", "isMainWorktree": True},
    {"id": "r1::/x/Fire-tokens", "repoId": "r1", "displayName": "tokens", "path": "/x/Fire-tokens",
     "branch": "", "head": "abcdef1234", "isMainWorktree": False},
    {"id": "r2::/x/notes", "repoId": "r2", "displayName": "notes", "path": "/x/notes", "isMainWorktree": True},
]
REPOS = [{"id": "r1", "kind": "git"}, {"id": "r2", "kind": "folder"}]


def test_where_view_main_checkout_with_branch():
    view = where_view(THROWAWAY, "r1::/x/Fire", WORKTREES, REPOS, "Studio Mac")
    assert view == {"sessionId": THROWAWAY, "machine": "Studio Mac", "worktreeId": "r1::/x/Fire",
                    "checkout": "Fire", "kind": "main", "path": "/x/Fire", "branch": "wave-2",
                    "head": "0123456"}


def test_where_view_worktree_detached_and_folder():
    detached = where_view(THROWAWAY, "r1::/x/Fire-tokens", WORKTREES, REPOS, None)
    assert (detached["kind"], detached["branch"], detached["head"], detached["machine"]) == ("worktree", None, "abcdef1", None)
    folder = where_view(THROWAWAY, "r2::/x/notes", WORKTREES, REPOS, "Mac")
    assert folder["kind"] == "folder" and folder["branch"] is None


def test_where_view_unknown_workspace_falls_back_to_the_key_path():
    view = where_view(THROWAWAY, "r9::/x/elsewhere", WORKTREES, REPOS, "Mac")
    assert (view["checkout"], view["path"], view["kind"]) == ("elsewhere", "/x/elsewhere", None)
    assert where_view(THROWAWAY, None, WORKTREES, REPOS, "Mac")["checkout"] is None


def test_chat_where_joins_tabs_worktrees_repos_and_machine():
    chat, rpc = _chat(**{
        "session.tabs.listAll": {"snapshots": [{"worktree": "r1::/x/Fire",
                                                "tabs": [{"type": "agent-session", "sessionId": THROWAWAY}]}]},
        "worktree.list": {"worktrees": WORKTREES},
        "repo.list": {"repos": REPOS},
        "settings.get": {"settings": {"machineName": ""}},
        "status.get": {"machineName": "Studio Mac"},
    })
    view = run(chat.chat_where(THROWAWAY))
    assert (view["machine"], view["checkout"], view["kind"], view["branch"]) == (
        "Studio Mac", "Fire", "main", "wave-2")
    run(chat.chat_where(THROWAWAY))  # machine and lists are cached
    assert [c[0] for c in rpc.calls].count("status.get") == 1
    assert [c[0] for c in rpc.calls].count("worktree.list") == 1
    assert not any(c[0].startswith("agentSession.set") for c in rpc.calls)


# ── the routes ──────────────────────────────────────────────────────────────


@pytest.fixture
def served():
    from fire_engine.app import create_app
    from fire_engine.lane import ChatLane

    from fire_engine.orca_chat import ChatInfo
    chat = FakeOrcaChat(chats=[ChatInfo(THROWAWAY, "Throwaway", "opencode", "Fire", None, True),
                               ChatInfo(CLAUDE_TEST, "Claude", "claude", "Fire", None, False)])
    lane = ChatLane(chat, allowed={THROWAWAY, CLAUDE_TEST})
    guard, _ = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False)
    with TestClient(guard, base_url=BASE) as client:
        yield client, chat


def test_post_option_writes_and_answers_the_new_options(served):
    client, chat = served
    answer = client.post(f"/api/chats/{CLAUDE_TEST}/options", json={"key": "interactionMode", "value": "plan"},
                         headers=ORIGIN)
    assert answer.status_code == 200 and answer.json()["ok"] is True and "options" in answer.json()
    assert chat.option_writes == [(CLAUDE_TEST, "interactionMode", "plan")]


def test_post_option_refusals(served):
    client, chat = served
    local = client.post(f"/api/chats/{THROWAWAY}/options", json={"key": "permissionMode", "value": "auto"},
                        headers=ORIGIN)
    assert local.status_code == 400 and "not a permission mode" in local.json()["error"]
    other = client.post(f"/api/chats/{OTHER}/options", json={"key": "model", "value": "x"}, headers=ORIGIN)
    assert other.status_code == 403
    typed = client.post(f"/api/chats/{THROWAWAY}/options", json={"key": "model", "value": 3}, headers=ORIGIN)
    assert typed.status_code == 400
    chat.option_refusal_by_orca = "optionRejected"
    orca = client.post(f"/api/chats/{THROWAWAY}/options", json={"key": "model", "value": "opus"}, headers=ORIGIN)
    assert orca.status_code == 409 and orca.json()["error"] == "optionRejected"
    assert getattr(chat, "option_writes", []) == []


def test_get_where(served):
    client, _ = served
    view = client.get(f"/api/chats/{THROWAWAY}/where", headers=ORIGIN).json()
    assert (view["machine"], view["checkout"], view["kind"], view["branch"]) == ("Test Mac", "Fire", "main", "main")
    assert client.get(f"/api/chats/{OTHER}/where", headers=ORIGIN).status_code == 403


def test_speed_and_chat_efforts_follow_current_catalog(monkeypatch):
    result = {"current": {"model": "quick", "serviceTier": "priority"}, "models": [
        {"id": "quick", "efforts": [{"value": "high"}], "chatEfforts": [{"value": "max"}],
         "supportsFastMode": True, "serviceTiers": [{"value": "priority", "label": "Fast"}]},
        {"id": "basic", "supportsFastMode": True}], "fastModeSupport": {"supported": False}}
    chat, rpc = _chat(**{"agentSession.options": result})
    session = "codex_example"
    monkeypatch.setattr(orca_live, "_hub", None)
    before = run(chat.chat_options(session))
    assert "settings" not in before and before["models"][0]["efforts"] == ["high"]
    monkeypatch.setattr(orca_live, "_hub", orca_live.OrcaLive(None))
    view = run(chat.chat_options(session))
    assert view.get("settings") == [{"key": "serviceTier", "title": "Speed", "value": "priority",
                                     "editable": True, "choices": [{"value": "default", "label": "Standard"},
                                                                  {"value": "priority", "label": "Fast"}]}]
    assert view["models"][0]["efforts"] == ["high", "max"]
    assert not any(m["supportsFastMode"] for m in view["models"])
    run(chat.set_chat_option(session, "serviceTier", "default"))
    result["current"]["model"] = "basic"
    with pytest.raises(OptionRefused):
        run(chat.set_chat_option(session, "serviceTier", "priority"))
    assert len([m for m, _ in rpc.calls if m == "agentSession.setOption"]) == 1


def test_incomplete_session_options_take_capabilities_from_its_workspace_catalog(monkeypatch):
    catalog = iter(({"models": []}, {"models": [{"id": "quick", "label": "Quick model",
                    "serviceTiers": [{"value": "priority", "label": "Fast"}],
                    "efforts": [{"value": "low"}]}, {"id": "other"}]}))
    chat, rpc = _chat(**{
        "agentSession.options": {"current": {"model": "quick"}, "modelsKnown": False, "models": [
            {"id": "quick", "effortsKnown": False, "efforts": []}]},
        "session.tabs.listAll": {"snapshots": [{"worktree": "r::/ws", "tabs": [
            {"type": "agent-session", "sessionId": CODEX_UUID, "agent": "codex"}]}]},
        "agentSession.modelCatalog": lambda p: next(catalog) if p.get("agent") == "codex" else None,
    })
    monkeypatch.setattr(orca_live, "_hub", orca_live.OrcaLive(None))
    monkeypatch.setattr(chat, "CATALOG_READY_RETRY_S", 0)
    # A UUID id: the catalog is asked for the tab's agent, not the id. The summary carries the current model's label
    # and says choices exist; the picker's read gets them, from the same shared listing (a cold one is asked twice).
    summary = run(chat.chat_options_summary(CODEX_UUID))
    assert summary["modelChoices"] is True
    assert [(option["id"], option["label"]) for option in summary["models"]] == [("quick", "Quick model")]
    view = run(chat.chat_options(CODEX_UUID))
    assert view.get("settings") and view["models"][0]["efforts"] == ["low"]
    asked = [(p["agent"], p["worktree"]) for m, p in rpc.calls if m == "agentSession.modelCatalog"]
    assert asked == [("codex", "id:r::/ws")] * 2
    assert [option["id"] for option in view["models"]] == ["quick", "other"]

# ── one row per model (Orca's alias rule) ────────────────────────────────────


CATALOG = {"models": [
    {"id": "claude-opus-5-5", "label": "Opus 5.5", "resolvedModel": "claude-opus-5-5", "isDefault": True,
     "efforts": [{"value": "low"}, {"value": "max"}]},
    {"id": "claude-sonnet-5-5", "label": "Sonnet 5.5", "resolvedModel": "claude-sonnet-5-5", "efforts": [{"value": "low"}]},
    {"id": "claude-opus-4-8", "label": "Opus 4.8", "resolvedModel": "claude-opus-4-8"},
    {"id": "opus", "label": "Opus 5.5", "resolvedModel": "claude-opus-5-5", "efforts": [{"value": "low"}, {"value": "max"}]},
    {"id": "sonnet", "label": "Sonnet 5.5", "resolvedModel": "claude-sonnet-5-5"},
]}
# The chat's own list (a resting chat): the aliases by their short names, the session's default, the full id unknown.
OWN = [{"id": "opus", "label": "Opus", "efforts": [{"value": "low"}, {"value": "max"}]},
       {"id": "sonnet", "label": "Sonnet", "isDefault": True, "efforts": [{"value": "low"}]},
       {"id": "claude-opus-5-5", "label": "Opus 5.5", "effortsKnown": False, "efforts": []}]


@pytest.mark.parametrize("current", ["claude-opus-5-5", "opus"])
def test_each_model_is_listed_once_and_the_current_one_is_checked(monkeypatch, current):
    chat, _ = _chat(**{
        "agentSession.options": {"current": {"model": current, "effort": "max"}, "modelsKnown": False, "models": OWN},
        "agentSession.modelCatalog": CATALOG,
    })
    monkeypatch.setattr(orca_live, "_hub", orca_live.OrcaLive(None))
    view = run(chat.chat_options(CLAUDE_TEST))
    labels = [m["label"] for m in view["models"]]
    assert labels == ["Opus 5.5", "Sonnet 5.5", "Opus 4.8"]  # the app's names, once each, in its order
    row = next(m for m in view["models"] if m["id"] == view["model"])  # the picker checks the row with the current id
    assert row["label"] == "Opus 5.5" and row["efforts"] == ["low", "max"] and row["isDefault"] is True
    assert [m["id"] for m in view["models"] if m["isDefault"]] == [row["id"]]


def test_aliases_stay_where_their_model_is_not_listed_and_for_other_agents():
    from fire_engine.orca_chat import one_row_per_model
    rows = [{"id": "opus", "resolvedModel": "claude-opus-6"}, {"id": "claude-opus-5-5", "resolvedModel": "claude-opus-5-5"}]
    assert one_row_per_model(rows, None, "claude") == rows  # Orca keeps an alias whose model has no row
    pair = [{"id": "opus", "resolvedModel": "claude-opus-5-5"}, {"id": "claude-opus-5-5", "resolvedModel": "claude-opus-5-5"}]
    assert one_row_per_model(pair, None, "codex") == pair
    assert [m["id"] for m in one_row_per_model(pair, None, "claude")] == ["claude-opus-5-5"]


# ── what a chat really runs on ─────────────────────────────────────────


def test_the_model_a_chat_fell_back_to_and_pis_own_effort_are_shown():
    """What Orca says of the chat, over what was asked for it, as Orca's own pickers show it."""
    from fire_engine.orca_chat import options_view
    efforts = [{"value": "low", "label": "Low"}, {"value": "high", "label": "High"}]
    models = [{"id": "m1", "label": "One", "efforts": efforts}, {"id": "m2", "label": "Two", "efforts": efforts}]
    result = {"current": {"model": "m1", "fallbackModel": "m2", "effort": "high", "reportedEffort": "low"}, "models": models}
    assert [options_view(OTHER, result, agent)[key] for agent in ("claude", "pi") for key in ("model", "effort")] == ["m2", "high", "m2", "low"]
    result["current"].update(fallbackModel=None, reportedEffort=None)
    assert [options_view(OTHER, result, "pi")[key] for key in ("model", "effort")] == ["m1", "high"]


def test_orcas_live_status_speaks_the_pages_words():
    from fire_engine.companion_projection import live_options
    assert live_options({"model": "m1", "fallbackModel": "m2", "fastMode": "off", "agentType": "claude"}) == {"model": "m2", "fastMode": False}
    assert live_options({"fastMode": "on", "effort": "low"}) == {"fastMode": True, "effort": "low"}
    assert live_options({"agentType": "claude"}) == {}  # what it doesn't say stays as it was
