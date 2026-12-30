"""The voice boxes, as Voice settings lists them: Orca's Voice → Speech Model list, copied. Ears (the recogniser) and Voice (the speech engine) are separate
rows, like Superwhisper's Type column; picking an Ears row sets the ears, a Voice row the voice, and together they are the
box the engine serves (``fire_engine.chat_speech.BOXES``).

    GET  /api/voice-boxes?pipeline=<the box chosen now>
    POST /api/voice-boxes/graphics {"on": ...}   the graphics card's switch (boxes/graphics.py)

Each row: its name, tags (Ears or Voice, offline, recommended), its size, one plain line, whether it is installed, and
whether this Mac can run it. A box that isn't installed shows Superwhisper's "Download · <size>", downloaded through the
voice-box routes (``fire_engine/boxes``: ``POST /api/voice-boxes/<id>/download|cancel``, ``GET /api/voice-boxes/downloads``);
each row carries its download's entry while one runs. A box this Mac can't run shows a lock and one sentence: its memory
against this Mac's. Installed means every model file of its recipe is on this Mac (a receipt after its self-check, or an
install the engine adopts), never only a venv. Only boxes that exist are listed.

The sizes are the installed sizes; the memory is measured: Parakeet (newest) about 1.5 GB (footprint after a transcription), Chatterbox 5-6 GB. Kokoro runs inside the engine and is too small to gate.

The default box: Nemotron Unified with Kitten, the light voice the first launch downloads, so Kitten is
the recommended Voice row; Kokoro stays a row to pick.

v1's ears: Nemotron Unified is the recommended Ears row and Whisper sits beside it, with the
recogniser matrix's facts: their download is their recipe's own files (what
the Download row counts), their memory the matrix's peak footprint (1.3 GB; Whisper turbo 8-bit 2.2 GB).
"""

from __future__ import annotations


import asyncio
import importlib.util
from dataclasses import dataclass
from typing import Callable

from fastapi import Request
from fastapi.responses import JSONResponse

from fire_engine.desktop_platform import mlx_runtimes
from fire_engine.chat_speech import BOXES as PIPELINES, EARS_OF


@dataclass(frozen=True)
class Box:
    id: str
    kind: str  # "ears" | "voice"
    label: str
    recommended: bool
    size_gb: float
    line: str
    #: The memory it takes while loaded, in GB (low, high); None: too small to gate.
    memory_gb: tuple[float, float] | None
    #: What installs it, run from the fire folder.
    setup: str
    installed: Callable[[], bool]
    #: One plain line about its licence, shown on its row when it isn't a plain open licence (Fish's).
    licence: str | None = None


def _stack_ready(pipeline_id: str) -> bool:
    from fire_engine.stacks import STACKS

    stack = STACKS.get(pipeline_id)
    return stack is not None and stack.availability(voice=False)[0]  # the ears alone; their voice is its own row


def _chatterbox_ready() -> bool:
    from fire_engine import chatterbox

    return chatterbox.availability()[0]


def _download_gb(box_id: str) -> float:
    """What a box's Download fetches, in GB: its recipe's files (``fire_engine/boxes/recipes``)."""
    from fire_engine.boxes import recipes as rc

    return rc.load(box_id).bytes_total / 1e9 if rc.has(box_id) else 0.0  # BOX_LIST drops a box this platform lacks


def _engine_installed(box_id: str) -> bool:
    """A voice engine of fire_engine/voice_engines.py: its box's files and venv are here (a receipt, or one to adopt)."""
    from fire_engine.voice_engines import ENGINES

    return ENGINES[box_id].installed()


def _kokoro_ready() -> bool:
    from fire_engine.boxes.receipts import boxes_ready

    return importlib.util.find_spec("mlx_audio" if mlx_runtimes() else "kokoro_onnx") is not None and boxes_ready(["kokoro"])[0]


#: What installs a box from a terminal (the Download row does the same through the engine).
_INSTALL = "python -I engine/fire_engine/boxes/__main__.py install {}"

BOX_LIST: tuple[Box, ...] = (
    Box("unified", "ears", "Nemotron Unified", True, _download_gb("unified"),
        "25 European languages, not Danish, Swedish or Norwegian. About 1.3 GB of memory", (1.3, 1.3), _INSTALL.format("unified"),
        lambda: _stack_ready("unified_pvad")),
    Box("whisper", "ears", "Whisper (turbo)", False, _download_gb("whisper"),
        "About 99 languages, slower. About 2.2 GB of memory", (2.2, 2.2),
        _INSTALL.format("whisper"), lambda: _stack_ready("whisper_pvad")),
    Box("parakeet", "ears", "Parakeet (newest)", False, _download_gb("parakeet"),
        "English only. About 1.5 GB of memory",
        (1.5, 1.5), _INSTALL.format("parakeet"),
        lambda: _stack_ready("parakeet_unified_pvad")),
    Box("kokoro", "voice", "Kokoro", False, 0.345,
        "Fastest. 41 voices, 6 languages", None, "./setup.sh", lambda: _kokoro_ready()),
    Box("chatterbox", "voice", "Chatterbox", False, 3.1,
        "Warmer, slower. 77 voices, 11 languages. 5-6 GB of memory",
        (5.0, 6.0), _INSTALL.format("chatterbox"), lambda: _chatterbox_ready()),
    # Every voice engine in the app (the recogniser matrix's measurements).
    Box("voxcpm2", "voice", "VoxCPM2", False, _download_gb("voxcpm2"),
        "Cloned voices, 30 languages. About 5 GB of memory", (4.6, 5.1), _INSTALL.format("voxcpm2"), lambda: _engine_installed("voxcpm2")),
    Box("kitten", "voice", "KittenTTS 2 mini", True, _download_gb("kitten"),
        "Small. 95 voices, 14 languages. Under 1 GB of memory", (0.9, 0.9),
        _INSTALL.format("kitten"), lambda: _engine_installed("kitten")),
    Box("fish", "voice", "Fish Audio Drama 3", False, _download_gb("fish"),
        "Your own voice, 83 languages. About 28 GB of memory",
        (25.0, 28.0), _INSTALL.format("fish"), lambda: _engine_installed("fish"),
        licence="Fish Audio Community License: free under USD 500,000 a year in revenue."),
)
def _here(box: Box) -> bool:
    from fire_engine.boxes import recipes as rc

    return rc.has(box.id)


#: The boxes this platform has (``platform_data.json``): a box with only a reason there is not listed, offered or planned.
BOX_LIST = tuple(box for box in BOX_LIST if _here(box))
BY_ID = {box.id: box for box in BOX_LIST}


def this_macs_memory_gb() -> float:
    """This Mac's memory, in GB."""
    from fire_engine.desktop_platform import memory_gb
    return memory_gb()


def _gb(value: float) -> str:
    if value < 1:
        return f"{round(value * 1000)} MB"
    return f"{value:.1f}".rstrip("0").rstrip(".") + " GB"


def memory_reason(box: Box, memory_gb: float) -> str | None:
    """One sentence when the box needs more than half the Mac's memory (the agents, the browser and the engine need the
    rest): advice, never a lock (setup and Voice settings never refuse a choice). None when it fits, or
    when the Mac's memory isn't known."""
    if box.memory_gb is None or memory_gb <= 0 or box.memory_gb[1] <= memory_gb / 2:
        return None
    low, high = box.memory_gb
    needs = _gb(high) if low == high else f"{_gb(low).removesuffix(' GB')}-{_gb(high)}"
    return f"Uses {needs} of this computer’s {_gb(round(memory_gb))} memory"


def lock_reason(box: Box, memory_gb: float) -> str | None:
    """One sentence when the box isn't recommended for this Mac: its memory (``memory_reason``), or, on Windows, the
    program it speaks with can't start here (``start_reason``). The first run's per-language sets read it; only
    ``start_reason`` locks a row."""
    return memory_reason(box, memory_gb) or start_reason(box)


#: On Windows, the payload's program a box runs (``tools/desktop_speech``) and a flag of its own that does no work.
#: Fish speaks through speech.cpp's ``speech.exe``, which imports ``vulkan-1.dll`` (a GPU driver's, not Windows').
_WINDOWS_PROGRAM = {"fish": ("speech", "--version")}


def _start_checks() -> dict:
    """The programs, per box, that the system may refuse to start before the box's download: Windows' loader refuses
    one whose DLLs are missing (``native_launch.refused``). The Mac and Linux check none."""
    from fire_engine.desktop_platform import for_system
    return for_system(mac={}, windows=_WINDOWS_PROGRAM, linux={})


def _platform_block(box: Box) -> str | None:
    """The platform's own reason this box can't run here (``platform_data.json``: the box's cell says ``blocked``, or has
    no entry), as one sentence; None when the data lets it run. Fish on Linux ARM64: no speech program is built there."""
    from fire_engine import platform_data

    try:
        cell = platform_data.cell(("boxes", box.id))
    except platform_data.PlatformGap as gap:
        return str(gap)
    except KeyError:
        return None
    return platform_data.reason(cell["blocked"]) if "blocked" in cell else None


#: On Linux, the payload's library a box loads (``tools/desktop_speech``): Nemotron Unified's libparakeet, which needs a
#: newer glibc and C++ runtime than some Linux machines have.
_LINUX_LIBRARY = {"unified": "parakeet"}


def _library_checks() -> dict:
    """The payload's libraries, per box, that the system may refuse to load before the box's download (Linux,
    ``native_launch.unloadable``). The Mac and Windows check none."""
    from fire_engine.desktop_platform import for_system
    return for_system(mac={}, windows={}, linux=_LINUX_LIBRARY)


def library_refusal(box_id: str) -> str | None:
    """One sentence when this machine's loader refuses the payload's library a box hears with (Linux: Unified's
    libparakeet), installed or not: a ready receipt from before a distribution or runtime change proves nothing about
    today's loader. None for a library that loads, a box with none, or the Mac and Windows. Blocking the first time
    (``native_launch.unloadable``): async callers ask on a worker thread (``asked``, the start-up warm)."""
    library = _library_checks().get(box_id)
    if library is None:
        return None
    from fire_engine import native_launch

    return _refusal(box_id, native_launch.unloadable(library))


def _refusal(box_id: str, reason: str | None) -> str | None:
    box = BY_ID.get(box_id)
    return f"{box.label if box else box_id} can't start on this machine: {reason}." if reason else None


def library_hold(box_id: str) -> str | None:
    """For the voice path, never waiting: None when the box's library is known to load here (or it has none to ask
    about); else one line, its refusal or that it is still being checked, and the box doesn't count as ready (its
    question starts on a thread of its own the first time). A chat meanwhile hears through other installed ears; the
    saved pick stays as it is."""
    library = _library_checks().get(box_id)
    if library is None:
        return None
    from fire_engine import native_launch

    state, reason = native_launch.library_state(library)
    if state == "known":
        return _refusal(box_id, reason)
    native_launch.ask_later(library)
    box = BY_ID.get(box_id)
    return f"{box.label if box else box_id} is being checked"


def start_reason(box: Box) -> str | None:
    """One sentence when this machine can't start a box, so its download would end in a box that never runs: on Linux,
    the loader refuses the library it hears with (``library_refusal``, installed or not); on Windows, Windows refuses
    the program a box not yet installed speaks with (``native_launch.refused``; an installed one's self-check ran it).
    None everywhere else: other systems, other boxes, or any other outcome (the self-check after the download says
    those)."""
    blocked = _platform_block(box)
    if blocked:
        return blocked
    if box.id in _library_checks():
        return library_refusal(box.id)
    program = _start_checks().get(box.id)
    if program is None or box.installed():
        return None
    from fire_engine import native_launch

    if not native_launch.refused(*program):
        return None
    return f"{box.label} can't start on this machine: Windows doesn't find vulkan-1.dll, which it needs."


async def asked(box_id: str | None = None) -> None:
    """Before an async route reads a lock (Voice settings, setup, a download): on Windows, the question
    ``start_reason`` asks, put on a worker thread the first time, so the event loop never waits for the program. Then
    ``start_reason`` answers at once from this run's answer; on Linux, the same for Unified's library. ``box_id``: only
    that box's question (a download of another box never waits for Fish's). On the Mac, nothing at all."""
    checks, libraries = _start_checks(), _library_checks()
    if not checks and not libraries:
        return
    from fire_engine import native_launch

    for library_box, library in libraries.items():
        if box_id is not None and box_id != library_box:
            continue
        if library_box in BY_ID and not native_launch.library_known(library):  # installed or not
            await asyncio.to_thread(native_launch.unloadable, library)
    for program_box, program in checks.items():
        if box_id is not None and box_id != program_box:
            continue
        box = BY_ID.get(program_box)
        if box is not None and not native_launch.known(*program) and not box.installed():
            await asyncio.to_thread(native_launch.refused, *program)


def current(pipeline: str | None) -> tuple[str | None, str | None]:
    """(ears, voice) of a box, by its pipeline id; (None, None) for one of its own kind (GPT Realtime) or unknown."""
    from fire_engine.chat_speech import _default_pipeline
    from fire_engine.stacks import voice_engine_of

    box = (pipeline or _default_pipeline()).strip().lower()
    ears = EARS_OF.get(box)
    return (ears, voice_engine_of(box)) if ears is not None else (None, None)


def _downloads() -> dict[str, dict]:
    from fire_engine.boxes.routes import downloads

    return {entry["id"]: entry for entry in downloads().list()}


def rows(pipeline: str | None, *, memory_gb: float | None = None) -> dict:
    memory = this_macs_memory_gb() if memory_gb is None else memory_gb
    ears, voice = current(pipeline)
    default_ears, default_voice = current(None)  # Nemotron Unified + Kitten: a pick from a box of its own kind starts there
    running = _downloads()
    out = []
    from fire_engine.boxes import tiers
    from fire_engine.boxes.layout import Layout

    # Ears, then voices, each in the order the queue fetches them (tiers.py), as setup's page one shows them.
    for box in sorted(tiers.queue_order(BOX_LIST, Layout.for_engine()), key=lambda b: 0 if b.kind == "ears" else 1):
        pick = (box.id, voice or default_voice) if box.kind == "ears" else (ears or default_ears, box.id)
        installed = bool(box.installed())
        reason = start_reason(box)  # the program can't start here: that alone locks a row; memory is advice
        out.append({
            "id": box.id,
            "kind": box.kind,
            "label": box.label,
            "tags": ["Ears" if box.kind == "ears" else "Voice", "offline", *(["recommended"] if box.recommended else [])],
            "size": _gb(box.size_gb),
            "line": box.line,
            "installed": installed,
            "locked": reason is not None,
            "lockReason": reason,
            #: More than half this Mac's memory, as one sentence (advice: the row still downloads and picks).
            "memoryNote": None if installed else memory_reason(box, memory),
            "setup": box.setup,
            "selected": box.id == (ears if box.kind == "ears" else voice),
            #: The pipeline this row makes with the other kind's current pick.
            "select": PIPELINES[pick],
            #: Its download's entry while one runs (or ran this session), as GET /api/voice-boxes/downloads gives it.
            "download": running.get(box.id),
            #: One plain line about its licence (Fish's), or None.
            "licence": box.licence,
        })
    from fire_engine import editions, language_addon

    alpha = editions.current() == "alpha"
    return {"languageAddOn": language_addon.view(), "pipeline": pipeline, "ears": ears, "voice": voice, "memoryGb": round(memory, 1), "boxes": out,
            "edition": editions.current(), "voiceChoices": editions.choices() if alpha else None}


def mount(app) -> None:
    @app.get("/api/voice-boxes")
    async def voice_boxes(pipeline: str | None = None):
        from fire_engine.boxes import graphics

        await asked()
        #: The switch for the graphics card (boxes/graphics.py); None where the computer has none.
        switch = graphics.is_on() if await asyncio.to_thread(graphics.card) else None
        return {**rows(pipeline), "graphics": switch}

    @app.post("/api/voice-boxes/graphics")
    async def turn_graphics(request: Request):
        from fire_engine.boxes import graphics

        try:
            on = (await request.json())["on"]
        except (ValueError, KeyError, TypeError):
            on = None
        if type(on) is not bool:
            return JSONResponse({"ok": False, "error": 'Send {"on": true} or {"on": false}.'}, status_code=400)
        graphics.turn(on)
        asyncio.get_running_loop().run_in_executor(None, graphics.restart)  # it waits for a sentence being heard or spoken
        routes.voice_chosen()
        return {"ok": True}

    @app.get("/api/voice-boxes/ready")
    async def voice_ready(pipeline: str | None = None):
        from fire_engine import voice_ready

        speech = getattr(app.state, "chat_speech", None)

        def read() -> dict | None:
            language = speech.default_language() if speech is not None else None
            now = voice_ready.answer(pipeline, language)
            if now and now["state"] == "ready" and speech is not None:  # the voice to play when the person asks to hear it
                voice, engine = speech.default_voice(language, pipeline)
                now["hear"] = {"id": voice, "language": language} if voice and engine == now["voice"]["id"] else None
            return now

        return await asyncio.to_thread(read)

    from fire_engine.boxes import routes

    routes.mount(app)
