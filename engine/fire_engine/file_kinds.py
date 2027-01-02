"""What a local file is, Orca's way (§5.4).

Ported from stablyai/orca @ ccd4592 (MIT License, Copyright (c) 2026 Lovecast Inc.; THIRD-PARTY-NOTICES.md):

* ``src/shared/file-preview/file-preview-kind.ts``, ``image-mime-types.ts``, ``media-mime-types.ts``: which viewer opens
  a file, by its extension (images, PDF, audio, video; everything else is text or "binary").
* ``src/shared/file-preview/binary-buffer.ts``: a NUL byte in the first 8 KiB is git's own heuristic for "binary".
* ``src/main/ipc/launchable-file-type.ts`` and ``linked-file-inspection.ts``: what a link click may do with a local
  file. Launchable binaries, bundles and archives are revealed in Finder; a launchable text file (a script) is shown as
  text, never run; anything else is handed to the Mac's default app. Fails closed: what can't be inspected is revealed.
* ``src/shared/plugins/frames/plugin-save-as-extensions.ts``: the extensions macOS (and Windows) would run, install or
  follow on a double-click.

Changes: Python; macOS only (Fire targets the current macOS), so Orca's Windows branches (PATHEXT, drive letters,
alternate streams) are left out. Orca's tables and rules as they are.
"""

from __future__ import annotations

import os
import posixpath
import stat as stat_module

from fire_engine.desktop_platform import for_system

#: IMAGE_FILE_MIME_TYPES, plus file-preview-kind's ``.avif`` and ``.pdf`` (IMAGE_AND_PDF_PREVIEW_MIME_TYPES).
IMAGE_AND_PDF_MIME_TYPES: dict[str, str] = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
    ".ico": "image/x-icon",
    ".avif": "image/avif",
    ".pdf": "application/pdf",
}

MEDIA_MIME_TYPES: dict[str, str] = {
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".ogg": "audio/ogg",
    ".oga": "audio/ogg",
    ".flac": "audio/flac",
    ".opus": "audio/ogg",
    ".mp4": "video/mp4",
    ".m4v": "video/mp4",
    ".mov": "video/quicktime",
    ".webm": "video/webm",
}

MARKDOWN_EXTENSIONS = frozenset({".md", ".mdx", ".markdown"})  # Orca's isMobileMarkdownPath

#: Plain text, and the code the viewer colours (EXT_TO_LANGUAGE in packages/files' editor-language-detect.ts), without
#: what it can only show as raw text: web pages, tables, notebooks, drawings.
TEXT_EXTENSIONS = frozenset("." + name for name in """
abap apex astro bash bat c cc cfg cjs clj cls cmd conf cpp cs css cts cu cuh cxx dart dockerfile env erl ex exs fish
gjs go gql gradle graphql groovy gsh gts gvy gy h hcl hpp hrl hs ini java jenkinsfile js json jsonc jsonl jsp jspf jsx
just kt kts lean less liquid log lua make mermaid mjs mmd mts nim nimble nims php prisma proto ps1 py qmd r rb
rmarkdown rmd rs scala scss sh sol sql sv svelte svh swift tf toml trigger ts tsx twig txt typ v vh vue xml yaml yml
zig zsh
""".split())

#: The files Fire offers to open from Finder, Explorer and Linux' file managers ("Open with"). The Mac's part is in
#: apps/mac/Info.plist, Windows' in apps/desktop/packaging/windows/installer.nsh, Linux' types in apps/desktop/builder.cjs;
#: engine/tests/test_open_with.py holds all three against this one.
OPEN_WITH_EXTENSIONS = (frozenset(IMAGE_AND_PDF_MIME_TYPES) | frozenset(MEDIA_MIME_TYPES) | MARKDOWN_EXTENSIONS
                        | TEXT_EXTENSIONS)

#: binary-buffer.ts BINARY_PROBE_BYTES
BINARY_PROBE_BYTES = 8192


def extension(path: str) -> str:
    """The extension as ``.ext``, lower-cased; a bare dotfile such as ``.mp4`` has none (filePreviewExtension)."""
    name = posixpath.basename(path or "")
    dot = name.rfind(".")
    return "" if dot <= 0 else name[dot:].lower()


def preview_kind(path: str) -> tuple[str, str] | None:
    """``(kind, mimeType)`` for a file with a preview (image, pdf, audio, video), else None (filePreviewForPath)."""
    ext = extension(path)
    document = IMAGE_AND_PDF_MIME_TYPES.get(ext)
    if document:
        return ("pdf" if document == "application/pdf" else "image", document)
    media = MEDIA_MIME_TYPES.get(ext)
    if media:
        return ("audio" if media.startswith("audio/") else "video", media)
    return None


def is_binary(head: bytes) -> bool:
    """isBinaryBuffer: a NUL in the first BINARY_PROBE_BYTES."""
    return b"\x00" in head[:BINARY_PROBE_BYTES]


def file_kind(path: str, head: bytes) -> tuple[str, str]:
    """What opens a file in Fire's viewer: ``image``, ``pdf``, ``audio``, ``video``, ``markdown``, ``text`` or
    ``binary``, and the type the engine serves it as."""
    preview = preview_kind(path)
    if preview:
        return preview
    if is_binary(head):
        return ("binary", "application/octet-stream")
    if extension(path) in MARKDOWN_EXTENSIONS:
        return ("markdown", "text/markdown; charset=utf-8")
    return ("text", "text/plain; charset=utf-8")


# ── launchable-file-type.ts ───────────────────────────────────────────────────────────────────────────────────────

#: PLUGIN_SAVE_AS_BLOCKED_EXTENSIONS (plugin-save-as-extensions.ts), as it is.
BLOCKED_EXTENSIONS: frozenset[str] = frozenset("""
exe com scr pif bat cmd hta cpl msc msi msp mst msix msixbundle appx appxbundle appref-ms application gadget xbap jar js
jse vb vbe vbs vbscript wsf wsh ws wsc sct shb shs ps1 ps1xml ps2 ps2xml psc1 psc2 psd1 psm1 msh msh1 msh2 mshxml msh1xml
msh2xml scf lnk url website reg inf ins isp chm hlp dll ocx sys drv xll xnk settingcontent-ms library-ms search-ms
searchconnector-ms diagcab mof py pyc pyo pyw iso img vhd vhdx app command tool terminal action workflow scpt scptd
applescript fileloc webloc inetloc mobileconfig pkg mpkg dmg kext prefpane osax sh bash csh ksh zsh desktop run deb rpm
appimage
""".split())

#: Script sources a runtime may be registered to run on double-click, beyond the shared blocked list.
SCRIPT_SOURCE_EXTENSIONS = frozenset({"mjs", "cjs", "ts", "mts", "cts", "rb", "pl", "pm", "fish", "lua", "php", "tcl"})

#: What Windows runs, installs or applies on a double-click that Orca's list leaves out: Python's zipped programs,
#: Windows updates, themes (a theme names its own pictures and styles, on other computers too).
WINDOWS_RUNS_EXTENSIONS = frozenset({"pyz", "pyzw", "msu", "theme", "themepack", "deskthemepack"})

#: Archives and packages: the OS default app unpacks them next to the file, so they are revealed instead.
ARCHIVE_EXTENSIONS = frozenset({"zip", "tar", "gz", "tgz", "bz2", "tbz", "tbz2", "xz", "txz", "zst", "lz", "lzma", "z",
                                "7z", "rar", "cab", "war", "ear", "apk", "ipa", "xpi", "crx", "vsix", "nupkg"})

HEAD_BYTES = 4096
MAX_SYMLINK_HOPS = 32

_NATIVE_MAGIC = (b"\x7fELF", b"\xfe\xed\xfa\xce", b"\xfe\xed\xfa\xcf", b"\xce\xfa\xed\xfe", b"\xcf\xfa\xed\xfe",
                 b"\xca\xfe\xba\xbe", b"MZ")
_ARCHIVE_MAGIC = (b"PK\x03\x04", b"PK\x05\x06", b"PK\x07\x08", b"\x1f\x8b", b"\xfd7zXZ\x00", b"\x28\xb5\x2f\xfd",
                  b"7z\xbc\xaf\x27\x1c", b"Rar!\x1a\x07")


def _ext(name: str) -> str:
    return posixpath.splitext(posixpath.basename(name))[1][1:].lower()


def _launchable(ext: str) -> bool:
    return bool(ext) and (ext in BLOCKED_EXTENSIONS or ext in SCRIPT_SOURCE_EXTENSIONS or ext in WINDOWS_RUNS_EXTENSIONS)


def _native(head: bytes) -> bool:
    return any(head.startswith(magic) for magic in _NATIVE_MAGIC)


def _archive(head: bytes) -> bool:
    bzip2 = head.startswith(b"BZh") and len(head) > 3 and 0x31 <= head[3] <= 0x39
    return bzip2 or any(head.startswith(magic) for magic in _ARCHIVE_MAGIC)


def _text(head: bytes) -> bool:
    if head.startswith((b"\xff\xfe", b"\xfe\xff")):  # UTF-16 text is full of NULs but still text
        return True
    return b"\x00" not in head and not _native(head) and not _archive(head)


def classify_linked_file(names: list[str], *, is_file: bool, is_dir: bool, mode: int, head: bytes) -> str:
    """``open``, ``view-as-text`` or ``reveal`` (classifyLinkedFile, macOS)."""
    extensions = [_ext(name) for name in names]
    launchable = any(_launchable(ext) for ext in extensions)
    if is_dir:
        return "reveal" if launchable else "open"  # `.app`, `.pkg`, `.workflow`: bundles the OS runs or installs
    if not is_file:
        return "reveal"
    if any(ext in ARCHIVE_EXTENSIONS for ext in extensions):
        return "reveal"
    if launchable:
        return "view-as-text" if _text(head) else "reveal"
    # Outside the Mac a native program or an archive with no telling name is only revealed, never handed to the system.
    if any(looks(head) for looks in for_system(mac=(), windows=(_native, _archive), linux=(_native, _archive))):
        return "reveal"
    if mode & 0o111 == 0:
        return "open"
    # Executable bit set. Content wins over the name: scripts and native programs never reach the OS.
    if head.startswith(b"#!"):
        return "view-as-text"
    if _native(head):
        return "reveal"
    if any(ext == "" for ext in extensions):
        return "view-as-text" if _text(head) else "reveal"  # macOS runs extensionless +x files in Terminal
    return "open"  # typed documents are often +x on shared mounts; the OS opens those by type


def _symlink_chain(path: str) -> list[str]:
    names = [path]
    current = path
    for _ in range(MAX_SYMLINK_HOPS):
        if not os.path.islink(current):
            break
        current = os.path.normpath(os.path.join(os.path.dirname(current), os.readlink(current)))
        names.append(current)
    return names


def inspect_linked_file(path: str) -> str:
    """inspectLinkedFile: follow the link's symlinks, then classify the target. Fails closed (``reveal``)."""
    try:
        names = _symlink_chain(path)
        resolved = os.path.realpath(path)
        names.append(resolved)
        info = os.stat(resolved)
        head = b""
        if stat_module.S_ISREG(info.st_mode):
            with open(resolved, "rb") as handle:
                head = handle.read(HEAD_BYTES)
        return classify_linked_file(names, is_file=stat_module.S_ISREG(info.st_mode),
                                    is_dir=stat_module.S_ISDIR(info.st_mode), mode=info.st_mode, head=head)
    except OSError:
        return "reveal"
