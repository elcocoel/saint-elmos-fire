"""Inline only images the HTML names inside its own chat scratch folder.

Adapted from Orca v1.4.316 native-chat-visual-images.ts and native-chat-visual-image-loading.ts
(MIT, Copyright 2026 Lovecast Inc.). Keep offsets into the original page, including its quoting.
"""
from __future__ import annotations

import asyncio
import base64
import re
from collections import Counter
from html.parser import HTMLParser
from urllib.parse import unquote

MAX_IMAGE = 8 * 1024 * 1024
MAX_PAGE = 16 * 1024 * 1024
MAX_IMAGES = 32
MAX_REFS = 256
_TYPES = {"image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/bmp", "image/svg+xml"}
_PATH = re.compile(r"(?:\./)?[^\s./\\:#?][^/\\:?]*(?:/[^\s./\\:?][^/\\:?]*)*", re.ASCII)
_EXTENSION = re.compile(r"\.(?:png|jpe?g|gif|webp|avif|bmp|svg)(?:[?#].*)?$", re.I)
_ATTRIBUTE = re.compile(r"""\s([^\s"'<>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=\x60<>]+))""")
_URL = re.compile(r"""url\(\s*(?:"([^"]*)"|'([^']*)'|([^"'()\s]*))\s*\)""", re.I)


class _Images(HTMLParser):
    def __init__(self, html):
        super().__init__(convert_charrefs=False)
        self.refs = []
        self.starts = [0, *(m.end() for m in re.finditer("\n", html))]
        self.feed(html)
        self.close()

    def _offset(self):
        line, column = self.getpos()
        return self.starts[line - 1] + column

    def _add(self, start, src):
        if len(self.refs) >= MAX_REFS or not 0 < len(src) <= 1024 or not _EXTENSION.search(src):
            return
        path = src.partition("?")[0]
        if "\0" not in src and _PATH.fullmatch(path) and _PATH.fullmatch(unquote(path)):
            self.refs.append((start, start + len(src), src))

    def _style(self, start, css):
        css = re.sub(r"/\*.*?(?:\*/|$)", lambda m: " " * len(m[0]), css, flags=re.S)
        for match in _URL.finditer(css):
            self._add(start + match.start(match.lastindex), match[match.lastindex])

    def handle_data(self, data):
        if self.cdata_elem == "style":
            self._style(self._offset(), data)

    def handle_starttag(self, tag, attrs):
        start = self._offset()
        for match in _ATTRIBUTE.finditer(self.get_starttag_text()):
            name, value = match[1].lower(), match[match.lastindex]
            at = start + match.start(match.lastindex)
            if name == "style":
                self._style(at, value)
            elif name == "srcset":
                for src in re.finditer(r"(?:^|,)\s*([^\s,]+)", value):
                    self._add(at + src.start(1), src[1])
            elif name in ("src", "poster", "background", "data-src") or (
                    name in ("href", "xlink:href") and tag not in ("a", "area", "link")):
                self._add(at + len(value) - len(value.lstrip()), value.strip())


def _data_uri(result, limit):
    mime, data, size = result.get("mimeType"), result.get("base64"), result.get("sizeBytes")
    if (result.get("ok") is not True or result.get("offset") != 0 or type(size) is not int
            or not 0 < size <= limit or not isinstance(mime, str) or mime not in _TYPES
            or not isinstance(data, str) or len(data) != 4 * ((size + 2) // 3)):
        return None
    try:
        if len(base64.b64decode(data, validate=True)) == size:
            return f"data:{mime};base64,{data}"
    except ValueError:
        pass
    return None


def _compose(html, refs, images):
    parts, cursor = [], 0
    for start, end, src in refs:
        if uri := images.get(src):
            parts.extend((html[cursor:start], uri))
            cursor = end
    parts.append(html[cursor:])
    return {"html": "".join(parts), "isolated": True}


async def visual_page(html, read):
    try:
        refs = (await asyncio.to_thread(_Images, html)).refs
    except (AssertionError, ValueError):  # Malformed markup. The browser can still draw the text.
        refs = []
    if not refs:
        return {"html": html}
    images, remaining = {}, MAX_PAGE
    # Each use embeds a copy. Ask once, with enough budget for every occurrence.
    uses = Counter(src for _, _, src in refs)
    for src, count in list(uses.items())[:MAX_IMAGES]:
        if not remaining:
            break
        limit = min(remaining // count, MAX_IMAGE)
        if not limit:
            continue
        result = await read(src, limit)
        uri = await asyncio.to_thread(_data_uri, result, limit) if result else None
        if uri:
            images[src] = uri
            remaining -= result["sizeBytes"] * count
    return await asyncio.to_thread(_compose, html, refs, images)
