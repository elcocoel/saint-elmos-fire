"""The engine names this system as Node does (desktop_platform.node_platform), for what it asks and tells Orca."""
import sys

from fire_engine import desktop_platform


def test_node_platform_is_nodes_name_for_this_system(monkeypatch):
    assert desktop_platform.node_platform() == sys.platform
    monkeypatch.setattr(sys, "platform", "win32")
    assert desktop_platform.node_platform() == "win32"
