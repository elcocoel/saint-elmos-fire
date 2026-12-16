"""The spec check (Fire contract): every example frame in the spec and the guide validates.

    .venv/bin/python packages/saint-elmo-contract/tools/spec_check.py [more.md …]

What it checks:
1. ``contract.json`` agrees with the schemas: every x-saint-elmo request, action, notification and _meta key names a
   definition that exists; every capability is in the schema's Capability list and back; every AHP name it says it uses exists in AHP 1.1.0's pinned schema.
2. Every example in ``examples/*.json`` and every fenced block tagged ``json frame`` / ``json frames`` in the package's
   Markdown (and any Markdown given on the command line, e.g. the guide):
   - is a JSON-RPC 2.0 message;
   - AHP requests, results and notifications validate against AHP 1.1.0's schema (``ahp-1.1.0/schema``), the result
     paired with its request by id;
   - x-saint-elmo requests, results, actions and notifications validate against ``schema/saint-elmo.schema.json``;
   - every ``_meta["saint-elmo/…"]`` key anywhere in a frame validates against its definition;
   - ``files`` entries (registry entries, live files, reports) validate against their schemas.
3. Every capability in ``contract.json`` belongs to Talk or to exactly one layer.

Exit 0 when everything validates, 1 otherwise. Needs jsonschema (in the repo's .venv).
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

from jsonschema import Draft202012Validator, validators

#: AHP's schema is generated from TypeScript, and writes every union as oneOf. Its snapshot state union includes
#: EmptyState ({type: object}), which matches every object, so a strict oneOf refuses every non-empty snapshot.
#: TypeScript unions aren't exclusive: for AHP's own schemas, oneOf is read as anyOf. Ours stay strict.
AhpValidator = validators.extend(Draft202012Validator, {"oneOf": Draft202012Validator.VALIDATORS["anyOf"]})
AHP_DOCS = {"actions", "commands", "errors", "notifications", "state"}

PKG = Path(__file__).resolve().parents[1]
AHP = PKG / "ahp-1.1.0" / "schema"
OURS = PKG / "schema"

AHP_NOTIFICATIONS = {
    "dispatchAction": ("commands", "DispatchActionParams"),
    "unsubscribe": ("commands", "UnsubscribeParams"),
    "root/sessionAdded": ("notifications", "SessionAddedParams"),
    "root/sessionRemoved": ("notifications", "SessionRemovedParams"),
    "root/sessionSummaryChanged": ("notifications", "SessionSummaryChangedParams"),
    "root/progress": ("notifications", "ProgressParams"),
    "auth/required": ("notifications", "AuthRequiredParams"),
}
CORE = ("safe", "shown", "live", "driven")
ENVELOPE_KEYS = {"channel", "action", "serverSeq", "origin", "rejectionReason"}


class Schemas:
    def __init__(self) -> None:
        self.docs = {name: json.loads((AHP / f"{name}.schema.json").read_text())
                     for name in ("actions", "commands", "errors", "notifications", "state")}
        self.docs["saint-elmo"] = json.loads((OURS / "saint-elmo.schema.json").read_text())
        self.docs["registry"] = json.loads((OURS / "registry.schema.json").read_text())
        self.docs["report"] = json.loads((OURS / "report.schema.json").read_text())
        self._validators: dict[tuple[str, str], Draft202012Validator] = {}

    def has(self, doc: str, name: str) -> bool:
        return name in self.docs[doc].get("$defs", {})

    def validator(self, doc: str, name: str | None) -> Draft202012Validator:
        key = (doc, name or "")
        if key not in self._validators:
            root = self.docs[doc]
            schema = {"$schema": root["$schema"], "$defs": root.get("$defs", {})}
            if name:
                schema["$ref"] = f"#/$defs/{name}"
            else:
                schema.update({k: v for k, v in root.items() if k not in ("$schema", "$id", "$defs")})
            cls = AhpValidator if doc in AHP_DOCS else Draft202012Validator
            self._validators[key] = cls(schema)
        return self._validators[key]

    def errors(self, doc: str, name: str | None, value) -> list[str]:
        out = []
        for err in sorted(self.validator(doc, name).iter_errors(value), key=lambda e: list(e.path)):
            if err.context:  # a union: say why its closest branch failed
                err = min(err.context, key=lambda c: (-len(list(c.absolute_path)), len(c.message)))
            where = "/".join(str(p) for p in err.absolute_path) or "(top)"
            out.append(f"{doc}#{name or ''} at {where}: {err.message[:240]}")
        return out


def pascal(method: str) -> str:
    return method[:1].upper() + method[1:]


class Checker:
    def __init__(self) -> None:
        self.s = Schemas()
        self.contract = json.loads((PKG / "contract.json").read_text())
        self.failures: list[str] = []
        self.counts = {"frames": 0, "meta": 0, "files": 0}
        ext = self.contract["extension"]
        self.requests = ext["requests"]
        self.actions = ext["actions"]
        self.notifications = ext["notifications"]
        self.meta = ext["meta"]

    def fail(self, where: str, problems: list[str]) -> None:
        for p in problems:
            self.failures.append(f"{where}: {p}")

    # ── 1. contract.json against the schemas ────────────────────────────────

    def check_contract(self) -> None:
        ours = self.s.docs["saint-elmo"]["$defs"]
        for method, spec in self.requests.items():
            for part in ("params", "result"):
                if spec[part] not in ours:
                    self.fail("contract.json", [f"{method} {part} names missing definition {spec[part]}"])
        for method, spec in {**self.actions, **self.notifications}.items():
            if spec["def"] not in ours:
                self.fail("contract.json", [f"{method} names missing definition {spec['def']}"])
        for key, spec in self.meta.items():
            defs = spec["def"] if isinstance(spec["def"], list) else [spec["def"]]
            for d in defs:
                if d not in ours:
                    self.fail("contract.json", [f"meta {key} names missing definition {d}"])
        schema_caps = set(ours["Capability"]["enum"])
        contract_caps = set(self.contract["capabilities"])
        if schema_caps != contract_caps:
            self.fail("contract.json", [f"capabilities differ from the schema: only in contract {sorted(contract_caps - schema_caps)}, "
                                        f"only in schema {sorted(schema_caps - contract_caps)}"])
        used = self.contract["ahp"]["used"]
        for method in used["commands"]:
            if not self.s.has("commands", pascal(method) + "Params"):
                self.fail("contract.json", [f"AHP command {method} not in AHP 1.1.0"])
        action_types = self.ahp_action_types()
        for action in used["clientActions"] + used["serverActions"]:
            if action not in action_types:
                self.fail("contract.json", [f"AHP action {action} not in AHP 1.1.0"])
        for note in used["serverNotifications"] + used["clientNotifications"]:
            if note != "action" and note not in AHP_NOTIFICATIONS:
                self.fail("contract.json", [f"AHP notification {note} not mapped"])

    def ahp_action_types(self) -> set[str]:
        types = set()
        for d in self.s.docs["actions"]["$defs"].values():
            t = (d.get("properties") or {}).get("type") or {}
            if "const" in t:
                types.add(t["const"])
            for e in t.get("enum") or []:
                types.add(e)
        return types

    # ── 2. frames ───────────────────────────────────────────────────────────

    def check_meta(self, where: str, value, path: str = "") -> None:
        if isinstance(value, dict):
            meta = value.get("_meta")
            if isinstance(meta, dict):
                for key, item in meta.items():
                    if not key.startswith("saint-elmo/"):
                        continue
                    spec = self.meta.get(key)
                    if spec is None:
                        self.fail(where, [f"{path}/_meta: unknown key {key}"])
                        continue
                    defs = spec["def"] if isinstance(spec["def"], list) else [spec["def"]]
                    results = [self.s.errors("saint-elmo", d, item) for d in defs]
                    if all(results):
                        self.fail(where, [f"{path}/_meta[{key}]: " + results[0][0]])
                    self.counts["meta"] += 1
            values = (value.get("config") or {}).get("values") if isinstance(value.get("config"), dict) else None
            if isinstance(values, dict) and "saint-elmo/queueFollowUps" in values:
                self.fail(where, self.s.errors("saint-elmo", "QueueFollowUpsConfig", values["saint-elmo/queueFollowUps"]))
                self.counts["meta"] += 1
            for k, v in value.items():
                self.check_meta(where, v, f"{path}/{k}")
        elif isinstance(value, list):
            for i, v in enumerate(value):
                self.check_meta(where, v, f"{path}/{i}")

    def check_envelope(self, where: str, params: dict) -> None:
        action = params.get("action") or {}
        kind = str(action.get("type") or "")
        if kind.startswith("x-saint-elmo/"):
            spec = self.actions.get(kind)
            if spec is None:
                self.fail(where, [f"unknown extension action {kind}"])
                return
            self.fail(where, self.s.errors("saint-elmo", spec["def"], action))
            rest = {k: v for k, v in params.items() if k != "action"}
            if not isinstance(rest.get("channel"), str) or not isinstance(rest.get("serverSeq"), int):
                self.fail(where, ["an action envelope needs channel and serverSeq"])
            if set(rest) - ENVELOPE_KEYS:
                self.fail(where, [f"unexpected envelope keys {sorted(set(rest) - ENVELOPE_KEYS)}"])
            return
        self.fail(where, self.action_errors(action) or self.s.errors("actions", "ActionEnvelope", params))

    def action_defs(self) -> dict[str, list[str]]:
        """AHP action type → the definitions that declare it (chat/toolCallConfirmed has two: approved, denied)."""
        if not hasattr(self, "_action_defs"):
            found: dict[str, list[str]] = {}
            for name, d in self.s.docs["actions"]["$defs"].items():
                const = ((d.get("properties") or {}).get("type") or {}).get("const")
                if const:
                    found.setdefault(const, []).append(name)
            self._action_defs = found
        return self._action_defs

    def action_errors(self, action: dict) -> list[str]:
        """The action against the definition its type names, for exact messages; [] when it validates."""
        names = self.action_defs().get(str(action.get("type") or ""))
        if not names:
            return [f"unknown AHP action type {action.get('type')!r}"]
        results = [self.s.errors("actions", n, action) for n in names]
        return [] if any(not r for r in results) else min(results, key=len)

    def check_dispatch(self, where: str, params: dict) -> None:
        action = params.get("action") or {}
        if str(action.get("type") or "").startswith("x-"):
            self.fail(where, ["clients don't dispatch x- actions in saint-elmo/1.0"])
            return
        self.fail(where, self.action_errors(action) or self.s.errors("commands", "DispatchActionParams", params))

    def check_frame(self, where: str, frame, requests: dict) -> None:
        self.counts["frames"] += 1
        if not isinstance(frame, dict) or frame.get("jsonrpc") != "2.0":
            self.fail(where, ["not a JSON-RPC 2.0 message"])
            return
        self.check_meta(where, frame)
        method = frame.get("method")
        if method is not None:
            params = frame.get("params")
            if not isinstance(params, dict) or not isinstance(params.get("channel"), str):
                self.fail(where, ["every AHP params object carries a channel"])
                return
            if "id" in frame:
                requests[frame["id"]] = method
                if method in self.requests:
                    self.fail(where, self.s.errors("saint-elmo", self.requests[method]["params"], params))
                elif method.startswith("x-"):
                    self.fail(where, [f"unknown extension request {method}"])
                elif self.s.has("commands", pascal(method) + "Params"):
                    self.fail(where, self.s.errors("commands", pascal(method) + "Params", params))
                else:
                    self.fail(where, [f"unknown request {method}"])
                return
            if method == "action":
                self.check_envelope(where, params)
            elif method == "dispatchAction":
                self.check_dispatch(where, params)
            elif method in self.notifications:
                self.fail(where, self.s.errors("saint-elmo", self.notifications[method]["def"], params))
            elif method in AHP_NOTIFICATIONS:
                doc, name = AHP_NOTIFICATIONS[method]
                self.fail(where, self.s.errors(doc, name, params))
            else:
                self.fail(where, [f"unknown notification {method}"])
            return
        if "id" not in frame:
            self.fail(where, ["neither a request, a response nor a notification"])
            return
        method = requests.get(frame["id"])
        if method is None:
            self.fail(where, [f"a response to id {frame['id']} with no request before it in the same example"])
            return
        if "error" in frame:
            err = frame["error"]
            if not isinstance(err, dict) or not isinstance(err.get("code"), int) or not isinstance(err.get("message"), str):
                self.fail(where, ["a JSON-RPC error needs an integer code and a message"])
            elif method.startswith("x-saint-elmo/") and "data" in err:
                self.fail(where, self.s.errors("saint-elmo", "ErrorData", err["data"]))
            return
        result = frame.get("result")
        if method in self.requests:
            self.fail(where, self.s.errors("saint-elmo", self.requests[method]["result"], result))
        elif self.s.has("commands", pascal(method) + "Result"):
            self.fail(where, self.s.errors("commands", pascal(method) + "Result", result))

    def check_file_entry(self, where: str, entry: dict) -> None:
        self.counts["files"] += 1
        doc, _, name = entry["schema"].partition("#")
        self.fail(where, self.s.errors(doc, name or None, entry["value"]))
        self.check_meta(where, entry["value"])

    def check_example(self, path: Path) -> None:
        data = json.loads(path.read_text())
        requests: dict = {}
        for i, item in enumerate(data.get("frames") or []):
            self.check_frame(f"{path.name} frame {i} ({item.get('note', '')[:50]})", item["frame"], requests)
        for i, entry in enumerate(data.get("files") or []):
            self.check_file_entry(f"{path.name} file {i} ({entry['schema']})", entry)

    def check_markdown(self, path: Path) -> None:
        text = path.read_text()
        requests: dict = {}
        for n, match in enumerate(re.finditer(r"```json (frames?)\n(.*?)```", text, re.S)):
            where = f"{path.name} block {n}"
            try:
                value = json.loads(match.group(2))
            except json.JSONDecodeError as exc:
                self.fail(where, [f"not JSON: {exc}"])
                continue
            frames = value if match.group(1) == "frames" else [value]
            for i, frame in enumerate(frames):
                self.check_frame(f"{where}.{i}", frame, requests)

    def check_levels(self, contract: dict | None = None) -> None:
        contract = self.contract if contract is None else contract
        levels = contract.get("levels") or {}
        layers = levels.get("layers") or []
        ids = [layer.get("id") for layer in layers]
        if len(set(ids)) != len(ids):
            self.fail("contract.json", [f"levels: a layer id repeats: {ids}"])
        placed: dict[str, str] = {cap: "talk" for cap in (levels.get("talk") or {}).get("capabilities") or []}
        for cap in placed:
            if cap not in contract["capabilities"]:
                self.fail("contract.json", [f"levels: talk names unknown capability {cap}"])
        for layer in layers:
            for cap in layer.get("capabilities") or []:
                if cap not in contract["capabilities"]:
                    self.fail("contract.json", [f"levels: layer {layer.get('id')} names unknown capability {cap}"])
                if cap in placed:
                    self.fail("contract.json", [f"levels: {cap} is in two layers ({placed[cap]}, {layer.get('id')})"])
                placed[cap] = layer.get("id")
            if not layer.get("capabilities") and layer.get("core") not in CORE:
                self.fail("contract.json", [f"levels: layer {layer.get('id')} has no capability and names no core check"])
        for cap in contract["capabilities"]:
            if cap not in placed:
                self.fail("contract.json", [f"levels: capability {cap} is in no layer"])

    def run(self, extra: list[Path]) -> int:
        self.check_contract()
        self.check_levels()
        for path in sorted((PKG / "examples").glob("*.json")):
            self.check_example(path)
        for path in sorted(PKG.rglob("*.md")):
            if "ahp-1.1.0" not in path.parts:
                self.check_markdown(path)
        for path in extra:
            self.check_markdown(path)
        print(f"spec check: {self.counts['frames']} frames, {self.counts['meta']} _meta values, "
              f"{self.counts['files']} files, {len(self.requests)} extension requests")
        if self.failures:
            for f in self.failures:
                print("  FAIL " + f)
            print(f"spec check: {len(self.failures)} problem(s)")
            return 1
        print("spec check: every example validates")
        return 0


if __name__ == "__main__":
    raise SystemExit(Checker().run([Path(p) for p in sys.argv[1:]]))
