"""Call Hermes's installed Cron dashboard implementation without bringing up its desktop backend.

The native router also accepts a cross-profile lookup hint. Fire's job references are exact
addresses, so use the router's owner-scoped store calls for mutations and manual fire.
"""
import contextlib
import json
import sys

from fastapi import HTTPException

from cron.blueprint_catalog import BlueprintFillError, fill_blueprint

from hermes_cli.web_routers.cron import (
    _blueprint_catalog_sync, _blueprint_for_profile, _cron_output_runs_dir, _list_cron_job_runs_sync,
    _list_cron_output_runs, _owner_home_scope, _reconcile_cron_runs,
)
from hermes_cli.web_server_cron import (
    CronJobCreate, _call_cron_for_profile, _create_cron_job_sync, _cron_profile_home, _fire_cron_job_for_profile,
    _mutate_cron_for_profile,
)


def output_previews(runs, profile, native):
    folder = _cron_output_runs_dir(profile, native)
    prefix = f"cron_output:{native}:"
    for run in runs:
        stem = run["id"].removeprefix(prefix)
        if run.get("source") != "cron_output" or not stem or any(c in stem for c in "/\\:"):
            continue
        path = folder / (stem + ".md")
        try:
            if path.resolve() == path:
                with path.open(encoding="utf-8-sig", errors="replace") as output:
                    run["output"] = output.read(16384)
        except OSError:
            pass


def invoke(operation, profile, native, arguments):
    if operation == "blueprints":
        return {"blueprints": _blueprint_catalog_sync(profile)}
    if operation == "instantiate":
        blueprint = _blueprint_for_profile(native, profile)
        if blueprint is None:
            raise HTTPException(404, "This blueprint is no longer available.")
        values = dict(arguments["values"])
        if any(slot.name == "deliver" for slot in blueprint.slots):
            values.setdefault("deliver", "local")
        try:
            arguments = {**fill_blueprint(blueprint, values), "paused": arguments.get("paused", False)}
        except BlueprintFillError as exc:
            raise HTTPException(422, str(exc)) from exc
        operation = "schedule"
    if operation == "schedule":
        created = _create_cron_job_sync(CronJobCreate(**arguments), profile)
        return {"id": created["id"]}

    job = _call_cron_for_profile(profile, "get_job", native)
    if not job:
        raise HTTPException(404, "This scheduled job no longer exists in that profile.")
    if operation == "runs":
        _, home = _cron_profile_home(profile)
        if (home / "state.db").is_file():
            runs = _list_cron_job_runs_sync(native, profile)["runs"]
        else:
            # Script-only jobs can have executions before the profile ever opens a session DB.
            with _owner_home_scope(profile):
                docs, attempts = _list_cron_output_runs(job, native, profile, 20)
            runs = _reconcile_cron_runs([], docs, attempts, native, 20)
        if not _call_cron_for_profile(profile, "get_job", native):
            raise HTTPException(404, "This scheduled job no longer exists in that profile.")
        owned = [run for run in runs if run.get("profile", profile) == profile]
        output_previews(owned, profile, native)
        return {"runs": owned}
    if operation == "remove":
        if not _mutate_cron_for_profile(profile, "remove_job", native):
            raise HTTPException(404, "This scheduled job no longer exists in that profile.")
        return {"deleted": True}
    if operation == "setEnabled":
        verb = "resume_job" if arguments["enabled"] else "pause_job"
        updated = _mutate_cron_for_profile(profile, verb, native)
        if not updated:
            raise HTTPException(404, "This scheduled job no longer exists in that profile.")
        return {"enabled": updated["enabled"]}
    if operation == "trigger":
        force = not job.get("enabled", True) or job.get("state") == "paused"
        ran = _fire_cron_job_for_profile(profile, native, force=force)
        updated = _call_cron_for_profile(profile, "get_job", native)
        if not ran and (not updated or updated.get("last_run_at") == job.get("last_run_at")):
            raise HTTPException(409, "Hermes could not claim this job for a manual run.")
        return {"fired": True}
    raise ValueError("Unrecognized cron operation.")


if __name__ == "__main__":
    output = sys.stdout
    with contextlib.redirect_stdout(sys.stderr):
        try:
            result = {"result": invoke(**json.load(sys.stdin))}
        except HTTPException as exc:
            message = exc.detail if isinstance(exc.detail, str) else "Hermes could not register this schedule."
            result = {"status": exc.status_code, "message": message}
        except ValueError as exc:
            result = {"status": 400, "message": str(exc)}
    print(json.dumps(result), file=output)
