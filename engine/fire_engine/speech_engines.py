"""The rules' answer (speech_rules.py) in the words of each engine: one small translator for each. Here, and nowhere else,
an engine's own names for threads and waiting are written. Every one takes what ``speech_rules.given`` gave a part."""
from __future__ import annotations

import ctypes
import functools
import logging
import os
import sys
from pathlib import Path

from fire_engine.speech_rules import GRAPHICS, SLEEP, SPIN, STOP, Given

logger = logging.getLogger(__name__)

#: OpenBLAS's own word for its number: in numpy 2's build, in numpy 1's (Chatterbox's environment), and in numpy 2's for Windows on ARM.
_OPENBLAS = ("scipy_openblas_set_num_threads64_", "openblas_set_num_threads64_", "scipy_openblas_set_num_threads")
#: ONNX Runtime's own switches (onnxruntime_session_options_config_keys.h), the same in 1.24 and 1.32.
_ONNX_WAITS = {None: {}, SPIN: {}, STOP: {"session.force_spinning_stop": "1"}, SLEEP: {"session.intra_op.allow_spinning": "0"}}
#: ggml's numbers for a chip with memory of its own and for one built into the processor (ggml_backend_dev_type, ggml-backend.h).
_GPU, _BUILT_IN_GPU = 1, 2


def onnxruntime(given: Given):
    """Options for one model. Told a number, the library ties no thread to a core; told none, it does on Linux, past the
    program's own limits."""
    import onnxruntime as ort
    options = ort.SessionOptions()
    options.intra_op_num_threads, options.inter_op_num_threads = given.threads or 0, 1  # 0: its own choice
    pieces = {"session.dynamic_block_base": "4"} if (given.threads or 0) > 1 else {}  # small pieces, handed out as cores come free
    for name, value in {**_ONNX_WAITS[given.waits], **pieces}.items():
        options.add_session_config_entry(name, value)
    return options


def onnxruntime_inside(given: Given) -> None:
    """For a worker whose package makes its sessions itself: every model this program loads from now on gets these options."""
    import onnxruntime as ort
    real = ort.InferenceSession

    @functools.wraps(real, updated=())
    def session(path, _options=None, *args, sess_options=None, **more):
        return real(path, onnxruntime(given), *args, **more)
    ort.InferenceSession = session


def sherpa_onnx(given: Given) -> dict:
    """It takes a number. The way its threads wait goes in only as a file whose path its Windows build can't always read."""
    return {"num_threads": given.threads, "provider": "cpu"}


def ggml_chip(library) -> tuple[int, str, str]:
    """The chip ggml's own ``ggml_backend_init_best`` would take, the first with memory of its own, else the first built into the
    processor: itself, its name in ggml and its maker's name for it."""
    library.ggml_backend_dev_by_type.argtypes, library.ggml_backend_dev_by_type.restype = [ctypes.c_int], ctypes.c_void_p
    for word in (library.ggml_backend_dev_name, library.ggml_backend_dev_description):
        word.argtypes, word.restype = [ctypes.c_void_p], ctypes.c_char_p
    chip = library.ggml_backend_dev_by_type(_GPU) or library.ggml_backend_dev_by_type(_BUILT_IN_GPU)
    if not chip:
        raise RuntimeError("ggml finds no graphics card it can use")
    return chip, library.ggml_backend_dev_name(chip).decode(), library.ggml_backend_dev_description(chip).decode(errors="replace")


def parakeet_cpp_chip(library) -> str:
    """Before a model loads on the graphics: names the chip. Left alone, parakeet.cpp takes the first of the list, whichever kind."""
    from fire_engine.desktop_platform import tell_library
    _, name, words = ggml_chip(library)
    tell_library("PARAKEET_DEVICE", name)
    return words


def parakeet_cpp(given: Given, library, context) -> None:
    """Its number is set through its pool of helpers for several requests at once, which stands from two up; the worker asks
    one thing at a time, so the second never works. Always told: from two pools up it works on eight threads by itself.
    On the graphics it has no such pool and answers 1, which says that the model really is there: where a chip can't take
    it, the library goes to the processor without a word."""
    library.parakeet_capi_set_concurrency.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int]
    library.parakeet_capi_set_concurrency.restype = ctypes.c_int
    pools = library.parakeet_capi_set_concurrency(context, 2, given.threads or 1)
    if given.runs_on == GRAPHICS and pools != 1:
        raise RuntimeError("the graphics card did not take the model")


def ctranslate2(given: Given) -> dict:
    return {"device": "cpu", "cpu_threads": given.threads}


def speech_cpp(given: Given) -> list[str]:
    return ["--threads", str(given.threads)]


def torch(given: Given, worker: bool = False) -> None:
    """For the thread that calls it, and for every thread that begins to work with PyTorch later. ``worker``: this program does
    nothing else, so the way its threads wait can be told too: only by its environment, before PyTorch is loaded, and what
    this program starts would inherit it. The engine itself starts the user's agents and never does that."""
    if worker and given.waits == SLEEP and "torch" not in sys.modules:
        os.environ.update(OMP_WAIT_POLICY="PASSIVE", KMP_BLOCKTIME="0")  # GNU's OpenMP on Linux, Intel's on Windows
    import torch as library
    if given.threads and library.get_num_threads() != given.threads:
        library.set_num_threads(given.threads)


def numpy(given: Given) -> bool:
    """numpy's own sums (OpenBLAS on Windows and Linux) in this program. Left alone they take every processor and spin on for a
    while after each. False where numpy has another library, which has no such number (the Mac's)."""
    import numpy as library
    for file in (Path(library.__file__).resolve().parents[1] / "numpy.libs").glob("*openblas*"):
        try:
            openblas = ctypes.CDLL(str(file))
        except OSError as error:
            logger.warning("numpy's threads could not be set: %s", error)
            continue
        for name in _OPENBLAS:
            if hasattr(openblas, name):
                getattr(openblas, name)(given.threads)
                return True
        logger.warning("numpy's threads could not be set: %s has none of the names we know", file.name)
    return False


#: Every engine an entry may name, and who says the rules' answer to it. MLX and llama.cpp work on the graphics alone and are told nothing.
ENGINES = {"mlx": None, "onnxruntime": onnxruntime, "sherpa-onnx": sherpa_onnx, "parakeet.cpp": parakeet_cpp, "llama.cpp": None, "ctranslate2": ctranslate2,
           "speech.cpp": speech_cpp, "torch": torch, "numpy": numpy}
