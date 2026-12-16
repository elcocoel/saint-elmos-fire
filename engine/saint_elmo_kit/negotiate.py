# Ported from the Agent Host Protocol 1.1.0, types/version/registry.ts (negotiateProtocolVersion,
# compareProtocolVersions), tag spec/v1.1.0, commit a501ea48. MIT License, Copyright (c) Microsoft Corporation;
# the licence's full text is at the top of ahp_reducers.py.
"""AHP version negotiation, AHP's own algorithm, with the profile's baselines.

AHP's host picks the highest client-offered version that is caret-compatible with one of its baselines. Its test
cases (``version-negotiation.json``) assume a host whose baselines are 1.0.0 and 0.9.0; Fire's bridges speak the
1.x line only, so their baseline is 1.0.0 (``contract.json`` → ``ahp.negotiationBaselines``).
"""

from __future__ import annotations

import re
from typing import Iterable

_SEMVER = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")
BASELINES = ("1.0.0",)


class InvalidVersion(ValueError):
    pass


def parse(version: str) -> tuple[int, int, int]:
    match = _SEMVER.fullmatch(version) if isinstance(version, str) else None
    if not match:
        raise InvalidVersion(f"Invalid protocol version: {version!r}")
    return int(match[1]), int(match[2]), int(match[3])


def compare(a: str, b: str) -> int:
    pa, pb = parse(a), parse(b)
    return (pa > pb) - (pa < pb)


def negotiate(offered: Iterable[str], baselines: Iterable[str] = BASELINES) -> str | None:
    """The version to speak, or None (the host then answers UnsupportedProtocolVersion). Raises InvalidVersion on a
    malformed offer, which the host answers with InvalidParams."""
    bases = [parse(b) for b in baselines]
    selected: str | None = None
    for version in offered:
        major, minor, patch = parse(version)
        compatible = any(
            major == bm and (major > 0 or minor == bn) and (major > 0 or minor > 0 or patch == bp)
            and (major, minor, patch) >= (bm, bn, bp)
            for bm, bn, bp in bases
        )
        if compatible and (selected is None or compare(version, selected) > 0):
            selected = version
    return selected
