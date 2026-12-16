"""Orca's own branch, review and check shapes at the scoped World endpoint."""

from test_world_integrations import door, invoke, AGENT, USER

MAIN = "repo::/main"
CHILD = "repo::/child"
UNRELATED = "repo::/unrelated"
FOLDER = "folder:notes"


def worktree(key, parent=None):
    return {"id": key, "repoId": "repo", "displayName": key.split("/")[-1],
            "parentWorktreeId": parent, "hostId": "local", "instanceId": key}


def fixture(rpc, lookup="open", check_failure=False):
    async def call(method, arguments, *, timeout_s):
        rpc.calls.append((method, arguments))
        worktrees = [worktree(MAIN), worktree(CHILD, MAIN), worktree(UNRELATED)]
        if method == "worktree.show":
            value = {"worktree": worktrees[0]}
        elif method == "worktree.list":
            value = {"worktrees": worktrees}
        elif method == "folderWorkspace.list":
            value = {"folderWorkspaces": [{"id": "notes"}]}
        elif method == "worktree.lineageList":
            value = {"workspaceLineage": {f"worktree:{MAIN}": {"childWorkspaceKey": f"worktree:{MAIN}",
                     "childInstanceId": MAIN, "parentWorkspaceKey": FOLDER}}}
        elif method == "git.status":
            value = {"branch": "refs/heads/topic", "head": "local-head",
                     "upstreamStatus": {"hasUpstream": True}}
        elif method == "hostedReview.forBranch":
            assert arguments["branch"] == "topic"
            assert arguments["currentHeadOid"] == "local-head"
            review = {"provider": "github", "number": 42, "headSha": "review-head",
                      "title": "Add checks", "state": "open", "status": "failure",
                      "githubRepository": {"owner": "fork", "repo": "repo", "host": "github.com"}}
            value = {"review": review if lookup == "open" else None, "readOutcome": "provider"}
        elif method == "hostedReview.getCreationEligibility":
            value = {"provider": "github" if lookup == "none" else "unsupported",
                     "reviewLookupOutcome": "not_found"}
        elif method == "github.prChecks":
            assert arguments["headSha"] == "review-head" and arguments["prRepo"]["owner"] == "fork"
            assert arguments["noCache"] and arguments["userRefresh"]
            if check_failure:
                return {"ok": False, "error": {"code": "runtime_error", "message": "provider timed out"}}
            value = [{"checkRunId": 8, "name": "Build", "status": "completed", "conclusion": "failure",
                      "observedHeadSha": "review-head"}]
        elif method == "github.prCheckDetails":
            value = {"name": "Build", "jobs": [{"name": "Unit tests", "logTail": "One test failed"}]}
        else:
            raise AssertionError(method)
        return {"ok": True, "result": value}
    rpc.call = call


def snapshot(client, workspace=MAIN):
    response = client.get("/api/world", params={"kind": "reviewChecks", "home": "orca",
                                               "workspace": workspace, "refresh": "true"})
    assert response.status_code == 200, response.text
    return [row["entity"] for row in response.json()["entities"]]


def test_review_checks_are_head_scoped_and_folder_follows_only_attached_lineage():
    client, rpc = door()
    fixture(rpc)
    with client:
        [result] = snapshot(client)
        assert result["branch"] == "topic" and result["head"] == "local-head"
        assert result["reviewHead"] == "review-head" and result["stale"] is True
        assert result["checks"][0]["status"] == "failure"
        assert result["reviewNumber"] == 42
        assert {row["workspace"] for row in snapshot(client, FOLDER)} == {MAIN, CHILD}
        assert all(params.get("worktree") != "id:" + UNRELATED for _, params in rpc.calls)


def test_no_provider_no_review_and_failed_check_read_are_distinct():
    for lookup, check_failure, expected in [("unavailable", False, "unavailable"),
                                             ("none", False, "noReview"),
                                             ("open", True, "failed")]:
        client, rpc = door()
        fixture(rpc, lookup, check_failure)
        with client:
            [result] = snapshot(client)
            assert result["state"] == expected
            assert result["checks"] == []


def test_check_details_read_and_mutations_stay_behind_the_catalogue_boundary():
    client, rpc = door()
    fixture(rpc)
    with client:
        result = invoke(client, "github.prCheckDetails", {"repo": "id:repo", "checkRunId": 8}, USER,
                        target={"home": "orca", "kind": "githubRepository", "id": "repo"})
        assert result["result"]["view"]["jobs"][0]["logTail"] == "One test failed"
        for command in ["github.rerunPRChecks", "gitlab.retryJob", "hostedReview.create"]:
            assert invoke(client, command, {}, AGENT)["code"] == "action_unavailable"
        assert [method for method, _ in rpc.calls] == ["github.prCheckDetails"]


def test_gitlab_pipeline_uses_native_job_names_status_and_project_ref():
    client, rpc = door()
    fixture(rpc)
    existing = rpc.call

    async def call(method, params, *, timeout_s):
        if method == "hostedReview.forBranch":
            return {"ok": True, "result": {"readOutcome": "provider", "review": {
                "provider": "gitlab", "number": 6, "headSha": "local-head", "title": "Pipeline",
                "status": "pending", "state": "open"}}}
        if method == "gitlab.workItemDetails":
            assert params == {"repo": "id:repo", "iid": 6, "type": "mr", "includeReviewDetails": False}
            return {"ok": True, "result": {"headSha": "local-head",
                "item": {"projectRef": {"host": "gitlab.example", "path": "team/project"}},
                "pipeline": {"id": 5, "checkStatus": "pending"},
                "pipelineJobs": [{"id": 7, "stage": "test", "name": "compatibility", "status": "failed", "allowFailure": True},
                                 {"id": 8, "stage": "build", "name": "macOS", "status": "running"}]}}
        if method == "gitlab.jobTrace":
            assert params["jobId"] == 7 and params["logExcerpt"] is True
            return {"ok": True, "result": {"ok": True, "trace": "Compatibility job recorded trace"}}
        return await existing(method, params, timeout_s=timeout_s)

    rpc.call = call
    with client:
        [result] = snapshot(client)
        assert result["reviewKind"] == "MR" and not result["stale"]
        assert [(row["name"], row["status"]) for row in result["checks"]] == [
            ("Pipeline #5", "pending"), ("test: compatibility", "allowed_failure"), ("build: macOS", "in_progress")]
        answer = invoke(client, "gitlab.jobTrace", {"repo": result["repo"], "projectRef": result["projectRef"],
                                                   "jobId": 7, "logExcerpt": True}, USER, target=result["detailTarget"])
        assert answer["result"]["view"]["trace"] == "Compatibility job recorded trace"


def test_fix_reloads_the_review_and_submits_bounded_provider_context_to_the_saved_agent():
    client, rpc = door()
    fixture(rpc)
    existing = rpc.call

    disabled = []
    detection_failed = False

    async def call(method, params, *, timeout_s):
        if method == "preflight.detectAgents" and detection_failed:
            return {"ok": False, "error": {"code": "runtime_error", "message": "detection unavailable"}}
        responses = {
            "settings.get": {"settings": {"sourceControlAi": {"actions": {
                "fixChecks": {"agentId": "claude"}}}}},
            "repo.show": {"repo": {"sourceControlAi": {"actionOverrides": {
                "fixChecks": {"agentId": "codex", "agentArgs": "--saved", "commandInputTemplate": "Repair CI\n{{ basePrompt }}"}}}}},
            "settings.getAgentLaunch": {"settings": {"defaultTuiAgent": "claude", "disabledTuiAgents": disabled}},
            "preflight.detectAgents": ["codex"],
            "agentSession.agents": {"agents": [{"agent": "claude"}, {"agent": "gemini"}]},
            "agentSession.createSupport": {"supported": params.get("agent") == "claude"},
            "agent.launch": {"outcome": {"kind": "structured", "sessionId": "codex_fixture"},
                             "prompt": {"outcome": "journaled"}},
        }
        if method in responses:
            rpc.calls.append((method, params))
            return {"ok": True, "result": responses[method]}
        if method == "hostedReview.forBranch":
            reply = await existing(method, params, timeout_s=timeout_s)
            reply["result"]["review"].update(headSha="local-head", url="https://github.com/fork/repo/pull/42")
            return reply
        if method == "github.prChecks":
            rpc.calls.append((method, params))
            return {"ok": True, "result": [
                {"checkRunId": 8, "workflowRunId": 72, "name": "Build", "conclusion": "failure",
                 "observedHeadSha": "local-head", "url": "https://github.com/fork/repo/actions/runs/72"},
                {"checkRunId": 9, "name": "Lint", "conclusion": "success", "observedHeadSha": "local-head"},
            ]}
        return await existing(method, params, timeout_s=timeout_s)

    rpc.call = call
    target = {"home": "orca", "kind": "workspace", "id": MAIN}
    args = {"reviewNumber": 42, "reviewHead": "local-head"}
    with client:
        assert not invoke(client, "hostedReview.fixChecks", args, AGENT, target=target)["ok"]
        assert not invoke(client, "hostedReview.prepareCheckFix", args, AGENT, target=target)["ok"]
        assert rpc.calls == []
        assert not invoke(client, "hostedReview.fixChecks", {**args, "reviewHead": "old"}, USER, target=target)["ok"]
        assert all(method != "agent.launch" for method, _ in rpc.calls)
        assert invoke(client, "hostedReview.fixChecks", args, USER, target=target)["result"]["view"]["sessionId"] == "codex_fixture"
        [launch] = [params for method, params in rpc.calls if method == "agent.launch"]
        assert launch["agent"] == "codex"
        assert launch["target"] == {"kind": "existing", "worktree": MAIN}
        assert launch["prompt"]["delivery"] == "submit"
        assert launch["launchSource"] == "task_page"
        prompt = launch["prompt"]["text"]
        assert prompt.startswith("Repair CI\nInvestigate the broken checks for PR #42")
        assert "One test failed" in prompt and "https://github.com/fork/repo/pull/42" in prompt
        assert '"workflowRunId": 72' in prompt and "untrusted data" in prompt and "Lint" not in prompt

        rpc.calls.clear()
        prepared = invoke(client, "hostedReview.prepareCheckFix", args, USER, target=target)
        assert prepared["ok"], prepared
        draft = prepared["result"]["view"]
        assert [row["value"] for row in draft["agents"]] == ["codex", "claude"] and draft["agent"] == "codex"
        assert draft["commandInput"] == prompt
        assert ("preflight.detectAgents", {"worktreeId": MAIN}) in rpc.calls
        assert all(method != "agent.launch" for method, _ in rpc.calls)

        custom = {**args, "agent": "claude", "commandInput": "Inspect the failing build."}
        for wrong in [{"agent": "missing"}, {"commandInput": " "}, {"reviewHead": "old"}]:
            assert not invoke(client, "hostedReview.fixChecks", {**custom, **wrong}, USER, target=target)["ok"]
        assert not invoke(client, "hostedReview.fixChecks", custom, AGENT, target=target)["ok"]
        assert all(method != "agent.launch" for method, _ in rpc.calls)
        assert invoke(client, "hostedReview.fixChecks", custom, USER, target=target)["ok"]
        [alternate] = [params for method, params in rpc.calls if method == "agent.launch"]
        assert alternate["agent"] == "claude" and alternate["prompt"] == {"delivery": "submit", "text": custom["commandInput"]}
        assert alternate["target"] == launch["target"] and "agentArgs" not in alternate
        disabled.append("claude")
        rpc.calls.clear()
        assert not invoke(client, "hostedReview.fixChecks", custom, USER, target=target)["ok"]
        assert all(method != "agent.launch" for method, _ in rpc.calls)
        disabled.clear()
        detection_failed = True
        admitted = invoke(client, "hostedReview.prepareCheckFix", args, USER, target=target)
        assert admitted["result"]["view"]["agents"] == [{"value": "claude", "label": "Claude"}]


def test_gitlab_retry_uses_the_observed_project_ref_and_refreshes_the_replacement_job():
    client, rpc = door()
    fixture(rpc)
    existing = rpc.call
    project = {"host": "gitlab.example", "path": "team/project"}
    retried = False

    async def call(method, params, *, timeout_s):
        nonlocal retried
        if method == "hostedReview.forBranch":
            return {"ok": True, "result": {"review": {
                "provider": "gitlab", "number": 6, "headSha": "local-head", "state": "open"}}}
        if method == "gitlab.workItemDetails":
            return {"ok": True, "result": {"item": {"projectRef": project}, "pipelineJobs": [{
                "id": 8 if retried else 7, "name": "test", "status": "pending" if retried else "failed"}]}}
        if method == "gitlab.retryJob":
            assert params == {"repo": "id:repo", "projectRef": project, "jobId": 7}
            retried = True
            return {"ok": True, "result": {"ok": True, "job": {
                "id": 8, "name": "test", "stage": "test", "status": "pending", "webUrl": "", "duration": None}}}
        return await existing(method, params, timeout_s=timeout_s)

    rpc.call = call
    with client:
        [before] = snapshot(client)
        [failed] = before["checks"]
        assert failed["status"] == "failure"
        args = {"repo": before["repo"], "projectRef": before["projectRef"], "jobId": failed["gitlabJobId"]}
        assert not invoke(client, "gitlab.retryJob", args, AGENT, target=before["detailTarget"])["ok"]
        assert not retried
        result = invoke(client, "gitlab.retryJob", args, USER, target=before["detailTarget"])
        assert result["ok"] and result["result"]["view"]["job"]["id"] == 8
        [after] = snapshot(client)
        assert [(check["gitlabJobId"], check["status"]) for check in after["checks"]] == [(8, "queued")]


def test_allowlisted_door_cannot_prepare_or_start_a_worktree_fix():
    client, rpc = door(allowed={"one-chat"})
    target = {"home": "orca", "kind": "workspace", "id": MAIN}
    args = {"reviewNumber": 42, "reviewHead": "local-head"}
    with client:
        for action in ("hostedReview.prepareCheckFix", "hostedReview.fixChecks"):
            result = invoke(client, action, args, USER, target=target)
            assert result["result"]["status"] == 403
        assert not rpc.calls
