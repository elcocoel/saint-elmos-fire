"""What Windows says to this Python about the processor: once from an x64 Python and once from an ARM64 one."""
import ctypes
import json
import os
import platform
import sysconfig
import winreg

HAS = {"avx2": 40, "dotprod": 43, "sve": 46, "sve2": 47, "sve i8mm": 57, "i8mm": 66, "fp16": 67, "bf16": 68, "sme": 70}
with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0") as key:
    named = {n: str(winreg.QueryValueEx(key, n)[0]).strip() for n in ("ProcessorNameString", "Identifier", "VendorIdentifier", "~MHz")}
    registers = {}
    for name in ("CP 4000", "CP 4020", "CP 4030", "CP 4031"):  # MIDR, PFR0, ISAR0, ISAR1: what the chip says of itself
        try:
            registers[name] = hex(winreg.QueryValueEx(key, name)[0] & 0xFFFFFFFFFFFFFFFF)
        except OSError:
            pass
present = ctypes.windll.kernel32.IsProcessorFeaturePresent
print(json.dumps({"python": sysconfig.get_platform(), "windows": platform.version(), "processors": os.cpu_count(), **named, **registers,
                  "has": [name for name, number in HAS.items() if present(number)]}))
