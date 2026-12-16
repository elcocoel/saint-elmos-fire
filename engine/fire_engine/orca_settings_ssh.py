"""The editable columns of Orca's SSH host form, bound to its saved target order."""
from copy import deepcopy

from fire_engine.orca_settings_values import invalid

TEXT = {"label": 200, "host": 512, "username": 200, "identityFile": 4096, "identityAgent": 4096,
        "proxyCommand": 4096, "jumpHost": 1024}
FLAGS = {"identitiesOnly": None, "gssapiAuthentication": False, "systemSshConnectionReuse": True,
         "systemSshProxyConnectionReuse": False, "allowRemoteCliControl": True, "reconnectOnLaunch": True}
FIELDS = set(TEXT) | FLAGS.keys() | {"port", "relayGracePeriodSeconds", "remoteRuntime"}
KEYS = {"sshTargets." + k for k in FIELDS}
DEFAULT = "Use SSH default"


def visible(row):
    return isinstance(row.get("id"), str) and not row["id"].startswith(("runtime-ssh-", "machine-")) and not row.get("owner")


def editable(row):
    return (visible(row)
            and not any(k in row for k in ("owner", "orcadFence", "orcadProvisioning", "orcadOwner")))


def host_list(rows, *, windows, writable=False):
    targets = []
    for row in rows:
        if not visible(row):
            continue
        target = {"id": row["id"], "editable": writable and editable(row)}
        alias = row.get("configHost")
        if isinstance(alias, str) and alias and alias != row.get("host"):
            target["configAlias"] = alias
        targets.append(target)
    return {"windows": windows, "targets": targets}


def column(rows, field):
    values = []
    for row in rows:
        if not visible(row):
            continue
        name = row.get("label") or row.get("configHost") or row.get("host")
        value = row.get(field, FLAGS.get(field))
        if field == "relayGracePeriodSeconds" and row.get("remoteWorkspaceSyncEnabled") is True:
            value = row.get("remoteWorkspaceSyncGracePeriodSeconds", value)
        if type(value) is bool:
            value = "On" if value else "Off"
        values.append(name if field == "label" else f"{name} · {value if value is not None else DEFAULT}")
    return values


def parse(field, value):
    if field in FLAGS:
        if value not in ("On", "Off", DEFAULT):
            raise invalid("Enter On, Off or Use SSH default.")
        flag = {"On": True, "Off": False}.get(value)
        return None if flag is FLAGS[field] and field != "allowRemoteCliControl" else flag
    if value == DEFAULT and field not in {"label", "host", "port"}:
        return None
    if field == "remoteRuntime" and value in {"pinned-node", "legacy"}:
        return value
    if field in TEXT and len(value) <= TEXT[field] and (value or field == "username"):
        return value
    if field in {"port", "relayGracePeriodSeconds"} and value.isascii() and value.isdigit():
        number = int(value)
        if field == "port" and 1 <= number <= 65535:
            return number
        if field == "relayGracePeriodSeconds" and (number == 0 or 60 <= number <= 604800):
            return None if number == 10800 else number
    raise invalid("Enter a valid value for the SSH host.")


def patch(rows, changes):
    updated = deepcopy(rows)
    visible_pairs = [(row, target) for row, target in zip(rows, updated) if visible(row)]
    for key, lines in changes.items():
        field = key.split(".")[1]
        if len(lines) != len(visible_pairs):
            raise invalid("Keep one line for each configured SSH host.")
        for (row, target), old, line in zip(visible_pairs, column(rows, field), lines):
            if old == line:
                continue
            if not editable(row):
                raise invalid("This host’s managed SSH tunnel must be edited by Orca’s desktop connection manager.")
            prefix = "" if field == "label" else (row.get("label") or row.get("configHost") or row["host"]) + " · "
            if not line.startswith(prefix):
                raise invalid("Keep the host label at the start of each line.")
            value = parse(field, line[len(prefix):].strip())
            if field == "host" and row.get("configHost") in (None, row.get("host")):
                target["configHost"] = value
            if field == "relayGracePeriodSeconds":
                target.pop("remoteWorkspaceSyncEnabled", None)
                target.pop("remoteWorkspaceSyncGracePeriodSeconds", None)
            if value is None:
                target.pop(field, None)
            else:
                target[field] = value
            target.setdefault("configHost", row.get("configHost") or row.get("label") or row.get("host"))
            if field in {"remoteRuntime", "port", "host"} and row.get(field) != value:
                target.pop("remoteRuntimeResolution", None)
            target["source"] = "manual"
    return updated
