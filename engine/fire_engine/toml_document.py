"""One setting of a TOML file changed in its text: every other byte stays as the user wrote it (``settings_files.Document``'s
twin). The result is read again before it is given back, and must differ from the file in that one setting."""
from __future__ import annotations

import copy
import json
import re
import tomllib

from fire_engine.settings_files import MISSING, Node

BARE = re.compile(r"[A-Za-z0-9_-]+")
SPACE = re.compile(r"[ \t]*")
BLANK = re.compile(r"(?:[ \t\r\n]+|#[^\n]*)*")
STRING = re.compile(r'"""(?:[^\\]|\\.)*?"{3,5}|\'\'\'.*?\'{3,5}|"(?:[^"\\\n]|\\.)*"|\'[^\'\n]*\'', re.S)


def written(value) -> str:
    if isinstance(value, list):
        return "[" + ", ".join(map(written, value)) + "]"
    return json.dumps(value, ensure_ascii=False).replace("\x7f", "\\u007f")


class TomlDocument:
    def __init__(self, text: str = ""):
        self.text = text
        data = tomllib.loads(text.removeprefix("\ufeff"))
        self.root = Node(0, len(text), data)
        #: Each setting where it stands: its whole name, where its line starts, and its value's place.
        self.settings, self.tables = [], []
        self._read()

    def _name(self, at):
        parts = []
        while True:
            at = SPACE.match(self.text, at).end()
            found = STRING.match(self.text, at) or BARE.match(self.text, at)
            if not found:
                raise ValueError("Unreadable name in the settings file")
            word = found[0]
            parts.append(tomllib.loads(f"a = {word}")["a"] if word[0] in "\"'" else word)
            at = SPACE.match(self.text, found.end()).end()
            if self.text[at:at + 1] != ".":
                return tuple(parts), at
            at += 1

    def _value(self, at):
        """Where a value that starts at ``at`` ends."""
        text, depth, start = self.text, 0, at
        while at < len(text):
            if found := STRING.match(text, at):
                at = found.end()
                continue
            char = text[at]
            if char in "[{":
                depth += 1
            elif char in "]}":
                depth -= 1
            elif char == "#" and depth:
                at = text.find("\n", at)
                if at < 0:
                    break
                continue
            elif not depth and char in "#\r\n":
                break
            at += 1
        return start + len(text[start:at].rstrip())

    def _read(self):
        text, at, table, many = self.text, int(self.text.startswith("\ufeff")), (), False
        while (at := BLANK.match(text, at).end()) < len(text):
            line = at
            if text[at] == "[":
                many = text.startswith("[[", at)
                table, _ = self._name(at + 1 + many)
                at = text.find("\n", at)
                at = len(text) if at < 0 else at
                if not many:
                    self.tables.append((table, at))
                continue
            name, at = self._name(at)
            start = SPACE.match(text, at + 1).end()
            at = self._value(start)
            if not many:
                self.settings.append(((*table, *name), line, start, at, table))

    def lookup(self, parts):
        value = self.root.value
        for key in parts:
            if not isinstance(value, dict) or key not in value:
                return None, MISSING
            value = value[key]
        return None, value

    def edit(self, parts, value) -> str:
        parts, text = tuple(parts), self.text
        eol = "\r\n" if "\r\n" in text else "\n"
        found = next((setting for setting in self.settings if setting[0] == parts), None)
        if found:
            _, line, start, end, _ = found
            if value is not None:
                text = text[:start] + written(value) + text[end:]
            else:
                after = text.find("\n", end)
                rest = text[end:] if after < 0 else text[end:after]
                # A note on the same line goes with its setting.
                text = text[:line] + ("" if after < 0 else text[after + 1:]) if not rest.strip() or rest.strip()[0] == "#" else text
        elif value is not None:
            *table, name = parts
            entry = f"{name if BARE.fullmatch(name) else written(name)} = {written(value)}"
            inside = [end for _, _, _, end, at in self.settings if at == tuple(table)]
            heads = [end for head, end in self.tables if head == tuple(table)]
            if inside or heads:
                at = text.find("\n", max(inside or heads))
                text = text + eol + entry + eol if at < 0 else text[:at + 1] + entry + eol + text[at + 1:]
            elif table:
                gap = "" if not text.strip() else eol if text.endswith("\n") else eol * 2
                text += f"{gap}[{'.'.join(key if BARE.fullmatch(key) else written(key) for key in table)}]{eol}{entry}{eol}"
            else:
                text = entry + eol + text
        if tomllib.loads(text.removeprefix("\ufeff")) != self._with(parts, value):
            raise ValueError("This setting can't be changed without changing others")
        return text

    def _with(self, parts, value):
        whole = copy.deepcopy(self.root.value)
        at = whole
        for key in parts[:-1]:
            if value is None and key not in at:
                return whole
            at = at.setdefault(key, {})
        if value is None:
            at.pop(parts[-1], None)
        else:
            at[parts[-1]] = value
        return whole
