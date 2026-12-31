"""Nod's models and their effort: what its own picker lists (``GET /api/models``) and saves (``PUT /api/models/selection``).

Nod keeps one choice for all of its work, so a change here is a change in Nod.
"""
from __future__ import annotations

from connections.nod.native import NodError

EFFORTS = {"off": "Off", "minimal": "Minimal", "low": "Low", "medium": "Medium", "high": "High", "xhigh": "Extra high", "max": "Max"}


class Models:
    def __init__(self, native):
        self.native = native
        self.view = {}

    async def refresh(self):
        view = await self.native.request("GET", "/api/models")
        self.view = view if isinstance(view, dict) else {}

    def rows(self):
        """(its id for Fire, its connection, the model) for each model Nod can answer with."""
        return [(f"{source['id']}/{model['id']}", source, model)
                for source in self.view.get("connections") or [] for model in source.get("models") or []
                if not model.get("audio") or model.get("textModelName")]

    def choice(self):
        picked = self.view.get("selection") or {}
        return next((row for row in self.rows() if (row[1]["id"], row[2]["id"]) == (
            picked.get("connectionId"), picked.get("modelId"))), None)

    def listed(self):
        rows = self.rows()
        names = [model["name"] for _, _, model in rows]
        return [{"id": ident, "provider": "nod",
                 "name": model["name"] if names.count(model["name"]) == 1 else f"{model['name']} · {source.get('label') or source['provider']}"}
                for ident, source, model in rows]

    def config(self):
        """The chat's settings: the model, and the effort where the model has one."""
        row, listed = self.choice(), self.listed()
        if row is None:
            return {"type": "object", "properties": {}}, {}
        props = {"model": {"type": "string", "title": "Model", "enum": [one["id"] for one in listed],
                           "enumLabels": [one["name"] for one in listed], "chatMutable": True, "default": row[0]}}
        values = {"model": row[0]}
        efforts, effort = row[2].get("efforts") or [], self.view["selection"].get("effort")
        if len(efforts) > 1 and effort in efforts:
            props["effort"] = {"type": "string", "title": "Effort", "enum": efforts,
                               "enumLabels": [EFFORTS.get(one, one) for one in efforts], "chatMutable": True, "default": effort}
            values["effort"] = effort
        return {"type": "object", "properties": props}, values

    async def change(self, wanted):
        now = self.choice()
        row = next((one for one in self.rows() if one[0] == wanted["model"]), None) if "model" in wanted else now
        if row is None or set(wanted) - {"model", "effort"}:
            raise NodError("Nod does not offer that choice.")
        efforts = row[2].get("efforts") or []
        # Another model starts on the effort Nod's own picker gives it (``defaultEffort``, src/shared/model-defaults.ts).
        effort = wanted.get("effort") or next((one for one in ("medium", "high", "low") if one in efforts), None) or next(
            (one for one in efforts if one != "off"), "off")
        if "effort" in wanted and effort not in efforts:
            raise NodError("This model does not offer that effort.")
        view = await self.native.request("PUT", "/api/models/selection", {
            "connectionId": row[1]["id"], "modelId": row[2]["id"], "effort": effort})
        self.view = view if isinstance(view, dict) else self.view


__all__ = ["Models"]
