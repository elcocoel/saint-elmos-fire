"""Fail a release when shipped feature code identifies the operating system itself.

AGENTS.md: platform differences live in the platform layer; feature code asks that layer and never checks the
operating system. This reads the files a payload ships, from a clean export of a commit, and reports every place
feature code reads the OS's identity: Python's sys.platform, os.name, platform.system() and its kin; Node's
process.platform, process.arch and the os module's platform(), type() and arch(); the browser's navigator.platform and
navigator.userAgent. Imported aliases count (``from sys import platform as p``, ``import { platform } from 'node:os'``,
``const nav = navigator``). Comments, strings and tests don't.

usage: check_platform_boundary.py <export root> [--node-modules DIR] [--json] [--inventory]
       check_platform_boundary.py --commit REV [--repo DIR] [--node-modules DIR] [--json] [--inventory]
Exit 0: no findings. Exit 1: findings (one per line, path:line:col kind). Exit 2: the check could not run.
The JS/TS pass needs Node and the `typescript` package (DIR/typescript, default <repo>/node_modules).
"""
from __future__ import annotations

import argparse
import ast
from fnmatch import fnmatchcase
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]

# What a payload ships (apps/mac/scripts/assemble-payload.sh, used for every target): the engine and the contract
# package, minus their tests and development tools, and the Fire page that Vite bundles from apps/fire's entries.
PYTHON_SCOPE = ("engine/**/*.py", "packages/saint-elmo-contract/**/*.py")
# Every JavaScript and TypeScript spelling: .js .mjs .cjs .jsx .ts .mts .cts .tsx.
SCRIPT_EXTENSIONS = ("js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx")
SCRIPT_SCOPE = tuple(f"{root}/**/*.{ext}" for root in ("engine", "packages/saint-elmo-contract")
                     for ext in SCRIPT_EXTENSIONS)
# The page: these folders, plus every file the entries reach through relative, `@/` and `@elmo/<package>/` imports
# (the Vite preset's aliases), wherever it lives.
WEB_SCOPE = tuple(f"{root}/**/*.{ext}" for root in ("apps/fire/src", "packages/*/src", "packages/composer-voice/lift/src")
                  for ext in SCRIPT_EXTENSIONS)
WEB_ENTRIES = ("apps/fire/src/main.tsx", "apps/fire/src/hud.tsx")
# Removed from the payload by assemble-payload.sh, or never part of a runtime: tests and fixtures.
NOT_SHIPPED = ("engine/tests/**", "engine/tools/no_change/**", "engine/tools/chatterbox_regional.py",
               "engine/tools/gate_chatterbox_ptpt.py", "packages/saint-elmo-contract/tools/**",
               "**/test/**", "**/tests/**", "**/__tests__/**", "**/*.test.*", "**/*.spec.*", "**/*.d.ts", "**/*.d.mts", "**/*.d.cts")

# The platform implementations: the only shipped files that may ask which operating system this is. Each entry says
# what it implements. Everything else asks them. Add a file here only when it *is* the platform layer, never to let a
# feature file pass.
PLATFORM_LAYER = {
    "engine/fire_engine/desktop_platform.py": "the platform layer: per-system paths, app discovery, launching, dialogs",
    "engine/fire_engine/worker_process.py": "process primitives: process groups or Windows job flags, tree kill "
                                          "(killpg or taskkill), timed pipe reads (select or a reader thread)",
    "engine/fire_engine/desktop_gpu.py": "loads the NVIDIA driver library, nvcuda.dll or libcuda.so.1, to read its CUDA "
                                       "version",
    "engine/fire_engine/machine_readings.py": "process, memory, swap and GPU figures from each system's own source: "
                                            "libproc, sysctl, ps and mactop on the Mac, /proc, NVML and DRM on Linux, "
                                            "psutil, PDH and NVML on Windows",
    "engine/fire_engine/this_machine.py": "the one reading of the processors: sysctl on the Mac, kernel32 on Windows, /proc and "
                                          "/sys on Linux",
    "engine/fire_engine/work_kind.py": "says to each system what Fire's work is: kernel32 on Windows, taskpolicy on the Mac, nice "
                                       "and the session's nice value on Linux",
    "engine/fire_engine/computer_facts.py": "what this computer is, for a report: sysctl and system_profiler on the Mac, the "
                                            "registry and kernel32 on Windows, /proc, /sys and lspci on Linux",
    "packages/ui/src/client-platform.ts": "the page's platform layer: reads the browser's platform name and user agent "
                                          "for keyboard chords and the phone app's marker",
    "engine/saint_elmo_kit/kit_platform.py": "the kit's own platform layer (the kit imports no fire_engine): owner-only "
                                            "files, pid checks, sockets and process groups for bridges",
    "packages/saint-elmo-contract/connect/app-folder.mjs": "the contract client's adapter: the installed app's folder "
                                                          "where each system's native shell writes it",
    "engine/fire_engine/desktop_vcrt.py": "Microsoft's C++ runtime for Fire's venvs, which exists only on Windows",
    "engine/fire_engine/desktop_start.py": "the Windows and Linux engine start, the Python peer of the Mac's engine/start: "
                                         "exec on Linux, a child under the shell's job on Windows",
}

# Never read by this check, so nothing in them can be excused by it: the native shells, which are the platform
# (AGENTS.md: "each platform's shell"), and build tools, which run on the build machine, not the user's.
OUT_OF_SCOPE = {
    "apps/desktop/**": "native shell for Windows and Linux (Electron main, broker, preload)",
    "apps/mac/**": "native shell for the Mac (Swift) and its build scripts",
    "apps/ios/**": "native shell for iPhone and iPad (Swift)",
    "engine/start, engine/bootstrap": "the payload's native launch scripts, run by each shell",
    "tools/**, apps/*/scripts/**, **/vite*.ts": "build and release tools, run on the build machine",
    "apps/* (every other app)": "another app, not in this payload",
}

PY_ATTRS = {
    "sys": {"platform", "getwindowsversion"},
    "os": {"name", "uname"},
    "platform": {"system", "machine", "processor", "platform", "uname", "release", "version", "mac_ver", "win32_ver",
                 "win32_edition", "win32_is_iot", "libc_ver", "architecture", "freedesktop_os_release", "android_ver",
                 "ios_ver"},
    "sysconfig": {"get_platform"},
    "distutils.util": {"get_platform"},
}


# The layer names the platform as a key (mac-arm64, win-x64, linux-x64, linux-arm64). Feature code may use the key to
# look up per-platform data, which has an entry for every platform; comparing it to a literal is an OS check again.
LAYER_MODULE = "desktop_platform"
KEY_FUNCTIONS = {"platform_key", "target"}


def _literal(node):
    if isinstance(node, ast.Constant):
        return isinstance(node.value, str)
    if isinstance(node, (ast.Tuple, ast.List, ast.Set)):
        return any(_literal(e) for e in node.elts)
    if isinstance(node, ast.JoinedStr):
        return True
    return False


class CannotRun(Exception):
    """The check could not read what ships (exit 2): a missing tool, a file that doesn't parse, a wrong root."""


def _match(path, patterns):
    return any(fnmatchcase(path, p) or (p.startswith("**/") and fnmatchcase(path, p[3:])) for p in patterns)


def shipped(root, scope):
    files = set()
    for pattern in scope:
        files.update(p.relative_to(root).as_posix() for p in root.glob(pattern) if p.is_file())
    return sorted(f for f in files if not _match(f, NOT_SHIPPED))


class _PythonReads(ast.NodeVisitor):
    """Every load of an OS identity in one module: through the module (``sys.platform``, ``s.platform`` after
    ``import sys as s``, ``getattr(sys, "platform")``), or a name imported from it (``from os import name as n``)."""

    def __init__(self):
        self.modules = {}   # local name -> module
        self.names = {}     # local name -> "module.attr"
        self.layer = set()  # local names of the platform layer's module
        self.keyed = {"platform_key"}  # local names of its key functions (platform_key, target)
        self.keys = set()   # local names holding a key
        self.found = []

    def _add(self, node, what):
        self.found.append((node.lineno, node.col_offset + 1, what))

    def _module_of(self, node):
        if isinstance(node, ast.Name):
            return self.modules.get(node.id)
        if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name):
            dotted = f"{self.modules.get(node.value.id)}.{node.attr}"
            return dotted if dotted in PY_ATTRS else None
        return None

    @staticmethod
    def _imported_module(node):
        """``importlib.import_module("sys")`` and ``__import__("sys")``."""
        if isinstance(node, ast.Call) and node.args and isinstance(node.args[0], ast.Constant) \
                and isinstance(node.args[0].value, str):
            func = node.func
            name = func.id if isinstance(func, ast.Name) else func.attr if isinstance(func, ast.Attribute) else ""
            if name in ("import_module", "__import__") and node.args[0].value in PY_ATTRS:
                return node.args[0].value
        return None

    def _is_key(self, node):
        """A platform key from the layer: ``platform_key()``, ``desktop_platform.target()``, or a name holding one."""
        if isinstance(node, ast.Name):
            return node.id in self.keys
        if not isinstance(node, ast.Call):
            return False
        func = node.func
        if isinstance(func, ast.Name):
            return func.id in self.keyed
        return isinstance(func, ast.Attribute) and func.attr in KEY_FUNCTIONS and (
            func.attr == "platform_key" or (isinstance(func.value, ast.Name) and func.value.id in self.layer))

    def collect(self, tree):
        # Aliases first, wherever they are bound, so a use above a function-level import is still seen.
        for node in ast.walk(tree):
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                self._collect_layer(node)
            if isinstance(node, ast.Import):
                for alias in node.names:
                    if alias.asname:
                        if alias.name in PY_ATTRS:
                            self.modules[alias.asname] = alias.name
                    else:
                        top = alias.name.split(".")[0]
                        if top in PY_ATTRS or alias.name in PY_ATTRS:
                            self.modules[top] = top
            elif isinstance(node, ast.ImportFrom) and node.module and not node.level:
                for alias in node.names:
                    dotted = f"{node.module}.{alias.name}"
                    local = alias.asname or alias.name
                    if dotted in PY_ATTRS:
                        self.modules[local] = dotted
                    elif alias.name in PY_ATTRS.get(node.module, ()):
                        self.names[local] = dotted
                        self._add(node, f"import {dotted}")
            elif isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
                module = self._imported_module(node.value)
                if module is None and isinstance(node.value, ast.Name):
                    module = self.modules.get(node.value.id)
                if module:
                    self.modules[node.targets[0].id] = module
        # Then the names that hold a key (``key = platform_key()``), once the key functions are known.
        for node in ast.walk(tree):
            if isinstance(node, (ast.Assign, ast.AnnAssign)) and node.value is not None and self._is_key(node.value):
                for name in (node.targets if isinstance(node, ast.Assign) else [node.target]):
                    if isinstance(name, ast.Name):
                        self.keys.add(name.id)
            elif isinstance(node, ast.NamedExpr) and self._is_key(node.value):
                self.keys.add(node.target.id)

    def _collect_layer(self, node):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name.split(".")[-1] == LAYER_MODULE:
                    if alias.asname:
                        self.layer.add(alias.asname)
            return
        module = node.module or ""
        for alias in node.names:
            local = alias.asname or alias.name
            if module.split(".")[-1] == LAYER_MODULE and alias.name in KEY_FUNCTIONS:
                self.keyed.add(local)
            elif alias.name == LAYER_MODULE:
                self.layer.add(local)

    def visit_Attribute(self, node):
        module = self._module_of(node.value)
        if module is None:
            module = self._imported_module(node.value)
        if module and node.attr in PY_ATTRS.get(module, ()):
            self._add(node, f"{module}.{node.attr}")
        if self._is_key(node.value):  # key.startswith("win"), key.split("-")
            self._add(node, f"platform key .{node.attr}")
        self.generic_visit(node)

    def visit_Compare(self, node):
        # key == "win-x64", key in ("mac-arm64", ...): the key names data, it is never tested.
        sides = [node.left, *node.comparators]
        if any(self._is_key(side) for side in sides) and any(_literal(side) for side in sides):
            self._add(node, "platform key compared to a literal")
        self.generic_visit(node)

    def visit_Match(self, node):
        if self._is_key(node.subject):
            self._add(node, "platform key matched against literals")
        self.generic_visit(node)

    def visit_Name(self, node):
        if isinstance(node.ctx, ast.Load) and node.id in self.names:
            self._add(node, self.names[node.id])

    def visit_Call(self, node):
        # for_system(mac=True, windows=False, linux=False) is an OS check written as data: a capability belongs in the
        # layer under its own name.
        name = node.func.id if isinstance(node.func, ast.Name) else node.func.attr \
            if isinstance(node.func, ast.Attribute) else ""
        if name == "for_system" and node.keywords and all(
                isinstance(k.value, ast.Constant) and (k.value.value is None or isinstance(k.value.value, bool))
                for k in node.keywords):
            self._add(node, "for_system with only True/False")
        if isinstance(node.func, ast.Name) and node.func.id == "getattr" and len(node.args) >= 2 \
                and isinstance(node.args[1], ast.Constant) and isinstance(node.args[1].value, str):
            module = self._module_of(node.args[0]) or self._imported_module(node.args[0])
            if module and node.args[1].value in PY_ATTRS.get(module, ()):
                self._add(node, f"{module}.{node.args[1].value}")
        self.generic_visit(node)


def python_findings(source, filename="<source>"):
    tree = ast.parse(source, filename)
    reads = _PythonReads()
    reads.collect(tree)
    reads.visit(tree)
    return sorted(set(reads.found))


def _typescript(node_modules):
    candidates = [Path(node_modules)] if node_modules else [REPO / "node_modules"]
    for folder in candidates:
        if (folder / "typescript" / "package.json").is_file():
            return folder / "typescript"
    raise CannotRun(f"the JS/TS pass needs the typescript package; looked in {', '.join(map(str, candidates))}")


def script_findings(root, files, entries, node_modules, exempt=()):
    node = shutil.which("node")
    if not node:
        raise CannotRun("the JS/TS pass needs Node")
    request = json.dumps({"root": str(root), "files": files, "entries": entries, "exempt": sorted(exempt),
                          "typescript": str(_typescript(node_modules))})
    proc = subprocess.run([node, str(HERE / "platform_boundary.cjs")], input=request, capture_output=True, text=True)
    if proc.returncode != 0:
        raise CannotRun(f"the JS/TS pass failed:\n{proc.stderr}")
    return json.loads(proc.stdout)


def check(root, node_modules=None):
    root = Path(root).resolve()
    if not (root / "engine").is_dir():
        raise CannotRun(f"{root} is not an export of this repo (no engine/)")
    python = [f for f in shipped(root, PYTHON_SCOPE) if f not in PLATFORM_LAYER]
    scripts = [f for f in shipped(root, SCRIPT_SCOPE) if f not in PLATFORM_LAYER]
    web = [f for f in shipped(root, WEB_SCOPE) if f not in PLATFORM_LAYER]
    findings = []
    for rel in python:
        try:
            found = python_findings((root / rel).read_text(encoding="utf-8"), rel)
        except SyntaxError as exc:
            raise CannotRun(f"{rel} does not parse: {exc}")
        findings += [{"file": rel, "line": line, "col": col, "kind": kind} for line, col, kind in found]
    js = script_findings(root, scripts + web, [e for e in WEB_ENTRIES if (root / e).is_file()], node_modules,
                         PLATFORM_LAYER)
    findings += js["findings"]
    findings.sort(key=lambda f: (f["file"], f["line"], f["col"]))
    exempt = sorted(f for f in PLATFORM_LAYER if (root / f).is_file())
    inventory = {"python": len(python), "scripts": len(scripts), "web": len(web),
                 "webReachable": len(js["reachable"]), "webOutside": js["outside"], "webEntries": list(WEB_ENTRIES),
                 "pythonEntries": _python_entries(root), "platformLayer": exempt,
                 "outOfScope": OUT_OF_SCOPE}
    return findings, inventory


def _python_entries(root):
    """What a payload starts as its own process: the engine, its workers and every connection's bridge."""
    entries = ["engine/fire_engine/__main__.py", "engine/fire_engine/desktop_start.py",
               "engine/fire_engine/desktop_bootstrap.py", "engine/fire_engine/boxes/__main__.py"]
    entries += sorted(p.relative_to(root).as_posix() for p in (root / "engine/connections").glob("*/bridge.py"))
    entries += sorted(p.relative_to(root).as_posix() for p in (root / "engine/tools").glob("*.py"))
    return [e for e in entries if (root / e).is_file()]


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("root", nargs="?", help="a clean export of the commit (git archive)")
    parser.add_argument("--commit", help="export this commit to a temporary folder and check it")
    parser.add_argument("--repo", default=str(REPO), help="the repository --commit is read from")
    parser.add_argument("--node-modules", help="the folder holding the typescript package")
    parser.add_argument("--json", action="store_true", help="print findings and inventory as JSON")
    parser.add_argument("--inventory", action="store_true", help="also print what was read")
    args = parser.parse_args(argv)
    if bool(args.root) == bool(args.commit):
        parser.error("give an export root or --commit, not both")
    try:
        with tempfile.TemporaryDirectory() as work:
            root = args.root
            if args.commit:
                archive = subprocess.run(["git", "-C", args.repo, "archive", args.commit], capture_output=True)
                if archive.returncode:
                    raise CannotRun(f"git archive {args.commit}: {archive.stderr.decode(errors='replace').strip()}")
                subprocess.run(["tar", "-x", "-C", work], input=archive.stdout, check=True)
                root = work
            findings, inventory = check(root, args.node_modules)
    except (CannotRun, OSError, subprocess.CalledProcessError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    if args.json:
        print(json.dumps({"findings": findings, "inventory": inventory}, indent=1))
    else:
        if args.inventory:
            print(f"read: {inventory['python']} Python, {inventory['scripts']} engine/contract scripts, "
                  f"{inventory['web']} page sources ({inventory['webReachable']} reached from "
                  f"{', '.join(inventory['webEntries'])}), {len(inventory['webOutside'])} reached outside them")
            print("platform layer: " + ", ".join(inventory["platformLayer"]))
        for f in findings:
            print(f"{f['file']}:{f['line']}:{f['col']} {f['kind']}")
        files = len({f["file"] for f in findings})
        print(f"{len(findings)} OS checks in {files} feature files" if findings else "No OS checks in feature code.",
              file=sys.stderr)
    return 1 if findings else 0


if __name__ == "__main__":
    sys.exit(main())
