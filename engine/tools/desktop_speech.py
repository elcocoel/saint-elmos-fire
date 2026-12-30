"""Portable CPU speech backends. These workers consume only installed, pinned files."""
import atexit
import contextlib
import ctypes
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace

ENGINE = Path(__file__).resolve().parents[1]
if str(ENGINE) not in sys.path:
    sys.path.insert(0, str(ENGINE))

import fire_engine  # noqa: E402,F401  switches ONNX Runtime's telemetry off, before a backend loads it
from fire_engine import speech_engines  # noqa: E402
from fire_engine.speech_rules import GRAPHICS, compute_type, given  # noqa: E402  what each part is given on this machine


def snapshot(box):
    from fire_engine.boxes import recipes
    from fire_engine.boxes.layout import Layout
    from fire_engine.platform_data import cell, resolve
    # Only its files: this Python may be of another kind than Fire's build (boxes/own_chip.py), whose locks alone are here.
    first = next(f for f in recipes.parse(resolve(cell(("boxes", box))["recipe"]).read_bytes()).files if f.get("repo") and not f.get("dest"))
    return recipes.repo_dir(Layout.for_engine(), first["repo"]) / "snapshots" / first["rev"]


def command(name, *args):
    # The same executable and environment the engine asks Windows about before a box downloads (fire_engine/native_launch.py).
    from fire_engine.native_launch import environment, executable
    exe = executable(name)
    env = environment(exe)
    return subprocess.run([str(exe), *map(str,args)], env=env, check=True, timeout=600,
                          stdout=subprocess.PIPE, text=True, encoding="utf-8").stdout.strip()


UNHEARD = "Nemotron Unified could not transcribe the segment"


def fire_wav(audio):
    """Fire's own segment (voice/nemotron_sibling.py) or the first-run check clip: a WAV of 16-bit PCM at any rate and
    channel count, as libparakeet's ``load_audio_16k_mono`` reads it before resampling. Python opens the file, so the
    path never reaches native code. The channels are summed in double in channel order and divided by their count,
    as that loader does; the rate is the file's own. Anything else is refused with the loader's error."""
    import numpy as np
    import soundfile as sf
    try:
        with open(audio, "rb") as handle, sf.SoundFile(handle) as wav:
            if (wav.format, wav.subtype) != ("WAV", "PCM_16") or wav.frames > 2**31 - 1:
                raise ValueError(f"not a segment Fire writes: {wav.format}/{wav.subtype}, {wav.frames} frames")
            frames, rate = wav.read(dtype="float32", always_2d=True), wav.samplerate
    except (OSError, RuntimeError, ValueError) as error:  # soundfile's own errors are RuntimeErrors
        raise RuntimeError(UNHEARD) from error
    mono = frames[:, 0].astype(np.float64)
    for channel in range(1, frames.shape[1]):
        mono += frames[:, channel]
    return np.ascontiguousarray(mono / frames.shape[1], dtype=np.float32), rate


class Unified:
    """Keep the CPU model loaded for the entire JSON-lines worker session."""
    #: Windows' libparakeet.dll opens a WAV with narrow fopen, which reads the path in the ANSI code page, so the UTF-8
    #: bytes of a temp path under a user folder with an accent never open. There, and only for such a path, Fire reads
    #: the WAV itself and hands the library the samples; an ASCII path still goes to the library's own loader.
    from fire_engine.desktop_platform import ansi_native_paths
    windows = ansi_native_paths()
    del ansi_native_paths

    def __init__(self, model, settings):
        from fire_engine.desktop_platform import native_library  # the very file the engine's load check asked about
        on_chip = settings.runs_on == GRAPHICS
        self.lib = ctypes.CDLL(str(native_library("parakeet", level=settings.build if on_chip else None)))
        if on_chip:
            print(f"Nemotron Unified hears on {speech_engines.parakeet_cpp_chip(self.lib)}", file=sys.stderr, flush=True)
        ptr, string = ctypes.c_void_p, ctypes.c_char_p
        self.lib.parakeet_capi_load.argtypes = [string]
        self.lib.parakeet_capi_load.restype = ptr
        self.lib.parakeet_capi_free.argtypes = [ptr]
        self.lib.parakeet_capi_free.restype = None
        self.lib.parakeet_capi_transcribe_path_lang.argtypes = [ptr, string, ctypes.c_int, string]
        self.lib.parakeet_capi_transcribe_path_lang.restype = ptr
        if self.windows:
            self.lib.parakeet_capi_transcribe_pcm_lang.argtypes = [ptr, ctypes.POINTER(ctypes.c_float), ctypes.c_int,
                                                                   ctypes.c_int, ctypes.c_int, string]
            self.lib.parakeet_capi_transcribe_pcm_lang.restype = ptr
        self.lib.parakeet_capi_free_string.argtypes = [ptr]
        self.lib.parakeet_capi_free_string.restype = None
        self.context = self.lib.parakeet_capi_load(os.fsencode(model))
        if not self.context:
            raise RuntimeError("Could not load the installed Nemotron Unified GGUF")
        atexit.register(self.lib.parakeet_capi_free, self.context)
        speech_engines.parakeet_cpp(settings, self.lib, self.context)

    def transcribe(self, audio, language):
        lang = (language or "auto").encode()
        if self.windows and not str(audio).isascii():
            # The library copies the samples before it returns; both buffers live until then.
            samples, rate = fire_wav(audio)
            result = self.lib.parakeet_capi_transcribe_pcm_lang(
                self.context, samples.ctypes.data_as(ctypes.POINTER(ctypes.c_float)), samples.size, rate, 0, lang)
        else:
            result = self.lib.parakeet_capi_transcribe_path_lang(self.context, os.fsencode(audio), 0, lang)
        if not result:
            raise RuntimeError(UNHEARD)
        try:
            return ctypes.string_at(result).decode()
        finally:
            self.lib.parakeet_capi_free_string(result)


def samples_of(audio):
    import soundfile as sf
    return sf.read(audio, dtype="float32")


class Transducer:
    """A NeMo transducer in sherpa-onnx's four files."""

    def __init__(self, folder, settings):
        import sherpa_onnx
        self.model = sherpa_onnx.OfflineRecognizer.from_transducer(
            tokens=str(folder / "tokens.txt"), encoder=str(folder / "encoder.int8.onnx"),
            decoder=str(folder / "decoder.int8.onnx"), joiner=str(folder / "joiner.int8.onnx"),
            model_type="nemo_transducer", **speech_engines.sherpa_onnx(settings))

    def transcribe(self, audio, language=None):
        samples, rate = samples_of(audio)
        stream = self.model.create_stream()
        stream.accept_waveform(rate, samples)
        self.model.decode_stream(stream)
        return stream.result.text


class Whisper:
    def __init__(self, folder, settings):
        from faster_whisper import WhisperModel
        self.model = WhisperModel(str(folder), compute_type=compute_type(settings.part), local_files_only=True, **speech_engines.ctranslate2(settings))

    def transcribe(self, audio, language=None):
        samples, rate = samples_of(audio)
        if rate != 16000 or samples.ndim != 1:
            raise ValueError("Whisper expects a mono 16 kHz segment")
        segments, _ = self.model.transcribe(samples, language=language, beam_size=1)
        return "".join(s.text for s in segments if s.no_speech_prob <= 0.6)


#: The engines a listener can run on here: a new model in the format of one of them needs its recipe and its entry, no code.
LISTENERS = {"parakeet.cpp": lambda folder, settings: Unified(next(folder.glob("*.gguf")), settings), "ctranslate2": Whisper, "sherpa-onnx": Transducer}


class Recognizer:
    def __init__(self, box, folder=None, graphics=False):
        settings = given(box, card=lambda _part: graphics)  # which of the two this program is was decided as it started
        self.model = LISTENERS[settings.engine](Path(folder) if folder else snapshot(box), settings)

    def generate(self, audio, language=None):
        return SimpleNamespace(text=self.model.transcribe(audio, language))


def asr(box, folder=None, graphics=False):
    """``folder``: a model's files that are no voice box of Fire's yet, to take its times before it becomes one.
    ``graphics``: on the graphics card. It hears quiet noise at two lengths before it says ready: the driver builds its programs
    then, not at the first sentence."""
    from mlx_asr_worker import serve
    return serve(box, loader=Recognizer, load_kwargs={"folder": folder, "graphics": graphics}, warmup_seconds=(1, 4) if graphics else ())


class Kokoro:
    def __init__(self):
        from tools.espeak_data import fit_windows
        fit_windows()  # before kokoro_onnx: a non-ASCII profile folder made espeak exit the engine (Windows)
        from kokoro_onnx import Kokoro as Model
        folder = Path(os.environ["FIRE_MODELS"]) / "kokoro"
        import onnxruntime as ort
        network = ort.InferenceSession(str(folder / "kokoro-v1.0.onnx"), speech_engines.onnxruntime(given("kokoro")),
                                       providers=["CPUExecutionProvider"])
        self.model = Model.from_session(network, str(folder / "voices-v1.0.bin"))

    def generate(self, text, voice, speed, lang_code):
        languages = {"a":"en-us","b":"en-gb","p":"pt-br","e":"es","f":"fr-fr","i":"it","h":"hi",
                     "j":"ja","z":"cmn"}
        audio, _ = self.model.create(text, voice=voice, speed=speed, lang=languages.get(lang_code, lang_code))
        yield SimpleNamespace(audio=audio)


class NoCheck:
    """In place of the check chatterbox-tts 0.1.7 makes of each sound piece (``AlignmentStreamAnalyzer``). It ended a phrase at the
    first pause ("Hello, I'm your voice assistant." came out as "Hello"), and forbade the voice to end after a short one, so
    that it said more than the text. Its makers took the whole check out when they brought V3, the model Fire uses, and have
    not released that: https://github.com/resemble-ai/chatterbox/pull/516. The Mac's version has none either."""
    def __init__(self, *_, eos_idx, **__):
        self.eos_idx = eos_idx

    def step(self, logits, next_token=None):
        return logits


@contextlib.contextmanager
def at_most(t3, pieces):
    """Around one phrase: ``t3`` makes at most this many sound pieces. The package's ``generate`` has 1000 (40 seconds) written
    in and no way to say less: a short phrase that ran on took a slow processor past the time Fire waits for it."""
    made = t3.inference
    t3.inference = lambda *args, **options: made(*args, **{**options, "max_new_tokens": pieces})
    try:
        yield
    finally:
        t3.inference = made


class Chatterbox:
    def __init__(self):
        speech_engines.torch(given("chatterbox"), worker=True)
        import torch
        from chatterbox import mtl_tts as mtl
        from chatterbox.models.t3 import t3 as t3_module
        t3_module.AlignmentStreamAnalyzer = NoCheck
        folder = snapshot("chatterbox")
        device = "cuda" if torch.cuda.is_available() else "cpu"

        def network(cls, filename):
            net = cls()
            net.load_state_dict(torch.load(folder / filename, map_location="cpu", weights_only=True))
            return net.to(device).eval()

        # The published 0.1.7 loader fixes the filename to V2. V3 uses the same multilingual T3 layout.
        t3 = mtl.T3(mtl.T3Config.multilingual())
        weights = mtl.load_safetensors(folder / "t3_mtl23ls_v3.safetensors")
        t3.load_state_dict(weights["model"][0] if "model" in weights else weights)
        from chatterbox.models.tokenizers.tokenizer import ChineseCangjieConverter, Tokenizer

        class LocalTokenizer(mtl.MTLTokenizer):
            def __init__(self):
                self.tokenizer = Tokenizer.from_file(str(folder / "grapheme_mtl_merged_expanded_v1.json"))
                self.cangjie_converter = ChineseCangjieConverter(model_dir=folder.parents[2])
                self.check_vocabset_sot_eot()

        tokenizer = LocalTokenizer()
        conditions = mtl.Conditionals.load(folder / "conds.pt", map_location="cpu").to(device)
        self.model = mtl.ChatterboxMultilingualTTS(t3.to(device).eval(), network(mtl.S3Gen, "s3gen.pt"),
                                                  network(mtl.VoiceEncoder, "ve.pt"), tokenizer, device, conds=conditions)

    def render(self, text, ref, lang="en", max_seconds=None):
        from chatterbox_worker import limit_for
        with at_most(self.model.t3, limit_for(text, max_seconds)):
            wav = self.model.generate(text, language_id=lang, audio_prompt_path=ref, repetition_penalty=1.2)
        wav = wav.detach().cpu().numpy().reshape(-1)
        return wav[:int(max_seconds * self.model.sr)] if max_seconds else wav, self.model.sr


class Vox:
    def __init__(self, model):
        speech_engines.torch(given("voxcpm2"), worker=True)
        import torch
        from voxcpm import VoxCPM
        self.model = VoxCPM.from_pretrained(model, local_files_only=True, load_denoiser=False, optimize=False,
                                            device="cuda" if torch.cuda.is_available() else "cpu")

    def render(self, request):
        import torch
        torch.manual_seed(int(request.get("seed", 42)))
        text = f"({request['style']}){request['text']}" if request.get("style") else request["text"]
        settings = {k: request[r] for k, r in (("cfg_value", "cfg"), ("inference_timesteps", "steps")) if request.get(r) is not None}
        return self.model.generate(text=text, reference_wav_path=request.get("ref"), **settings), 48000


class Fish:
    def __init__(self, model):
        self.model = next(Path(model).glob("*.gguf"))

    def render(self, request):
        import soundfile as sf
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder) / "speech.wav"
            args = ["--voice", "none"]
            if request.get("ref"):
                voice = Path(folder) / "ref.voice.gguf"
                command("speech", "voice", self.model, request["ref"], voice, "--transcript", request["ref_text"])
                args = ["--add-voice", f"ref={voice}", "--voice", "ref"]
            command("speech", "tts", self.model, *args, "--seed", request.get("seed", 42), "-o", out,
                    *speech_engines.speech_cpp(given("fish")), "--", request["text"])
            return sf.read(out, dtype="float32")


if __name__ == "__main__":  # desktop_speech.py <its entry in speech_parts.json> <the folder of its files>
    raise SystemExit(asr(*sys.argv[1:]))
