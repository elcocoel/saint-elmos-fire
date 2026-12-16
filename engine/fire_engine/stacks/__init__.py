"""Speech stack registry, on Fire's own pipeline ids (speech_pipelines.py).

A stack that is unavailable is listed with its reason and refused at connect
(pipeline_fault speech_provider, close 1000); it is never replaced by another.

Each box is one set of ears (stacks/newest_asr.py) with one voice: Kokoro, Chatterbox (stacks/chatterbox.py) or one of the
newer engines (stacks/voiced.py). The chat's language picks the ears and its voice the engine (fire_engine/chat_speech.py).
The default box is Nemotron Unified with Kitten, the light voice the first launch downloads (``fire_engine/boxes/tiers.py``),
so a fresh install speaks with the voice it has. Kokoro stays a box to pick.
"""

from __future__ import annotations

from fire_engine.stacks.chatterbox import (
    PIPELINE_ID as CHATTERBOX,
    UNIFIED_ID as CHATTERBOX_UNIFIED,
    WHISPER_ID as CHATTERBOX_WHISPER,
    ChatterboxStack,
    chatterbox_on_unified,
    chatterbox_on_whisper,
)
from fire_engine.stacks.newest_asr import PARAKEET_UNIFIED, UNIFIED, WHISPER, NewestAsrStack
from voice.speech_pipelines import speech_pipeline_catalog

STACKS = {
    # v1's ears: the chat's language picks between them (fire_engine/chat_speech.py).
    UNIFIED.id: NewestAsrStack(UNIFIED),          # default; "Nemotron Unified + pVAD"
    CHATTERBOX_UNIFIED: chatterbox_on_unified(),  # "Nemotron Unified + Chatterbox"
    WHISPER.id: NewestAsrStack(WHISPER),          # "Whisper + pVAD": Swedish, Danish, Norwegian, Malay
    CHATTERBOX_WHISPER: chatterbox_on_whisper(),  # "Whisper + Chatterbox"
    PARAKEET_UNIFIED.id: NewestAsrStack(PARAKEET_UNIFIED),        # "Parakeet (newest) + pVAD"
    CHATTERBOX: ChatterboxStack(),                                # "Parakeet (newest) + Chatterbox"
}
def _voiced_pairs() -> dict:
    """Every voice engine with every set of ears: VoxCPM2, KittenTTS 2 mini
    and Fish Audio Drama 3 on each ears' own stack, ``<engine>_<ears>_pvad`` (fire_engine/stacks/voiced.py)."""
    from fire_engine.chat_speech import EARS_BOX
    from fire_engine.stacks.voiced import pairs

    return pairs(STACKS, EARS_BOX)


STACKS.update(_voiced_pairs())
#: The box a voice opens on where nobody picked one: Nemotron Unified + Kitten (``kitten_unified_pvad``).
DEFAULT = "kitten_unified_pvad"
assert DEFAULT in STACKS, DEFAULT


def resolve_stack(stack_id: str | None):
    """Fire pipeline id -> served stack, or None when it is not served here."""
    wanted = (stack_id or DEFAULT).strip().lower()
    return STACKS.get(wanted)


def fire_recipe_for(pipeline_id: str | None) -> str | None:
    """A served id -> the Fire recipe it runs (itself for Fire's own ids); anything else unchanged."""
    stack = STACKS.get((pipeline_id or "").strip().lower())
    return stack.fire_recipe if stack is not None else pipeline_id


def served_pipeline_catalog() -> list[dict]:
    """Fire's ``speech_pipeline_catalog()`` rows for the served ids, in serving order; a
    stack with its own id gets its recipe's row, renamed (``catalog_row``)."""
    fire = {row["id"]: row for row in speech_pipeline_catalog()}
    rows = []
    for stack_id, stack in STACKS.items():
        if not getattr(stack, "listed", True):
            continue  # served for the voice picker, not a box to choose in Voice settings
        if stack_id in fire:
            rows.append(fire[stack_id])
        elif hasattr(stack, "catalog_row") and stack.fire_recipe in fire:
            rows.append(stack.catalog_row(fire[stack.fire_recipe]))
    return rows


def catalog() -> list[dict]:
    """Served stacks with their availability (for /api/health)."""
    rows = []
    for stack in STACKS.values():
        available, reason = stack.availability()
        rows.append({
            "id": stack.id,
            "label": stack.label,
            "description": stack.description,
            "available": available,
            "reason": reason,
        })
    return rows


def voice_engine_of(pipeline_id: str | None) -> str:
    """Which voice engine a served pipeline speaks with: "chatterbox" for the Chatterbox box, else
    "kokoro" (every other pipeline, an unknown id, or none)."""
    stack = STACKS.get((pipeline_id or "").strip().lower())
    return getattr(stack, "voice_engine", "kokoro")
