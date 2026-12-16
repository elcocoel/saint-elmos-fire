"""Chat attachments, Orca's way: the store's rules, the send body, the limits and the copy.

Orca owns the bytes. The page streams a file through the engine into Orca's attachment store
(``agentSessionAttachment.uploadStart/Append/Commit``), which answers with an absolute store path; a
send then names that path as an ``image-ref`` block, or as ``@/path`` text for a file that isn't an
image (or for an image when the chat takes none). Orca turns those into each agent's own input.

Ported from stablyai/orca @ ccd4592 (MIT License, Copyright (c) 2026 Lovecast Inc.; see
THIRD-PARTY-NOTICES.md at the repo root):
  src/shared/agent-session/agent-session-attachments.ts              limits, chunks, the store's folder
  src/main/native-chat/agent-session-attachments/agent-session-attachment-references.ts
                                                                     what a committed store path is
  src/shared/file-preview/image-mime-types.ts                        image extensions and types
  src/shared/image-path-paste.ts (isImageDropPath)                   what counts as an image path
  src/shared/agent-image-paste.ts (formatNativeChatFileReference)    the ``@path`` text
  src/shared/agent-session/requests/structured-agent-session-send-mutation.ts:100-118
                                                                     the send body: text first, then images
  src/renderer/src/components/native-chat/attachments/intake/use-native-chat-resolved-path-attachments.ts:76-95
                                                                     files (and images a chat can't take) as @path
  src/shared/rpc-contract/structured-agent-session-message-params.ts 64 blocks, 256 KB a message
  src/main/claude/structured/claude-structured-dispatch-content.ts:54-57,106-150   Claude's image limits
  src/main/acp/turns/acp-prompt-content.ts:27-32                     ACP's image count
  src/shared/agent-session/failures/agent-session-failure-copy.ts:127-145,
  src/shared/agent-session/failures/agent-session-attachment-failure-words.ts,
  src/shared/agent-session/failures/agent-session-write-notice-copy.ts   the words
"""

from __future__ import annotations

import json
import os
import re
from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass
from pathlib import Path
from fire_engine.desktop_platform import app_data

# ── the store (agent-session-attachments.ts, agent-session-attachment-references.ts) ──────────

STORE_DIR_NAME = "agent-session-attachments"
DEFAULT_STORE_ROOT = app_data("orca") / STORE_DIR_NAME
MAX_BYTES = 50 * 1024 * 1024
#: 384 KiB of bytes is 512 KiB of base64 on the wire.
CHUNK_BYTES = 384 * 1024
CHUNK_BASE64_CHARS = (CHUNK_BYTES // 3) * 4
PART_FILE = ".upload.part"
#: ``readTextChunk``'s largest ``length`` (MAX_FILE_RANGE_READ_BYTES, file-range-read.ts:6).
TEXT_CHUNK_MAX_BYTES = 256 * 1024

_UPLOAD_ID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


def store_root() -> Path:
    """Orca's attachment store. ``FIRE_ORCA_ATTACHMENTS`` overrides it (tests only)."""
    override = os.environ.get("FIRE_ORCA_ATTACHMENTS")
    return Path(override) if override else DEFAULT_STORE_ROOT


def store_path_parts(path: str, root: Path | str | None = None) -> tuple[str, str] | None:
    """``(uploadId, name)`` for a committed file directly inside one of the store's upload folders, else None.

    Orca's ``parseAgentSessionAttachmentStorePath``, plus its text read's refusal of any ``..`` segment.
    """
    if not isinstance(path, str) or not path or not os.path.isabs(path) or "\x00" in path:
        return None
    if ".." in path.split(os.sep):
        return None
    base = str(root if root is not None else store_root())
    try:
        inside = os.path.relpath(path, base)
    except ValueError:  # Windows: another drive or UNC share is outside the store
        return None
    segments = inside.split(os.sep)
    if inside in ("", ".") or os.path.isabs(inside) or len(segments) != 2:
        return None
    upload_id, name = segments
    if not upload_id or not name or not _UPLOAD_ID.match(upload_id) or name == PART_FILE:
        return None
    return upload_id, name


def is_store_path(path: str, root: Path | str | None = None) -> bool:
    return store_path_parts(path, root) is not None


def base64_decoded_byte_length(content_base64: str) -> int:
    """Bytes a padded base64 string decodes to, without decoding it."""
    padding = 2 if content_base64.endswith("==") else 1 if content_base64.endswith("=") else 0
    return (len(content_base64) // 4) * 3 - padding


def appends(content_base64: str) -> Iterator[tuple[int, str]]:
    """``(offset, chunk)`` in byte order, whole base64 groups; an empty file still gets one empty append."""
    char_offset = 0
    while True:
        yield (char_offset // 4) * 3, content_base64[char_offset:char_offset + CHUNK_BASE64_CHARS]
        char_offset += CHUNK_BASE64_CHARS
        if char_offset >= len(content_base64):
            return


# ── images and file references (image-mime-types.ts, image-path-paste.ts, agent-image-paste.ts) ──

IMAGE_MIME_TYPES: dict[str, str] = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
    ".ico": "image/x-icon",
}


def is_image_path(path: str) -> bool:
    """An image extension on the basename, any case; dots in parent folders don't count."""
    last_dot = path.rfind(".")
    if last_dot == -1:
        return False
    if last_dot < max(path.rfind("/"), path.rfind("\\")):
        return False
    return path[last_dot:].lower() in IMAGE_MIME_TYPES


def image_mime_type(path: str) -> str | None:
    return IMAGE_MIME_TYPES.get(os.path.splitext(path)[1].lower())


def file_reference(path: str) -> str:
    """Orca's ``@path`` text for a file, quoted when the path holds whitespace or ``@``."""
    if not re.search(r"[\s@]", path):
        return f"@{path}"
    if '"' not in path:
        return f'@"{path}"'
    if "'" not in path:
        return f"@'{path}'"
    return '@"' + path.replace('"', '\\"') + '"'


# ── the words (agent-session-failure-copy.ts, -attachment-failure-words.ts, -write-notice-copy.ts) ──

AGENT_NAMES = {"claude": "Claude", "codex": "Codex", "opencode": "OpenCode", "opencode2": "OpenCode 2"}
BYTES_PER_MB = 1024 * 1024

COPY = {
    "attachmentEmpty": "An image on this message is empty, so the message was not sent.",
    "attachmentLargerThan": "An image on this message is larger than {size} MB, so the message was not sent.",
    "attachmentTooMany": "This message has too many images, so it was not sent.",
    "attachmentAtMost": "{agent} accepts at most {limit} images in one message, so this message was not sent.",
    "attachmentTotalMoreThan": "The images on this message add up to more than {size} MB, so the message was not sent.",
    "attachmentUnsupportedType": "{agent} accepts only PNG, JPEG, GIF, and WebP images, so this message was not sent.",
    "attachmentNotAFile": "An image on this message isn't a file, so the message was not sent.",
    "attachmentInvalid": "An attachment on this message can't be sent to the agent.",
    "attachmentsExpired": "{names} expired.",
    "emptyMessage": "This message is empty, so it was not sent.",
    # write notices: a cause, then what to do
    "attachmentExpired": "This attachment expired.",
    "reattachFile": "Remove it and attach it again.",
    "reattachFiles": "Remove them and attach them again.",
    "notDoneSend": "Your message was not sent.",
    "messageTooLarge": "It is over the 256 KB limit for one message.",
    "shortenMessage": "Shorten or split it, then send it again.",
    "unsupported": "This needs a newer Orca on the computer running this chat. Update Orca there, then try again.",
    # the uploader's notice (native-chat-attachment-notices.ts)
    "overLimit": "'{name}' is over the 50 MB chat attachment limit",
}
EXPIRED_NAMES_SHOWN = 3


def megabytes(byte_count: int) -> str:
    """Orca's ``megabytes()``: one decimal, trailing ``.0`` dropped (JS ``String`` of a rounded number)."""
    value = round((byte_count / BYTES_PER_MB) * 10) / 10
    return str(int(value)) if value == int(value) else str(value)


def expired_copy(names: list[str]) -> str:
    """The refusal for a send whose uploads Orca swept: who expired, then what to do."""
    if not names:
        return f"{COPY['attachmentExpired']} {COPY['reattachFile']}"
    shown = ", ".join(names[:EXPIRED_NAMES_SHOWN])
    if len(names) > EXPIRED_NAMES_SHOWN:
        shown += "…"
    tail = COPY["reattachFiles"] if len(names) > 1 else COPY["reattachFile"]
    return f"{COPY['attachmentsExpired'].format(names=shown)} {tail}"


class AttachmentRefused(ValueError):
    """A message Fire won't hand to Orca, with Orca's words for why."""


# ── the send body (structured-agent-session-send-mutation.ts, message params) ──────────────────

MAX_BLOCKS = 64
MAX_PROMPT_BYTES = 256 * 1024


def attachment_paths(raw: Iterable | None, root: Path | str | None = None, *, accept=None) -> list[str]:
    """The store paths a send carries, in order, once each. Fire's draft sends ``{path, name}``; a bare
    string is a path too. Only committed store paths are accepted: Orca's, or for another
    app's chat the ones ``accept`` says its own store gave back."""
    paths: list[str] = []
    for entry in raw or ():
        path = entry.get("path") if isinstance(entry, Mapping) else entry
        if not isinstance(path, str) or not (accept(path) if accept is not None else is_store_path(path, root)):
            raise AttachmentRefused(COPY["attachmentInvalid"])
        if path not in paths:
            paths.append(path)
    return paths


def send_blocks(text: str, paths: list[str], *, accepts_images: bool) -> list[dict]:
    """Orca's body blocks: the words (and ``@path`` references) first, then one ``image-ref`` per image.

    Orca's composer puts a file's ``@path`` into the text where it was dropped, joined by spaces. Fire's
    files wait as chips (the plan's A4; pills come at A10), so their references follow the words.
    """
    images = [p for p in paths if accepts_images and is_image_path(p)]
    references = " ".join(file_reference(p) for p in paths if p not in images)
    words = text.rstrip() if text.strip() else ""
    composed = f"{words} {references}" if words and references else words or references
    blocks: list[dict] = [{"type": "text", "text": composed}] if composed.strip() else []
    blocks.extend({"type": "image-ref", "path": p} for p in images)
    if not blocks:
        raise AttachmentRefused(COPY["emptyMessage"])
    return blocks


def _blocks_bytes(blocks: list[dict]) -> int:
    """UTF-8 bytes of ``JSON.stringify(blocks)``."""
    return len(json.dumps(blocks, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))


@dataclass(frozen=True)
class _AgentImageLimits:
    count: int | None = None
    each: int | None = None
    total: int | None = None
    types: frozenset[str] | None = None


#: Claude: 5 MB an image, 20 images, 20 MB together, PNG/JPEG/GIF/WebP (claude-structured-dispatch-content.ts).
#: ACP (OpenCode): 20 images; an image too big for the prompt line goes as @path, not refused.
#: Codex reads ``localImage`` paths itself: Orca sets no limit.
IMAGE_LIMITS: dict[str, _AgentImageLimits] = {
    "claude": _AgentImageLimits(count=20, each=5 * BYTES_PER_MB, total=20 * BYTES_PER_MB,
                                types=frozenset({".png", ".jpg", ".jpeg", ".gif", ".webp"})),
    "opencode": _AgentImageLimits(count=20),
    "opencode2": _AgentImageLimits(count=20),
}


def send_refusal(agent: str, blocks: list[dict], sizes: Mapping[str, int | None] | None = None) -> str | None:
    """Why Orca would refuse this message, in Orca's words, or None. Checked before the send, because
    Orca refuses some of these only once the turn is dispatched, after the send call has answered.
    Without sizes, checks the structure, count and types before making smaller image copies; with the final
    stored sizes, checks that those copies fit too (``orca_chat.OrcaChat.send``)."""
    if len(blocks) > MAX_BLOCKS:
        return COPY["attachmentTooMany"]
    if _blocks_bytes(blocks) > MAX_PROMPT_BYTES:
        return f"{COPY['notDoneSend']} {COPY['messageTooLarge']} {COPY['shortenMessage']}"
    limits = IMAGE_LIMITS.get(agent)
    images = [b["path"] for b in blocks if b.get("type") == "image-ref" and b.get("path")]
    if limits is None or not images:
        return None
    name = AGENT_NAMES.get(agent, agent)
    total = 0
    for index, path in enumerate(images, start=1):
        if limits.count is not None and index > limits.count:
            return COPY["attachmentAtMost"].format(agent=name, limit=limits.count)
        size = (sizes or {}).get(path)
        if size is not None:
            if limits.each is not None and size == 0:
                return COPY["attachmentEmpty"]
            if limits.each is not None and size > limits.each:
                return COPY["attachmentLargerThan"].format(size=megabytes(limits.each))
            total += size
            if limits.total is not None and total > limits.total:
                return COPY["attachmentTotalMoreThan"].format(size=megabytes(limits.total))
        if limits.types is not None and os.path.splitext(path)[1].lower() not in limits.types:
            return COPY["attachmentUnsupportedType"].format(agent=name)
    return None


def file_sizes(paths: Iterable[str]) -> dict[str, int | None]:
    """Each store file's size on this Mac (read only), or None when it can't be read."""
    sizes: dict[str, int | None] = {}
    for path in paths:
        try:
            sizes[path] = os.stat(path).st_size
        except OSError:
            sizes[path] = None
    return sizes


def refusal_copy(refusal: Mapping | None, fallback: str) -> str:
    """Orca's refusal of a send, in Orca's words where Fire knows them."""
    refusal = refusal or {}
    details = refusal.get("details") if isinstance(refusal.get("details"), Mapping) else {}
    reason = details.get("reason") or refusal.get("reason")
    if reason == "attachmentExpired":
        expired = details.get("expiredAttachments") or refusal.get("expiredAttachments") or []
        names = [str(e.get("name")) for e in expired if isinstance(e, Mapping) and e.get("name")]
        return expired_copy(names)
    return str(refusal.get("message") or refusal.get("code") or fallback)
