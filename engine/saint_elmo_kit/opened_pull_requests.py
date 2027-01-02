"""The pull request a command opened, by Orca's rule (its shared/native-chat/tools/native-chat-opened-pull-requests.ts,
v1.4.328, MIT License, Copyright (c) 2026 Lovecast Inc.; GitHub only, as Orca's card is).

An address counts when it stands alone on a line of what a command printed, and that command runs ``gh pr create``. It
doesn't when the command names it itself, when it also runs something that lists pull requests, or when more were printed
than the command creates: then nobody can say which one is new, and none is shown."""

from __future__ import annotations

import re
import shlex

#: On a finished call whose own words are cut short (``toolInput``): the pull requests it opened, ``{name, url}``.
OPENED = "saint-elmo/opened"

HEREDOC = re.compile(r"<<-?\s*(['\"]?)(\w+)\1(?P<rest>[^\n]*)\n.*?^\s*\2\b", re.S | re.M)
#: Quoted words, comments and escaped characters are text a command carries, not commands it runs.
TEXT = re.compile(r"'[^']*'|\"(?:\\.|[^\"\\])*\"|(?:(?<=^)|(?<=[\s;&|(]))#[^\n]*|\\.", re.S | re.M)
CREATE = re.compile(r"(?:^|[;&|({`\n]|\b(?:do|then|else)\s)\s*(?:(?:\w+=\S*|env|time|nohup|timeout\s+\S+)\s+)*gh\s+pr\s+create(?=$|[\s;&|)])")
LISTS = re.compile(r"\bgh\s+(?:pr\s+(?:list|status)|search\s+prs|api)\b")
ADDRESS = re.compile(r"^[ \t]*(https?://[^\s/@]+/([\w.-]+)/([\w.-]+)/pull/(\d+))(?:/\S*)?[ \t]*\r?$", re.M)
SHELL = re.compile(r"^\S*?(?:ba|z|k|da|fi)?sh(?:\.exe)?\s+-[a-zA-Z]*c\s"
                   r"|^\"?(?:[^'\"]*[\\/])?(?i:(?:powershell|pwsh)(?:\.exe)?\"?(?:\s+-no(?:logo|profile))*\s+-c(?:ommand)?\s)")


def _script(command: str) -> str:
    """What a shell was started for (``/bin/zsh -lc '…'``, ``"C:\\…\\powershell.exe" -Command '…'``), else the command itself."""
    if shell := SHELL.match(command):
        try:
            words = shlex.split(command[shell.end():])
        except ValueError:
            return command
        return words[0] if words else command
    return command


def opened(command, printed) -> list[dict]:
    """The pull requests this command opened, in the order it printed them."""
    if not isinstance(command, str) or not isinstance(printed, str) or "create" not in command or "/pull/" not in printed:
        return []
    script = _script(command.strip())
    code = TEXT.sub(lambda found: "" if found[0] == "\\\n" else "''", HEREDOC.sub(lambda found: found["rest"], script))
    creates = len(CREATE.findall(code))
    if not creates or LISTS.search(code):
        return []
    found = {}
    for address, _, repo, number in ADDRESS.findall(printed):
        if not re.search(rf"(?:^|(?<=[\s#/=(\"'])){number}(?=$|[\s);&|/\"'])", script):
            found[address.lower()] = {"name": f"{repo}#{number}", "url": address}
    return list(found.values()) if len(found) <= creates else []


def opened_meta(command, printed) -> dict:
    return {OPENED: rows} if (rows := opened(command, printed)) else {}
