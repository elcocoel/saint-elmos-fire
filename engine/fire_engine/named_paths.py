"""Which local paths a chat's own history names.

The engine serves a file from outside Orca's attachment store only when that chat's history names it: in
its words (an ``@path`` reference, a quoted or bare absolute path, a markdown link or image, a ``file://``
URL), in its ``image-ref`` blocks, or in a tool call's input. A path nobody in the chat wrote down is never
served, so a page can't ask the engine for an arbitrary file.

Images and file links both use it. This module only answers "is it named?"; each route keeps its own rule on top (an image
extension, a workspace boundary).

Tool output is not read: Fire never forwards it, so a path only a tool printed is
not named.

A markdown image's destination is also read as Orca reads it
(``native-chat-href-routing.ts`` ``routeNativeChatHref``: the query and fragment dropped, ``%XX`` decoded), so
``![x](/a%20b.png)`` names ``/a b.png``. One that is relative (``docs/shot.png``) or under ``~/`` is kept as written
(``relative_refs``): Orca resolves it against the chat's workspace folder, or the home folder
(``explicit-file-link-target.ts``), and so does the image route (``resolve_ref``). A ``..`` is refused there too.

Local links: a markdown *link*'s destination
names its file too, read the same way plus Orca's ``parseFileLinkLocation`` (a trailing ``:line`` or ``:line:column``
is a place in the file, not part of its name). An absolute one joins the named paths; a relative or ``~/`` one is kept
as written in its own set (``link_refs``), which the link routes read (``file_links.py``).

Path links: Orca's chat links a path
written as plain text or as inline code, once the chat's host finds it (``native-chat-file-link-tree.ts``: absolute,
``~/``, relative to the chat's folder, ``file:line``, a bare filename in inline code). The page asks about such a path
exactly as the words write it, so the words name it (``names_link``'s ``written`` check): the path must stand whole in
a text block, between path boundaries (a space, a quote, a backtick, a bracket, the end, or the ``:line`` and
punctuation after it), never as a piece of a longer path, so ``/Users`` is not named by ``/Users/someone/a.md``.
"""

from __future__ import annotations

import os
from fire_engine import desktop_paths, desktop_platform

_WINDOWS = desktop_platform.windows_paths()

import posixpath
import re
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field
from urllib.parse import unquote, urlparse

#: A bare absolute path in running text: from a ``/`` that doesn't follow a path character, up to whitespace
#: or a character that can't end a path in prose. Paths with spaces in prose are only found quoted.
_BARE = re.compile(r"(?<![\w.~/\\-])/[^\s\"'`<>()\[\]{}|;,*?]+")
_QUOTED = re.compile(r"\"(/[^\"\n]+)\"|'(/[^'\n]+)'|`(/[^`\n]+)`")
_ANGLED = re.compile(r"<(/[^<>\n]+)>")
_FILE_URL = re.compile(r"file://[^\s\"'`<>()\[\]{}|]+")
#: A markdown image's destination, ``![alt](dest "title")`` or ``![alt](<dest with spaces>)``, and a reference
#: definition's (``[id]: dest``), which ``![alt][id]`` uses.
_MD_IMAGE = re.compile(r"!\[(?:[^\]\\\n]|\\.)*\]\(\s*(?:<([^<>\n]+)>|([^\s()<>]+))")
_MD_LINK = re.compile(r"\[(?:[^\]\\\n]|\\.)*\]\(\s*(?:<([^<>\n]+)>|([^\s()<>]+))")
_LOCATION = re.compile(r"^(.*?)(?::(\d+))?(?::(\d+))?$")
_MD_DEFINITION = re.compile(r"^[ ]{0,3}\[[^\]\n]+\]:[ \t]*(?:<([^<>\n]+)>|(\S+))", re.MULTILINE)
#: A scheme (``https:``, ``data:``, ``file:``): never a plain path (Orca's SCHEME_PATTERN).
_SCHEME = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*:")
_TRAILING = ".,:;!?"
#: What may stand before and after a path written whole in the words (Orca's SAFE_LEADING_BOUNDARY_PATTERN and
#: SAFE_TRAILING_BOUNDARY_PATTERN, with markdown's own marks: a backtick, emphasis, a table's bar). Not ``~`` before:
#: ``~/a`` must never name ``/a``.
_WRITTEN_BEFORE = frozenset(" \t\r\n([{'\",;=`*_|<")
_WRITTEN_AFTER = frozenset(" \t\r\n)]}>'\"`*_|。！？，、；：—")
#: Punctuation that ends a path only as the sentence's (another boundary or the end after it), or ``:`` as a
#: ``:line`` (a digit after it), so ``docs/a`` is never named by ``docs/a.md``.
_WRITTEN_PUNCTUATION = frozenset(".,;:!?")
#: How many strings of one item are read, and how long each may be (a pasted log stays bounded).
MAX_STRINGS_PER_ITEM = 512
MAX_STRING_CHARS = 200_000


def clean(path: str) -> str | None:
    """An absolute, normalised local path, or None (relative, a NUL, a ``..`` that changes it)."""
    if not isinstance(path, str) or not path or "\x00" in path or "\n" in path:
        return None
    if _WINDOWS:
        return desktop_paths.absolute(path)
    path = path.strip()
    if not path.startswith("/") or ".." in path.split("/"):
        return None
    return os.path.normpath(path)


def paths_in_text(text: str) -> Iterator[str]:
    """Every absolute path a piece of text names, as written."""
    if _WINDOWS:
        text = text[:MAX_STRING_CHARS]
        for match in _FILE_URL.finditer(text):
            if path := desktop_paths.from_uri(match.group().rstrip(_TRAILING)):
                yield path
        yield from desktop_paths.mentioned(_FILE_URL.sub(" ", text))
        return
    if not text or "/" not in text:
        return
    text = text[:MAX_STRING_CHARS]
    spans: list[tuple[int, int]] = []
    for match in _QUOTED.finditer(text):
        spans.append(match.span())
        yield next(g for g in match.groups() if g)
    for match in _ANGLED.finditer(text):
        spans.append(match.span())
        yield match.group(1)
    for match in _FILE_URL.finditer(text):
        spans.append(match.span())
        parsed = urlparse(match.group(0).rstrip(_TRAILING))
        if parsed.path:
            yield unquote(parsed.path)
    # A quoted path with a space must not also name its first word ("/Users/someone/Library/Application").
    for start, end in spans:
        text = text[:start] + " " * (end - start) + text[end:]
    for match in _BARE.finditer(text):
        yield match.group(0).rstrip(_TRAILING)


def markdown_image_destinations(text: str) -> Iterator[str]:
    """Every local destination a markdown image (or a reference definition) in the text names, as Orca routes a
    plain path: the query and fragment dropped, then ``%XX`` decoded. Web, data and ``file:`` URLs are not plain
    paths (``file://`` is read by ``paths_in_text``)."""
    if not text or "](" not in text and "]:" not in text:
        return
    text = text[:MAX_STRING_CHARS]
    for pattern in (_MD_IMAGE, _MD_DEFINITION):
        for match in pattern.finditer(text):
            destination = (match.group(1) or match.group(2) or "").strip()
            if not destination or destination.startswith("#") or (_SCHEME.match(destination) and not (_WINDOWS and desktop_paths.absolute(destination))):
                continue
            path = re.split(r"[?#]", destination, maxsplit=1)[0]
            try:
                path = unquote(path, errors="strict")
            except UnicodeDecodeError:
                pass
            if path:
                yield path


def markdown_link_destinations(text: str) -> Iterator[str]:
    """Every local destination a markdown link or image (or a reference definition) names, as Orca routes a plain
    path, and without a trailing ``:line[:column]`` (Orca's parseFileLinkLocation)."""
    if not text or "](" not in text and "]:" not in text:
        return
    text = text[:MAX_STRING_CHARS]
    for pattern in (_MD_LINK, _MD_DEFINITION):
        for match in pattern.finditer(text):
            destination = (match.group(1) or match.group(2) or "").strip()
            if not destination or destination.startswith("#"):
                continue
            # A scheme is never a plain path; `README.md:5` is a file location, not a scheme (Orca's
            # BARE_FILE_LOCATION_PATTERN).
            if _SCHEME.match(destination) and not (_WINDOWS and re.match(r"^[a-zA-Z]:[\\/]", destination)) and not re.match(r"^[^\s:/\\?#]+\.[\w+-]+:\d+(?::\d+)?$", destination):
                continue
            path = re.split(r"[?#]", destination, maxsplit=1)[0]
            try:
                path = unquote(path, errors="strict")
            except UnicodeDecodeError:
                pass
            located = _LOCATION.match(path)
            path = located.group(1) if located and located.group(1) else path
            if path:
                yield path


def clean_ref(ref: str) -> str | None:
    """A relative or ``~/`` destination, normalised (``./a`` is ``a``), or None: absolute, empty, a NUL, a
    ``..`` segment, a scheme, a ``~user``."""
    if not isinstance(ref, str) or "\x00" in ref or "\n" in ref:
        return None
    ref = ref.strip()
    if not ref or ref.startswith(("/", "\\")) or _SCHEME.match(ref):
        return None
    if _WINDOWS:
        ref = ref.replace("\\", "/")
        if ":" in ref:
            return None
    home = ref.startswith("~/")
    rest = ref[2:] if home else ref
    if rest.startswith("~") or ".." in re.split(r"[\\/]", rest):
        return None
    rest = posixpath.normpath(rest)
    if rest in ("", ".") or rest.startswith("/"):
        return None
    return f"~/{rest}" if home else rest


def workspace_folder(worktree_key: str) -> str | None:
    """The folder of an Orca workspace key (``repoId::path`` or ``repoId::path::workspace:<uuid>``)."""
    parts = (worktree_key or "").split("::")
    folder = parts[1] if len(parts) > 1 else parts[0]
    if _WINDOWS:
        return desktop_paths.absolute(folder)
    return folder if folder.startswith("/") else None


def resolve_ref(ref: str, worktree_key: str) -> str | None:
    """Where a named relative destination points: under the chat's workspace folder, or the home folder for
    ``~/`` (Orca's resolveExplicitFileLinkTargetPath; Orca infers the home from the folder, the engine runs as
    that same user)."""
    cleaned = clean_ref(ref)
    if cleaned is None:
        return None
    if cleaned.startswith("~/"):
        base, rest = os.path.expanduser("~"), cleaned[2:]
    else:
        base, rest = workspace_folder(worktree_key), cleaned
    return clean(posixpath.join(base, rest)) if base and (_WINDOWS or base.startswith("/")) else None


def _strings(value, budget: list[int]) -> Iterator[str]:
    """Every string inside a JSON-ish value (dict values and keys' values, list items), bounded."""
    if budget[0] <= 0:
        return
    if isinstance(value, str):
        budget[0] -= 1
        yield value
    elif isinstance(value, dict):
        for inner in value.values():
            yield from _strings(inner, budget)
    elif isinstance(value, (list, tuple)):
        for inner in value:
            yield from _strings(inner, budget)


def item_paths(item: dict) -> set[str]:
    """The paths one raw Orca history item names: its blocks (text, ``image-ref`` and ``file-ref``) and a
    tool's input."""
    body = item.get("body") if isinstance(item, dict) else None
    if not isinstance(body, dict):
        return set()
    found: set[str] = set()
    budget = [MAX_STRINGS_PER_ITEM]
    for block in body.get("blocks") or []:
        if not isinstance(block, dict):
            continue
        if block.get("type") in ("image-ref", "file-ref"):
            for key in ("path", "url"):
                ref = block.get(key)
                if isinstance(ref, str) and ref.startswith("file://"):
                    ref = desktop_paths.from_uri(ref) if _WINDOWS else unquote(urlparse(ref).path)
                if isinstance(ref, str) and (cleaned := clean(ref)):
                    found.add(cleaned)
        text = block.get("text")
        if isinstance(text, str):
            found.update(p for p in (clean(x) for x in paths_in_text(text)) if p)
            found.update(p for p in (clean(x) for x in markdown_image_destinations(text)) if p)
    if body.get("kind") == "tool-call":
        for value in _strings(body.get("input"), budget):
            whole = clean(value) if (_WINDOWS or value.startswith("/")) and "\n" not in value else None
            if whole:  # an input that is itself a path (file_path, path) may hold spaces
                found.add(whole)
            # Paths inside a command line too, but not the first word of a spaced whole path.
            found.update(p for p in (clean(x) for x in paths_in_text(value))
                         if p and not (whole and whole != p and whole.startswith(p + " ")))
    return found


def item_texts(item: dict) -> list[str]:
    """One raw history item's words that can hold a path the page links: its text blocks with a separator, or with
    inline code (where a bare filename links), each bounded."""
    body = item.get("body") if isinstance(item, dict) else None
    if not isinstance(body, dict):
        return []
    texts = (block.get("text") for block in body.get("blocks") or [] if isinstance(block, dict))
    return [text[:MAX_STRING_CHARS] for text in texts if isinstance(text, str) and ("/" in text or "`" in text or (_WINDOWS and "\\" in text))]


def _ends_path(text: str, end: int) -> bool:
    if end >= len(text):
        return True
    char = text[end]
    if char in _WRITTEN_AFTER:
        return True
    if char in _WRITTEN_PUNCTUATION:
        after = text[end + 1] if end + 1 < len(text) else None
        return (after is None or after in _WRITTEN_AFTER or after in _WRITTEN_PUNCTUATION
                or (char == ":" and after.isdigit()))
    return False


def written(texts: Iterable[str], path: str) -> bool:
    """Does ``path`` stand whole in one of these texts, between path boundaries (the module doc's path links)?"""
    if not path:
        return False
    for text in texts:
        start = text.find(path)
        while start != -1:
            if (start == 0 or text[start - 1] in _WRITTEN_BEFORE) and _ends_path(text, start + len(path)):
                return True
            start = text.find(path, start + 1)
    return False


def item_link_names(item: dict) -> tuple[set[str], set[str]]:
    """The absolute paths and the relative / ``~/`` destinations one raw history item's markdown links name."""
    body = item.get("body") if isinstance(item, dict) else None
    absolute: set[str] = set()
    refs: set[str] = set()
    if not isinstance(body, dict):
        return absolute, refs
    for block in body.get("blocks") or []:
        text = block.get("text") if isinstance(block, dict) else None
        if not isinstance(text, str):
            continue
        for destination in markdown_link_destinations(text):
            if (cleaned := clean(destination)) is not None:
                absolute.add(cleaned)
            elif (ref := clean_ref(destination)) is not None:
                refs.add(ref)
    return absolute, refs


def item_refs(item: dict) -> set[str]:
    """The relative and ``~/`` markdown image destinations one raw history item's words name (``clean_ref``)."""
    body = item.get("body") if isinstance(item, dict) else None
    if not isinstance(body, dict):
        return set()
    found: set[str] = set()
    for block in body.get("blocks") or []:
        text = block.get("text") if isinstance(block, dict) else None
        if isinstance(text, str):
            found.update(r for r in (clean_ref(x) for x in markdown_image_destinations(text)) if r)
    return found


@dataclass
class _Index:
    key: tuple
    paths: set[str] = field(default_factory=set)
    refs: set[str] = field(default_factory=set)
    link_refs: set[str] = field(default_factory=set)
    #: The words a path link may stand in (``item_texts``), for ``written``.
    texts: tuple[str, ...] = ()


class NamedPaths:
    """Per chat, the set of paths its history names, rebuilt only when the history moved."""

    def __init__(self, history) -> None:
        """``history``: an object with ``async items(session_id) -> list[dict]`` (``speech_replay.ChatHistory``)."""
        self._history = history
        self._index: dict[str, _Index] = {}

    async def _indexed(self, session_id: str) -> _Index:
        items = await self._history.items(session_id)
        key = (len(items), max((i.get("sequence") or 0 for i in items if isinstance(i, dict)), default=0),
               sum(int(i.get("revision") or 0) for i in items if isinstance(i, dict)))
        index = self._index.get(session_id)
        if index is None or index.key != key:
            links = [item_link_names(item) for item in items]
            index = _Index(key, collect(items) | set().union(*(a for a, _ in links)), collect_refs(items),
                           set().union(*(r for _, r in links)), tuple(t for item in items for t in item_texts(item)))
            self._index[session_id] = index
        return index

    async def paths(self, session_id: str) -> set[str]:
        return (await self._indexed(session_id)).paths

    async def names(self, session_id: str, path: str) -> bool:
        cleaned = clean(path)
        return bool(cleaned) and cleaned in await self.paths(session_id)

    async def names_ref(self, session_id: str, ref: str) -> bool:
        """Does the chat's markdown name this relative or ``~/`` image destination (``clean_ref``)?"""
        cleaned = clean_ref(ref)
        return bool(cleaned) and cleaned in (await self._indexed(session_id)).refs

    async def names_link(self, session_id: str, path: str) -> bool:
        """Does the chat's history name this path: absolute, or as a link's relative / ``~/`` destination, or written
        whole in its words (a path link: plain text or inline code, Orca's)?"""
        index = await self._indexed(session_id)
        if (cleaned := clean(path)) is not None:
            return cleaned in index.paths or written(index.texts, cleaned)
        ref = clean_ref(path)
        if not ref:
            return False
        # A relative path is cleaned (``./a`` is ``a``); the words may still write it with its ``./``.
        return (ref in index.link_refs or ref in index.refs or written(index.texts, ref)
                or (not ref.startswith("~/") and written(index.texts, f"./{ref}")))


def collect(items: Iterable[dict]) -> set[str]:
    found: set[str] = set()
    for item in items:
        found |= item_paths(item)
    return found


def collect_refs(items: Iterable[dict]) -> set[str]:
    found: set[str] = set()
    for item in items:
        found |= item_refs(item)
    return found
