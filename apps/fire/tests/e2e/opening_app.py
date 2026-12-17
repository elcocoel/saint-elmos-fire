"""A made-up app for test_opening.py: the kit's fixture home under another name, that comes up the way the test says.

    python opening_app.py <id> <name> <behaviour file> <folder>

The behaviour file is read at each start: ``{"after": <seconds>, "then": "works" | "signed out" | "error" | "silent"}``.
"""
import asyncio
import json
import sys
import time
from pathlib import Path

from saint_elmo_kit import fixture_home, registry
from saint_elmo_kit.host import Host, RpcError

home_id, name, behaviour, folder = sys.argv[1:5]
do = json.loads(Path(behaviour).read_text())
if do["then"] == "silent":  # it runs and never says anything
    time.sleep(3600)
time.sleep(do["after"])
if do["then"] == "signed out":
    sys.exit(f"{name} is signed out. Sign in to it, then try again.")

plain = fixture_home.FixtureHome.profile


def profile(home: str = "fixture") -> dict:
    kept = plain(home)
    return {**kept, "home": {**kept["home"], "name": name}}


fixture_home.FixtureHome.profile = staticmethod(profile)
if do["then"] == "error":
    def refuse(self, conn, params):
        raise RpcError(-32603, f"{name} can't read its chats.")

    Host._initialize = refuse
asyncio.run(fixture_home.run(registry.homes_dir(), Path(folder), mode="full", tcp=False, home_id=home_id, delta_ms=30))
