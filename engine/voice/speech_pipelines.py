# Lifted from: Saint Elmo Systems
# Mode: verbatim
# Modifications: none
"""Composable, isolated speech stacks exposed by Fire's voice switcher.

Each stack owns a private copy of every setting and an ordered tuple of typed
components.  Components may be replaced, removed, or reordered when their
input/output artifact types remain compatible.  The current recipes deliberately
preserve the pre-component behavior byte-for-byte.
"""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass, replace
from typing import Any, Mapping

from voice.config import resolve_intake


@dataclass(frozen=True)
class SpeechComponentSpec:
    id: str
    service: str
    consumes: str
    produces: str
    settings: Mapping[str, Any]


@dataclass(frozen=True)
class SpeechPipelineSpec:
    id: str
    label: str
    description: str
    components: tuple[SpeechComponentSpec, ...]
    interaction_mode: str = "renderer"
    voice_id_strategy: str = "voice_id"

    def component(self, service: str) -> SpeechComponentSpec | None:
        return next((item for item in self.components if item.service == service), None)

    @property
    def stt_provider(self) -> str:
        item = self.component("transcription")
        if item is None:
            raise ValueError(f"speech stack {self.id!r} has no transcription component")
        return item.id

    @property
    def realtime_model(self) -> str | None:
        item = self.component("transcription")
        value = item.settings.get("realtime_model") if item else None
        return str(value) if value else None

    @property
    def text_processors(self) -> tuple[str, ...]:
        return tuple(
            item.id
            for item in self.components
            if item.service == "text_processing"
            and item.settings.get("enabled", True)
        )

    @property
    def intake(self) -> dict[str, Any]:
        """Materialize the legacy intake shape from component-owned settings."""
        section_for_service = {
            "capture": "capture",
            "vad": "vad",
            "turn_detection": "eou",
            "segmentation": "segment",
        }
        resolved = {
            section: deepcopy(self.component(service).settings)
            for service, section in section_for_service.items()
            if self.component(service) is not None
        }
        transcription = self.component("transcription")
        resolved["stt"] = {
            "model": transcription.settings.get("model") if transcription else None
        }
        resolved["polish"] = {"enabled": bool(self.text_processors)}
        return resolved


def _component(
    component_id: str,
    service: str,
    consumes: str,
    produces: str,
    **settings: Any,
) -> SpeechComponentSpec:
    return SpeechComponentSpec(
        id=component_id,
        service=service,
        consumes=consumes,
        produces=produces,
        settings=deepcopy(settings),
    )


def _recipe(
    stack_id: str,
    *,
    label: str,
    description: str,
    transcriber: str,
    transcriber_model: str,
    realtime_model: str | None = None,
    interaction_mode: str = "renderer",
    session_policy: str | None = None,
    cleanup_enabled: bool = True,
    voice_id_strategy: str = "voice_id",
) -> SpeechPipelineSpec:
    # A full deep copy per recipe is load-bearing.  A later Nemotron edit must
    # never mutate Parakeet or either Realtime stack through a shared dict.
    intake = deepcopy(resolve_intake("one_to_one"))
    components = (
        _component("browser", "capture", "microphone", "pcm", **intake["capture"]),
        _component("silero", "vad", "pcm", "speech_regions", **intake["vad"]),
        _component("smart_turn_v3", "turn_detection", "speech_regions", "turns", **intake["eou"]),
        _component("ordered_segments", "segmentation", "turns", "segments", **intake["segment"]),
        _component(
            transcriber,
            "transcription",
            "segments",
            "text",
            model=transcriber_model,
            realtime_model=realtime_model,
            language=None,
        ),
        _component(
            "regex", "text_processing", "text", "text", enabled=cleanup_enabled
        ),
        _component(
            "qwen", "text_processing", "text", "text", enabled=cleanup_enabled
        ),
        _component(
            "native_flow" if interaction_mode == "flow" else "mode",
            "delivery",
            "text",
            "turn",
            session_policy=session_policy,
        ),
    )
    return SpeechPipelineSpec(
        id=stack_id,
        label=label,
        description=description,
        components=components,
        interaction_mode=interaction_mode,
        voice_id_strategy=voice_id_strategy,
    )


_PIPELINES = {
    item.id: item
    for item in (
        _recipe(
            "parakeet_kokoro",
            label="Parakeet + Kokoro",
            description="Parakeet transcription · Kokoro voice",
            transcriber="parakeet",
            transcriber_model="mlx-community/parakeet-tdt-0.6b-v3",
        ),
        _recipe(
            "nemotron_kokoro",
            label="Nemotron + Kokoro",
            description="Nemotron transcription · Kokoro voice",
            transcriber="nemotron",
            transcriber_model="mlx-community/nemotron-3.5-asr-streaming-0.6b",
        ),
        _recipe(
            "nemotron_experimental",
            label="Nemotron Experimental",
            description="Independent Nemotron stack for visible tuning experiments",
            transcriber="nemotron",
            transcriber_model="mlx-community/nemotron-3.5-asr-streaming-0.6b",
            cleanup_enabled=False,
        ),
        _recipe(
            "nemotron_pvad_candidate",
            label="Nemotron + Faithful pVAD",
            description="Nemotron with continuous enrolled-speaker pVAD",
            transcriber="nemotron",
            transcriber_model="mlx-community/nemotron-3.5-asr-streaming-0.6b",
            cleanup_enabled=False,
            voice_id_strategy="faithful_pvad",
        ),
        _recipe(
            "gpt_realtime_mini",
            label="GPT Realtime Mini",
            description="GPT Realtime Mini transcription and voice",
            transcriber="openai_realtime",
            transcriber_model="gpt-realtime-whisper",
            realtime_model="gpt-realtime-2.1-mini",
        ),
        _recipe(
            "gpt_realtime_flow_mini",
            label="Flow Mini",
            description="Native GPT Realtime Mini conversation with Inanna present",
            transcriber="openai_realtime",
            transcriber_model="gpt-realtime-whisper",
            realtime_model="gpt-realtime-2.1-mini",
            interaction_mode="flow",
            session_policy="cooperation",
        ),
        _recipe(
            "gpt_realtime_persona_mini",
            label="Persona Mini",
            description="GPT Realtime Mini embodying the selected agent's persona",
            transcriber="openai_realtime",
            transcriber_model="gpt-realtime-whisper",
            realtime_model="gpt-realtime-2.1-mini",
            interaction_mode="persona",
            session_policy="persona",
        ),
        _recipe(
            "gpt_realtime",
            label="GPT Realtime",
            description="GPT Realtime transcription and voice",
            transcriber="openai_realtime",
            transcriber_model="gpt-realtime-whisper",
            realtime_model="gpt-realtime-2.1",
        ),
    )
}

DEFAULT_SPEECH_PIPELINE = "parakeet_kokoro"
SPEECH_PIPELINE_IDS = tuple(_PIPELINES)


def speech_pipeline_catalog() -> list[dict[str, Any]]:
    """Stable, presentation-ready catalog in Settings display order."""
    return [
        {
            "id": spec.id,
            "label": spec.label,
            "description": spec.description,
            "components": [
                {"id": item.id, "service": item.service}
                for item in spec.components
            ],
        }
        for spec in _PIPELINES.values()
    ]


def resolve_speech_pipeline(pipeline_id: str | None) -> SpeechPipelineSpec:
    requested = (pipeline_id or DEFAULT_SPEECH_PIPELINE).strip().lower()
    try:
        # Return a new independent box.  Tests and future settings editors can
        # safely derive a modified stack without touching the registry.
        spec = deepcopy(_PIPELINES[requested])
        validate_component_order(spec)
        return spec
    except KeyError as exc:
        raise ValueError(f"unknown speech pipeline {requested!r}") from exc


def validate_component_order(spec: SpeechPipelineSpec) -> None:
    artifact = "microphone"
    for component in spec.components:
        if component.consumes != artifact:
            raise ValueError(
                f"speech stack {spec.id!r}: {component.id!r} consumes "
                f"{component.consumes!r}, expected {artifact!r}"
            )
        artifact = component.produces
    if artifact != "turn":
        raise ValueError(f"speech stack {spec.id!r} does not produce a turn")


def realtime_voice_config(
    spec: SpeechPipelineSpec,
    *,
    safety_identifier: str | None,
    persona_text: str | None = None,
    agent_voice_id: str | None = None,
    responsibility_text: str | None = None,
):
    """Build the Realtime session config. `agent_voice_id` is the caller's

    resolved voice for THIS agent — a real value, not a fallback beside one: pass it only when the agent's own `voice_provider` names
    this Realtime provider; omit it (None) otherwise and the dataclass default
    applies. There is no environment-variable path anymore.
    """
    if spec.realtime_model is None:
        raise ValueError(f"speech pipeline {spec.id!r} is not a Realtime pipeline")

    from voice.openai_realtime_voice import RealtimeVoiceConfig

    delivery = spec.component("delivery")
    session_policy = (
        str(delivery.settings.get("session_policy") or "").strip() or None
        if delivery is not None
        else None
    )
    normalized_persona = (persona_text or "").strip() or None
    if session_policy == "persona" and normalized_persona is None:
        raise ValueError(f"speech pipeline {spec.id!r} requires an agent persona")

    overrides: dict[str, Any] = {
        "model": spec.realtime_model,
        "interaction_mode": spec.interaction_mode,
        "session_policy": session_policy,
        "persona_text": normalized_persona,
        "responsibility_text": (responsibility_text or "").strip() or None,
    }
    voice = (agent_voice_id or "").strip()
    if voice:
        overrides["voice"] = voice

    return replace(
        RealtimeVoiceConfig.from_env(safety_identifier=safety_identifier),
        **overrides,
    )


def build_realtime_voice(
    spec: SpeechPipelineSpec,
    *,
    api_key: str,
    safety_identifier: str | None,
    persona_text: str | None = None,
    agent_voice_id: str | None = None,
):
    from voice.openai_realtime_voice import OpenAIRealtimeVoice

    config = realtime_voice_config(
        spec,
        safety_identifier=safety_identifier,
        persona_text=persona_text,
        agent_voice_id=agent_voice_id,
    )
    return OpenAIRealtimeVoice(api_key, config=config)
