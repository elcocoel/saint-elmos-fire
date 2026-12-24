"""What Fire's pages for Orca's Automations, Skills, Artifacts and Tasks ask of Orca, against Orca-shaped answers."""

from __future__ import annotations

import asyncio
import json

import pytest

from fire_engine import orca_integrations, orca_pages, orca_world
from fire_engine.home_sections import ORCA_SECTIONS, orca_rail_profile
from fire_engine.rail_preferences import DEFAULTS, RailPreferences

NOW = 1_700_000_000_000
FORM = {"name": "Daily", "prompt": "Review notes", "agentId": "codex", "frequency": "weekdays", "clock": "09:00",
        "workspaceMode": "new_per_run", "project": "r1", "graceMinutes": "720", "timezone": "Europe/Berlin"}
SAVED = {"id": "a1", "name": "Daily", "prompt": "Review notes", "agentId": "codex", "rrule": "0 9 * * 1-5",
         "workspaceMode": "new_per_run", "projectId": "r1", "missedRunGraceMinutes": 720, "baseBranch": "origin/main",
         "precheck": {"command": "test -f go", "timeoutSeconds": 90},
         "launchPreferences": {"model": "large", "options": {"effort": "high"}}}


class Rpc:
    """Answers by method; a callable gets the params. Everything asked is kept."""

    def __init__(self, **answers):
        self.answers = {key.replace("__", "."): value for key, value in answers.items()}
        self.calls: list[tuple[str, dict]] = []

    async def call(self, method, params, *, timeout_s):
        self.calls.append((method, params))
        if method not in self.answers:
            return {"ok": False, "error": {"code": "method_not_found", "message": "no"}}
        answer = self.answers[method]
        return {"ok": True, "result": answer(params) if callable(answer) else answer}


def edit(form: dict, saved: dict = SAVED) -> dict:
    return orca_pages.updates({**FORM, "model": "large", "effort": "high", "precheckCommand": "test -f go", **form}, saved, NOW)


@pytest.mark.parametrize("expression", ["5 * * * *", "0 9 * * *", "30 7 * * 1-5", "0 18 * * 0", "0 18 * * 6", "*/5 1,2 * 3 *"])
def test_a_schedule_reads_into_the_form_and_back(expression):
    assert orca_pages.cron(orca_pages.schedule_fields(expression)) == expression


def test_orcas_seventh_day_is_sunday():
    assert orca_pages.schedule_fields("0 9 * * 7") == {"frequency": "weekly", "weekDay": "0", "clock": "09:00"}


@pytest.mark.parametrize("form", [{"frequency": "custom", "cron": "0 9"}, {"frequency": "daily", "clock": "25:00"},
                                  {"frequency": "weekly", "clock": "09:00"}, {"frequency": "hourly", "minute": "75"}, {}])
def test_a_schedule_orca_cannot_run_is_refused_before_it_is_sent(form):
    with pytest.raises(orca_world.CallFailed):
        orca_pages.cron(form)


def test_a_new_automation_is_whole():
    made = orca_pages.creation({**FORM, "model": "large", "effort": "high", "precheckCommand": "true"}, NOW)
    assert made == {
        "name": "Daily", "prompt": "Review notes", "agentId": "codex", "rrule": "0 9 * * 1-5", "missedRunGraceMinutes": 720,
        "workspaceMode": "new_per_run", "repo": "id:r1", "reuseSession": False,
        "launchSetupPatch": {"choices": {"model": "large", "options": {"effort": "high"}}},
        "precheck": {"command": "true", "timeoutSeconds": 60}, "timezone": "Europe/Berlin", "dtstart": NOW, "enabled": True}
    assert "launchSetupPatch" not in orca_pages.creation(FORM, NOW)  # the agent's own defaults
    for missing in ("name", "prompt", "agentId", "project"):
        with pytest.raises(orca_world.CallFailed):
            orca_pages.creation({**FORM, missing: " "}, NOW)


def test_an_edit_sends_only_what_changed():
    assert edit({}) == {}
    assert edit({"name": "Nightly"}) == {"name": "Nightly"}
    assert edit({"clock": "10:15"}) == {"rrule": "15 10 * * 1-5", "dtstart": NOW}
    assert edit({"model": "", "effort": ""}) == {"launchSetupPatch": {"choices": {"model": None, "options": {"effort": None}}}}
    assert edit({"precheckCommand": "true"}) == {"precheck": {"command": "true", "timeoutSeconds": 90}}
    assert edit({"precheckCommand": ""}) == {"precheck": None}
    assert edit({"workspaceMode": "existing", "workspace": "r1::/notes", "reuseSession": True}) == {
        "workspaceMode": "existing", "workspace": "id:r1::/notes", "reuseSession": True}


def test_a_schedule_written_another_way_is_not_restarted():
    assert edit({"clock": "09:00"}, {**SAVED, "rrule": "00 09 * * 1-5"}) == {}


def test_an_automations_spend_is_orcas_own_count():
    assert orca_pages.spend_label(None) is None and orca_pages.spend_label({"knownRuns": 0, "unavailableRuns": 0}) is None
    assert orca_pages.spend_label({"knownRuns": 2, "estimatedCostUsd": 1.234}) == "$1.23"
    assert orca_pages.spend_label({"knownRuns": 1, "estimatedCostUsd": .002}) == "<$0.01"
    assert orca_pages.spend_label({"knownRuns": 0, "unavailableRuns": 1, "estimatedCostUsd": None}) == "Unavailable"


def save(rpc, name, form, target=None):
    return asyncio.run(orca_pages.save_automation(rpc, {"name": name, "target": "automation", "targetArgument": "id"}, form, target))


def test_an_edit_asks_for_the_automation_as_it_is_now_and_says_whose_it_is():
    rpc = Rpc(automation__show={"automation": SAVED}, automation__update={"automation": SAVED})
    target = {"home": "orca", "kind": "automation", "id": "a1"}
    form = {**FORM, "model": "large", "effort": "high", "precheckCommand": "test -f go"}
    save(rpc, "automations.edit", form, target)
    assert [method for method, _ in rpc.calls] == ["automation.show"]  # nothing changed, nothing written
    save(rpc, "automations.edit", {**form, "prompt": "Read them"}, target)
    assert rpc.calls[-1] == ("automation.update", {"id": "a1", "expectedOwner": orca_pages.SELF, "updates": {"prompt": "Read them"}})


def test_an_automation_that_is_gone_is_not_written():
    rpc = Rpc(automation__show={"automation": None}, automation__update={})
    with pytest.raises(orca_world.CallFailed) as gone:
        save(rpc, "automations.edit", FORM, {"home": "orca", "kind": "automation", "id": "a1"})
    assert gone.value.status == 404 and len(rpc.calls) == 1


def test_the_agents_come_without_waiting_for_any_models():
    listing = {"models": [{"id": "large", "label": "Large", "isDefault": True, "efforts": [{"value": "high", "label": "High"}]}, {"id": "small"}]}
    rpc = Rpc(bots__agentChoices={"agents": ["codex", "claude"], "defaultAgent": "claude"}, agentSession__modelCatalog=listing)
    agents = asyncio.run(orca_pages.agent_choices(rpc))["agents"]
    assert [(row["id"], row["preferred"]) for row in agents] == [("codex", False), ("claude", True)]
    assert [method for method, _ in rpc.calls] == ["bots.agentChoices"]
    chosen = asyncio.run(orca_pages.agent_choices(rpc, "codex"))
    assert [params["agent"] for method, params in rpc.calls[1:]] == ["codex"]
    assert [row["id"] for row in chosen["models"]] == ["large", "small"]
    assert [(row["model"], row["id"]) for row in chosen["efforts"]] == [("large", "high"), ("", "high")]  # "" is the default model
    assert asyncio.run(orca_pages.agent_choices(Rpc(), "codex")) == {"agents": [], "models": [], "efforts": []}


SKILL = {"id": "s1", "name": "tide", "directoryPath": "/s/tide", "skillFilePath": "/s/tide/SKILL.md", "updatedAt": 3, "description": "x"}
SKILL_TARGET = {"home": "orca", "kind": "skill", "id": "s1"}


def test_a_skill_is_found_again_before_it_is_deleted():
    rpc = Rpc(skills__discover={"skills": [SKILL]}, skills__delete={"skills": [{"id": "s1", "status": "deleted"}]})
    asyncio.run(orca_pages.remove_skill(rpc, SKILL_TARGET, "id:r1::/notes"))
    assert rpc.calls[0] == ("skills.discover", {"worktreeId": "r1::/notes", "refresh": True})
    method, sent = rpc.calls[1]
    assert method == "skills.delete" and sent.pop("operationId")
    assert sent == {"target": {"worktreeId": "r1::/notes"},
                    "skills": [{key: SKILL[key] for key in ("id", "directoryPath", "skillFilePath", "name", "updatedAt")}]}


def test_a_skill_orca_did_not_delete_is_said_so():
    refused = Rpc(skills__discover={"skills": [SKILL]}, skills__delete={"skills": [{"id": "s1", "status": "blocked"}]})
    with pytest.raises(orca_world.CallFailed) as failed:
        asyncio.run(orca_pages.remove_skill(refused, SKILL_TARGET, None))
    assert failed.value.status == 409
    gone = Rpc(skills__discover={"skills": []}, skills__delete={})
    with pytest.raises(orca_world.CallFailed) as missing:
        asyncio.run(orca_pages.remove_skill(gone, SKILL_TARGET, None))
    assert missing.value.status == 404 and len(gone.calls) == 1


def shared(slug: str, **facts) -> dict:
    return {"artifact": {"slug": slug, "title": slug, "sourceContentType": "text/markdown", "byteSize": 1500, **facts},
            "shareUrl": f"https://example.test/{slug}"}


def test_artifacts_come_page_by_page_without_the_deleted_ones():
    pages = {None: {"artifacts": [shared("a"), shared("gone", deletedAt=1)], "nextCursor": "2"}, "2": {"artifacts": [shared("b")]}}
    rpc = Rpc(artifacts__list=lambda params: {"status": "ok", "value": pages[params.get("cursor")]})
    listed = asyncio.run(orca_pages.artifacts(rpc))
    assert [row["id"] for row in listed] == ["a", "b"]
    assert listed[0]["typeLabel"] == "Markdown" and listed[0]["sizeLabel"] == "1.5 KB" and listed[0]["url"].endswith("/a")


@pytest.mark.parametrize("status, code", [("reconnect-required", 401), ("unconfigured", 501), ("error", 503)])
def test_artifacts_say_why_there_are_none(status, code):
    with pytest.raises(orca_world.CallFailed) as failed:
        asyncio.run(orca_pages.artifacts(Rpc(artifacts__list={"status": status})))
    assert failed.value.status == code


def snapshot(rpc, kinds, **options):
    failures = []
    rows = asyncio.run(orca_integrations.snapshot(rpc, kinds, orca_integrations.Scope(), 1, lambda *said: failures.append(said), **options))
    return rows, failures


def test_artifacts_are_read_only_when_asked_for_and_only_for_the_user():
    rpc = Rpc(artifacts__list={"status": "ok", "value": {"artifacts": [shared("a")]}})
    snapshot(rpc, None)
    assert "artifacts.list" not in [method for method, _ in rpc.calls]
    rows, failures = snapshot(rpc, {"sharedArtifact"}, owner=False)
    assert rows == [] and failures[0][2] == 403
    assert "artifacts.list" not in [method for method, _ in rpc.calls]
    rows, failures = snapshot(rpc, {"sharedArtifact"})
    assert [row["ref"]["id"] for row in rows] == ["a"] and not failures


def test_tasks_come_from_every_git_project_when_none_is_chosen():
    issue = {"id": 7, "number": 7, "type": "issue", "title": "Survey", "state": "OPEN"}
    rpc = Rpc(repo__list={"repos": [{"id": "r1", "kind": "git"}, {"id": "folder", "kind": "folder"}, {"id": "r2"}]},
              github__listWorkItems={"items": [issue]}, gitlab__listWorkItems={"items": []},
              jira__readStatus={"connected": False}, linear__status={"connected": False})
    rows, _ = snapshot(rpc, {"hostedWorkItem"})
    assert sorted(row["entity"]["workspaceRepo"] for row in rows) == ["r1", "r2"]
    assert {row["entity"]["stateLabel"] for row in rows} == {"Open"}
    asked = [params["repo"] for method, params in rpc.calls if method == "github.listWorkItems"]
    assert sorted(asked) == ["id:r1", "id:r2"]


ORCA = {"id": "orca", "state": "connected", "sections": ORCA_SECTIONS}
PAGES = ("tasks", "artifacts", "skills", "automations", "agent-dashboard")


def issue(rpc, **form):
    entry = {"name": "github.issueCreate", "family": "github", "target": "none", "effect": "write",
             "orca": {"method": "github.createIssue"}}
    return asyncio.run(orca_world.invoke(rpc, entry, {"provider": "github", "project": "r1", "title": " Zoom ", **form}, None, agent=False))


def test_a_new_issue_goes_to_the_provider_the_form_names():
    rpc = Rpc(github__createIssue={"ok": True, "number": 4}, gitlab__createIssue={"ok": True, "number": 5})
    assert issue(rpc, body="It resets.")["number"] == 4
    assert issue(rpc, provider="gitlab")["number"] == 5
    assert rpc.calls == [("github.createIssue", {"repo": "id:r1", "title": "Zoom", "body": "It resets."}),
                         ("gitlab.createIssue", {"repo": "id:r1", "title": "Zoom", "body": ""})]


def test_an_issue_the_provider_refused_says_why():
    with pytest.raises(orca_world.CallFailed, match="not signed in"):
        issue(Rpc(github__createIssue={"ok": False, "error": "GitHub is not signed in."}))
    unsent = Rpc()
    with pytest.raises(orca_world.CallFailed):
        issue(unsent, title="  ")
    assert not unsent.calls


def visible(preferences: RailPreferences) -> dict:
    sections = preferences.project([ORCA], None)[0]["sections"]
    return {section["id"]: section["railVisible"] for section in sections if section["id"] in PAGES}


def rail(tmp_path, saved: dict | None = None) -> RailPreferences:
    preferences = RailPreferences(tmp_path)
    if saved is not None:
        preferences.path.parent.mkdir(parents=True, exist_ok=True)
        preferences.path.write_text(json.dumps(saved))
    return preferences


def test_the_five_pages_are_on_for_someone_who_never_chose(tmp_path):
    assert visible(rail(tmp_path)) == dict.fromkeys(PAGES, True)


def test_fires_old_default_is_started_again_once_and_a_choice_stays(tmp_path):
    old = {"tasks": False, "automations": True, "artifacts": False, "skills": True, "agent-dashboard": False}
    preferences = rail(tmp_path, {"version": 1, "homes": {"orca": dict(old)}})
    assert visible(preferences) == {"tasks": False, "automations": True, "artifacts": True, "skills": True, "agent-dashboard": True}
    # Hidden since then: that is the user's own choice, and it stays through a restart.
    chosen = json.loads(preferences.path.read_text())
    assert chosen["defaults"] == DEFAULTS
    chosen["homes"]["orca"]["artifacts"] = False
    preferences.path.write_text(json.dumps(chosen))
    assert visible(RailPreferences(tmp_path))["artifacts"] is False


def test_an_off_in_orcas_own_settings_is_its_default_not_a_choice(monkeypatch):
    from fire_engine import home_sections

    stored = {"settings": {"showArtifactsButton": False, "showSkillsButton": True, "showTasksButton": False}}
    monkeypatch.setattr(home_sections, "orca_profile_documents", lambda *_: stored)
    monkeypatch.setattr(home_sections, "orca_paired_environments", lambda *_: [])
    assert orca_rail_profile(None)[0] == {"showSkillsButton": True, "showTasksButton": False}
