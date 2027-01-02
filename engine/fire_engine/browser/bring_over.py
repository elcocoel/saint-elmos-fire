"""The person brings their sign-ins over from another browser of theirs: its cookies, into Fire's own browser.

Ported from stablyai/orca 1.4.328, src/main/browser/cookies (MIT License, Copyright (c) 2026 Lovecast Inc.,
THIRD-PARTY-NOTICES.md), with its words. What differs:
  - Nothing of another browser is looked at before the person opens the import, and only they can (routes.py).
  - Cookies alone, from the browsers made on Chromium (``import_sources.json``) or a file.
  - The values are opened by the WebCrypto of an empty page of Fire's own, so no library comes with it.
  - On Linux the key is the one in the login keyring (Secret Service); KWallet's and the portal's are not read.
Another browser's files are copied and the copy is read: nothing of theirs is written.
"""
from __future__ import annotations

import asyncio
import base64
import contextlib
import errno
import hashlib
import json
import logging
import os
import shutil
import sqlite3
import subprocess
import tempfile
import time
from functools import lru_cache
from pathlib import Path

from fire_engine import desktop_platform as desktop
from fire_engine.browser.cdp import Refused

logger = logging.getLogger(__name__)
#: The system may ask the person whether Fire gets the key.
KEY_S = 120
TRIES = 5
BATCH = 250
#: Google ties these to the browser they were made in (cookie-import-exclusions.ts).
BOUND = {"SIDCC", "__Secure-1PSIDCC", "__Secure-3PSIDCC", "__Secure-STRP", "AEC"}
SAME_SITE = {0: "None", 1: "Lax", 2: "Strict"}
#: From this version of the database on, a value starts with its host's SHA-256.
HASHED = 24
EPOCH_S = 11_644_473_600  # Chromium counts from 1601

# The values come and go as base64; one that the key doesn't open comes back as null.
OPEN = """(async (kind, key, rows) => {
  const bytes = (text) => Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0));
  const text = (held) => { let out = ''; for (const one of new Uint8Array(held)) out += String.fromCharCode(one); return btoa(out); };
  const name = kind === 'gcm' ? 'AES-GCM' : 'AES-CBC';
  const held = await crypto.subtle.importKey('raw', bytes(key), name, false, ['decrypt']);
  return Promise.all(rows.map(async (row) => {
    const all = bytes(row);
    try {
      return text(await (kind === 'gcm' ? crypto.subtle.decrypt({ name, iv: all.slice(0, 12) }, held, all.slice(12))
        : crypto.subtle.decrypt({ name, iv: new Uint8Array(16).fill(32) }, held, all)));
    } catch { return null; }
  }));
})"""


class NotBrought(RuntimeError):
    """Why nothing came over, in Orca's words (browser-cookie-import-failure-copy.ts)."""


@lru_cache(maxsize=1)
def _listed() -> list[dict]:
    return json.loads(Path(__file__).with_name("import_sources.json").read_text(encoding="utf-8"))["browsers"]


def _root(browser: dict) -> Path | None:
    """Where this browser keeps its profiles on this system; None where it isn't offered."""
    home = Path.home()
    under = desktop.for_system(mac=browser.get("mac"), windows=browser.get("windows"), linux=browser.get("linux"))
    if not under:
        return None
    base = desktop.for_system(mac=home / "Library" / "Application Support", windows=Path(os.environ.get("LOCALAPPDATA") or home / "AppData" / "Local"),
                              linux=Path(os.environ.get("XDG_CONFIG_HOME") or home / ".config"))
    packed = [*([home / ".var" / "app" / browser["flatpak"] / "config" / under] if browser.get("flatpak") else []),
              *([home / browser["snap"]] if browser.get("snap") else [])]
    places = [base / under, *desktop.for_system(mac=[], windows=[], linux=packed)]

    def used(place: Path) -> float:
        with contextlib.suppress(OSError):
            return (place / "Local State").stat().st_mtime
        return -1.0

    return max(places, key=used)


def _cookies_of(profile: Path) -> Path | None:
    return next((place for place in (profile / "Network" / "Cookies", profile / "Cookies") if place.is_file()), None)


def _denied(name: str, exc: OSError) -> str | None:
    """Orca's words when macOS itself keeps a browser's files from Fire; None for any other trouble, and elsewhere."""
    return desktop.for_system(mac=f"macOS denied access to {name} cookies. Grant Full Disk Access to Fire in System Settings → "
                                  "Privacy & Security → Full Disk Access, then restart Fire.", windows=None, linux=None) if exc.errno == errno.EPERM else None


def _shut(name: str, root: Path) -> str | None:
    """Why Fire may not look into this browser's folder; None when it may."""
    try:
        os.listdir(root)
    except OSError as exc:
        return _denied(name, exc)
    return None


def _plain(folder: str) -> bool:
    return bool(folder) and folder != "." and ".." not in folder and not set(folder) & {"/", "\\", "\0"}


def sources() -> list[dict]:
    """The browsers on this machine, each profile a row, the one used last first."""
    rows = []
    for browser in _listed():
        root = _root(browser)
        if root is None or not root.is_dir():
            continue
        if _shut(browser["name"], root):  # on the list all the same, as Orca has it: choosing it says what to allow
            rows.append({"id": f"{browser['id']}/Default", "browser": browser["name"], "profile": "Default"})
            continue
        try:
            held = json.loads((root / "Local State").read_text(encoding="utf-8")).get("profile") or {}
        except (OSError, ValueError, AttributeError):
            held = {}
        names = held.get("info_cache") if isinstance(held.get("info_cache"), dict) else {}
        folders = [folder for folder in names if _plain(folder)] or ["Default"]
        folders.sort(key=lambda folder: folder != held.get("last_used"))
        for folder in folders:
            about = names.get(folder) if isinstance(names.get(folder), dict) else {}
            if _cookies_of(root / folder) is not None:
                rows.append({"id": f"{browser['id']}/{folder}", "browser": browser["name"],
                             "profile": " · ".join(part for part in ((about.get("name") or "").strip() or folder, (about.get("user_name") or "").strip()) if part)})
    return rows


def _source(chosen: str) -> tuple[dict, Path, Path]:
    kind, _, folder = chosen.partition("/")
    browser = next((row for row in _listed() if row["id"] == kind), None)
    root = browser and _root(browser)
    if not root:
        raise NotBrought("Browser not found on this system.")
    if not _plain(folder):
        raise NotBrought("Invalid browser profile name.")
    if shut := _shut(browser["name"], root):
        raise NotBrought(shut)
    place = _cookies_of(root / folder)
    if place is None:
        raise NotBrought(f"{browser['name']} cookies database not found.")
    return browser, root, place


@contextlib.contextmanager
def _copied(name: str, place: Path):
    """The database as it is at one moment, with what the browser has not folded into it yet (its ``-wal``)."""
    def seen(path: Path):
        try:
            facts = path.stat()
        except FileNotFoundError:
            return None
        return facts.st_ino, facts.st_size, facts.st_mtime_ns

    wal = place.with_name(place.name + "-wal")
    with tempfile.TemporaryDirectory(prefix="fire-cookie-import-", ignore_cleanup_errors=True) as scratch:
        copy = Path(scratch) / "Cookies"
        try:
            for _ in range(TRIES):
                before = seen(place), seen(wal)
                shutil.copyfile(place, copy)
                copy.with_name("Cookies-wal").unlink(missing_ok=True)
                if before[1]:
                    with contextlib.suppress(FileNotFoundError):
                        shutil.copyfile(wal, copy.with_name("Cookies-wal"))
                if (seen(place), seen(wal)) == before:
                    break
            else:
                raise OSError("it changed while it was copied")
        except OSError as exc:
            logger.info("browser import: %s: %s", name, exc)
            if denied := _denied(name, exc):
                raise NotBrought(denied) from exc
            raise NotBrought(f"Could not copy {name} cookies database. Try closing {name} first.") from exc
        try:
            held = sqlite3.connect(copy)
            held.text_factory = lambda raw: raw.decode("utf-8", "replace")
            try:
                yield held
            finally:
                held.close()
        except sqlite3.Error as exc:
            logger.info("browser import: %s: %s", name, exc)
            raise NotBrought(f"Could not read {name} cookies.") from exc


def _until(raw: int | None) -> float | None:
    """When a cookie ends, as the web counts; None: with the browser."""
    return raw / 1_000_000 - EPOCH_S if raw else None


def _under(host: str, site: str) -> bool:
    host = host.lstrip(".")
    return host == site or host.endswith("." + site)


def sites(chosen: str) -> list[dict]:
    """The sites with cookies there, the most first. Their names lie open in the database: no key is asked for."""
    browser, _, place = _source(chosen)
    with _copied(browser["name"], place) as held:
        rows = held.execute("SELECT host_key, expires_utc FROM cookies").fetchall()
    now = time.time()
    hosts = [host for host, until in rows if host and (_until(until) or now + 1) > now]
    # A cookie for a whole site names it (".example.com"), and no browser takes one for more than a site (".co.uk").
    wide = {host[1:] for host in hosts if host.startswith(".")}
    counted: dict[str, int] = {}
    for host in hosts:
        bare = host.lstrip(".")
        parts = bare.split(".")
        site = next((name for start in range(len(parts) - 1, -1, -1) if (name := ".".join(parts[start:])) in wide), bare)
        counted[site] = counted.get(site, 0) + 1
    return [{"site": site, "cookies": count} for site, count in sorted(counted.items(), key=lambda row: (-row[1], row[0]))]


# ── the key ──

def _mac_keys(browser: dict, _root_: Path) -> dict:
    try:
        said = subprocess.run(["security", "find-generic-password", "-s", browser["service"], "-a", browser["account"], "-w"],
                              capture_output=True, timeout=KEY_S, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError):
        return {}
    word = said.stdout.strip()
    return {b"v10": [("cbc", hashlib.pbkdf2_hmac("sha1", word, b"saltysalt", 1003, 16))]} if said.returncode == 0 and word else {}


def _windows_keys(_browser: dict, root: Path) -> dict:
    with contextlib.suppress(OSError, ValueError, KeyError, TypeError):
        wrapped = base64.b64decode(json.loads((root / "Local State").read_text(encoding="utf-8"))["os_crypt"]["encrypted_key"])
        if wrapped.startswith(b"DPAPI") and (key := desktop.unprotected(wrapped[5:])):
            return {b"v10": [("gcm", key)]}
    return {}


def _linux_keys(browser: dict, _root_: Path) -> dict:
    def made(word: bytes):
        return "cbc", hashlib.pbkdf2_hmac("sha1", word, b"saltysalt", 1, 16)

    asked = [{"service": browser["service"], "account": browser["account"]}, *({"application": name} for name in browser.get("keyring", ()))]
    word = desktop.keyring_word(asked)
    return {b"v10": [made(b"peanuts"), made(b"")], b"v11": [*([made(word)] if word else []), made(b"")]}


async def _opened(cdp, rows: list[dict], keys: dict, hashed: bool) -> None:
    """Puts each row's ``value`` in place; one no key opens stays without."""
    with tempfile.TemporaryDirectory(prefix="fire-cookie-import-", ignore_cleanup_errors=True) as scratch:
        blank = Path(scratch) / "blank.html"  # a file's page has WebCrypto; about:blank has none
        blank.write_text("<!doctype html>", encoding="utf-8")
        target = (await cdp.command("Target.createTarget", {"url": blank.as_uri(), "newWindow": True, "background": True}))["targetId"]
        try:
            session = (await cdp.command("Target.attachToTarget", {"targetId": target, "flatten": True}))["sessionId"]
            until = time.monotonic() + 5  # its address is there before its page is
            while (await cdp.command("Runtime.evaluate", {"expression": "!!crypto.subtle", "returnByValue": True}, session))["result"].get("value") is not True:
                if time.monotonic() > until:
                    raise Refused("no page to open the cookies in")
                await asyncio.sleep(0.05)
            for version, tried in keys.items():
                left = [row for row in rows if row["sealed"][:3] == version]
                for kind, key in tried:
                    for start in range(0, len(left), 1000):
                        part = left[start:start + 1000]
                        call = f"{OPEN}({json.dumps(kind)}, {json.dumps(base64.b64encode(key).decode())}, {json.dumps([base64.b64encode(row['sealed'][3:]).decode() for row in part])})"
                        said = await cdp.command("Runtime.evaluate", {"expression": call, "awaitPromise": True, "returnByValue": True}, session)
                        for row, got in zip(part, said["result"].get("value") or []):
                            if got is not None:
                                row["value"] = _value(base64.b64decode(got), row["host"], hashed, sure=kind == "gcm")
                    left = [row for row in left if row["value"] is None]
        finally:
            with contextlib.suppress(Refused):
                await cdp.command("Target.closeTarget", {"targetId": target})


def _value(raw: bytes, host: str, hashed: bool, *, sure: bool) -> str | None:
    if hashed:
        if raw[:32] != hashlib.sha256(host.encode()).digest():
            return None  # a wrong key
        raw, sure = raw[32:], True
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return raw.decode("latin-1") if sure else None


# ── into Fire's browser ──

def _cookie(row: dict) -> dict:
    """A cookie as Chromium takes it. One for a single host goes without its domain, or it would count for all under it."""
    host, held = row["host"], row["name"].startswith("__Host-")
    path = "/" if held else row["path"] or "/"
    made = {"name": row["name"], "value": row["value"], "path": path, "secure": row["secure"], "httpOnly": row["http_only"],
            "url": f"{'https' if row['secure'] else 'http'}://{host.lstrip('.')}/"}
    if host.startswith(".") and not held:
        made["domain"] = host
    if row["until"]:
        made["expires"] = row["until"]
    if row["same_site"] and not (row["same_site"] == "None" and not row["secure"]):
        made["sameSite"] = row["same_site"]
    if row["within"]:
        made["partitionKey"] = row["within"]
    return made


def _slot(cookie: dict) -> tuple:
    within = cookie.get("partitionKey") or {}
    return cookie["name"], cookie["domain"], cookie["path"], within.get("topLevelSite"), within.get("hasCrossSiteAncestor")


def _in_front(live: dict, came: dict) -> bool:
    """An older cookie of the same name that a site would read before the one that came: the longer path goes first."""
    if live["name"] != came["name"] or (live.get("partitionKey") or None) != (came.get("partitionKey") or None) or _slot(live) == _slot(came):
        return False
    theirs, mine = live["domain"], came["domain"]
    same = theirs.lstrip(".") == mine.lstrip(".") or (mine.startswith(".") and theirs.endswith(mine)) or (theirs.startswith(".") and mine.endswith(theirs))
    path = came["path"]
    return same and (live["path"] == path or live["path"].startswith(path if path.endswith("/") else path + "/"))


async def _written(cdp, rows: list[dict]) -> int:
    """How many came over: what the browser then holds, as it says yes to one it drops."""
    cookies = [_cookie(row) for row in rows]
    for start in range(0, len(cookies), BATCH):
        part = cookies[start:start + BATCH]
        try:
            await cdp.command("Storage.setCookies", {"cookies": part})
        except Refused:  # one it won't take stops them all
            for one in part:
                with contextlib.suppress(Refused):
                    await cdp.command("Storage.setCookies", {"cookies": [one]})
    wanted = {(row["host"], cookie["name"], cookie["path"], cookie["value"]) for row, cookie in zip(rows, cookies)}
    live = (await cdp.command("Storage.getCookies"))["cookies"]
    came = [one for one in live if (one["domain"], one["name"], one["path"], one["value"]) in wanted]
    ours = {_slot(one) for one in came}
    by_name: dict[str, list[dict]] = {}
    for one in came:
        by_name.setdefault(one["name"], []).append(one)
    for old in live:
        if _slot(old) not in ours and any(_in_front(old, one) for one in by_name.get(old["name"], ())):
            gone = {key: old[key] for key in ("name", "path", "secure", "httpOnly", "partitionKey") if key in old} | {
                "value": "", "expires": 1, "url": f"{'https' if old['secure'] else 'http'}://{old['domain'].lstrip('.')}/"}
            if old["domain"].startswith("."):
                gone["domain"] = old["domain"]
            with contextlib.suppress(Refused):
                await cdp.command("Storage.setCookies", {"cookies": [gone]})
    return len(came)


def _read(chosen: str, only: list[str] | None) -> tuple[dict, list[dict], dict, bool]:
    browser, root, place = _source(chosen)
    with _copied(browser["name"], place) as held:
        there = {row[1] for row in held.execute("PRAGMA table_info(cookies)")}
        parted = "top_frame_site_key" in there
        version = held.execute("SELECT value FROM meta WHERE key = 'version'").fetchone()
        rows = [{"host": host, "name": name, "value": value or None, "sealed": bytes(sealed or b""), "path": path, "secure": bool(secure),
                 "http_only": bool(http_only), "same_site": SAME_SITE.get(same), "until": _until(until),
                 "within": {"topLevelSite": within, "hasCrossSiteAncestor": bool(across)} if within else None}
                for host, name, value, sealed, path, secure, http_only, same, until, within, across in held.execute(
                    "SELECT host_key, name, value, encrypted_value, path, is_secure, is_httponly, samesite, expires_utc, "
                    + ("top_frame_site_key, " if parted else "'', ") + ("has_cross_site_ancestor" if "has_cross_site_ancestor" in there else "1") + " FROM cookies")]
    if not rows:
        raise NotBrought(f"No cookies found in {browser['name']}.")
    if only is not None:
        rows = [row for row in rows if any(_under(row["host"], site) for site in only)]
        if not rows:
            raise NotBrought(f"No cookies found for {', '.join(only)}.")
    now = time.time()
    rows = [row for row in rows if row["until"] is None or row["until"] > now]
    if not rows:
        raise NotBrought(f"All {browser['name']} cookies are expired.")
    rows = [row for row in rows if not (row["name"] in BOUND and _under(row["host"], "google.com"))]
    keys = {}
    if any(row["sealed"] and row["sealed"][:3] != b"v20" for row in rows):
        keys = desktop.for_system(mac=_mac_keys, windows=_windows_keys, linux=_linux_keys)(browser, root)
        if not keys:
            raise NotBrought(f"Could not access {browser['name']} encryption key. The OS may have denied access.")
    return browser, rows, keys, int(version[0]) >= HASHED if version else False


async def bring(cdp, chosen: str, only: list[str] | None = None) -> dict:
    """The cookies of that profile, all or of these sites: how many came over, and a word on those that didn't."""
    browser, rows, keys, hashed = await asyncio.to_thread(_read, chosen, only)
    sealed = [row for row in rows if row["sealed"]]
    if keys:
        await _opened(cdp, sealed, keys, hashed)
    opened = [row for row in rows if row["value"] is not None or not row["sealed"]]
    for row in opened:
        row["value"] = row["value"] or ""
    count = await _written(cdp, opened)
    left = len(rows) - len(opened)
    tied = sum(row["value"] is None and row["sealed"][:3] == b"v20" for row in sealed)
    logger.info("browser import: %s: %s of %s cookies, %s not opened (%s app-bound)", browser["name"], count, len(rows), left, tied)
    note = None
    if left and tied * 2 > left:
        note = f"Fire cannot decrypt {tied} of this browser's cookies because they use app-bound encryption."
    elif left:
        note = f"{left} cookies could not be decrypted and were skipped. Close the source browser completely and try the import again."
    if not count:
        raise NotBrought(note or f"Could not import cookies from {browser['name']}.")
    return {"cookies": count, "note": note}


async def bring_file(cdp, words: bytes) -> dict:
    """Cookies from a file, as the browsers' cookie extensions write them (a JSON list)."""
    if not words.strip():
        raise NotBrought("Cookie file is empty.")
    try:
        held = json.loads(words)
    except ValueError as exc:
        raise NotBrought("File is not valid JSON.") from exc
    if not isinstance(held, list):
        raise NotBrought("Expected a JSON array of cookie objects.")
    rows, now = [], time.time()
    for one in held:
        if not isinstance(one, dict) or not all(isinstance(one.get(key), str) for key in ("domain", "name", "value")) or not one["domain"].strip():
            continue
        host = one["domain"].strip()
        if one.get("hostOnly") is False and not host.startswith("."):
            host = "." + host
        until = next((float(one[key]) for key in ("expirationDate", "expires") if isinstance(one.get(key), (int, float)) and one[key] > 0), None)
        same = {"lax": "Lax", "strict": "Strict", "none": "None", "no_restriction": "None"}.get(str(one.get("sameSite")).lower())
        within = one.get("partitionKey")
        row = {"host": host, "name": one["name"], "value": one["value"], "path": one["path"] if isinstance(one.get("path"), str) else "/",
               "secure": one.get("secure") is True, "http_only": one.get("httpOnly") is True, "same_site": same,
               "until": None if one.get("session") is True else until,
               "within": {"topLevelSite": within["topLevelSite"], "hasCrossSiteAncestor": within.get("hasCrossSiteAncestor") is True}
               if isinstance(within, dict) and isinstance(within.get("topLevelSite"), str) else None}
        if row["until"] is None or row["until"] > now:
            rows.append(row)
    if not rows or not (count := await _written(cdp, rows)):
        raise NotBrought(f"No valid cookies found. {len(held)} entries were skipped due to missing or invalid fields.")
    return {"cookies": count, "note": None}
