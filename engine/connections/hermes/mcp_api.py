"""Edit the selected profile through Hermes's native, non-discovering config writer."""
import contextlib
import hashlib
import json
import logging
import os
from pathlib import Path
import stat
import sys

from hermes_mcp import valid_name


class Conflict(Exception):
    pass


def block_connections(event, _args):
    if event.startswith("socket.") or event in {
        "subprocess.Popen", "os.exec", "os.fork", "os.forkpty", "os.posix_spawn", "os.spawn", "os.system",
    }:
        raise PermissionError("MCP registration only edits configuration.")


def revision(path):
    try:
        if not stat.S_ISREG(path.stat().st_mode):
            raise ValueError("Invalid Hermes configuration file.")
        with path.open("rb") as handle:
            content = handle.read(4 * 1024 * 1024 + 1)
        if len(content) > 4 * 1024 * 1024:
            raise ValueError("Hermes configuration is too large.")
        return hashlib.sha256(content).digest()
    except FileNotFoundError:
        return None


def change(operation, profile, native, arguments):
    from hermes_cli.config import atomic_config_replace, is_managed
    from hermes_cli.config_backend import CONFIG_MUTATION_LOCK, get_config_backend, read_config_doc
    from hermes_cli.managed_scope import load_managed_config
    from hermes_cli.mcp_security import validate_mcp_server_entry
    from hermes_constants import get_config_path
    from ruamel.yaml.scalarstring import DoubleQuotedScalarString
    from utils import fast_safe_load

    name, entry = native, arguments["config"]
    path = Path(os.environ["HERMES_HOME"]) / "config.yaml"
    if (operation not in {"add", "remove"} or not valid_name(name) or not isinstance(entry, dict)
            or (profile != "default" and path.parent.name != profile)
            or not path.parent.is_dir() or path.resolve() != path or Path(get_config_path()) != path
            or get_config_backend().name != "file" or is_managed()):
        raise ValueError("Hermes needs a writable local profile.")
    managed = load_managed_config(strict=True).get("mcp_servers", {})
    if not isinstance(managed, dict) or name in managed:
        raise Conflict()
    remove = operation == "remove"
    if not remove and validate_mcp_server_entry(name, entry):
        raise ValueError("Hermes declined the configuration.")

    with CONFIG_MUTATION_LOCK:
        before = revision(path)
        doc = read_config_doc(path) if before is not None else None
        if doc is None:
            doc = {}
        if not isinstance(doc, dict):
            raise ValueError("Invalid Hermes configuration.")
        servers = doc.get("mcp_servers", {})
        if not isinstance(servers, dict):
            raise ValueError("Invalid Hermes MCP configuration.")
        if (remove and servers.get(name) != entry) or (not remove and name in servers):
            raise Conflict()
        servers = dict(servers)
        if remove:
            del servers[name]
        else:
            servers[name if fast_safe_load(name) == name else DoubleQuotedScalarString(name)] = entry
        if servers:
            doc["mcp_servers"] = servers
        else:
            doc.pop("mcp_servers", None)
        if path.resolve() != path or revision(path) != before:
            raise Conflict()
        atomic_config_replace(path, doc)
    return {"registered": not remove}


if __name__ == "__main__":
    sys.addaudithook(block_connections)
    logging.disable(logging.CRITICAL)
    output = sys.stdout
    with contextlib.redirect_stdout(sys.stderr):
        try:
            answer = {"result": change(**json.load(sys.stdin))}
        except Conflict:
            answer = {"status": 409, "message": "Hermes already has this name or the registration changed."}
        except Exception:
            answer = {"status": 503, "message": "Hermes could not update this profile’s MCP configuration."}
    print(json.dumps(answer), file=output)
