"""An app's installer that stopped: setup's tile says what happened or what to do, in a few plain words; the
installer's own words are behind Copy (fire_engine/homes/said.py, ``stopped``)."""
import errno
import io
import re
import socket
import urllib.error

import pytest

from fire_engine.connection_setup import InstallerStopped
from fire_engine.homes import said

INSIDE = re.compile(r"curl: |npm|exception|error|errno|exit|\bcode\b|\b\d{3}\b|[/\\{}<>]", re.I)


def ended(words, code=1):
    return InstallerStopped("pi", f"its installer ended with {code}: {words}", output=words, code=code)


def asked(reason):
    return urllib.error.URLError(reason)


@pytest.mark.parametrize("err,line,short", [
    # Fire's own request for the installer
    (asked(socket.gaierror(8, "nodename nor servname provided, or not known")), "No internet", "No internet"),
    (urllib.error.HTTPError("https://pi.dev/install.sh", 403, "Forbidden", {}, io.BytesIO()), "Refused. Try another network", "Refused. Try another network"),
    (urllib.error.HTTPError("https://pi.dev/install.sh", 503, "Busy", {}, io.BytesIO()), "Server busy. Try again later", "Server busy. Try again later"),
    (asked(PermissionError(errno.EACCES, "An attempt was made to access a socket in a way forbidden")), "Refused. Try another network", "Refused. Try another network"),
    # the maker's script, in the words of what it runs
    (ended("curl: (6) Could not resolve host: pi.dev", 6), "No internet", "No internet"),
    (ended("curl: (7) Failed to connect to pi.dev port 443 after 3 ms: Couldn't connect to server", 7), "No internet", None),
    (ended("curl: (22) The requested URL returned error: 403", 22), "Refused. Try another network", None),
    (ended("curl: (22) The requested URL returned error: 503", 22), "Server busy. Try again later", None),
    (ended("curl: (28) Operation timed out after 30000 milliseconds", 28), "Download stalled", None),
    (ended("curl: (56) Recv failure: Connection reset by peer", 56), "Connection lost", None),
    (ended("curl: (60) SSL certificate problem: self-signed certificate in certificate chain", 60), "Not secure. Try another network", None),
    (ended("curl: (60) SSL certificate problem: certificate has expired", 60), "Set this computer’s date", None),
    (ended("npm error code ENOTFOUND\nnpm error network request to https://registry.npmjs.org/pi failed"), "No internet", None),
    (ended("npm error code ENOSPC"), "Disk full. Free up space", "Disk full. Free up space"),
    (ended("Invoke-WebRequest : The remote name could not be resolved: 'pi.dev'"), "No internet", None),
    (ended("The remote server returned an error: (403) Forbidden."), "Refused. Try another network", None),
    (ended("There is not enough space on the disk."), "Disk full. Free up space", None),
    (ended("mkdir: /usr/local/pi: Permission denied"), "Pi’s installer can’t save its files", "Can’t save its files"),
    (ended("install.sh: line 64: unzip: command not found", 127), "Pi needs unzip. Install it first", "Needs unzip"),
    (ended("sh: 12: git: not found", 127), "Pi needs git. Install it first", "Needs git"),
    (ended("sh: 1: node: not found", 127), "Update Node.js", "Update Node.js"),
    (ended("install.ps1 cannot be loaded because running scripts is disabled on this system."), "This computer blocks Pi’s installer", "Blocked on this computer"),
    (InstallerStopped("pi", "its installer was stopped after 1800 seconds", slow=True), "Pi’s installer took too long", "Took too long"),
    # nothing known explains it: never a guess
    (ended("Segmentation fault: 11", 139), "Pi’s installer stopped", "Installer stopped"),
    (ended("installed 503 MB, then stopped"), "Pi’s installer stopped", None),
    (TypeError("'NoneType' object is not subscriptable"), "Pi’s installer stopped", None),
])
def test_the_tile_says_what_happened_and_what_to_do(err, line, short):
    sentence = said.stopped(err, "Pi")
    assert sentence == line  # the button beside it says the rest
    assert not INSIDE.search(sentence), sentence
    brief = said.short(sentence, "Pi")
    assert brief and len(brief) <= 42 and brief == (short or brief)


def test_every_short_sentence_is_found_again():
    for whole, brief in said.STOPPED_SHORT.items():
        assert said.short(whole.format(name="Pi", tool="git"), "Pi") == brief.format(tool="git")
