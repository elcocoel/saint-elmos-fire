"""Fire under "Open with" on each system: the files its viewer shows, one list, and never as anybody's default."""

import plistlib
import re
from pathlib import Path

from fire_engine.file_kinds import OPEN_WITH_EXTENSIONS

REPO = Path(__file__).resolve().parents[2]
NAMES = {extension[1:] for extension in OPEN_WITH_EXTENSIONS}


def test_only_what_the_viewer_shows():
    assert {"md", "txt", "py", "json", "pdf", "png", "mp3", "mp4"} <= NAMES
    assert not NAMES & {"html", "htm", "csv", "tsv", "ipynb", "docx", "xlsx", "zip"}


def test_the_mac():
    """Each listed file, by its type where macOS knows it, by its extension where it does not; the rest would be taken from
    the app that opens them now (Info.plist says why)."""
    known, unknown = plistlib.loads((REPO / "apps/mac/Info.plist").read_bytes())["CFBundleDocumentTypes"]
    for offer in known, unknown:
        assert offer["LSHandlerRank"] == "Alternate" and offer["CFBundleTypeRole"] == "Viewer"
    text = set("md markdown txt log bash c cc cpp cxx gsh h hpp java js make mjs php proto py r rb sh sql swift tsx zsh".split())
    media = set("pdf png jpg jpeg gif webp bmp ico avif mp3 wav m4a aac mp4 m4v mov".split())
    left = set("json yaml yml toml cfg ini xml css svg flac ogg oga opus webm ts mts exs".split())
    assert "public.plain-text" in known["LSItemContentTypes"]
    assert not {"public.text", "public.data", "public.json", "net.daringfireball.markdown"} & set(known["LSItemContentTypes"])
    assert set(unknown["CFBundleTypeExtensions"]) == NAMES - text - media - left


def test_windows():
    script = (REPO / "apps/desktop/packaging/windows/installer.nsh").read_text(encoding="utf-8")
    assert set(re.findall(r'insertmacro fireOffer "(\w+)"', script)) == NAMES
    # Nothing but the app's own entry: an extension's key and RegisteredApplications both change what a double click does.
    assert re.findall(r'^!define FIRE_OPENS "(.+)"', script, re.M) == [r"Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}"]
    offer = script[script.index("!define FIRE_OPENS"):]
    assert all('"${FIRE_OPENS}' in line for line in offer.splitlines() if "WriteReg" in line)
    builder = (REPO / "apps/desktop/builder.cjs").read_text(encoding="utf-8")
    assert "fileAssociations:" not in builder, "electron-builder's own takes each extension's default"


def test_linux():
    builder = (REPO / "apps/desktop/builder.cjs").read_text(encoding="utf-8")
    types = set(re.findall(r"'([^']+)'", re.search(r"const mimeTypes = \[(.*?)\]", builder, re.S)[1]))
    assert "description,mimeTypes," in builder
    # Each has a default of its own in GNOME's and KDE's lists; a type without one would be taken from its app.
    assert types == {"text/plain", "application/pdf", "audio/mpeg",
                     *("image/" + kind for kind in ("png", "jpeg", "gif", "webp", "bmp", "avif", "svg+xml"))}
