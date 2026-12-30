#!/usr/bin/env python3
"""Fire host worker entry: Chatterbox Multilingual V3 on a graphics card (Windows and Linux x64), through llama.cpp's own
libraries as its makers release them for Vulkan. It answers as ``chatterbox_worker.py`` does, on the same environment; what
it fails at, that one speaks (fire_engine/boxes/graphics.py).

Text becomes the model's numbers with Resemble's own code, as in today's voice: llama.cpp's has no steps for Japanese,
Chinese or Hebrew, and doesn't know 103 of the characters. The model's own values are Fire's in every voice of this engine:
guidance 0.5, temperature 0.8, repetition penalty 1.2, min_p 0.05.

The structures below are those of the one version Fire pins (boxes/recipes/graphics/chatterbox.json): another version needs
them compared with its llama.h, mtmd.h and gguf.h.
"""
from __future__ import annotations

import ctypes as C
import math
import os
import sys
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[1]
if str(ENGINE) not in sys.path:
    sys.path.insert(0, str(ENGINE))

import numpy as np  # noqa: E402

PTR, INT, FLOAT, BOOL, SIZE, UINT, STR = C.c_void_p, C.c_int32, C.c_float, C.c_bool, C.c_size_t, C.c_uint32, C.c_char_p


def _struct(name: str, *fields: tuple[str, object]) -> type[C.Structure]:
    """Each field: its names and their one type."""
    return type(name, (C.Structure,), {"_fields_": [(one, kind) for names, kind in fields for one in names.split()]})


ModelParams = _struct("llama_model_params", ("devices overrides", PTR), ("n_gpu_layers split_mode load_mode lazy_mode main_gpu", INT),
                      ("tensor_split progress progress_data kv", PTR), ("vocab_only check_tensors use_extra_bufts no_host no_alloc load_mtp", BOOL))
ContextParams = _struct("llama_context_params", ("n_ctx n_batch n_ubatch n_seq_max n_rs_seq n_outputs_max n_outputs_max_per_seq", UINT),
                        ("n_threads n_threads_batch ctx_type rope pooling attention flash", INT),
                        ("rope_base rope_scale yarn_ext yarn_attn yarn_fast yarn_slow", FLOAT), ("yarn_orig", UINT), ("eval eval_data", PTR),
                        ("type_k type_v", INT), ("moe", SIZE), ("moe_share", FLOAT), ("abort abort_data", PTR),
                        ("embeddings offload_kqv no_perf op_offload swa_full kv_unified", BOOL), ("samplers", PTR), ("n_samplers", SIZE), ("other", PTR))
Batch = _struct("llama_batch", ("n", INT), ("token embd pos n_seq seq logits", PTR))
SpeechParams = _struct("mtmd_context_params", ("use_gpu", BOOL), ("device", PTR), ("timings", BOOL), ("threads", INT), ("image_marker media_marker", STR),
                       ("flash", INT), ("warmup", BOOL), ("image_min image_max", INT), ("eval eval_data", PTR), ("batch_max", INT), ("progress progress_data", PTR))
Text = _struct("mtmd_input_text", ("text", STR), ("size", SIZE), ("special parse", BOOL))
SoundParams = _struct("mtmd_gen_state_params", ("seed", UINT))
SoundIn = _struct("mtmd_gen_inp", ("type code0", INT), ("embd", PTR), ("top_k", INT), ("top_p temp penalty", FLOAT), ("penalty_n", INT), ("codes", PTR),
                  ("n_codes", SIZE), ("feats", PTR), ("n_feats", SIZE), ("speed", FLOAT), ("state", PTR), ("state_size", SIZE), ("n_past n_steps", INT), ("cfg", FLOAT))
SoundOut = _struct("mtmd_gen_out", ("codes", PTR), ("n_codes", SIZE), ("feats", PTR), ("n_feats", SIZE), ("embd", PTR), ("eos", BOOL), ("audio", PTR), ("n", SIZE))
FileParams = _struct("gguf_init_params", ("no_alloc", BOOL), ("context", PTR))

SAY = C.CFUNCTYPE(None, INT, STR, PTR)
#: What Fire calls: library, function, what it returns, what it takes.
CALLS = (
    ("ggml-base", "gguf_init_from_file", PTR, STR, FileParams), ("ggml-base", "gguf_free", None, PTR),
    ("ggml-base", "gguf_find_tensor", C.c_int64, PTR, STR), ("ggml-base", "gguf_get_tensor_type", INT, PTR, C.c_int64),
    ("ggml-base", "gguf_get_data_offset", SIZE, PTR), ("ggml-base", "gguf_get_tensor_offset", SIZE, PTR, C.c_int64),
    ("ggml-base", "ggml_backend_dev_name", STR, PTR), ("ggml-base", "ggml_backend_dev_description", STR, PTR), ("ggml", "ggml_backend_dev_by_type", PTR, INT),
    ("ggml", "ggml_backend_load_all_from_path", None, STR), ("llama", "llama_log_set", None, SAY, PTR), ("mtmd", "mtmd_helper_log_set", None, SAY, PTR),
    ("llama", "llama_model_default_params", ModelParams), ("llama", "llama_context_default_params", ContextParams),
    ("llama", "llama_model_load_from_file", PTR, STR, ModelParams), ("llama", "llama_init_from_model", PTR, PTR, ContextParams),
    ("llama", "llama_model_get_vocab", PTR, PTR), ("llama", "llama_vocab_n_tokens", INT, PTR),
    ("llama", "llama_get_memory", PTR, PTR), ("llama", "llama_memory_clear", None, PTR, BOOL),
    ("llama", "llama_decode", INT, PTR, Batch), ("llama", "llama_get_logits_ith", C.POINTER(FLOAT), PTR, INT),
    ("mtmd", "mtmd_context_params_default", SpeechParams), ("mtmd", "mtmd_init_from_file", PTR, STR, PTR, SpeechParams),
    ("mtmd", "mtmd_default_marker", STR), ("mtmd", "mtmd_bitmap_init_from_audio", PTR, SIZE, PTR), ("mtmd", "mtmd_bitmap_free", None, PTR),
    ("mtmd", "mtmd_input_chunks_init", PTR), ("mtmd", "mtmd_input_chunks_free", None, PTR), ("mtmd", "mtmd_input_chunks_size", SIZE, PTR),
    ("mtmd", "mtmd_input_chunks_get", PTR, PTR, SIZE), ("mtmd", "mtmd_input_chunk_get_type", INT, PTR), ("mtmd", "mtmd_input_chunk_get_n_tokens", SIZE, PTR),
    ("mtmd", "mtmd_tokenize", INT, PTR, PTR, C.POINTER(Text), C.POINTER(PTR), SIZE), ("mtmd", "mtmd_encode_chunk", INT, PTR, PTR),
    ("mtmd", "mtmd_get_output_embd", C.POINTER(FLOAT), PTR), ("mtmd", "mtmd_gen_audio_read_tensor", SIZE, PTR, STR, PTR, SIZE),
    ("mtmd", "mtmd_gen_state_init", PTR, PTR, SoundParams), ("mtmd", "mtmd_gen_state_free", None, PTR), ("mtmd", "mtmd_gen_state_set_ref", INT, PTR, PTR),
    ("mtmd", "mtmd_gen_inp_default", SoundIn, PTR), ("mtmd", "mtmd_gen_audio_process", INT, PTR, PTR, C.POINTER(SoundIn), C.POINTER(SoundOut)),
)
AUDIO_CHUNK, MAKE_SOUND, Q8_0, ERROR = 2, 1, 8, 4  # mtmd.h, mtmd.h, ggml.h, ggml.h
#: The model: the width of its rows, where its sound pieces begin after its letters, how many there are, and its marks.
WIDTH, SOUNDS, PIECES, BEGIN_TEXT, END_TEXT, BEGIN, END = 1024, 2454, 8194, 255, 0, 6561, 6562
GUIDANCE, TEMPERATURE, PENALTY, MIN_P = 0.5, 0.8, 1.2, 0.05
RATE, REF_RATE, PIECES_PER_SECOND = 24_000, 16_000, 25
#: The voice, 250 letters and 40 seconds of sound, twice.
ROOM = 4096
#: llama.cpp's word for a seed of its own.
ANY_SEED = 0xFFFFFFFF


class Library:
    """llama.cpp's libraries, with the calls above. ``paths``: ggml's base, ggml, llama and mtmd, each needing those before it."""

    def __init__(self, paths: list[Path]) -> None:
        # PyTorch, which comes along with today's text steps, brings an OpenMP of its own, and on Windows the second one of a
        # program ends it unless told that it may stay. PyTorch makes no sums here, so the two never work at once.
        os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")
        files = dict(zip(("ggml-base", "ggml", "llama", "mtmd"), (C.CDLL(str(path), mode=C.RTLD_GLOBAL) for path in paths), strict=True))
        for library, name, gives, *takes in CALLS:
            call = getattr(files[library], name)
            call.restype, call.argtypes = gives, takes
            setattr(self, name, call)
        self._say = SAY(lambda level, text, _: level == ERROR and sys.stderr.write(text.decode(errors="replace")))
        self.llama_log_set(self._say, None)
        self.mtmd_helper_log_set(self._say, None)
        self.ggml_backend_load_all_from_path(os.fsencode(paths[0].parent))


def _made(what, name: str):
    if not what:
        raise RuntimeError(f"the graphics card did not take {name}")
    return what


def _rows(library: Library, file: Path) -> np.ndarray:
    """The model's row for every letter and every piece of sound: the positions are added to them here, not in llama.cpp."""
    head = _made(library.gguf_init_from_file(os.fsencode(file), FileParams(True, None)), "the model")
    try:
        at = library.gguf_find_tensor(head, b"token_embd.weight")
        if at < 0 or library.gguf_get_tensor_type(head, at) != Q8_0:
            raise RuntimeError(f"{file.name} is not the model Fire pins")
        start = library.gguf_get_data_offset(head) + library.gguf_get_tensor_offset(head, at)
    finally:
        library.gguf_free(head)
    blocks = np.fromfile(file, np.dtype([("scale", "<f2"), ("value", "i1", 32)]), (SOUNDS + PIECES) * WIDTH // 32, offset=start)
    return (blocks["scale"].astype(np.float32)[:, None] * blocks["value"]).reshape(-1, WIDTH)


def recording(path: str) -> np.ndarray:
    """A voice's recording as the model takes it. By its whole spectrum: a filter that starts to close under 8 kHz makes the
    voice duller, because llama.cpp makes the voice's highest band from this."""
    import librosa
    from scipy.signal import resample
    sound, _ = librosa.load(path, sr=RATE)
    whole = len(sound) // 3 * 3
    return np.ascontiguousarray(resample(sound[:whole], whole * REF_RATE // RATE), np.float32)


def letters(folder: Path):
    """Text to the model's numbers, with today's own code and files (``desktop_speech.Chatterbox``)."""
    from chatterbox.models.tokenizers.tokenizer import ChineseCangjieConverter, MTLTokenizer, Tokenizer
    from chatterbox.mtl_tts import punc_norm

    class Letters(MTLTokenizer):
        def __init__(self):
            self.tokenizer = Tokenizer.from_file(str(folder / "grapheme_mtl_merged_expanded_v1.json"))
            self.cangjie_converter = ChineseCangjieConverter(model_dir=folder.parents[2])
            self.check_vocabset_sot_eot()

    known = Letters()
    return lambda text, lang: known.encode(punc_norm(text), language_id=lang)


class Chatterbox:
    def __init__(self, library: Library, model: Path, sound: Path, device, letters) -> None:
        self.library, self.letters = library, letters
        self.rows = _rows(library, model)
        self._devices = (PTR * 2)(device, None)
        about = library.llama_model_default_params()
        about.devices, about.n_gpu_layers = C.cast(self._devices, PTR), -1
        self.model = _made(library.llama_model_load_from_file(os.fsencode(model), about), "the voice's model")
        if library.llama_vocab_n_tokens(library.llama_model_get_vocab(self.model)) != SOUNDS + PIECES:
            raise RuntimeError(f"{model.name} is not the model Fire pins")
        room = library.llama_context_default_params()
        room.n_ctx, room.n_batch, room.n_ubatch, room.n_seq_max, room.embeddings, room.kv_unified = ROOM, 1024, 1024, 2, True, True
        self.context = _made(library.llama_init_from_model(self.model, room), "the voice's memory")
        about = library.mtmd_context_params_default()
        about.use_gpu, about.device, about.warmup = True, device, True
        self.sound = _made(library.mtmd_init_from_file(os.fsencode(sound), self.model, about), "the sound's model")
        self.text_places, self.sound_places = (self._table(name) for name in (b"a.gen.t3.text_pos_emb", b"a.gen.t3.speech_pos_emb"))
        self.voices: dict[str, tuple] = {}
        self.chance = np.random.default_rng()

    def _table(self, name: bytes) -> np.ndarray:
        values = np.zeros(self.library.mtmd_gen_audio_read_tensor(self.sound, name, None, 0), np.float32)
        self.library.mtmd_gen_audio_read_tensor(self.sound, name, values.ctypes.data, values.size)
        return values.reshape(-1, WIDTH)

    def voice(self, ref: str) -> tuple[np.ndarray, int]:
        """What the model needs to know of a recording, made once for the file as it is now."""
        at = os.stat(ref)
        stamp, found = (at.st_mtime_ns, at.st_size), self.voices.get(ref)
        if found and found[0] == stamp:
            return found[1:]
        library, pcm = self.library, recording(ref)
        marker = library.mtmd_default_marker()
        chunks = library.mtmd_input_chunks_init()
        clip = library.mtmd_bitmap_init_from_audio(len(pcm), pcm.ctypes.data)
        try:
            if library.mtmd_tokenize(self.sound, chunks, Text(marker, len(marker), False, True), (PTR * 1)(clip), 1):
                raise RuntimeError("the recording could not be read")
            every = [library.mtmd_input_chunks_get(chunks, n) for n in range(library.mtmd_input_chunks_size(chunks))]
            chunk = next(one for one in every if library.mtmd_input_chunk_get_type(one) == AUDIO_CHUNK)
            if library.mtmd_encode_chunk(self.sound, chunk):
                raise RuntimeError("the recording failed on the graphics card")
            rows = np.ctypeslib.as_array(library.mtmd_get_output_embd(self.sound), (library.mtmd_input_chunk_get_n_tokens(chunk), WIDTH)).copy()
            state = _made(library.mtmd_gen_state_init(self.sound, SoundParams(ANY_SEED)), "the voice")
            if library.mtmd_gen_state_set_ref(self.sound, state):
                raise RuntimeError("the recording gave no voice")
        finally:
            library.mtmd_bitmap_free(clip)
            library.mtmd_input_chunks_free(chunks)
        if found:
            library.mtmd_gen_state_free(found[2])
        self.voices[ref] = stamp, rows, state
        return rows, state

    def _next(self, rows: np.ndarray, at: int) -> np.ndarray:
        """How likely each piece of sound comes next. ``rows``: the same place with the text and without it, in one go."""
        count = rows.shape[1]
        embd = np.ascontiguousarray(rows, np.float32)
        places, ones = np.tile(np.arange(at, at + count, dtype=np.int32), 2), np.ones(2 * count, np.int32)
        which = np.array([0, 1], np.int32)
        sides = (PTR * (2 * count))(*[which.ctypes.data + 4 * (n >= count) for n in range(2 * count)])
        asked = np.zeros(2 * count, np.int8)
        asked[[count - 1, -1]] = 1
        if self.library.llama_decode(self.context, Batch(2 * count, None, embd.ctypes.data, places.ctypes.data, ones.ctypes.data,
                                                         C.cast(sides, PTR), asked.ctypes.data)):
            raise RuntimeError("the graphics card failed in the middle of a sentence")
        text, free = (np.ctypeslib.as_array(self.library.llama_get_logits_ith(self.context, side), (SOUNDS + PIECES,))[SOUNDS:].astype(np.float64)
                      for side in (-2, -1))
        likely = text + GUIDANCE * (text - free)
        if not np.isfinite(likely).all():
            raise RuntimeError("the graphics card gave numbers that are none")
        return likely

    def pieces(self, voice: np.ndarray, text: str, lang: str, limit: int) -> list[int]:
        ids = np.array([BEGIN_TEXT, *self.letters(text, lang), END_TEXT])
        places = self.text_places[:len(ids)]
        begin = np.repeat((self.rows[SOUNDS + BEGIN] + self.sound_places[0])[None], 2, 0)
        rows = np.stack([np.concatenate([voice, said, begin]) for said in (self.rows[ids] + places, places)])
        self.library.llama_memory_clear(self.library.llama_get_memory(self.context), False)
        likely, at = self._next(rows, 0), rows.shape[1]
        used, out = np.zeros(PIECES, bool), []
        used[BEGIN] = True
        while len(out) < limit:
            likely = np.where(used, np.where(likely > 0, likely / PENALTY, likely * PENALTY), likely) / TEMPERATURE
            share = np.exp(likely - likely.max())
            share[share < MIN_P] = 0
            piece = int(self.chance.choice(PIECES, p=share / share.sum()))
            if piece == END:
                break
            used[piece] = True
            out.append(piece)
            row = self.rows[SOUNDS + piece] + self.sound_places[len(out)]
            likely, at = self._next(np.broadcast_to(row, (2, 1, WIDTH)), at), at + 1
        return out

    def render(self, text: str, ref: str, lang: str = "en", max_seconds: float | None = None) -> tuple[np.ndarray, int]:
        from chatterbox_worker import max_tokens_for
        limit = max_tokens_for(text)
        if max_seconds is not None:
            limit = min(limit, max(1, math.ceil(max_seconds * PIECES_PER_SECOND)))
        voice, state = self.voice(ref)
        pieces = self.pieces(voice, text, lang, limit)
        codes = np.array([piece for piece in pieces if piece < BEGIN], np.int32)
        if not codes.size:
            raise RuntimeError("the graphics card made no sound")
        asked, made = self.library.mtmd_gen_inp_default(self.sound), SoundOut()
        asked.type, asked.codes, asked.n_codes = MAKE_SOUND, codes.ctypes.data, codes.size
        if self.library.mtmd_gen_audio_process(self.sound, state, C.byref(asked), C.byref(made)):
            raise RuntimeError("the graphics card failed at the sound")
        sound = np.ctypeslib.as_array(C.cast(made.audio, C.POINTER(FLOAT)), (made.n,)).copy()
        if not np.isfinite(sound).all() or np.abs(sound).max() < 1e-3:
            raise RuntimeError("the graphics card gave silence")
        return sound, RATE


def load() -> Chatterbox:
    from desktop_speech import snapshot
    from fire_engine import speech_engines
    from fire_engine.boxes import graphics_files
    files = graphics_files.here("chatterbox")
    library = Library(files["libraries"])
    device, _, name = speech_engines.ggml_chip(library)
    print(f"Chatterbox speaks on {name}", file=sys.stderr, flush=True)
    return Chatterbox(library, files["model"], files["sound"], device, letters(snapshot("chatterbox")))


if __name__ == "__main__":
    from chatterbox_worker import serve
    code = serve(voice=load)
    sys.stdout.flush()
    os._exit(code)  # a driver's own end can crash, and what it says is for nobody
