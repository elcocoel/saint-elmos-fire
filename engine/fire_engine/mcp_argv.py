"""Public launch coordinates accepted by native MCP commands that only take argv."""
from pathlib import Path
import re
from urllib.parse import urlsplit

NAME = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_-]{0,159}\Z")
EXECUTABLE = re.compile(r"[A-Za-z0-9_][A-Za-z0-9._+-]*\Z")
PACKAGE = re.compile(r"@[a-z0-9-]+/[a-z0-9._-]+\Z")
RUNNERS = {"node", "python", "python3", "npx", "uvx", "bun", "deno"}


def local_file(value):
    # A PATH search or stat on arbitrary relative arguments could resolve against a project.
    try:
        return Path(value).is_absolute() and Path(value).is_file()
    except (OSError, ValueError):
        return False


def launch_fields(portable):
    if portable.keys() <= {"command", "args"}:
        command = portable.get("command")
        args = portable.get("args", [])
        if not isinstance(command, str) or not isinstance(args, list):
            return None
        if not (EXECUTABLE.fullmatch(command) or local_file(command)):
            return None
        # A free-form argument can be a positional credential. Accept file paths, known
        # runner options and package references, never arbitrary values or shell code.
        if not all(isinstance(arg, str) and (arg in RUNNERS or arg in {"-y", "--yes", "--stdio"}
                   or PACKAGE.fullmatch(arg) or local_file(arg)) for arg in args):
            return None
        return {"command": command, "args": args}
    if portable.keys() <= {"url"} and isinstance(portable.get("url"), str):
        url = portable["url"]
        try:
            parts = urlsplit(url)
            if (parts.scheme in {"http", "https"} and parts.hostname and parts.username is None
                    and parts.path in {"", "/", "/mcp", "/mcp/"} and not parts.query and not parts.fragment
                    and re.fullmatch(r"[A-Za-z0-9.:\[\]-]+", parts.netloc)):
                return {"url": url}
        except ValueError:
            pass
    return None
