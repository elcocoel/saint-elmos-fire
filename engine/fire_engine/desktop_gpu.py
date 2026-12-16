"""Select optional Torch workers from the installed NVIDIA driver's CUDA ABI."""
import ctypes
from functools import lru_cache
import os

PROFILES = {"chatterbox": (12060, "cu126"), "voxcpm2": (13000, "cu130")}


@lru_cache(maxsize=1)
def driver_version():
    try:
        lib = ctypes.WinDLL("nvcuda.dll") if os.name == "nt" else ctypes.CDLL("libcuda.so.1")
        version, count = ctypes.c_int(), ctypes.c_int()
        if lib.cuInit(0) or lib.cuDeviceGetCount(ctypes.byref(count)) or count.value < 1:
            return 0
        if lib.cuDriverGetVersion(ctypes.byref(version)) == 0:
            return version.value
    except (OSError, AttributeError):
        pass
    return 0


def profile(name, target):
    if name in PROFILES and target.endswith("-x64") and driver_version() >= PROFILES[name][0]:
        return name + "-cuda", PROFILES[name][1]
    return name, "cpu"
