"""Switches for libraries that would otherwise report home.

ONNX Runtime (turn taking, Light's voice) sends usage events to Microsoft by default: the program's full path, the
machine's size, a hashed device id. Both names are read while the library is imported, so they are set before any import
of it, and every process Fire starts inherits them:

* ``ORT_DISABLE_TELEMETRY`` is the library's own switch on the Mac and Linux: no uploader, no event, and events an
  earlier run left on disk are not opened or sent. The Windows build ignores it.
* ``ORT_RUNNING_UNIT_TESTS`` is what the library's own tests use: it turns telemetry off in every build, on Windows too,
  where the library then never registers with Windows' diagnostics service.

Versions before 1.32 know neither name. Those Fire uses on the Mac and Linux have no uploader; Windows gets 1.32
(boxes/locks/desktop/core.in). ``engine/tests/test_library_switches.py`` holds all of it.
"""

import os

SWITCHES = {"ORT_DISABLE_TELEMETRY": "1", "ORT_RUNNING_UNIT_TESTS": "1"}


def apply(env=os.environ) -> None:
    """Set over whatever is there: an inherited ``0`` would switch it back on."""
    env.update(SWITCHES)
