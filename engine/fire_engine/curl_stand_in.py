"""``curl`` for a maker's install script on a machine that has none (a new Ubuntu desktop has wget only).

Cursor's and OpenCode's scripts call curl and know nothing else. ``path`` puts a program of that name in the script's own
scratch folder, last on its PATH, so a curl that is there always wins; it goes with the folder. Run as a program this file
is that curl: the options those scripts use, and curl's exit codes. An option it doesn't know stops it (2) with the
option's name, so the script fails in words instead of doing something else than its maker meant.

Stdlib and the platform layer only: Fire's own Python runs it, apart from the engine.
"""
from __future__ import annotations

import http.client
import os
import shlex
import shutil
import socket
import ssl
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

CHUNK = 256 * 1024
#: The options that take a value, by the name used below; and the ones that are a switch, or change nothing here.
VALUES = {"-o": "output", "--output": "output", "-w": "write", "--write-out": "write", "-D": "headers", "--dump-header": "headers",
          "-H": "header", "--header": "header", "-A": "agent", "--user-agent": "agent", "--proto": "proto",
          "--proto-redir": "redir", "--max-redirs": "hops", "--connect-timeout": "connect", "-m": "seconds", "--max-time": "seconds"}
SWITCHES = {"-f": "fail", "--fail": "fail", "-s": "silent", "--silent": "silent", "-S": "show", "--show-error": "show",
            "-L": "follow", "--location": "follow", "-I": "head", "--head": "head", "-#": "", "--progress-bar": ""}
#: A stalled connection ends after this long, where the script set no limit.
STALLED_S = 60


def path(folder: Path, search: str | None = None) -> dict:
    """The environment that gives a script a curl: empty where ``search`` (the PATH it runs with) has one."""
    search = search or os.environ.get("PATH", os.defpath)
    if shutil.which("curl", path=search):
        return {}
    programs = folder / "programs"
    programs.mkdir()
    program = programs / "curl"
    program.write_text(f'#!/bin/sh\nexec {shlex.quote(sys.executable)} -I {shlex.quote(str(Path(__file__).resolve()))} "$@"\n',
                       encoding="utf-8")
    program.chmod(0o700)
    return {"PATH": search + os.pathsep + str(programs)}


class Stop(Exception):
    """Curl's exit code and its words."""


def parse(argv):
    given, urls, words = {"header": []}, [], list(argv)
    while words:
        word = words.pop(0)
        if word.startswith("--") or word in VALUES or not word.startswith("-") or len(word) < 3:
            parts = [word]
        else:  # -fsSLo: letters together, the last one may take the next word
            parts = ["-" + letter for letter in word[1:]]
        for part in parts:
            if not part.startswith("-"):
                urls.append(part)
            elif part in SWITCHES:
                given[SWITCHES[part]] = True
            elif part in VALUES and part is parts[-1] and words:
                value = words.pop(0)
                if part in ("-H", "--header"):
                    given["header"].append(value)
                else:
                    given[VALUES[part]] = value
            else:
                raise Stop(2, f"option {part}: is unknown")
    if len(urls) != 1:
        raise Stop(2, "one address is needed")
    return given, urls[0]


def allowed(url, protocols):
    """``=https`` and the like; without a list, http and https."""
    names = [name.lstrip("=") for name in (protocols or "http,https").split(",")]
    if url.partition("://")[0].lower() not in names:
        raise Stop(1, f"{url.partition('://')[0]}: this address is not allowed")


class Redirects(urllib.request.HTTPRedirectHandler):
    def __init__(self, given):
        self.given = given
        self.max_redirections = int(given.get("hops", 50))

    def redirect_request(self, request, fp, code, message, headers, address):
        if not self.given.get("follow"):
            return None  # the answer itself, as curl gives it
        if self.max_redirections <= 0:
            raise Stop(47, "Maximum (0) redirects followed")
        allowed(address, self.given.get("redir") or ("https" if request.full_url.startswith("https:") else None))
        return super().redirect_request(request, fp, code, message, headers, address)


def fetch(given, url):
    from fire_engine.desktop_platform import download_tls_context
    allowed(url, given.get("proto"))
    request = urllib.request.Request(url, method="HEAD" if given.get("head") else "GET",
                                     headers={"User-Agent": given.get("agent", "Fire")})
    for line in given["header"]:
        name, _, value = line.partition(":")
        request.add_header(name.strip(), value.strip())
    opener = urllib.request.build_opener(urllib.request.HTTPSHandler(context=download_tls_context()), Redirects(given))
    ends = time.monotonic() + float(given["seconds"]) if "seconds" in given else None
    try:
        answer = opener.open(request, timeout=float(given.get("connect") or given.get("seconds") or STALLED_S))
    except urllib.error.HTTPError as error:
        answer = error  # also a redirect that isn't followed
    with answer:
        code = answer.status
        if code >= 400 and given.get("fail"):
            write_out(given, code)
            raise Stop(22, f"The requested URL returned error: {code}")
        head = f"HTTP/1.1 {code}\r\n{''.join(f'{name}: {value}{chr(13)}{chr(10)}' for name, value in answer.headers.items())}\r\n"
        if "headers" in given:
            Path(given["headers"]).write_text(head, encoding="latin-1")
        output = open(given["output"], "wb") if given.get("output", "-") != "-" else None
        try:
            to = output or sys.stdout.buffer
            if given.get("head"):
                to.write(head.encode("latin-1"))
            length, done = answer.headers.get("Content-Length"), 0
            while not given.get("head") and (chunk := answer.read(CHUNK)):
                to.write(chunk)
                done += len(chunk)
                if ends and time.monotonic() > ends:
                    raise Stop(28, "Operation timed out")
            to.flush()
            if length and not given.get("head") and done < int(length):
                raise Stop(18, f"transfer closed with {int(length) - done} bytes remaining to read")
        finally:
            if output:
                output.close()
    write_out(given, code)


def write_out(given, code):
    if "write" in given:
        text = given["write"].replace("%{http_code}", str(code)).replace("%{response_code}", str(code)).replace("\\n", "\n")
        sys.stdout.write(text)
        sys.stdout.flush()


def main(argv):
    given = {}
    try:
        given, url = parse(argv)
        fetch(given, url)
        return 0
    except Stop as stop:
        code, words = stop.args
    except (urllib.error.URLError, OSError) as error:
        reason = getattr(error, "reason", error)
        code = (6 if isinstance(reason, socket.gaierror) else 28 if isinstance(reason, TimeoutError)
                else 60 if isinstance(reason, ssl.SSLCertVerificationError) else 35 if isinstance(reason, ssl.SSLError) else 7)
        words = str(reason)
    except http.client.HTTPException as error:
        code, words = 18, f"the transfer broke off: {error!r}"
    if given.get("show") or not given.get("silent"):
        print(f"curl: ({code}) {words}", file=sys.stderr)
    return code


if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    sys.exit(main(sys.argv[1:]))
