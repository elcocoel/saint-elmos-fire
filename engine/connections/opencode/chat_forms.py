"""What OpenCode's server says of a chat, in the forms its ACP sends and Fire's shared bridge reads (``fire_engine/acp_home``).

OpenCode's ACP is a translation of this same server, so one reading serves both: a tool call's title and kind, a file
change, a question's form, an approval's choices, the model, effort and agent of a chat, the "/" list. The names, ids and
words are the ones its ACP gives (versions 2.3.2 and 2.6.7), so a chat made over ACP reads the same here.
"""
from __future__ import annotations

import os
from pathlib import Path
import re
from urllib.parse import unquote, urlsplit
from urllib.request import url2pathname

from saint_elmo_kit import approval_words
from saint_elmo_kit.attached import named_at
from saint_elmo_kit.tool_facts import FOUND, WORDS

DEFAULT = "default"
COMPACT = "compact"
ALIASES = {"bash": "shell", "task": "subagent", "apply_patch": "patch"}
KINDS = {"shell": "execute", "webfetch": "fetch", "edit": "edit", "patch": "edit", "write": "edit", "grep": "search",
         "glob": "search", "context": "search", "read": "read", "subagent": "think"}
#: A no without words ends OpenCode's turn; with words it goes on.
CHOICES = [{"optionId": "once", "kind": "allow_once", "name": approval_words.ALLOW},
           {"optionId": "always", "kind": "allow_always", "name": approval_words.ALWAYS},
           {"optionId": "reject", "kind": "reject_once", "name": approval_words.STOP, "_meta": {WORDS: "optional"}}]
#: OpenCode gives the model the words of a no as the call's error, bare, under the type it also gives a rule's refusal. So
#: they say themselves whose they are: to the model, and to a chat read again.
SAID_NO = "The user said no: "
#: What OpenCode's ACP tells the agent when its question can't be shown.
UNSHOWN = ("The question couldn't be shown to the user in this client. Continue without an answer: make reasonable assumptions "
           "and state them, or ask the user in your reply if you can't proceed.")
SECRET = re.compile(r"password|passphrase|secret|token|api[_ -]?key|credential|private[_ -]?key", re.I)


# ── tool calls ──

def tool_name(name):
    name = str(name or "tool").lower()
    return ALIASES.get(name, name)


def tool_title(name, given, title=None):
    if tool_name(name) == "shell":
        return next((given[key] for key in ("command", "cmd") if isinstance(given.get(key), str)), None) or title or name
    return title or name


def tool_call(ident, name, given=None, title=None):
    """The start of a call, as ACP's ``tool_call``."""
    given = given if isinstance(given, dict) else {}
    return {"toolCallId": ident, "title": tool_title(name, given, title), "kind": KINDS.get(tool_name(name), "other"),
            "status": "pending", "rawInput": given}


def tool_blocks(content):
    out = []
    for item in content or []:
        if isinstance(item, dict) and item.get("type") == "text" and isinstance(item.get("text"), str):
            out.append({"type": "text", "text": item["text"]})
        elif isinstance(item, dict) and item.get("type") == "file" and (found := picture(item)):
            out.append(found)
    return [{"type": "content", "content": block} for block in out]


def picture(file):
    """A picture as the app holds it (its bytes, or a ``data:`` address with them), as ACP's image; None for another file."""
    held = file.get("data") or file.get("uri")
    inline = isinstance(held, str) and (bool(file.get("data")) or held.startswith("data:"))
    return {"type": "image", "mimeType": file["mime"], "data": held, "uri": file.get("name")} \
        if inline and str(file.get("mime")).startswith("image/") else None


def tool_over(ident, name, given, state):
    """How a call ended: what it printed and changed, or why it failed."""
    if state["status"] == "error":
        return tool_failed(ident, name, given, state.get("content"), state.get("error"))
    pages = found(state.get("content")) if tool_name(name) == "websearch" else []
    return {"toolCallId": ident, "status": "completed", "title": tool_title(name, given), **({"_meta": {FOUND: pages}} if pages else {}),
            "content": [*tool_blocks(state.get("content")), *changes(state.get("metadata"))]}


def found(content):
    """The pages its search found. The app keeps them only as the words it gives the model: a heading for each, with its address."""
    words = "\n".join(item["text"] for item in content or [] if isinstance(item, dict) and isinstance(item.get("text"), str))
    return [{"title": title, "url": url} for title, url in re.findall(r"^## \[(.*)\]\((https?://\S+)\)$", words, re.M)]


def tool_failed(ident, name, given, content, error):
    words = str((error or {}).get("message") or "The tool failed.")
    refused = (error or {}).get("type") == "permission.rejected" and words.startswith(SAID_NO)
    return {**({"_meta": {WORDS: words.removeprefix(SAID_NO)}} if refused else {}),
            "toolCallId": ident, "status": "failed", "title": tool_title(name, given), "kind": KINDS.get(tool_name(name), "other"),
            "content": [*tool_blocks(content), {"type": "content", "content": {"type": "text", "text": words}}]}


def changes(metadata, folder=None):
    """The files a call changed (or, in an approval, would change), as diff blocks that carry the app's own patch."""
    found = []
    for item in (metadata or {}).get("files") or [] if isinstance(metadata, dict) else []:
        if not isinstance(item, dict) or not isinstance(item.get("file"), str) or not isinstance(item.get("patch"), str):
            continue
        start = re.search(r"^@@", item["patch"], re.M)
        patch = re.sub(r"^\\ No newline at end of file\n?", "", item["patch"][start.start():], flags=re.M) if start else ""
        path = item["file"] if folder is None else os.path.join(str(folder), item["file"])
        found.append({"type": "diff", "path": path, "patch": patch,
                      "change": {"added": "add", "deleted": "delete"}.get(item.get("status"), "update")})
    return found


# ── approvals ──

def approval(data, tool, folder):
    """``permission.asked`` as ACP's request: the call it is for, what it would change, and the app's own choices."""
    name, given = data.get("action") or "tool", data.get("metadata") if isinstance(data.get("metadata"), dict) else {}
    changed = changes(given, folder)
    source = (data.get("source") or {}).get("id") or data["id"]
    if tool:
        call = tool_call(source, tool["name"], tool["input"], None if tool_name(tool["name"]) == "shell" else _about(name, given, changed, data))
    else:
        call = tool_call(source, name, given, _about(name, given, changed, data))
    return {"toolCall": {**call, **({"content": changed} if changed else {})},
            "options": [choice for choice in CHOICES if data.get("save") or choice["kind"] != "allow_always"]}


def child_call(data):
    """A sub-agent's approval in the chat it works for: a call of its own there."""
    return f"{data['sessionID']}:{(data.get('source') or {}).get('id') or data['id']}"


def _about(name, given, changed, data):
    if len(changed) > 1:
        return f"{len(changed)} files"
    keys = {"external_directory": ("description", "command", "parentDir"), "webfetch": ("url",), "websearch": ("query",),
            "grep": ("pattern",), "glob": ("pattern",), "shell": ("command",)}.get(tool_name(name), ("path", "filePath"))
    about = next((given[key] for key in keys if isinstance(given.get(key), str) and given[key]), None)
    return about or (changed[0]["path"] if changed else None) or data.get("message") or next(iter(data.get("resources") or []), None)


# ── questions ──

def _listed(field):
    return field.get("type") == "multiselect" or field.get("options") is not None


def _custom(field):
    return field.get("custom") is True and _listed(field) and not _asks_secret(field)


def _asks_secret(field):
    words = [field.get("key"), field.get("title"), field.get("description"), *(o.get("label") for o in field.get("options") or [])]
    return field.get("type") in ("string", "multiselect") and any(SECRET.search(str(word)) for word in words if word)


def server_question(form):
    """What a connected server (MCP) asks, as ACP's request: its form, or a page to open. None for the app's own."""
    about, fields = form.get("metadata") or {}, form.get("fields") or []
    if about.get("kind") != "mcp-elicitation":
        return None
    asked = {"message": str(about.get("message") or form["title"])}
    if len(fields) == 1 and fields[0].get("type") == "external":
        return {**asked, "mode": "url", "url": fields[0]["url"], "elicitationId": fields[0]["key"]}
    return {**asked, "requestedSchema": form_schema(form)}


def form_schema(form):
    """A form as ACP's requested schema, by the rules of OpenCode's ACP; None for one that isn't for a question card
    (another kind, a link to open, a field that depends on another, words that ask for a secret)."""
    kind = (form.get("metadata") or {}).get("kind")
    if kind not in ("question", "websearch.provider", "mcp-elicitation"):
        return None
    servers = kind == "mcp-elicitation"  # its words are the server's own, as in every app
    properties, required = {}, []
    for field in form.get("fields") or []:
        kind, key = field.get("type"), field.get("key")
        if kind == "external" or field.get("when") or field.get("hidden") or not isinstance(key, str) or not servers and _asks_secret(field) and not _listed(field):
            return None
        shown = {name: field[name] for name in ("title", "description", "default") if field.get(name) is not None}
        choices = [{name: value for name, value in (("const", o["value"]), ("title", o.get("label")), ("description", o.get("description")))
                    if value is not None} for o in field.get("options") or []]
        if kind == "multiselect":
            properties[key] = {"type": "array", **shown, "items": {"anyOf": choices}}
        elif kind == "string" and field.get("options") is not None:
            properties[key] = {"type": "string", **shown, "oneOf": choices}
        elif kind in ("string", "number", "integer", "boolean"):
            properties[key] = {"type": kind, **shown}
        else:
            return None
        if _custom(field):
            properties[f"{key}_custom"] = {"type": "string", "title": f"{field.get('title') or key} (other)"}
        if field.get("required"):
            required.append(key)
    return {"type": "object", "properties": properties, "required": required} if properties else None


def form_answer(form, content):
    """The user's answers, by the form's own keys: typed words stand in for a choice, or go beside several."""
    out = {}
    for field in form.get("fields") or []:
        key = field["key"]
        value, typed = content.get(key), content.get(f"{key}_custom") if _custom(field) else None
        if isinstance(typed, str) and typed.strip():
            value = [*(value if isinstance(value, list) else []), typed] if field["type"] == "multiselect" else typed
        if value is not None:
            out[key] = value
    return out


def form_given(form, answer):
    """An answer given in the app itself, as the shared form's answers: what the question card shows afterwards."""
    out = {}
    for field in form.get("fields") or []:
        value, choices = (answer or {}).get(field["key"]), {o["value"] for o in field.get("options") or []}
        if value is None:
            continue
        if field["type"] == "multiselect":
            given = {"kind": "selected-many", "value": [v for v in value if v in choices], "freeformValues": [v for v in value if v not in choices]}
        elif choices:
            given = {"kind": "selected", "value": value if value in choices else "", "freeformValues": [] if value in choices else [value]}
        else:
            given = {"kind": {"boolean": "boolean", "number": "number", "integer": "number"}.get(field["type"], "text"), "value": value}
        out[field["key"]] = {"state": "submitted", "value": given}
    return out


# ── a chat's model, effort and agent, and the "/" list ──

class Catalog:
    """What one folder offers: OpenCode's models, agents, commands and skills there."""

    def __init__(self, models, default, agents, commands, skills, providers):
        self.models = [m for m in models if m.get("enabled", True)]
        self.default = self.model(default) or (self.models[0] if self.models else None)
        self.agents = [a for a in agents if a.get("mode") != "subagent" and not a.get("hidden")]
        self.commands = [c for c in commands if c.get("name") != COMPACT]
        taken = {COMPACT, *(c.get("name") for c in self.commands)}
        self.skills = [s for s in skills if s.get("id") not in taken]
        self.providers = {p.get("id"): p.get("name") for p in providers}

    @property
    def ready(self):
        return bool(self.default and self.agents)

    def model(self, ref):
        return next((m for m in self.models if ref and (m["providerID"], m["id"]) == (ref.get("providerID"), ref.get("id"))), None)

    def variants(self, ref):
        return [v["id"] for v in (self.model(ref) or {}).get("variants") or [] if isinstance(v.get("id"), str)]

    def chosen(self, model):
        return model or {"providerID": self.default["providerID"], "id": self.default["id"]}

    def limit(self, model):
        return ((self.model(self.chosen(model)) or {}).get("limit") or {}).get("context")

    def options(self, model, agent):
        """The chat's settings, as ACP's config options."""
        if not self.ready:
            return []
        model = self.chosen(model)
        listed = sorted(self.models, key=lambda m: (m["providerID"], str(m.get("name")).lower()))
        out = [{"id": "model", "name": "Model", "category": "model", "type": "select", "currentValue": f"{model['providerID']}/{model['id']}",
                "options": [{"value": f"{m['providerID']}/{m['id']}", "name": f"{self.providers.get(m['providerID']) or m['providerID']} / {m.get('name')}"}
                            for m in listed]}]
        if variants := self.variants(model):
            now = model.get("variant") or DEFAULT
            out.append({"id": "effort", "name": "Effort", "category": "thought_level", "type": "select",
                        "currentValue": now if now in variants or DEFAULT in variants or now == DEFAULT else variants[0],
                        "options": [{"value": v, "name": " ".join(w[:1].upper() + w[1:] for w in re.split(r"[_-]", v))}
                                    for v in dict.fromkeys([*variants, DEFAULT])]})
        out.append({"id": "mode", "name": "Session Mode", "category": "mode", "type": "select", "currentValue": agent or self.agents[0]["id"],
                    "options": [{"value": a["id"], "name": a.get("name") or a["id"]} for a in self.agents]})
        return out

    def slash(self):
        return [*({"name": c["name"], "description": c.get("description") or ""} for c in self.commands),
                {"name": COMPACT, "description": "Compact the session"},
                *({"name": s["id"], "description": s.get("description") or ""} for s in self.skills)]

    def pick_model(self, value, now):
        """``provider/model`` as the server takes it: the effort stays when the new model has it too."""
        found = next((m for m in self.models if f"{m['providerID']}/{m['id']}" == value), None)
        if found is None:
            raise ValueError("OpenCode doesn't offer this model here.")
        ref, now = {"providerID": found["providerID"], "id": found["id"]}, now or {}
        keeps = now.get("variant") and (now["variant"] == DEFAULT or now["variant"] in self.variants(ref))
        return {**ref, **({"variant": now["variant"]} if keeps else {})}


# ── what a message sends ──

def words_and_files(blocks):
    """ACP's prompt blocks as OpenCode's own message: its words, and its files by their address or their bytes."""
    words, files = [], []
    for block in blocks:
        if block["type"] == "text":
            words.append(block["text"])
        elif block["type"] == "image" and block.get("data"):
            files.append({"uri": f"data:{block['mimeType']};base64,{block['data']}", "name": _name(block.get("uri")) or "image"})
        elif block["type"] == "resource_link":
            path = _path(block["uri"])
            if path is not None and os.access(path, os.R_OK):
                files.append({"uri": block["uri"], "name": block.get("name") or path.name})
            else:
                words.append(f"[{block.get('name')}]({block['uri']})")
    text = "\n".join(words)
    for file in files:
        if at := named_at(text, file["uri"]):  # its place counts as JavaScript counts letters
            start, end = (len(text[:place].encode("utf-16-le")) // 2 for place in at)
            file["mention"] = {"start": start, "end": end, "text": text[at[0]:at[1]]}
    return text, files


def said(item):
    """The words of a message as the app holds it: its text, else the names of its files."""
    return str(item.get("text") or "") or ", ".join(str(f.get("name") or "file") for f in item.get("files") or [])


def said_with(item):
    """A message somebody sent in the app, whole: its words, and its pictures as ACP's images."""
    files = [f for f in item.get("files") or [] if isinstance(f, dict)]
    seen = [found for f in files if (found := picture(f))]
    return (said({**item, "files": [f for f in files if not picture(f)]}) if seen else said(item)), seen


def slash(text):
    """``/name the rest``: ``(name, the rest)``; None for ordinary words."""
    words = text.strip()
    if not words.startswith("/") or not words[1:].split():
        return None
    name, *rest = words[1:].split()
    return (name, " ".join(rest)) if words[1:2].strip() else None


def _path(uri):
    parsed = urlsplit(uri or "")
    return Path(url2pathname(parsed.path)) if parsed.scheme == "file" else None


def _name(uri):
    path = urlsplit(uri or "").path
    return unquote(path.rsplit("/", 1)[-1]) or None
