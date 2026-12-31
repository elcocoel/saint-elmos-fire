"""Read the Gemini CLI project registry, session journals and extension manifests."""

from dataclasses import dataclass, replace
from datetime import datetime
from functools import cached_property, partial
import hashlib
import json
from pathlib import Path
import re
from threading import Lock
from uuid import UUID

from saint_elmo_kit.attached import own_words, told_apart
from saint_elmo_kit.chat_files import listing
from saint_elmo_kit.pictures import of_message, of_result
from saint_elmo_kit.tool_facts import changes_meta, output, text_change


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


def inline(parts):
    """The pictures among the parts of a message or an answer: each one's kind and bytes (base64)."""
    held = [part.get("inlineData") for part in parts if isinstance(part, dict)] if isinstance(parts, list) else []
    return [(str(one.get("mimeType")), one.get("data")) for one in held if isinstance(one, dict) and str(one.get("mimeType")).startswith("image/")]


def of_call(tool):
    """The pictures a tool gave the model."""
    answers = [part.get("functionResponse") for part in tool.get("result") or [] if isinstance(part, dict)] if isinstance(tool.get("result"), list) else []
    return [found for answer in answers if isinstance(answer, dict) for found in inline(answer.get("parts"))]


def picture_at(path, ident, index, call=None):
    """The bytes (base64) of one picture of a chat's file, which can be written after the app has told of it."""
    row = next((row for row in _read_session(path, None).messages if row["id"] == ident
                or call and any(isinstance(tool, dict) and tool.get("id") == call for tool in row.get("toolCalls") or [])), {})
    if call is None:
        return inline(row.get("content"))[index][1]
    return next(of_call(tool) for tool in row["toolCalls"] if tool.get("id") == call)[index][1]


def thoughts(row):
    """What the model thought before this reply, each thought as the app shows it: its subject, then the words."""
    said = []
    for thought in row.get("thoughts") or []:
        if isinstance(thought, dict):
            subject, words = text(thought.get("subject")).strip(), text(thought.get("description")).strip()
            said.append("\n".join(part for part in (subject and f"**{subject}**", words) if part))
    return "\n\n".join(filter(None, said))


def written(display):
    """The change a file tool kept with its call: the file's text before and after."""
    if not isinstance(display, dict) or not isinstance(display.get("newContent"), str):
        return []
    before = None if display.get("isNewFile") else display.get("originalContent")
    return [text_change(text(display.get("filePath")) or text(display.get("fileName")), before if isinstance(before, str) else None,
                        display["newContent"])]


def shown(display):
    """What a tool printed: its text, or the lines of the terminal a command ran in (rows of styled pieces)."""
    if isinstance(display, str):
        return display
    if not isinstance(display, list) or not all(isinstance(row, list) for row in display):
        return ""
    return "\n".join("".join(text(piece) for piece in row).rstrip() for row in display).strip("\n")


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
    written: tuple = (0, 0, 0)  # the file as it was read: its number, time and size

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
        return own_words(self.first_prompt).strip().splitlines()[0][:160] if self.first_prompt else "Gemini CLI session"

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

    @property
    def spoken(self):
        """How many messages are the user's, and how many there are."""
        said = [row.get("type") for row in self.messages if row.get("type") in ("user", "gemini") and message_text(row).strip()]
        return said.count("user"), len(said)

    @property
    def pictured(self):
        """Whether the user said anything with a picture: a message can be only that."""
        return any(row.get("type") == "user" and inline(row.get("content")) for row in self.messages)

    def seen(self, pictures, found, ident, call=None):
        """The files the pictures ``found`` get when they are looked at."""
        return [pictures.later(f"{self.path}:{call or ident}:{index}", kind, partial(picture_at, self.path, ident, index, call))
                for index, (kind, _) in enumerate(found)] if pictures else []

    def turns(self, pictures=None):
        turns = []
        for row in self.messages:
            content = message_text(row)
            sent = self.seen(pictures, inline(row.get("content")), row["id"]) if row.get("type") == "user" else []
            if row.get("type") == "user" and (content.strip() or sent):
                content, files = told_apart(content)
                files = [*map(of_message, filter(None, sent)), *files]
                turns.append({
                    "id": row["id"], "startedAt": stamp(row.get("timestamp")) or self.updated,
                    "message": {"text": content, "origin": {"kind": "user"}, **({"attachments": files} if files else {})}, "responseParts": [],
                    "duration": 0, "state": "complete",
                })
            elif row.get("type") == "gemini" and turns:
                parts = turns[-1]["responseParts"]
                if thought := thoughts(row):
                    parts.append({"kind": "reasoning", "id": f"{row['id']}-thought", "content": thought})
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
                    done = text(tool.get("description")).strip() if success else ""  # what was done: the command, the file
                    title = done.splitlines()[0] if done else name
                    printed, cut = output(shown(display))
                    printed = [*printed, *of_result(self.seen(pictures, of_call(tool), row["id"], tool["id"]))]
                    meta = {**cut, **(changes_meta(written(display)) if success else {})}
                    parts.append({"kind": "toolCall", "toolCall": {
                        "toolCallId": tool["id"], "toolName": str(tool.get("name") or name),
                        "displayName": name, "status": "completed" if success else "failed",
                        "invocationMessage": title, "confirmed": "not-needed",
                        **({"content": printed} if printed else {}), **({"_meta": meta} if meta else {}),
                        "result": {"success": success, "pastTenseMessage": display if isinstance(display, str) else title},
                    }})
            elif row.get("type") in ("info", "warning", "error") and content.strip() and turns:
                turns[-1]["responseParts"].append({"kind": "markdown", "id": row["id"], "content": content})
        # no answer to it: it was stopped before one came
        return [turn if turn["responseParts"] else {**turn, "state": "cancelled"} for turn in turns]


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


#: How many files' chats are remembered as they were read; one that isn't is read again.
REMEMBERED = 400


class Store:
    def __init__(self, config):
        self.config = config.resolve()
        self.cache, self.lock = {}, Lock()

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

    def homes(self):
        """Each project's folder of chats, and the project."""
        for folder, slug in self.projects().items():
            project = self.config / "tmp" / slug
            try:
                if project.is_symlink() or (project / ".project_root").read_text().strip() != str(folder):
                    continue
            except OSError:
                continue
            chats = project / "chats"
            if chats.resolve() == chats:  # vendor stores its directories and journals directly below the profile
                yield chats, folder

    def walk(self):
        """Every chat's file, and when it was written: nothing of it is read or kept."""
        for chats, _ in self.homes():
            yield from listing(chats, lambda name: name.startswith("session-") and name.endswith((".json", ".jsonl")))

    def messages(self, path):
        """What a chat's file has now, without keeping it."""
        record = _read_session(path, None)
        return record.messages if record else ()

    def record(self, path, folder):
        """What a file says of its chat, read once for each change. None: it isn't one."""
        try:
            if path.is_symlink() or not path.is_file():
                return None
            stat = path.stat()
            key = (stat.st_ino, stat.st_mtime_ns, stat.st_size)
            cached = self.cache.get(path)
            record = cached[1] if cached and cached[0] == key else _read_session(path, folder)
            if record is not None and record.written != key:
                record = replace(record, written=key)
        except OSError:
            return None
        with self.lock:
            self.cache.pop(path, None)
            self.cache[path] = key, record
            while len(self.cache) > REMEMBERED:
                del self.cache[next(iter(self.cache))]
        return record if record is not None and record.folder == folder else None

    def sessions(self, paths):
        """The chats of these files, each with its subagents' records."""
        folders = dict(self.homes())
        for path in paths:
            folder = folders.get(path.parent)
            record = self.record(path, folder) if folder else None
            if record is None or record.metadata.get("kind", "main") != "main" or not (record.first_prompt or record.pictured):
                with self.lock:
                    self.cache.pop(path, None)
                continue
            yield record, self.children(record)

    def children(self, session):
        directory = session.path.parent / session.id
        if directory.resolve() != directory:
            return []
        found = {}
        for _, path in listing(directory, lambda name: name.endswith((".json", ".jsonl"))):
            record = self.record(Path(path), session.folder)
            if record is None or record.metadata.get("kind") != "subagent":
                continue
            other = found.get(record.id)
            if other is None or (record.updated or "", record.path.suffix) > (other.updated or "", other.path.suffix):
                found[record.id] = record
        return list(found.values())

    def forget(self, session):
        """The chat left the screen: what was read of it is let go."""
        own = session.path.parent / session.id
        with self.lock:
            for path in [path for path in self.cache if path == session.path or path.parent == own]:
                del self.cache[path]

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
