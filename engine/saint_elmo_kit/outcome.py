"""How a test run went, in the words its own output has: "48 passed", "2 failed".

Read from the summary line each common test program ends with, never worked out: a run that says how many failed gives
those words, else how many passed. An output with several such summaries (a workspace's packages, Cargo's binaries) has no
one line that says it all, so it gives nothing, unless one of them alone counts any failures. Go counts no tests: it says
``ok`` or ``FAIL``.
"""

from __future__ import annotations

import re

#: On a finished call (its ``_meta``): these words, read from all it printed, before ``tool_facts.output`` cuts it.
OUTCOME = "saint-elmo/outcome"

_COLOURS = re.compile(r"\x1b\[[0-9;]*m")
_LINE = re.compile("|".join((
    r"^ *Tests:? +(?P<counts>\d+ (?:failed|passed|skipped|todo).*)$",  # Vitest, Jest
    r"^(?:=+ )?(?P<pytest>\d+ (?:failed|passed|error|skipped|warning|deselected|xfailed|xpassed).*) in [\d.]+s(?: \([\d:]+\))?(?: =+)?$",
    r"^test result: (?:ok|FAILED)\. (?P<cargo>\d+ passed; \d+ failed;.*)$",
    r"^ +(?P<playwright>\d+ failed)\n +\[?\S.* › .*$",
    r"^ +(?P<played>\d+ passed) \([\d.]+(?:ms|s|m|h)\)$",
)), re.M)
#: Xcode sums its suites up one inside the other; the outermost is the run.
_XCODE = re.compile(r"^Test Suite '(?:All|Selected) tests' (?:passed|failed) at .*\n\s*Executed (\d+ tests?), with (\d+ failures?) ", re.M)
_SWIFT = re.compile(r"^\S+ +Test run with (\d+ tests?)(?: in \d+ suites?)? (?:passed after |failed after .* with (\d+ issues?))", re.M)
_COUNT = re.compile(r"\b(\d+) (passed|failed|errors?)\b")
_GO = re.compile(r"^(?:(ok) {2}\t\S+\t(?:[\d.]+s|\(cached\))|(FAIL)\t\S+(?:\t[\d.]+s| \[[a-z ]+\])$)", re.M)


def outcome(text: str) -> str | None:
    """The outcome a test program's output says, or None."""
    if not any(word in text for word in ("passed", "failed", " error", "Executed ", "ok  \t", "FAIL\t")):
        return None
    text = _COLOURS.sub("", text).replace("\r\n", "\n")
    good, bad = [], []
    for line in _LINE.finditer(text):
        counts = {what.rstrip("s"): f"{number} {what}" for number, what in _COUNT.findall(line[line.lastgroup]) if int(number)}
        if said := counts.get("failed") or counts.get("error"):
            bad.append(said)
        elif said := counts.get("passed"):
            good.append(said)
    for tests, failures in _XCODE.findall(text):
        if not failures.startswith("0 "):
            bad.append(failures)
        elif not tests.startswith("0 "):
            good.append(f"{tests}, {failures}")
    for tests, issues in _SWIFT.findall(text):
        if issues:
            bad.append(issues)
        elif not tests.startswith("0 "):
            good.append(f"{tests} passed")
    if bad or good:
        one = bad or good
        return one[0] if len(one) == 1 else None
    went = {fail or ok for ok, fail in _GO.findall(text)}
    return "FAIL" if "FAIL" in went else "ok" if went else None


__all__ = ["OUTCOME", "outcome"]
