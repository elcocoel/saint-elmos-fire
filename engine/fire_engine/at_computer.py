"""When somebody last used this computer: a key or the mouse in any program, and whether its screen is locked. The moment
only, never what was pressed; asked only while a notification waits for a phone (fire_engine/phone_notify.py).

Mac: Core Graphics' own count since the last hardware event, which needs no permission. Windows: GetLastInputInfo.
Linux: the idle monitor of GNOME and Cinnamon, X11's own count (Xfce, MATE, KDE on X11 and the rest), else what the
desktop told logind. ``None`` where a system doesn't say: KDE on Wayland refuses the question, but says when it is locked.
"""

from __future__ import annotations

import ctypes
import os
import re
import subprocess
import time
from typing import NamedTuple

from fire_engine import desktop_platform


class Used(NamedTuple):
    idle: float | None  # seconds since the last key or mouse move
    locked: bool


def _mac() -> Used:
    graphics = ctypes.CDLL("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")
    core = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
    since = graphics.CGEventSourceSecondsSinceLastEventType
    since.restype, since.argtypes = ctypes.c_double, [ctypes.c_int32, ctypes.c_uint32]
    idle = since(1, 0xFFFFFFFF)  # the hardware's events alone (an agent's own clicks are no person), of any kind
    graphics.CGSessionCopyCurrentDictionary.restype = ctypes.c_void_p
    core.CFStringCreateWithCString.restype = ctypes.c_void_p
    core.CFStringCreateWithCString.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_uint32]
    core.CFDictionaryGetValue.restype = ctypes.c_void_p
    core.CFDictionaryGetValue.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
    core.CFBooleanGetValue.restype, core.CFBooleanGetValue.argtypes = ctypes.c_bool, [ctypes.c_void_p]
    core.CFRelease.argtypes = [ctypes.c_void_p]
    session = graphics.CGSessionCopyCurrentDictionary()
    if not session:  # nobody is logged in at the screen
        return Used(idle, True)
    key = core.CFStringCreateWithCString(None, b"CGSSessionScreenIsLocked", 0x08000100)
    try:
        value = core.CFDictionaryGetValue(session, key)
        return Used(idle, bool(value and core.CFBooleanGetValue(value)))
    finally:
        core.CFRelease(key)
        core.CFRelease(session)


def _windows() -> Used:
    class LastInput(ctypes.Structure):
        _fields_ = [("size", ctypes.c_uint), ("at", ctypes.c_uint)]

    user, last = ctypes.windll.user32, LastInput(ctypes.sizeof(LastInput), 0)
    idle = None
    if user.GetLastInputInfo(ctypes.byref(last)):
        idle = ((ctypes.windll.kernel32.GetTickCount() - last.at) & 0xFFFFFFFF) / 1000
    user.OpenInputDesktop.restype, user.CloseDesktop.argtypes = ctypes.c_void_p, [ctypes.c_void_p]
    desk = user.OpenInputDesktop(0, False, 0x0100)  # refused while the lock screen has the input
    if desk:
        user.CloseDesktop(desk)
    return Used(idle, not desk)


def _asked(*command: str) -> str:
    try:
        return subprocess.run(command, capture_output=True, text=True, timeout=2).stdout
    except (OSError, subprocess.SubprocessError):
        return ""


def _x11() -> float | None:
    """X11's count since the last key or mouse move, the same under every desktop."""
    class Info(ctypes.Structure):
        _fields_ = [("window", ctypes.c_ulong), ("state", ctypes.c_int), ("kind", ctypes.c_int),
                    ("since", ctypes.c_ulong), ("idle", ctypes.c_ulong), ("mask", ctypes.c_ulong)]

    try:
        x11, saver = ctypes.CDLL("libX11.so.6"), ctypes.CDLL("libXss.so.1")
    except OSError:
        return None
    x11.XOpenDisplay.restype, x11.XOpenDisplay.argtypes = ctypes.c_void_p, [ctypes.c_char_p]
    x11.XDefaultRootWindow.restype, x11.XDefaultRootWindow.argtypes = ctypes.c_ulong, [ctypes.c_void_p]
    x11.XCloseDisplay.argtypes = [ctypes.c_void_p]
    saver.XScreenSaverQueryInfo.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_void_p]
    display = x11.XOpenDisplay(None)
    if not display:
        return None
    try:
        info = Info()
        return info.idle / 1000 if saver.XScreenSaverQueryInfo(
            display, x11.XDefaultRootWindow(display), ctypes.byref(info)) else None
    finally:
        x11.XCloseDisplay(display)


def _linux() -> Used:
    said = dict(line.split("=", 1) for line in _asked(
        "loginctl", "show-session", "auto", "-p", "Type", "-p", "IdleHint", "-p", "IdleSinceHint", "-p", "LockedHint"
    ).splitlines() if "=" in line)
    locked = said.get("LockedHint") == "yes"
    for name in ("org.gnome.Mutter", "org.cinnamon.Muffin"):
        idle = re.search(r"uint64 (\d+)", _asked(
            "gdbus", "call", "--session", "--dest", f"{name}.IdleMonitor", "--object-path",
            f"/{name.replace('.', '/')}/IdleMonitor/Core", "--method", f"{name}.IdleMonitor.GetIdletime"))
        if idle:
            return Used(int(idle[1]) / 1000, locked)
    # On Wayland the X server only sees what its own programs get.
    if said.get("Type") != "wayland" and not os.environ.get("WAYLAND_DISPLAY") and (since_x := _x11()) is not None:
        return Used(since_x, locked)
    since = said.get("IdleSinceHint", "")
    if said.get("IdleHint") == "yes" and since.isdigit():
        return Used(max(0.0, time.time() - int(since) / 1e6), locked)
    return Used(None, locked)


def last_used() -> Used:
    try:
        return desktop_platform.for_system(mac=_mac, windows=_windows, linux=_linux)()
    except (OSError, AttributeError, ValueError):
        return Used(None, False)


__all__ = ["Used", "last_used"]
