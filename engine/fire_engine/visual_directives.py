"""Orca visual lines in spoken replies. Mirror withoutNativeChatVisualDirectiveLines
(native-chat-visual-directive.ts, MIT, Copyright 2026 Lovecast Inc.), plus Fire's file-bearing webhooks.
"""
from __future__ import annotations

import re
import unicodedata

_START = re.compile(r" {0,3}::orca-(visual|webhook)\{")
_ATTR = re.compile(r'([a-z]+)="([^"\\\x00-\x1f\x7f]*)"(?:[ \t]+|$)')
_DEVICE = re.compile(r"con|prn|aux|nul|(?:com|lpt)[0-9¹²³]", re.I)
_OPEN = re.compile(r" {0,3}(`{3,}(?=[^`]*$)|~{3,})")
_CLOSE = re.compile(r" {0,3}(`{3,}|~{3,})[ \t]*\r?")


def _units(value):
    return len(value.encode("utf-16-le", errors="surrogatepass")) // 2


def visual_line(line: str, *, pending: bool = False) -> bool:
    """Hold a possible streaming line intact so punctuation in a title cannot release a phrase."""
    start = _START.match(line)
    if not start or len(line) > 513:
        return False
    line = line.removesuffix("\r")
    if _units(line) > 512:
        return False
    if pending:
        return True
    line = line.rstrip(" \t")
    if not line.endswith("}"):
        return False
    body = line[start.end():-1].lstrip(" \t")
    attrs = {}
    while body:
        attr = _ATTR.match(body)
        if not attr or attr[1] in attrs:
            return False
        attrs[attr[1]] = attr[2]
        body = body[attr.end():]
    if start[1] == "webhook" and re.fullmatch(r"wh_[a-zA-Z0-9]{16}", attrs.get("hook", "")):
        return True
    file = attrs.get("file", "")
    return (file.endswith(".html") and file[0].isalnum() and ".." not in file and _units(file) <= 128
            and not _DEVICE.fullmatch(file.partition(".")[0]) and _units(attrs.get("title", "").strip()) <= 120
            and all(c in "._-" or unicodedata.category(c)[0] in "LMN" for c in file))


def without_visual_lines(text: str) -> str:
    """Drop only whole directives and the blank line separating adjacent blocks. Leave code alone."""
    if "::orca-" not in text:
        return text
    kept, fence, skip_blank = [], "", False
    for line in text.split("\n"):
        if skip_blank and not line.strip():
            skip_blank = False
            continue
        skip_blank = False
        if fence:
            closer = _CLOSE.fullmatch(line)
            if closer and closer[1].startswith(fence):
                fence = ""
        elif opener := _OPEN.match(line):
            fence = opener[1]
        elif visual_line(line):
            skip_blank = not kept or not kept[-1].strip()
            continue
        kept.append(line)
    while kept and not kept[-1].strip():
        kept.pop()
    return re.sub(r"^(?:[ \t]*\r?\n)+", "", "\n".join(kept)).removesuffix("\r")
