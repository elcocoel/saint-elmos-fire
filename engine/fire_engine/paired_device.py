"""Which paired device a request comes from, on the phone door.

One door (``phone``) serves every paired iPhone and iPad, with one app and one lane. What each device keeps for itself
(its closed chats, fire_engine/hidden_chats.py; an iPad's panes, fire_engine/pane_layout.py) needs to know which one
asks: the door's guard (fire_engine/phone_door.py) sets it here from the device's token, for the request, its streams
and the tasks they start. None: this machine's own window, or another app's door.
"""

from __future__ import annotations

import re
from contextvars import ContextVar
from dataclasses import dataclass


@dataclass(frozen=True)
class PairedDevice:
    id: str
    iphone: bool = False


paired_device: ContextVar[PairedDevice | None] = ContextVar("fire_paired_device", default=None)


def is_iphone(name: str, agent: str = "") -> bool:
    """An iPhone, from the name it paired with: iOS gives an app "iPhone" or "iPad" there (apps/ios FirePhoneApp.swift,
    ``UIDevice.current.name``). A name that says neither: its web view's user agent, where an iPhone always says iPhone and an iPad
    never does. The window's size says nothing: an iPad in a narrow window is an iPad."""
    said = re.search(r"iphone|ipad", name, re.IGNORECASE)
    return (said.group(0).lower() if said else "iphone" if re.search(r"\biPhone\b", agent) else "ipad") == "iphone"


__all__ = ["PairedDevice", "is_iphone", "paired_device"]
