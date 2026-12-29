"""Portable CPU speech backends. These workers consume only installed, pinned files."""
import atexit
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


def snapshot(box):
    from fire_engine.boxes import recipes
    from fire_engine.boxes.layout import Layout
    first = next(f for f in recipes.load(box).files if f.get("repo") and not f.get("dest"))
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


def hearing_threads():
    """How many threads a listener works on: four, never more than the machine's cores, and one processor always stays
    free. Its threads wait for each other by spinning, so with more of them than cores each holds a processor and gets
    nothing done: four on two cores took minutes over a three-second clip, one takes 7.6 s. A core that shows as two
    processors (most small laptops: two cores, four processors) counts once."""
    from fire_engine.desktop_platform import physical_cores
    processors = os.cpu_count() or 1
    return max(1, min(4, physical_cores() or processors // 2, processors - 1))


class Unified:
    """Keep the CPU model loaded for the entire JSON-lines worker session."""
    #: Windows' libparakeet.dll opens a WAV with narrow fopen, which reads the path in the ANSI code page, so the UTF-8
    #: bytes of a temp path under a user folder with an accent never open. There, and only for such a path, Fire reads
    #: the WAV itself and hands the library the samples; an ASCII path still goes to the library's own loader.
    from fire_engine.desktop_platform import ansi_native_paths
    windows = ansi_native_paths()
    del ansi_native_paths

    def __init__(self, model):
        from fire_engine.desktop_platform import native_library  # the very file the engine's load check asked about
        self.lib = ctypes.CDLL(str(native_library("parakeet")))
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
        # Always told: left alone, the library works on a number of its own (eight in the commit Fire pins). The number is
        # set through its pool of helpers for several requests at once, which stands from two up; the worker asks one
        # thing at a time, so the second never works.
        self.lib.parakeet_capi_set_concurrency.argtypes = [ptr, ctypes.c_int, ctypes.c_int]
        self.lib.parakeet_capi_set_concurrency.restype = ctypes.c_int
        self.lib.parakeet_capi_set_concurrency(self.context, 2, hearing_threads())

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


class Recognizer:
    def __init__(self, box):
        self.box = box
        self.folder = snapshot(box)
        if box == "unified":
            self.model = Unified(next(self.folder.glob("*.gguf")))
        if box == "whisper":
            from faster_whisper import WhisperModel
            self.model = WhisperModel(str(self.folder), device="cpu", compute_type="int8", local_files_only=True)
        if box == "parakeet":
            import sherpa_onnx
            self.model = sherpa_onnx.OfflineRecognizer.from_transducer(
                tokens=str(self.folder / "tokens.txt"), encoder=str(self.folder / "encoder.int8.onnx"),
                decoder=str(self.folder / "decoder.int8.onnx"), joiner=str(self.folder / "joiner.int8.onnx"),
                model_type="nemo_transducer", num_threads=hearing_threads(), provider="cpu")

    def generate(self, audio, language=None):
        if self.box == "whisper":
            import soundfile as sf
            samples, rate = sf.read(audio, dtype="float32")
            if rate != 16000 or samples.ndim != 1:
                raise ValueError("Whisper expects a mono 16 kHz segment")
            segments, _ = self.model.transcribe(samples, language=language, beam_size=1)
            text = "".join(s.text for s in segments if s.no_speech_prob <= 0.6)
        elif self.box == "parakeet":
            import soundfile as sf
            samples, rate = sf.read(audio, dtype="float32")
            stream = self.model.create_stream()
            stream.accept_waveform(rate, samples)
            self.model.decode_stream(stream)
            text = stream.result.text
        elif self.box == "unified":
            text = self.model.transcribe(audio, language)
        else:
            args = ["--language", language] if language else []
            text = command("nemo-speech", "transcribe", audio, "--model", next(self.folder.glob("*.gguf")), *args)
        return SimpleNamespace(text=text)


def asr(box):
    from mlx_asr_worker import serve
    return serve(box, loader=Recognizer)


class Kokoro:
    def __init__(self):
        from tools.espeak_data import fit_windows
        fit_windows()  # before kokoro_onnx: a non-ASCII profile folder made espeak exit the engine (Windows)
        from kokoro_onnx import Kokoro as Model
        folder = Path(os.environ["FIRE_MODELS"]) / "kokoro"
        self.model = Model(str(folder / "kokoro-v1.0.onnx"), str(folder / "voices-v1.0.bin"))

    def generate(self, text, voice, speed, lang_code):
        languages = {"a":"en-us","b":"en-gb","p":"pt-br","e":"es","f":"fr-fr","i":"it","h":"hi",
                     "j":"ja","z":"cmn"}
        audio, _ = self.model.create(text, voice=voice, speed=speed, lang=languages.get(lang_code, lang_code))
        yield SimpleNamespace(audio=audio)


class Chatterbox:
    def __init__(self):
        import torch
        from chatterbox import mtl_tts as mtl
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
        wav = self.model.generate(text, language_id=lang, audio_prompt_path=ref, repetition_penalty=1.2).detach().cpu().numpy().reshape(-1)
        return wav[:int(max_seconds * self.model.sr)] if max_seconds else wav, self.model.sr


class Vox:
    def __init__(self, model):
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
            command("speech", "tts", self.model, *args, "--seed", request.get("seed", 42), "-o", out, "--", request["text"])
            return sf.read(out, dtype="float32")
