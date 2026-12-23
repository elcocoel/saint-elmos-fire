"""Read the Gemini CLI project registry, session journals and extension manifests."""

from dataclasses import dataclass
from datetime import datetime
from functools import cached_property
import hashlib
import json
from pathlib import Path
import re
from uuid import UUID

from saint_elmo_kit.tool_facts import output


def read_object(path):
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def text(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(text(part) for part in content)
    if isinstance(content, dict) and isinstance(content.get("text"), str):
        return content["text"]
    return ""


def message_text(row):
    content = text(row.get("displayContent")) or text(row.get("content"))
    if not content.lstrip().startswith(("<session_context>", "<hook_context>")):
        return content
    return ""


def stamp(value):
    if isinstance(value, str):
        try:
            parsed = datetime.fromisoformat(value)
            return value if parsed.tzinfo is not None else None
        except ValueError:
            pass
    return None


def uuid(value):
    if not isinstance(value, str):
        return None
    try:
        result = str(UUID(value))
    except ValueError:
        return None
    return result if value.lower() == result else None


@dataclass(frozen=True)
class Session:
    path: Path
    folder: Path
    metadata: dict
    messages: tuple

    @property
    def id(self):
        return self.metadata["sessionId"]

    @property
    def updated(self):
        return stamp(self.metadata.get("lastUpdated")) or stamp(self.metadata.get("startTime"))

    @property
    def title(self):
        summary = self.metadata.get("summary")
        if isinstance(summary, str) and summary.strip():
            return summary.strip()[:160]
        return self.first_prompt.strip().splitlines()[0][:160] if self.first_prompt else "Gemini CLI session"

    @cached_property
    def model(self):
        return next((message["model"] for message in reversed(self.messages)
                     if message.get("type") == "gemini" and isinstance(message.get("model"), str)), None)

    @cached_property
    def first_prompt(self):
        for row in self.messages:
            if row.get("type") == "user" and (content := message_text(row)).strip():
                return content
        return ""

    def turns(self):
        turns = []
        for row in self.messages:
            content = message_text(row)
            if row.get("type") == "user" and content.strip():
                turns.append({
                    "id": row["id"], "startedAt": stamp(row.get("timestamp")) or self.updated,
                    "message": {"text": content, "origin": {"kind": "user"}}, "responseParts": [],
                    "duration": 0, "state": "complete",
                })
            elif row.get("type") == "gemini" and turns:
                parts = turns[-1]["responseParts"]
                if content.strip():
                    parts.append({"kind": "markdown", "id": row["id"], "content": content})
                for tool in row.get("toolCalls") or []:
                    if not isinstance(tool, dict) or not isinstance(tool.get("id"), str):
                        continue
                    name = tool.get("displayName") or tool.get("name")
                    if not isinstance(name, str):
                        continue
                    success = tool.get("status") == "success"
                    display = tool.get("resultDisplay")
                    printed, cut = output(display if isinstance(display, str) else "")
                    parts.append({"kind": "toolCall", "toolCall": {
                        "toolCallId": tool["id"], "toolName": str(tool.get("name") or name),
                        "displayName": name, "status": "completed" if success else "failed",
                        "invocationMessage": name, "confirmed": "not-needed",
                        **({"content": printed} if printed else {}), **({"_meta": cut} if cut else {}),
                        "result": {"success": success, "pastTenseMessage": display if isinstance(display, str) else name},
                    }})
            elif row.get("type") in ("info", "warning", "error") and content.strip() and turns:
                turns[-1]["responseParts"].append({"kind": "markdown", "id": row["id"], "content": content})
        return turns


def _index(messages):
    return {row["id"]: row for row in messages if isinstance(row, dict) and isinstance(row.get("id"), str)}


def _read_session(path, folder):
    if path.suffix == ".json":
        metadata = read_object(path)
        rows = metadata.pop("messages", [])
        messages = _index(rows) if isinstance(rows, list) else {}
    else:
        metadata, messages = {}, {}
        with path.open(encoding="utf-8", errors="replace") as journal:
            for line in journal:
                try:
                    row = json.loads(line)
                except ValueError:
                    continue  # the writer can be appending the last line
                if not isinstance(row, dict):
                    continue
                rewind, patch = row.get("$rewindTo"), row.get("$set")
                if isinstance(rewind, str):
                    remaining = list(messages)
                    for identifier in remaining[remaining.index(rewind):] if rewind in messages else remaining:
                        del messages[identifier]
                elif isinstance(row.get("id"), str):
                    messages[row["id"]] = row
                elif isinstance(patch, dict):
                    metadata.update({key: value for key, value in patch.items() if key != "messages"})
                    if isinstance(patch.get("messages"), list):
                        messages = _index(patch["messages"])
                elif isinstance(row.get("sessionId"), str) and isinstance(row.get("projectHash"), str):
                    metadata.update(row)
    if (not uuid(metadata.get("sessionId")) or not isinstance(metadata.get("projectHash"), str)
            or not (stamp(metadata.get("lastUpdated")) or stamp(metadata.get("startTime")))):
        return None
    return Session(path, folder, metadata, tuple(messages.values()))


class Store:
    def __init__(self, config):
        self.config = config.resolve()
        self.cache = {}

    def scope(self, folder):
        return "local:" + hashlib.sha256(f"{self.config}\0{folder.resolve()}".encode()).hexdigest()

    def projects(self):
        projects = read_object(self.config / "projects.json").get("projects")
        if not isinstance(projects, dict):
            return {}
        found = {}
        for folder, slug in projects.items():
            if not isinstance(slug, str) or not re.fullmatch(r"[a-z0-9-]+", slug):
                continue
            cwd = Path(folder)
            if cwd.is_absolute() and cwd.is_dir():
                found[cwd] = slug
        return found

    def _sessions_in(self, folder, directory, pattern):
        if directory.resolve() != directory:  # vendor stores its directories and journals directly below the profile
            return []
        found = {}
        for path in directory.glob(pattern):
            if path.suffix not in (".json", ".jsonl") or path.is_symlink() or not path.is_file():
                continue
            try:
                stat = path.stat()
                key = (stat.st_ino, stat.st_mtime_ns, stat.st_size)
                cached = self.cache.get(path)
                record = cached[1] if cached and cached[0] == key else _read_session(path, folder)
            except OSError:
                continue
            self.cache[path] = key, record
            if record is None or record.folder != folder:
                continue
            other = found.get(record.id)
            if other is None or (record.updated or "", path.suffix) > (other.updated or "", other.path.suffix):
                found[record.id] = record
        return list(found.values())

    def sessions(self, slugs=None):
        sessions = []
        for folder, slug in self.projects().items():
            if slugs is not None and slug not in slugs:
                continue
            project = self.config / "tmp" / slug
            try:
                if project.is_symlink() or (project / ".project_root").read_text().strip() != str(folder):
                    continue
            except OSError:
                continue
            sessions.extend(record for record in self._sessions_in(folder, project / "chats", "session-*")
                            if record.metadata.get("kind", "main") == "main")
        if slugs is None:
            self.cache = {path: record for path, record in self.cache.items() if path.is_file()}
        return sorted(sessions, key=lambda record: record.updated or "", reverse=True)

    def children(self, session):
        return [record for record in self._sessions_in(session.folder, session.path.parent / session.id, "*")
                if record.metadata.get("kind") == "subagent"]

    def plugins(self):
        seen = set()
        for path in sorted((self.config / "extensions").glob("*/gemini-extension.json")):
            manifest = read_object(path)
            name, version = manifest.get("name"), manifest.get("version")
            if isinstance(name, str) and name.strip() and name not in seen and isinstance(version, str):
                seen.add(name)
                description = manifest.get("description")
                yield name, {"name": name, "version": version, "status": "installed",
                             **({"description": description} if isinstance(description, str) else {})}

    def settings(self, file):
        data = read_object(file)
        fields = {"model": {"name": str}, "general": {"preferredEditor": str},
                  "ui": {"theme": str}, "tools": {"sandbox": bool},
                  "experimental": {"enableAgents": bool}}
        result = {}
        for group, keys in fields.items():
            value = data.get(group)
            if isinstance(value, dict):
                result.update({f"{group}.{key}": value[key] for key, typ in keys.items() if type(value.get(key)) is typ})
        return result
