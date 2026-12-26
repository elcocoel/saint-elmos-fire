"""The chat's language and its voice, together: the voice picker's engine half (the calling card
of the app).

* **The language comes first.** One per chat, with a default ("All chats"). It picks **the ears**: on v1's box,
  Nemotron Unified (the default), a chat in Swedish, Danish, Norwegian or Malay, or in a
  language Unified can't hear, is heard by Whisper, and every other by Unified, with no setting for the user
  (``v1_ears``). And it picks **the voices offered**: those recorded in it; the
  others sit behind "See all voices", where each speaks this chat's language with its own accent.
* **The voice picks its engine:** a Kokoro voice (``af_heart``) or a Chatterbox one (``chatterbox:en-ada``). A chat
  keeps one choice per engine, in the engines' own stores (``chat_voices.json``, ``chat_voices_chatterbox.json``), as
  before; this store adds which engine a chat speaks with.
* **The box chosen in Voice settings wins** (otherwise a pick of
  Chatterbox still speaks Kokoro): its ears and its engine apply to every chat. A chat's voice and language resolve inside
  it; a chat whose voice belongs to the other engine speaks the box's default voice. (``pipeline_for``
  still lets the language pick the ears and the voice the engine, for a box of its own kind.) The one
  exception is v1's own box, Nemotron Unified, whose ears are the pair Unified and Whisper: the chat's language picks
  which of the two hears it, and the box's engine speaks. Parakeet's box hears English with Parakeet (the English
  listener alpha's Voice page offers) and every other language as v1's box does. A box picked before (Whisper alone)
  hears every chat itself, as before; a pick of a removed box hears with Unified.
* **The chip follows the box, always**: it lists only the box's voices and
  languages. A box that can't speak yet (no voice on this machine, or still downloading) lists none of anyone else's;
  the view's ``waiting`` says why, in the engine's own words, and which voice speaks meanwhile (a small voice in the
  downloads' order, ``boxes/tiers.json``: Kitten, the light voice the first launch brings, then Kokoro, when one is
  here), so a pick is never silently spoken by another engine.
* **"All chats" sets the default:** the language here, the voice in its engine's own default (Chatterbox's in
  ``chat_voices_chatterbox_default.json``, Kokoro's in ``chat_voices_default.json``), and its engine here. A chat with its own pick keeps it.
* **No accent by accident:** a chat whose language changes leaves its own voice if that voice wasn't recorded in the
  new language; it then speaks the language's default voice. A chat with no voice of its own speaks the default
  voice if it was recorded in the chat's language, else the first voice recorded in it.
* **A language with no voice of ours is not spoken:** Kitten speaks Danish, Finnish and Swahili on Chatterbox's box
  (``STANDS_IN``); a chat in a language neither has a voice in gets its replies as text, and the picker says so. A
  recording of the user's own counts as a voice in its language, and a chat that was given one keeps it.
* **An added voice changes no chat until it is picked:** a recording in the user's own folder
  (``chatterbox.is_added``) is listed beside the built-in voices and is never a chat's voice by itself. In a language
  Chatterbox has none of ours in, a pick is kept by name too (``voice`` below), since two engines can have voices there.

Stored in ``<state>/chat_speech.json``: ``{"default": {"language", "engine", "voice"}, "chats": {sessionId: {"language",
"engine", "voice"}}}``. Read per phrase, like the voice, so a pick applies from the next phrase (and the routes swap the live
box when the ears or the engine change: ``fire_engine/chat_speech_routes.py``).
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from fire_engine import chatterbox, editions, voice_engines
from fire_engine.chat_voices import ChatVoices, UnknownVoice

logger = logging.getLogger(__name__)

STATE_FILE = "chat_speech.json"
DEFAULT_LANGUAGE = "en"


def system_language() -> str:
    """The system's first language Fire knows, else English (``first_run.system_language``)."""
    try:
        from fire_engine import first_run

        return first_run.system_language()
    except Exception:  # no system to read: English
        return DEFAULT_LANGUAGE
#: Every voice engine, Kokoro and Chatterbox first (fire_engine/voice_engines.py: VoxCPM2, KittenTTS 2 mini and Fish Audio
#: Drama 3).
ENGINES = ("kokoro", "chatterbox", *voice_engines.NEW)
#: The engine that speaks the languages another has no voice in: Danish, Finnish and Swahili on Chatterbox's box are Kitten's.
STANDS_IN = {"chatterbox": "kitten"}


class UnknownLanguage(ValueError):
    """Not a language this install can hear and speak."""


@dataclass(frozen=True)
class Language:
    code: str
    name: str
    native: str


#: Every language a chat can be in, in the picker's order. English first, then the languages a Kokoro voice is
#: recorded in, then the ones only Chatterbox speaks (with each voice's own accent). Codes are Chatterbox's.
LANGUAGES: tuple[Language, ...] = (
    Language("en", "English", "English"),
    Language("es", "Spanish", "Español"),
    Language("fr", "French", "Français"),
    Language("hi", "Hindi", "हिन्दी"),
    Language("it", "Italian", "Italiano"),
    Language("pt", "Portuguese", "Português"),
    Language("ar", "Arabic", "العربية"),
    Language("zh", "Chinese", "中文"),
    Language("da", "Danish", "Dansk"),
    Language("nl", "Dutch", "Nederlands"),
    Language("fi", "Finnish", "Suomi"),
    Language("de", "German", "Deutsch"),
    Language("el", "Greek", "Ελληνικά"),
    Language("he", "Hebrew", "עברית"),
    Language("ja", "Japanese", "日本語"),
    Language("ko", "Korean", "한국어"),
    Language("ms", "Malay", "Bahasa Melayu"),
    Language("no", "Norwegian", "Norsk"),
    Language("pl", "Polish", "Polski"),
    Language("ru", "Russian", "Русский"),
    Language("sw", "Swahili", "Kiswahili"),
    Language("sv", "Swedish", "Svenska"),
    Language("tr", "Turkish", "Türkçe"),
)
BY_CODE = {language.code: language for language in LANGUAGES}


def offered_languages() -> tuple[Language, ...]:
    """The languages this Fire offers: every one, less the language add-on's while it is off (``language_addon.py``)."""
    left_out = editions.languages_left_out()
    return tuple(language for language in LANGUAGES if language.code not in left_out)


def offered(code: str | None) -> str | None:
    """``code``, or English for a language this Fire doesn't offer now (a machine set to it, a choice from before)."""
    return DEFAULT_LANGUAGE if code in editions.languages_left_out() else code


#: Portuguese is one language. A chat stored as pt-PT or pt-BR during the day the two were split
#: is read as "pt" (``ChatSpeech._load``).
SPLIT = ("pt-PT", "pt-BR")

#: The chat's language -> Kokoro's phonemizer for it (voice.speaker's enabled lang codes; English: American, unless
#: the voice is British, in which case its own). Kokoro speaks no other language.
KOKORO_SPEAKS = {"en": "a", "es": "e", "fr": "f", "hi": "h", "it": "i", "pt": "p"}

# ── the ears ────────────────────────────────────────────────────────────────

#: Nemotron Unified ASR 0.6B (v1's default ears): its 25 European languages, of the ones here. Swedish (9.4% on the test
#: clips) stays for a Mac without Whisper; Danish (77%), Norwegian and Malay come back as noise, so they are Whisper's.
UNIFIED_HEARS = frozenset({"en", "es", "fr", "it", "pt", "nl", "fi", "de", "el", "pl", "ru", "sv"})
#: Whisper large-v3-turbo: about 99 languages, every one here.
WHISPER_HEARS = frozenset(BY_CODE)
HEARS = {"unified": UNIFIED_HEARS, "whisper": WHISPER_HEARS, "parakeet": frozenset({"en"})}
#: The ears for a language the base box's can't hear (a box from before v1's ears).
MULTILINGUAL_EARS = "whisper"
#: v1's ears: the pair behind the Nemotron Unified box, the chat's language picking between them.
V1_EARS = ("unified", "whisper")
#: The chats Whisper hears for Unified: the languages Unified hears badly or not at all (the matrix).
WHISPER_FOR = frozenset({"sv", "da", "no", "ms"})


def v1_ears(language: str, installed: Callable[[str], bool] = lambda ears: True) -> str:
    """Which of v1's ears hear a chat in ``language``: Whisper for Swedish, Danish, Norwegian and Malay, and for a
    language Unified can't hear; Unified for every other. When that one isn't on this Mac, the other, if it hears the
    language; else the one named (its socket is refused with its "Download" line)."""
    want = "whisper" if language in WHISPER_FOR or language not in UNIFIED_HEARS else "unified"
    if installed(want):
        return want
    other = "unified" if want == "whisper" else "whisper"
    return other if language in HEARS[other] and installed(other) else want


#: A served box -> its ears.
EARS_OF = {
    "unified_pvad": "unified",
    "chatterbox_unified_pvad": "unified",
    "whisper_pvad": "whisper",
    "chatterbox_whisper_pvad": "whisper",
    "parakeet_unified_pvad": "parakeet",
    "chatterbox_parakeet_pvad": "parakeet",
}
#: (ears, engine) -> the box.
BOXES = {
    ("unified", "kokoro"): "unified_pvad",
    ("unified", "chatterbox"): "chatterbox_unified_pvad",
    ("whisper", "kokoro"): "whisper_pvad",
    ("whisper", "chatterbox"): "chatterbox_whisper_pvad",
    ("parakeet", "kokoro"): "parakeet_unified_pvad",
    ("parakeet", "chatterbox"): "chatterbox_parakeet_pvad",
}
#: The box behind each set of ears, for asking whether those ears are installed.
EARS_BOX = {"unified": "unified_pvad", "whisper": "whisper_pvad", "parakeet": "parakeet_unified_pvad"}
#: Any ears with any voice: each new engine on every set of ears, ``<engine>_<ears>_pvad``
#: (fire_engine/stacks/voiced.py), beside Kokoro's and Chatterbox's own ids, which stay.
for _engine in voice_engines.NEW:
    for _ears in EARS_BOX:
        EARS_OF[voice_engines.pair_id(_engine, _ears)] = _ears
        BOXES[(_ears, _engine)] = voice_engines.pair_id(_engine, _ears)

#: Boxes a stored pick may still name from before they were removed (Nemotron 3.5, the 30B): such a chat or setting
#: hears with Unified.
for _removed in ("nemotron_pvad_candidate", "chatterbox_nemotron_pvad", "nemotron_transcribe_pvad",
                 "chatterbox_nemotron_transcribe_pvad",
                 *(voice_engines.pair_id(_e, _n) for _e in voice_engines.NEW for _n in ("nemotron", "nemotron_transcribe"))):
    EARS_OF[_removed] = "unified"


#: A voice's sample, per language (the voice picker plays a voice from another language in the chat's language, so
#: its accent is heard). Kokoro's own languages keep their lines (chat_voices.PREVIEW_TEXT).
PREVIEW_LINES = {
    "de": "Hallo, ich bin dein Sprachassistent. Der Build ist durchgelaufen und der Pull Request ist bereit zur Prüfung.",
    "nl": "Hallo, ik ben je spraakassistent. De build is geslaagd en de pull request is klaar voor review.",
    "da": "Hej, jeg er din stemmeassistent. Buildet lykkedes, og pull requesten er klar til gennemgang.",
    "sv": "Hej, jag är din röstassistent. Bygget gick igenom och pull requesten är redo för granskning.",
    "no": "Hei, jeg er stemmeassistenten din. Byggingen gikk gjennom, og pull requesten er klar for gjennomgang.",
    "fi": "Hei, olen ääniavustajasi. Käännös onnistui, ja pull request on valmis tarkistettavaksi.",
    "pl": "Cześć, jestem twoim asystentem głosowym. Kompilacja się powiodła, a pull request jest gotowy do przeglądu.",
    "ru": "Привет, я твой голосовой помощник. Сборка прошла, и пул-реквест готов к проверке.",
    "el": "Γεια σου, είμαι ο φωνητικός σου βοηθός. Η μεταγλώττιση πέτυχε και το pull request είναι έτοιμο για έλεγχο.",
    "tr": "Merhaba, ben sesli asistanınım. Derleme başarılı oldu ve pull request incelemeye hazır.",
    "ar": "مرحبًا، أنا مساعدك الصوتي. نجح البناء وطلب الدمج جاهز للمراجعة.",
    "he": "שלום, אני העוזר הקולי שלך. הבנייה הצליחה ובקשת המיזוג מוכנה לבדיקה.",
    "ja": "こんにちは、音声アシスタントです。ビルドが成功し、プルリクエストのレビューの準備ができました。",
    "ko": "안녕하세요, 음성 비서입니다. 빌드가 성공했고 풀 리퀘스트를 검토할 준비가 되었습니다.",
    "zh": "你好，我是你的语音助手。构建已通过，拉取请求可以审阅了。",
    "ms": "Helo, saya pembantu suara anda. Binaan berjaya dan permintaan tarik sedia untuk disemak.",
    "sw": "Habari, mimi ni msaidizi wako wa sauti. Ujenzi umefaulu na ombi la kuvuta liko tayari kukaguliwa.",
}


def preview_line(language: str) -> str:
    from fire_engine.chat_voices import PREVIEW_TEXT

    own = next((text for locale, text in PREVIEW_TEXT.items() if locale.split("-")[0] == language), None)
    return own or PREVIEW_LINES.get(language) or PREVIEW_TEXT["en-US"]


def _default_pipeline() -> str:
    from fire_engine.stacks import DEFAULT

    return DEFAULT


def pipeline_for(base: str | None, language: str, engine: str) -> str:
    """The box a chat speaks on: the base box's ears if they hear its language (else Whisper's), with its engine; on
    v1's box, Unified or Whisper by the language (``v1_ears``). A base with ears of its own (GPT Realtime) or one not
    served is left as asked."""
    base = (base or _default_pipeline()).strip().lower()
    ears = EARS_OF.get(base)
    if ears is None:
        return base
    if ears == "unified" or (ears == "parakeet" and language not in HEARS["parakeet"]):
        ears = v1_ears(language)
    elif language not in HEARS[ears]:
        ears = MULTILINGUAL_EARS if language in HEARS[MULTILINGUAL_EARS] else ears
    return BOXES[(ears, engine if engine in ENGINES else "kokoro")]


def engine_of(voice_id: str | None) -> str:
    """The engine a voice id belongs to, by its prefix (fire_engine/voice_engines.py); Kokoro's has none."""
    return voice_engines.engine_of(voice_id)


def kokoro_language(voice_id: str) -> str | None:
    """The language a Kokoro voice is recorded in ("en" for both American and British), or None if it isn't one."""
    from voice.speaker import VOICE_SPECS

    spec = VOICE_SPECS.get(voice_id)
    return spec.locale.split("-")[0] if spec is not None else None


def voice_language(voice_id: str | None) -> str | None:
    if voice_engines.engine_of(voice_id) in voice_engines.NEW:
        return voice_engines.voice_language(voice_id)
    if chatterbox.is_chatterbox(voice_id):
        return chatterbox.voice_language(voice_id)
    return kokoro_language(voice_id) if voice_id else None


def _recorded_in(row: dict) -> str | None:
    """The language of a catalog's row, as ``voice_language`` answers for its id, read from the row itself: looking each
    one up again goes through the whole catalog for every voice in it."""
    return row["locale"].split("-")[0] if row.get("locale") else voice_language(row["id"])


def kokoro_lang_code(language: str | None, voice_id: str | None) -> str | None:
    """Kokoro's phonemizer for a phrase in ``language`` spoken in ``voice_id``: None when the voice was recorded in
    that language (it speaks as Fire's does), else the language's own (the voice's accent). None for a language Kokoro
    can't speak."""
    if not language or kokoro_language(voice_id or "") == language:
        return None
    return KOKORO_SPEAKS.get(language)


def can_speak(engine: str, language: str) -> bool:
    if engine in voice_engines.NEW:
        return voice_engines.can_speak(engine, language)
    if engine == "chatterbox":
        return language in chatterbox.speaks()
    return language in KOKORO_SPEAKS


@dataclass(frozen=True)
class Effective:
    language: str
    voice: str
    engine: str
    pipeline: str
    #: True when the voice is the chat's own pick, not the default's.
    own: bool


def _engine_available(engine: str) -> bool:
    if engine in voice_engines.NEW:
        return voice_engines.ENGINES[engine].availability()[0]
    if engine == "chatterbox":
        return chatterbox.availability()[0]
    from fire_engine.boxes.receipts import boxes_ready  # Kokoro's voice box (fire_engine/boxes)

    return boxes_ready([engine])[0] if engine == "kokoro" else True


def _meanwhile() -> tuple[str, ...]:
    """The voices that speak while the box's can't: the small ones, in the downloads' order (boxes/tiers.json)."""
    from fire_engine.boxes import tiers

    small = tuple(e for e in tiers.data().get("small", ()) if e in ENGINES)
    return small or ("kokoro",)


def _engine_reason(engine: str) -> str | None:
    """The engine's own line for why it can't speak here (``no_voice_line``, a missing download), or None."""
    found = voice_engines.ENGINES.get(engine)
    return found.availability()[1] if found is not None else None


def _box_downloads() -> list[dict]:
    from fire_engine.boxes.routes import downloads

    return downloads().list()


def _ears_installed(ears: str) -> bool:
    from fire_engine.stacks import STACKS

    stack = STACKS.get(EARS_BOX.get(ears, ""))
    return stack is not None and stack.availability(voice=False)[0]


class _Cached:
    """A check that touches the disk, asked again at most every ``ttl`` seconds (it runs per phrase)."""

    def __init__(self, check: Callable[[str], bool], ttl: float = 10.0) -> None:
        self._check, self._ttl, self._seen = check, ttl, {}

    def __call__(self, key: str) -> bool:
        now = time.monotonic()
        hit = self._seen.get(key)
        if hit is None or now - hit[1] > self._ttl:
            hit = (bool(self._check(key)), now)
            self._seen[key] = hit
        return hit[0]

    def forget(self) -> None:
        """Ask the disk again next time (a box was just removed, or arrived)."""
        self._seen.clear()


class ChatSpeech:
    """Each chat's language and engine, the default's, and what follows from them (see the module's notes)."""

    state_file = STATE_FILE

    def __init__(self, stores: dict[str, ChatVoices], state_root: Path | str | None = None, *,
                 available: Callable[[str], bool] | None = None, hears: Callable[[str], bool] | None = None,
                 why: Callable[[str], str | None] | None = None,
                 downloads: Callable[[], list[dict]] | None = None) -> None:
        self.stores = stores
        self.state_root = Path(state_root) if state_root is not None else stores["kokoro"].state_root
        self._path = self.state_root / self.state_file
        self._lock = threading.Lock()
        #: Is an engine installed here (Chatterbox may not be)? Are a recogniser's ears?
        self._available = available or _Cached(lambda engine: _engine_available(engine))
        self._hears = hears or _Cached(lambda ears: _ears_installed(ears))
        #: Why an engine can't speak here (its own line), and the voice-box downloads (``fire_engine/boxes/routes.py``).
        self._why = why or (lambda engine: _engine_reason(engine))
        self._downloads = downloads or (lambda: _box_downloads())
        self._state = self._load()
        #: Called after every pick (each door's app: swap its live socket's box if its chat's changed).
        self._listeners: list = []

    def subscribe(self, listener) -> None:
        """``listener()``, a coroutine function, runs after every pick (``notify``)."""
        self._listeners.append(listener)

    async def boxes_changed(self) -> None:
        """A box was removed from this machine, or the language add-on changed: ask the disk again at once (not after the
        cache's seconds), so the next phrase of a chat whose voice was in it goes to an installed voice, and tell the
        pages."""
        for check in (self._available, getattr(self, "_hears", None)):
            forget = getattr(check, "forget", None)
            if forget is not None:
                forget()
        await self.notify()

    async def notify(self) -> None:
        for listener in list(self._listeners):
            try:
                await listener()
            except Exception:
                logger.exception("chat speech: a listener failed")

    # ── persistence ────────────────────────────────────────────────────────

    def _load(self) -> dict:
        try:
            raw = json.loads(self._path.read_text())
        except FileNotFoundError:
            raw = {}
        except (OSError, ValueError):
            logger.warning("chat speech: %s is unreadable; every chat starts from the default", self._path)
            raw = {}
        raw = raw if isinstance(raw, dict) else {}
        default = raw.get("default") if isinstance(raw.get("default"), dict) else {}
        chats = raw.get("chats") if isinstance(raw.get("chats"), dict) else {}
        for entry in [default, *[v for v in chats.values() if isinstance(v, dict)]]:
            if entry.get("language") in SPLIT:
                entry["language"] = "pt"
        return {"default": self._clean(default),
                "chats": {str(k): self._clean(v) for k, v in chats.items() if isinstance(v, dict) and self._clean(v)}}

    @staticmethod
    def _clean(entry: dict) -> dict:
        out = {}
        if entry.get("language") in BY_CODE:
            out["language"] = entry["language"]
        if entry.get("engine") in ENGINES:
            out["engine"] = entry["engine"]
        if isinstance(entry.get("voice"), str):
            out["voice"] = entry["voice"]
        return out

    def _save(self) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self._path.with_name(self._path.name + ".tmp")
        tmp.write_text(json.dumps(self._state, indent=1, sort_keys=True))
        os.replace(tmp, self._path)

    def _chat(self, session_id: str) -> dict:
        return self._state["chats"].get(session_id, {})

    def _set_chat(self, session_id: str, **fields) -> None:
        entry = dict(self._chat(session_id))
        for key, value in fields.items():
            if value is None:
                entry.pop(key, None)
            else:
                entry[key] = value
        if entry:
            self._state["chats"][session_id] = entry
        else:
            self._state["chats"].pop(session_id, None)

    # ── what is on offer ───────────────────────────────────────────────────

    @staticmethod
    def box_engine(base: str | None) -> str | None:
        """The engine of the box chosen in Voice settings, when it is a Kokoro or Chatterbox box. That box
        wins for every chat, ears and voice alike, or a pick of Chatterbox still speaks Kokoro. A chat's
        voice resolves inside it."""
        from fire_engine.stacks import voice_engine_of

        box = (base or _default_pipeline()).strip().lower()
        return voice_engine_of(box) if box in EARS_OF else None

    def engines(self, base: str | None = None) -> list[str]:
        """The engines installed here; with a box (``base``), only the box's and the one that stands in for it
        (``STANDS_IN``), and none while the box can't speak (never every other engine's)."""
        installed = [engine for engine in ENGINES if engine in self.stores and self._available(engine)]
        box = self.box_engine(base) if base is not None else None
        if box is None:
            return installed
        return [e for e in (box, STANDS_IN.get(box)) if e in installed] if box in installed else []

    def _listed(self, base: str | None) -> list[str]:
        """The engines whose languages the chip offers: the box's, even before it can speak; else every installed one."""
        box = self.box_engine(base) if base is not None else None
        if box is not None and box in self.stores:
            return [box, *(e for e in (STANDS_IN.get(box),) if e in self.stores and self._available(e))]
        return self.engines(base)

    def _speakers(self, engines: list[str], language: str, base: str | None) -> list[str]:
        """Those of ``engines`` that speak a language: on a box, its own engine, or the one that stands in for it."""
        speaking = [engine for engine in engines if can_speak(engine, language)]
        return speaking[:1] if base is not None and self.box_engine(base) is not None else speaking

    def voices(self, base: str | None = None) -> list[dict]:
        """Every voice this install can speak (with a box: the box's engine's), each with its language (``lang``) and
        its engine, in its catalog's order."""
        rows = []
        engines = self.engines(base)
        # Asked once for the whole list, never for each voice in it.
        left_out = editions.languages_left_out()
        speakers: dict[str, list[str]] = {}
        for engine in engines:
            catalog = self.stores[engine].catalog()
            own = {row["id"] for row in catalog if chatterbox.is_own(row["id"])}
            if engine == "chatterbox":  # the user's own by the name they see, then ours in their order
                catalog = sorted(catalog, key=lambda row: (row["id"] not in own,
                                                           row["name"].casefold() if row["id"] in own else ""))
            for row in catalog:
                lang = _recorded_in(row) or DEFAULT_LANGUAGE
                if lang in left_out and lang != DEFAULT_LANGUAGE:
                    continue
                if lang not in speakers:
                    speakers[lang] = self._speakers(engines, lang, base)
                if engine not in speakers[lang] and row["id"] not in own and lang in chatterbox.SPEAKS:
                    continue  # it stands in for the box's engine only where that one has no voice of ours
                rows.append({**row, "lang": lang, "engine": engine, "clones": voice_engines.clones(engine),
                             "language": BY_CODE[lang].name if lang in BY_CODE else row.get("language", "")})
        return rows

    def languages(self, base: str | None = None, voices: list[dict] | None = None) -> list[dict]:
        """The languages a chat can be in here: those an installed recogniser hears. ``voices``: how many voices are
        recorded in it; ``engines``: which engines can speak it (with a box: the box's), none while Fire has no voice for
        it: the picker says so, and its replies are text. A caller that has the box's voices already gives them."""
        voices = self.voices(base) if voices is None else voices
        engines = self._listed(base)
        heard = self._heard_on(base)
        rows = []
        for language in offered_languages():
            if language.code != DEFAULT_LANGUAGE and not heard(language.code):
                continue
            rows.append({"code": language.code, "name": language.name, "native": language.native,
                         "voices": sum(1 for v in voices if v["lang"] == language.code), "engines": self._speakers(engines, language.code, base)})
        return rows

    def _heard_on(self, base: str | None) -> Callable[[str], bool]:
        """Whether a language (not English, which is always offered) is heard on the box: on v1's box or Parakeet's, by
        Unified or Whisper, whichever is here; on Whisper's, by Whisper; on a box from before, by Whisper."""
        ears = EARS_OF.get((base or _default_pipeline()).strip().lower())
        if ears in (*V1_EARS, "parakeet"):
            pair = V1_EARS if ears in ("unified", "parakeet") else (ears,)
            return lambda code: any(code in HEARS[e] and self._hears(e) for e in pair)
        elsewhere = self._hears(MULTILINGUAL_EARS)
        return lambda code: elsewhere

    def _routed(self, box: str, language: str, engine: str) -> str:
        """The box a chat on ``box`` hears through: on v1's box, Unified or Whisper by its language; on Parakeet's,
        Parakeet for English while it is here and v1's ears for every other language; else the box."""
        ears = EARS_OF.get(box)
        if ears == "parakeet" and language in HEARS["parakeet"] and self._hears("parakeet"):
            return BOXES[(ears, engine)] if engine in ENGINES else box
        if ears not in ("unified", "parakeet"):
            return BOXES[(ears, engine)] if engine in ENGINES else box
        return BOXES[(v1_ears(language, self._hears), engine if engine in ENGINES else "kokoro")]

    def _offered(self, language: str, base: str | None = None) -> bool:
        return any(row["code"] == language for row in self.languages(base))

    # ── what a chat speaks in ──────────────────────────────────────────────

    def default_engine(self, base: str | None) -> str:
        """The box's engine (it wins); for a box of its own kind (GPT Realtime), "All chats"' engine, else Kokoro."""
        from fire_engine.stacks import voice_engine_of

        engine = self.box_engine(base) or self._state["default"].get("engine") or voice_engine_of(base or _default_pipeline())
        if self._available(engine):
            return engine
        # Meanwhile, the first small voice that is here (Kitten, which the first launch brings, then Kokoro).
        speaking = next((e for e in _meanwhile() if e in self.stores and self._available(e)), None)
        return speaking or self._nothing_speaks(engine)

    def _nothing_speaks(self, engine: str) -> str:
        """The engine of a chat while no voice is here: Kokoro where this edition has it, else the box's own (or the
        first small one), so what the user reads is that voice's own line, its download."""
        if editions.allows_box("kokoro"):
            return "kokoro"
        return next((e for e in (engine, *_meanwhile()) if e in self.stores and editions.allows_box(e)), "kokoro")

    def engine_for(self, base: str | None, language: str) -> str:
        """The engine that speaks a language on a box: the box's, or the one that stands in for it."""
        engine = self.default_engine(base)
        other = STANDS_IN.get(engine)
        if (other in self.stores and not can_speak(engine, language) and can_speak(other, language)
                and self._available(other)):
            return other
        return engine

    def default_language(self) -> str:
        """The chats' language: the user's choice ("All chats"), else the system's first language Fire knows, else
        English."""
        return offered(self._state["default"].get("language")) or system_language()

    def language_for(self, session_id: str | None) -> str:
        return (offered(self._chat(session_id).get("language")) if session_id else None) or self.default_language()

    def _first_recorded_in(self, language: str, order: list[str]) -> tuple[str, str] | None:
        for engine in order:
            for row in self.stores[engine].catalog():
                if _recorded_in(row) == language and not chatterbox.is_added(row["id"]):
                    return row["id"], engine
        return None

    def _named(self, entry: dict, language: str, base: str | None) -> tuple[str, str] | None:
        """(voice, engine) picked by name in a language Chatterbox has none of ours in, while its box speaks and the voice
        is here."""
        voice = entry.get("voice")
        if not voice or self.box_engine(base) is None or self.default_engine(base) != "chatterbox":
            return None
        engine = engine_of(voice)
        here = engine in self.stores and self._available(engine) and voice in self.stores[engine].pool()
        return (voice, engine) if here and voice_language(voice) == language else None

    def default_voice(self, language: str, base: str | None) -> tuple[str, str]:
        """(voice, engine) for a chat in ``language`` with no voice of its own: the default voice if it was recorded in
        that language; else the first voice recorded in it (the default engine's first); else the default voice of an
        engine that speaks it (with its accent: no voice is recorded in it here); else no voice ("")."""
        named = self._named(self._state["default"], language, base)
        if named is not None:
            return named
        engine = self.engine_for(base, language)
        order = [engine, *[e for e in self.engines(base) if e != engine]]
        voice = self.stores[engine].default_voice()
        if voice_language(voice) == language:
            return voice, engine
        found = self._first_recorded_in(language, order)
        if found is not None:
            return found
        for candidate in order:
            if can_speak(candidate, language):
                return self.stores[candidate].default_voice(), candidate
        return "", engine

    def _own_recording(self, session_id: str | None, language: str) -> str | None:
        """The user's own recording this chat was given, when it speaks the chat's language or was picked for it."""
        voice = self.stores["chatterbox"].get(session_id) if session_id and "chatterbox" in self.stores else None
        if not chatterbox.is_own(voice) or self._chat(session_id).get("engine") not in (None, "chatterbox"):
            return None
        return voice if "language" in self._chat(session_id) or voice_language(voice) == language else None

    def effective(self, session_id: str | None, base: str | None) -> Effective:
        language = self.language_for(session_id)
        box = (base or _default_pipeline()).strip().lower()
        named = self._named(self._chat(session_id), language, base) if session_id else None
        if named is not None:
            return Effective(language, *named, self._routed(box, language, named[1]), True)
        picked_engine = self._chat(session_id).get("engine") if session_id else None
        recording = self._own_recording(session_id, language)
        if self.box_engine(base) is not None:
            # The box wins: its own ears and engine (on v1's box, its ears by the chat's language). The chat's voice
            # counts only if it is that engine's.
            engine = self.engine_for(base, language)
            if recording and self.default_engine(base) == "chatterbox":
                engine = "chatterbox"  # no other engine stands in for a voice the user gave this chat
            pipeline = self._routed((base or _default_pipeline()).strip().lower(), language, engine)
            mine = picked_engine in (None, engine, self.default_engine(base))
        else:
            engine = picked_engine or self.default_engine(base)
            pipeline = pipeline_for(base, language, engine)
            mine = True
        own = self.stores[engine].get(session_id) if mine and session_id and self._available(engine) else None
        if own is None and mine and session_id and engine == STANDS_IN["chatterbox"] and "chatterbox" in self.stores:
            moved = chatterbox.replacement(self.stores["chatterbox"]._voices.get(session_id))  # its recording is gone
            own = moved if moved in self.stores[engine].pool() else None
        # An own pick from before the picker (no language of its own) only speaks a chat in its own language.
        pinned = bool(session_id) and "language" in self._chat(session_id)
        pinned = pinned and picked_engine in (None, engine)  # nor does one the stand-in keeps from its own box
        if own is not None and (own == recording or can_speak(engine, language)) and (pinned or voice_language(own) == language):
            return Effective(language, own, engine, pipeline, True)
        voice, engine = self.default_voice(language, base)
        if (voice, engine) == self._named(self._state["default"], language, base):
            pipeline = self._routed(box, language, engine)
        return Effective(language, voice, engine, pipeline if self.box_engine(base) else pipeline_for(base, language, engine), False)

    def voice_for(self, session_id: str | None, base: str | None) -> str:
        return self.effective(session_id, base).voice

    # ── the picker ─────────────────────────────────────────────────────────

    def _voice_row(self, voice_id: str) -> dict | None:
        return next((v for v in self.voices() if v["id"] == voice_id), None)

    def copy_chat_voice(self, source: str, destination: str) -> None:
        """Carry explicit voices to a new chat, preserving its source's engine/language pins if present."""
        with self._lock:
            copied = False
            for store in self.stores.values():
                voice = store.get(source)
                if voice is not None:
                    store.set(destination, voice)
                    copied = True
            pins = self._chat(source)
            if copied and pins:
                self._set_chat(destination, **pins)
                self._save()

    def choose(self, session_id: str, scope: str, *, base: str | None = None, **change) -> None:
        """One pick: ``scope`` "chat" (this chat) or "all" (the default); ``language=<code>`` and/or ``voice=<id>``
        (``voice=None`` under "chat" returns the chat to the default voice). Raises UnknownLanguage / UnknownVoice."""
        if scope not in ("chat", "all"):
            raise ValueError("scope is 'chat' or 'all'")
        with self._lock:
            if "language" in change:
                language = change["language"]
                if language not in BY_CODE or not self._offered(language, base):
                    raise UnknownLanguage(f"{language!r} is not a language this install can hear and speak")
                self._choose_language(session_id, scope, language, base)
            if "voice" in change:
                self._choose_voice(session_id, scope, change["voice"], base)
            self._save()

    def _choose_language(self, session_id: str, scope: str, language: str, base: str | None) -> None:
        # The language is just the language (language, voice boxes and voices are three separate
        # things): a pick changes no voice and no box. A chat with no voice of its own still speaks one recorded in it.
        if scope == "all":
            self._state["default"]["language"] = language
            return
        self._set_chat(session_id, language=language)

    def _choose_voice(self, session_id: str, scope: str, voice: str | None, base: str | None) -> None:
        if voice is None:
            if scope == "all":
                raise UnknownVoice("All chats needs a voice")
            for engine in [e for e in ENGINES if e in self.stores]:
                self.stores[engine].set(session_id, None)
            self._set_chat(session_id, engine=None, voice=None)
            return
        row = self._voice_row(voice)
        language = self.default_language() if scope == "all" else self.language_for(session_id)
        if row is None or not (can_speak(row["engine"], language) or row["lang"] == language):
            raise UnknownVoice(f"{voice!r} is not a voice this install can speak in {language!r}")
        engine = row["engine"]
        # A voice of the engine that stands in for the box's leaves the chat (or every chat) on the box's.
        box = self.default_engine(base)
        speaker = box if STANDS_IN.get(box) == engine and self.engine_for(base, language) == engine else engine
        named = voice if box == "chatterbox" and row["lang"] == language not in chatterbox.SPEAKS else None
        if scope == "all":
            self.stores[engine].set_default(voice)
            self._state["default"]["engine"] = speaker
            self._state["default"].pop("voice", None)
            if named:
                self._state["default"]["voice"] = named
        else:
            # The chat keeps its pick, and the language it was picked in.
            self.stores[engine].set(session_id, voice)
            self._set_chat(session_id, engine=speaker, language=language, voice=named)

    def waiting(self, session_id: str | None, base: str | None) -> dict | None:
        """The box can't speak yet: which box, why (its engine's own line), its download while one runs, and the voice
        that speaks meanwhile (None: no voice is here to speak). None when the box speaks, or has no engine of its own."""
        box = self.box_engine(base)
        if box is None or box not in self.stores or self._available(box):
            return None
        now = self.effective(session_id, base)
        speaking = None
        if now.voice and now.engine != box and self._available(now.engine):
            row = next((r for r in self.stores[now.engine].catalog() if r["id"] == now.voice), None)
            speaking = {"engine": now.engine, "label": voice_engines.ENGINES[now.engine].label, "voice": now.voice,
                        "name": row["name"] if row else now.voice}
        try:
            download = next((d for d in self._downloads() if d.get("id") == box), None)
        except Exception:  # the queue is the routes'; a view never fails for it
            logger.exception("chat speech: the voice-box downloads couldn't be read")
            download = None
        return {"engine": box, "label": voice_engines.ENGINES[box].label, "reason": self._why(box),
                "download": download, "speaking": speaking}

    def view(self, session_id: str, base: str | None) -> dict:
        """What the picker shows: the chat's language and voice (and the box they make), its own picks, the
        default's, the languages on offer and the box's voices; ``waiting`` while the box can't speak."""
        base = base if base is not None else _default_pipeline()  # the box in use, as ``effective`` reads it
        now = self.effective(session_id, base)
        chat = self._chat(session_id)
        default_language = self.default_language()
        default_voice, default_engine = self.default_voice(default_language, base)
        fallback, _ = self.default_voice(now.language, base)
        voices = self.voices(base)
        return {
            "sessionId": session_id,
            "language": now.language,
            "voice": now.voice,
            "engine": now.engine,
            "pipeline": now.pipeline,
            "own": {"language": chat.get("language"), "voice": now.voice if now.own else None},
            "default": {"language": default_language, "voice": default_voice, "engine": default_engine},
            #: The voice this chat speaks with no voice of its own (the picker's "Default" row).
            "fallback": fallback,
            "languages": self.languages(base, voices),
            "voices": voices,
            #: The box can't speak yet: why, and which voice speaks meanwhile (None: it speaks).
            "waiting": self.waiting(session_id, base),
        }


class SpeechVoices:
    """What a voice pipeline reads per phrase (``MiniVoicePipeline.chat_voices``): the chat's voice now, from the
    picker's rules. ``get`` answers None for a chat on its engine's plain default, so that chat's phrases ask the
    stack for nothing and speak exactly as before."""

    def __init__(self, speech: ChatSpeech, base: str | None, engine: str | None = None) -> None:
        self.speech = speech
        self.base = base
        #: The engine of the box the pipeline speaks on now (the app updates it when the box is swapped).
        self.engine = engine or speech.default_engine(base)

    def get(self, session_id: str) -> str | None:
        now = self.speech.effective(session_id, self.base)
        plain = self.speech.stores[now.engine].default_voice()
        if not now.own and now.engine == self.engine and now.voice == plain and now.language == DEFAULT_LANGUAGE:
            return None
        return now.voice

    def effective(self, session_id: str) -> str:
        return self.speech.effective(session_id, self.base).voice

    def resolve(self, voice_id: str | None) -> str:
        """The voice the stack will speak ``voice_id`` in (None: its own engine's default), for the speech log."""
        if voice_id is None:
            return self.speech.stores[self.engine].resolve(None)
        if chatterbox.is_chatterbox(voice_id):
            return chatterbox.resolve(voice_id)
        engine = voice_engines.engine_of(voice_id)
        if engine in voice_engines.NEW and engine in self.speech.stores:
            return self.speech.stores[engine].resolve(voice_id)
        return self.speech.stores["kokoro"].resolve(voice_id)
