"""The environment of every engine a test or tool starts: never the installed Orca.

An engine left to its defaults turns Orca's live connection on (``orca_live.LIVE_DEFAULT``), keeps Orca's headless
server with it (``orca_keeper``) and finds Orca in /Applications. A test engine would then run the installed Orca.app
as Node under whatever HOME it has, and that server outlives the engine. So every test or tool that starts an engine
(``python -m fire_engine``, ``fire_engine.__main__.main``, or the app under uvicorn) takes its environment from here:

- **In a scratch Orca world** (``tools/scratch-orca.sh run``/``env``: ``FIRE_SCRATCH=1`` and ``FIRE_ORCA_LIVE_APP`` the
  world's own copy of Orca.app), the live connection stays as the world set it: on, against the world's offer and its
  copy. The world's orcad is the server; nothing else is kept.
- **Anywhere else** the live connection is off, nothing is kept, and the engine finds no Orca.app: not the installed
  one, and none but a copy the caller names outside /Applications.

``FIRE_ORCA_KEEP`` is dropped in both, and ``FIRE_ORCA_RUNTIME`` names a file that does not exist unless the caller (or
the world) set it: without it an engine reads the installed Orca's runtime file and asks that Orca for its chats.
In both, Orca counts as connected in Fire unless the caller says otherwise (``FIRE_ORCA_CONNECTED``): a scratch folder
is a new install, whose Orca would wait for the person to connect it.

Nor does an engine see the installed Fire. A shell inside the installed app (an agent it launched) inherits its
engine's environment: ``HF_HOME`` on its hub, ``FIRE_DIR`` on its data folder, its venvs, payload, port and secret. A
test engine started from there used that hub and began the first run's voice-box install. So, in both:

- No ``FIRE_*`` or ``HF_HOME`` whose value points into the installed app or this machine's own Fire folders
  (``installed_fire``: its data, log and cache folders, the real hub under them) passes, chosen or not. That is the
  rule that matters.
- ``HF_HOME`` and what only the installed app gives (``INSTALLED``: its shell's version, payload, secret, parent,
  socket and port; its engine's chat and phone settings for the agents it starts) pass only when chosen.
- Chosen: what an ``engine_env`` caller passes in ``extra`` or changes in ``base`` from this process's environment, and
  what an upstream fence named in ``FIRE_FENCE_CHOSEN``, which every fenced environment carries for the next fence down.
  Every other ``FIRE_*`` (a test's own ``FIRE_STATE``, a scratch world's ports) passes as it is: the installed app's
  values are all places in it or ``INSTALLED``, and a test's own cannot be told from inherited ones by name.
- No voice-box install starts: ``FIRE_BOXES_ADOPT`` is "0" unless the caller set it. An engine on a checkout with no
  box otherwise began the first launch's downloads (core, the ears, Kitten) from the network.

- No app's other program is looked for: ``FIRE_OTHER_PROGRAM`` is "0" unless the caller set it. An app that was another
  program before (Grok Build, Cursor Agent) is otherwise tried in both, and a test with a stand-in for the one started the
  user's own copy of the other, signed in as the user.
- No notification leaves for a phone: ``FIRE_NOTIFY_URL`` is "" (no server) unless the caller names its own.

``engine/tests/test_engine_env_fence.py`` (in the gate) holds this, and fails when a file starts an engine without this
module.

    sys.path.insert(0, str(ROOT / "tools"))
    from engine_env import engine_env, fence
    subprocess.Popen([python, "-m", "fire_engine", ...], env=engine_env(FIRE_STATE=..., ...))   # a child engine
    fence()                                                       # an engine started in this process, before it starts
"""
from __future__ import annotations

import os
import pwd
from collections.abc import MutableMapping
from pathlib import Path

LIVE, KEEP, LIVE_APP, APPS = "FIRE_ORCA_LIVE", "FIRE_ORCA_KEEP", "FIRE_ORCA_LIVE_APP", "FIRE_ORCA_APPS"
RUNTIME = "FIRE_ORCA_RUNTIME"      # the runtime file an engine finds Orca by; unset, it reads the installed Orca's
NO_RUNTIME = "/nonexistent/orca-runtime.json"
NOWHERE = "/nonexistent/Orca.app"  # orca_live and command_line_tools find no Orca.app there
CHOSEN = "FIRE_FENCE_CHOSEN"       # the FIRE_* (and HF_HOME) names a fence passed on: the next fence down keeps them
DOWNLOADS = "FIRE_BOXES_ADOPT"      # "0": no first launch's voice-box downloads, no adoption (fire_engine/boxes/routes.py)
CONNECTED = "FIRE_ORCA_CONNECTED"   # "1": Orca is connected in Fire from the start (fire_engine/earlier_install.py)
OTHER_PROGRAM = "FIRE_OTHER_PROGRAM"  # "0": an app that was another program before is only the one it is given (fire_engine/connections.py)
NOTIFY_SERVER = "FIRE_NOTIFY_URL"   # "": no server for a phone's notifications (fire_engine/phone_notify.py)
OWN = (LIVE, LIVE_APP, APPS, RUNTIME, CHOSEN, DOWNLOADS, CONNECTED, OTHER_PROGRAM, NOTIFY_SERVER)  # what the fence sets itself
#: What only the installed app gives that is not a place: its shells' (apps/mac Contract.swift, apps/desktop main.cjs,
#: engine/start), and its engine's for the agents it starts (the ones engine/tests/conftest.py drops for the same reason).
INSTALLED = ("FIRE_SHELL_VERSION", "FIRE_PAYLOAD_VERSION", "FIRE_SESSION_SECRET", "FIRE_PARENT_PID", "FIRE_INHERITED_SOCKET",
             "FIRE_PORT", "FIRE_ALLOWED_CHATS", "FIRE_PHONE", "FIRE_PHONE_HOST", "FIRE_PHONE_PORT")


def _real_home() -> Path:
    try:
        return Path(pwd.getpwuid(os.getuid()).pw_dir)  # HOME can be a scratch one; the installed apps are not there
    except KeyError:
        return Path.home()


def installed(path: str) -> bool:
    """Whether ``path`` is (or is inside) an app folder of this machine: /Applications or the user's ~/Applications."""
    if not path:
        return False
    resolved = Path(path).expanduser().resolve()
    return any(resolved == root or root in resolved.parents
               for root in (Path("/Applications").resolve(), (_real_home() / "Applications").resolve()))


def installed_fire() -> list[Path]:
    """This machine's own Fire: its data, log and cache folders as each shell names them (apps/mac, apps/desktop), under
    the real home whatever HOME says. Every system's places are listed: they are only places, never checked for."""
    real = _real_home()
    roots = [real / "Library/Application Support/Fire", real / "Library/Logs/Fire", real / "Library/Caches/Fire",
             real / ".local/share/Fire", real / ".local/state/Fire", real / ".cache/Fire", real / ".config/Fire"]
    roots += [Path(os.environ[name]) / "Fire" for name in ("LOCALAPPDATA", "APPDATA", "XDG_DATA_HOME", "XDG_STATE_HOME",
                                                          "XDG_CACHE_HOME", "XDG_CONFIG_HOME") if os.environ.get(name)]
    return [root.resolve() for root in roots]


def tied(value: str) -> bool:
    """Whether ``value`` names a place in the installed app or this machine's own Fire (one path, or a path list)."""
    roots = installed_fire()
    for part in value.split(os.pathsep):
        if not part or not Path(part).expanduser().is_absolute():
            continue
        if installed(part):
            return True
        place = Path(part).expanduser().resolve()
        if any(place == root or root in place.parents for root in roots):
            return True
    return False


def _fenced_name(name: str) -> bool:
    return name.startswith("FIRE_") or name == "HF_HOME"


def scratch_world(env: MutableMapping[str, str]) -> bool:
    """A scratch Orca world's environment: tools/scratch-orca.sh names its copy of Orca.app, never the installed one."""
    app = env.get(LIVE_APP, "")
    return env.get("FIRE_SCRATCH") == "1" and bool(app) and Path(app).is_dir() and not installed(app)


def fence(env: MutableMapping[str, str] | None = None, *, world: bool = True) -> MutableMapping[str, str]:
    """Turns ``env`` (``os.environ`` when none) into an environment whose engine never starts the installed Orca, nor
    sees the installed Fire. ``world=False`` (the engine's unit tests, which opt into their own live connection, and the
    fixtures of a machine with no Orca) turns live off and finds no Orca.app even inside a scratch world."""
    env = os.environ if env is None else env
    env.pop(KEEP, None)
    chosen = set(filter(None, env.get(CHOSEN, "").split(",")))
    for name in [n for n in env if _fenced_name(n) and n not in OWN]:
        if tied(env[name]) or (name not in chosen and (name == "HF_HOME" or name in INSTALLED)):
            env.pop(name)
    env.setdefault(DOWNLOADS, "0")
    env.setdefault(OTHER_PROGRAM, "0")
    env.setdefault(NOTIFY_SERVER, "")
    env.setdefault(CONNECTED, "1")
    env.setdefault(RUNTIME, NO_RUNTIME)
    if not (world and scratch_world(env)):
        env[LIVE] = "0"
        env[LIVE_APP] = NOWHERE
        if not world or APPS not in env or any(installed(app) for app in env[APPS].split(":")):
            env[APPS] = ""
    env[CHOSEN] = ",".join(sorted(n for n in env if _fenced_name(n) and n not in OWN))
    return env


def engine_env(base: MutableMapping[str, str] | None = None, *, world: bool = True, **extra: str) -> dict[str, str]:
    """A child engine's environment: ``base`` (this process's environment when none) and ``extra``, fenced.
    ``world=False``: an engine that must see no Orca (a fresh machine) has live off even inside a scratch world.
    ``HF_HOME`` and ``INSTALLED`` pass only when chosen (in ``extra``, changed by ``base`` from this process's
    environment, or named by an upstream fence); nothing that points into the installed Fire passes."""
    env = dict(os.environ if base is None else base)
    env.update(extra)
    upstream = set(filter(None, os.environ.get(CHOSEN, "").split(",")))
    chosen = {name for name in env if _fenced_name(name)
              and (name in extra or name in upstream or env[name] != os.environ.get(name))}
    env[CHOSEN] = ",".join(sorted(chosen))
    return dict(fence(env, world=world))
