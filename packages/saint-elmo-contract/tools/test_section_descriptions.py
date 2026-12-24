import copy
import json

from world_check import WORLD, check_description, declared_commands, registry


def test_agents_description_checks_bindings_against_discovery():
    families = {p.stem: json.loads(p.read_text()) for p in (WORLD / "families").glob("*.json")}
    description = json.loads((WORLD / "homes/orca/agents.json").read_text())
    reg = registry()
    commands = declared_commands(families)

    def check(change, expected):
        spec = copy.deepcopy(description)
        catalogue = copy.deepcopy(commands)
        change(spec, catalogue)
        issues = check_description(reg, families, spec, catalogue)
        assert any(expected in issue for issue in issues), issues

    assert check_description(reg, families, description, commands) == []
    check(lambda s, c: s["families"].append("invented"), "unknown family")
    check(lambda s, c: s["collections"][0]["row"].update(title="raw.filePath"), "safe field")
    check(lambda s, c: s["detail"]["blocks"][1].update(text="invented"), "safe field")
    check(lambda s, c: s["detail"]["blocks"][0].update(fallbackRole="invented"), "unknown message role")
    check(lambda s, c: s["collections"][0]["row"]["workspace"].update(branch="raw.branch"), "safe field")
    check(lambda s, c: s["detail"]["blocks"][-1].update(field="accountHome"), "must be string")
    check(lambda s, c: c.pop("history.delete"), "not in the command catalogue")
    check(lambda s, c: c["history.delete"].update(target="chat"), "target")
    check(lambda s, c: c["history.delete"].update(confirm="none"), "confirm")
    check(lambda s, c: s["actions"][-1]["arguments"].pop("filePath"), "required argument filePath")
    check(lambda s, c: s["actions"][-1]["arguments"].update(filePath={"literal": True}), "argument filePath")
    check(lambda s, c: s["actions"][-1]["arguments"].update(unknown={"literal": True}), "unknown argument")
    check(lambda s, c: s["actions"].append(copy.deepcopy(s["actions"][0])), "duplicate")


def test_changes_description_checks_scope_and_command_arguments():
    families = {p.stem: json.loads(p.read_text()) for p in (WORLD / "families").glob("*.json")}
    source = json.loads((WORLD / "homes/orca/source-control.json").read_text())
    reg = registry()
    commands = declared_commands(families)

    assert check_description(reg, families, source, commands) == []
    for action_id, change, expected in (
        ("read-diff", lambda a: a["arguments"].pop("staged"), "required argument staged"),
        ("read-diff", lambda a: a["arguments"].update(staged={"from": "row", "field": "area"}), "incompatible value"),
        ("read-diff", lambda a: a.update(slot="workspace"), "selection"),
        ("stage-group", lambda a: a.update(slot="file"), "cannot bind group"),
        ("discard", lambda a: a["arguments"].update(filePath={"from": "row", "field": "raw.path"}), "safe field"),
        ("history-files", lambda a: a["arguments"].update(commitId={"from": "comparison", "field": "summary.commitOid"}),
         "cannot bind comparison"),
        ("history-diff", lambda a: a["arguments"].update(filePath={"from": "commitFile", "field": "raw.path"}), "safe field"),
        ("history-graph", lambda a: a["arguments"].update(skip={"from": "page", "field": "token"}), "incompatible value"),
    ):
        spec = copy.deepcopy(source)
        change(next(a for a in spec["actions"] if a["id"] == action_id))
        issues = check_description(reg, families, spec, commands)
        assert any(expected in issue for issue in issues), issues

    for action_id in ("discard", "push"):
        changed = copy.deepcopy(commands)
        action = next(a for a in source["actions"] if a["id"] == action_id)
        command = changed[action["command"]]
        # The destructive catalogue effect always requires a human confirmation.
        command.update(effect="destructive", confirm="none")
        assert any("must confirm" in issue for issue in check_description(reg, families, source, changed))

    wrong_scope = copy.deepcopy(source)
    wrong_scope["history"]["workspace"] = "id"
    assert any("typed workspace" in issue for issue in check_description(reg, families, wrong_scope, commands))


def test_invalid_view_kind_returns_schema_diagnostics():
    assert check_description(registry(), {}, {"kind": []}, {})


def test_checks_descriptions_validate_scope_statuses_and_detail_reads():
    families = {p.stem: json.loads(p.read_text()) for p in (WORLD / "families").glob("*.json")}
    reg = registry()
    commands = declared_commands(families)
    for section in ("checks", "pr-checks"):
        original = json.loads((WORLD / f"homes/orca/{section}.json").read_text())
        assert check_description(reg, families, original, commands) == []
        for change, expected in (
            (lambda s: s["collections"][0].update(scope="name"), "typed workspace scope"),
            (lambda s: s["collections"][0]["row"].update(status="raw.status"), "safe field"),
            (lambda s: s["details"][0]["result"]["jobs"].update(log="missing"), "safe field"),
            (lambda s: s["details"][0].update(command="github.rerunPRChecks"), "must read"),
            (lambda s: s["details"][0]["arguments"].pop("repo"), "required argument repo"),
            (lambda s: s["vocabulary"]["statuses"]["failure"].update(total="invented"), "unknown status total"),
        ):
            spec = copy.deepcopy(original)
            change(spec)
            issues = check_description(reg, families, spec, commands)
            assert any(expected in issue for issue in issues), issues


def test_tree_description_checks_parent_fields_and_command_scope():
    families = {p.stem: json.loads(p.read_text()) for p in (WORLD / "families").glob("*.json")}
    reg = registry()
    for home, section in (("pi", "tree"), ("orca", "explorer")):
        source = json.loads((WORLD / f"homes/{home}/{section}.json").read_text())
        assert check_description(reg, families, source, declared_commands(families, home)) == []

    source = json.loads((WORLD / "homes/pi/tree.json").read_text())
    commands = declared_commands(families, "pi")
    for change, expected in (
        (lambda s: s["source"].update(parent="raw.path"), "safe field"),
        (lambda s: s["actions"][0].update(target="node"), "expected a declared sessionTreeNode command"),
        (lambda s: s["actions"][0]["arguments"].clear(), "missing required argument entry"),
        (lambda s: s["open"].update(text="missing"), "safe field"),
    ):
        spec = copy.deepcopy(source)
        change(spec)
        issues = check_description(reg, families, spec, commands)
        assert any(expected in issue for issue in issues), issues


def test_no_app_adds_a_project_with_a_form_of_its_own():
    """One Add a project for every app: Fire's dialog (packages/chat-lifecycle/src/AddProject.tsx)."""
    from world_check import own_project_forms

    families = {p.stem: json.loads(p.read_text()) for p in (WORLD / "families").glob("*.json")}
    reg, commands = registry(), declared_commands(families)
    descriptions = {str(p.relative_to(WORLD)): json.loads(p.read_text()) for p in (WORLD / "homes").glob("*/*.json")}
    assert {name: found for name, spec in descriptions.items() if (found := own_project_forms(spec))} == {}

    projects = json.loads((WORLD.parents[1] / "side-pane/test/fixtures/projects-tree.json").read_text())
    assert check_description(reg, families, projects, commands) == []
    for field in ("folder", "path"):
        spec = copy.deepcopy(projects)
        spec["actions"][0].pop("dialog")
        spec["actions"][0]["form"] = {"argument": field, "label": "Project folder", "submit": "Add project"}
        assert any("Fire's own dialog" in issue for issue in check_description(reg, families, spec, commands))
    # A list's form, and one that names its folder field something new, by the command it calls.
    listed = {"kind": "list-with-details", "actions": [{"command": "workspaces.madeUp", "form": {"fields": [{"id": "cwd"}]}},
                                                       {"command": "projects.madeUp", "form": {"fields": [{"id": "place"}]}}]}
    assert len(own_project_forms(listed)) == 2
    # The dialog has to have a folder to fill in.
    spec = copy.deepcopy(projects)
    spec["actions"][0]["command"] = "workspaces.opencode.create"
    assert check_description(reg, families, spec, commands)


def test_an_app_that_keeps_projects_declares_a_command_the_shared_route_can_call():
    families = {p.stem: json.loads(p.read_text()) for p in (WORLD / "families").glob("*.json")}
    commands = declared_commands(families)
    declared = {p.stem: json.loads(p.read_text()).get("addProject") for p in (WORLD / "homes").glob("*.json")}
    assert declared["codex"] == "projects.codex.add"
    for home, name in declared.items():
        if name:
            entry = commands[name]
            assert (entry["home"], entry["target"], entry["effect"]) == (home, "none", "write")
            assert "x-saint-elmo/" in entry["homeMethod"]
