"""Read by Hermes' own Python as it starts, only when Fire starts it for one of its scripts (native_python.py, ``call``).

A Store package starts nothing but the programs it names, and its Python isn't one of them; its launcher is. The launcher
puts Hermes' folders in place, imports ``hermes_cli.main`` and calls its function: Fire's script is what it calls here, once
that import is over (Hermes loads its plugins on other threads, which wait for one that isn't)."""
import importlib.util
import os
import runpy
import sys

SCRIPT = os.environ.pop("FIRE_HERMES_SCRIPT", "")
ENTRY = "hermes_cli.main"


def run():
    del sys.modules[ENTRY]  # from here on it is Hermes' own
    del sys.modules["hermes_cli"].main
    # What Hermes starts finds the same folders (BROUGHT in native_python.py).
    os.environ.update(PYTHONPATH=os.pathsep.join(sys.path[:2]), HERMES_SITE=sys.path[1])
    sys.path.append(os.path.dirname(SCRIPT))
    sys.argv[1:] = [SCRIPT]
    runpy.run_path(SCRIPT, run_name="__main__")


class Instead:
    @classmethod
    def find_spec(cls, name, path=None, target=None):
        if name != ENTRY:
            return None
        sys.meta_path.remove(cls)
        return importlib.util.spec_from_loader(name, cls)

    @staticmethod
    def create_module(spec):
        return None

    @staticmethod
    def exec_module(module):
        module.main = run


if SCRIPT:
    # Hermes finds its own modules, never one of the same name beside this file.
    HERE = os.path.dirname(os.path.realpath(__file__))
    sys.path[:] = [folder for folder in sys.path if os.path.realpath(folder) != HERE]
    sys.meta_path.insert(0, Instead)
