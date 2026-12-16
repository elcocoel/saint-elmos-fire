"""The build guard that keeps OS checks out of shipped feature code (tools/release/check_platform_boundary.py).

Each case is a small export: a file at a shipped path, then the guard's findings for it. Run from the repo:
    .venv/bin/python -m pytest tools/tests/test_platform_boundary.py
The JS/TS cases need Node and node_modules/typescript (FIRE_NODE_MODULES, default <repo>/node_modules).
"""
import importlib.util
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import textwrap
import unittest

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / "tools/release/check_platform_boundary.py"
spec = importlib.util.spec_from_file_location("check_platform_boundary", SCRIPT)
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)


def _node_modules():
    for folder in (os.environ.get("FIRE_NODE_MODULES"), REPO / "node_modules",
                   # A worktree has no node_modules of its own; its primary checkout does.
                   Path(subprocess.run(["git", "-C", str(REPO), "rev-parse", "--path-format=absolute",
                                        "--git-common-dir"], capture_output=True, text=True).stdout.strip()).parent
                   / "node_modules"):
        if folder and (Path(folder) / "typescript/package.json").is_file():
            return str(folder)
    return None


NODE_MODULES = _node_modules()


def kinds(source):
    return [kind for _, _, kind in guard.python_findings(textwrap.dedent(source))]


class PythonReads(unittest.TestCase):
    def test_every_spelling_of_an_os_check_is_found(self):
        cases = {
            "import sys\nsys.platform == 'darwin'": ["sys.platform"],
            "import sys as s\nif s.platform.startswith('win'): pass": ["sys.platform"],
            "from sys import platform\nx = platform": ["import sys.platform", "sys.platform"],
            "from sys import platform as p\ndef f():\n    return p == 'linux'": ["import sys.platform", "sys.platform"],
            "import os\nWINDOWS = os.name == 'nt'": ["os.name"],
            "import os as o\no.name": ["os.name"],
            "from os import name as osname\nosname": ["import os.name", "os.name"],
            "import os\nos.uname().sysname": ["os.uname"],
            "import platform\nplatform.system()": ["platform.system"],
            "import platform\nplatform.machine().lower()": ["platform.machine"],
            "import platform as pf\npf.mac_ver()": ["platform.mac_ver"],
            "from platform import system as sy, machine\nsy(); machine()":
                ["import platform.system", "import platform.machine", "platform.system", "platform.machine"],
            "import sys\ngetattr(sys, 'platform')": ["sys.platform"],
            "import importlib\nm = importlib.import_module('platform')\nm.system()": ["platform.system"],
            "__import__('sys').platform": ["sys.platform"],
            "import sys\nS = sys\nS.platform": ["sys.platform"],
            "import sysconfig\nsysconfig.get_platform()": ["sysconfig.get_platform"],
            "import sys\nsys.getwindowsversion()": ["sys.getwindowsversion"],
            "def f():\n    return sys.platform\nimport sys": ["sys.platform"],  # a later import still binds
        }
        for source, expected in cases.items():
            with self.subTest(source=source):
                self.assertEqual(sorted(kinds(source)), sorted(expected))

    def test_the_platform_key_is_data_never_a_test(self):
        cases = {
            "from fire_engine.desktop_platform import platform_key\nplatform_key() == 'win-x64'":
                ["platform key compared to a literal"],
            "from fire_engine import desktop_platform as dp\nif dp.platform_key() in ('mac-arm64',): pass":
                ["platform key compared to a literal"],
            "from .desktop_platform import target as t\nkey = t()\nkey != 'linux-x64'": ["platform key compared to a literal"],
            "from fire_engine import desktop_platform\nkey = desktop_platform.platform_key()\nkey.startswith('win')":
                ["platform key .startswith"],
            "from fire_engine.desktop_platform import platform_key\nmatch platform_key():\n    case 'mac-arm64': pass":
                ["platform key matched against literals"],
            "from fire_engine import desktop_platform\nif desktop_platform.for_system(mac=True, windows=False, linux=None): pass":
                ["for_system with only True/False"],
        }
        for source, expected in cases.items():
            with self.subTest(source=source):
                self.assertEqual(kinds(source), expected)

    def test_lookups_copy_comments_and_neighbours_pass(self):
        accepted = [
            "from fire_engine.desktop_platform import platform_key\nRECIPES = {}\nRECIPES[platform_key()]",
            "from fire_engine.desktop_platform import platform_key\nkey = platform_key()\ntable.get(key)\nf'{key}.lock'",
            "from fire_engine.boxes import recipes\nrecipes.target(layout, item) == 'x'",  # another module's target
            "from fire_engine.desktop_platform import for_system\nfor_system(mac='/Library', windows=None, linux='/etc')",
            "# sys.platform == 'darwin' only in a comment\nx = 1",
            "MESSAGE = 'Fire checks sys.platform and os.name nowhere'",
            "'''os.name == \"nt\" in a docstring'''",
            "import platform\nplatform.python_version()",
            "import os\nos.sep, os.pathsep, os.environ.get('OS')",
            "platform = 'cli'\nplatform.upper()",  # a variable that happens to be called platform
            "class A:\n    name = 1\nA.name",
            "import sys\nsys.executable, sys.version_info",
        ]
        for source in accepted:
            with self.subTest(source=source):
                self.assertEqual(kinds(source), [])


@unittest.skipUnless(NODE_MODULES, "needs node_modules/typescript")
class ScriptReads(unittest.TestCase):
    def scan(self, source, name="packages/ui/src/case.ts"):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / name
            path.parent.mkdir(parents=True)
            path.write_text(textwrap.dedent(source))
            result = guard.script_findings(Path(root), [name], [], NODE_MODULES)
        return [f["kind"] for f in result["findings"]]

    def test_every_spelling_of_an_os_check_is_found(self):
        cases = {
            "process.platform === 'win32'": ["process.platform"],
            "const a = process.arch;": ["process.arch"],
            "process['platform']": ["process.platform"],
            "globalThis.process.platform": ["process.platform"],
            "process.env.OS === 'Windows_NT'": ["process.env.OS"],
            "import proc from 'node:process';\nproc.platform;": ["process.platform"],
            "import { platform } from 'node:process';\nplatform;": ["import process.platform", "process.platform"],
            "const { platform: p } = process;\np;": ["process.platform", "process.platform"],
            "import os from 'os';\nos.platform();": ["os.platform"],
            "import * as o from 'node:os';\no.type();": ["os.type"],
            "import { arch as a } from 'node:os';\na();": ["import os.arch", "os.arch"],
            "const os = require('os');\nos.release();": ["os.release"],
            "const { platform } = require('node:os');\nplatform();": ["os.platform", "os.platform"],
            "require('os').machine();": ["os.machine"],
            "import os = require('os');\nos.platform();": ["os.platform"],
            "navigator.platform": ["navigator.platform"],
            "window.navigator.userAgent": ["navigator.userAgent"],
            "const nav = globalThis.navigator;\nnav.userAgentData;": ["navigator.userAgentData"],
            "const { userAgent } = navigator;\nuserAgent;": ["navigator.userAgent", "navigator.userAgent"],
            "/Mac/.test(navigator?.platform ?? '')": ["navigator.platform"],
            "const isMac = () => /Mac/.test((navigator as any).platform);": ["navigator.platform"],
        }
        for source, expected in cases.items():
            with self.subTest(source=source):
                self.assertEqual(sorted(self.scan(source)), sorted(expected))

    def test_tsx_and_commonjs_are_parsed_as_themselves(self):
        self.assertEqual(self.scan("export const A = () => <b>{navigator.platform}</b>;", "apps/fire/src/a.tsx"),
                         ["navigator.platform"])
        self.assertEqual(self.scan("module.exports = { p: process.platform };", "engine/fire_engine/a.cjs"),
                         ["process.platform"])

    def test_copy_comments_types_and_neighbours_pass(self):
        accepted = [
            "// process.platform === 'win32'\nconst a = 1;",
            "/* navigator.userAgent */ const b = 2;",
            "const label = 'Uses navigator.platform nowhere';",
            "const t = `process.platform`;",
            "import os from 'node:os';\nos.homedir(); os.tmpdir(); os.EOL;",
            "type P = NodeJS.Platform; let p: typeof process.platform;",
            "process.env.HOME; process.argv; process.cwd();",
            "const o = { platform: 'cli' }; o.platform;",
            "function f(navigator: { platform: string }) { return 1; }",
            "if (typeof navigator === 'undefined') {}",
            "const constructor = 1; toString;",
        ]
        for source in accepted:
            with self.subTest(source=source):
                self.assertEqual(self.scan(source), [])


class Scope(unittest.TestCase):
    def export(self, files):
        root = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: subprocess.run(["rm", "-rf", str(root)]))
        for name, text in files.items():
            (root / name).parent.mkdir(parents=True, exist_ok=True)
            (root / name).write_text(text)
        return root

    def test_shipped_feature_code_fails_and_the_rest_is_not_read(self):
        root = self.export({
            "engine/fire_engine/feature.py": "import sys\nsys.platform\n",
            "engine/connections/x/bridge.py": "import os\nos.name\n",
            "engine/saint_elmo_kit/host.py": "import os\nos.name\n",
            "packages/saint-elmo-contract/connect/a.py": "import platform\nplatform.system()\n",
            # The platform layer, tests, development tools, native shells and build tools are never findings.
            "engine/fire_engine/desktop_platform.py": "import sys\nsys.platform\n",
            "engine/tests/test_a.py": "import sys\nsys.platform\n",
            "engine/tools/no_change/a.py": "import sys\nsys.platform\n",
            "packages/saint-elmo-contract/tools/a.py": "import sys\nsys.platform\n",
            "apps/desktop/broker.py": "import sys\nsys.platform\n",
            "apps/mac/scripts/a.py": "import sys\nsys.platform\n",
            "tools/a.py": "import sys\nsys.platform\n",
        })
        python = guard.shipped(root, guard.PYTHON_SCOPE)
        self.assertEqual(sorted(f for f in python if f not in guard.PLATFORM_LAYER), [
            "engine/connections/x/bridge.py", "engine/fire_engine/feature.py", "engine/saint_elmo_kit/host.py",
            "packages/saint-elmo-contract/connect/a.py"])

    def test_scope_follows_what_the_payload_ships(self):
        """The scope mirrors assemble-payload.sh: if the payload starts shipping or dropping a folder, this fails."""
        assemble = (REPO / "apps/mac/scripts/assemble-payload.sh").read_text()
        self.assertIn('cp -R "$src/engine" "$dest/"', assemble)
        self.assertIn('cp -R "$src/packages/saint-elmo-contract" "$dest/packages/"', assemble)
        self.assertIn('rm -rf "$dest/engine/tests" "$dest/engine/tools/no_change"', assemble)
        self.assertIn('rm -f "$dest/engine/tools/chatterbox_regional.py" "$dest/engine/tools/gate_chatterbox_ptpt.py"', assemble)
        self.assertIn('rm -rf "$dest/packages/saint-elmo-contract/tools"', assemble)
        self.assertIn('(cd "$src/apps/fire" &&', assemble)
        for entry in guard.WEB_ENTRIES:
            self.assertTrue((REPO / entry).is_file(), entry)

    def test_every_listed_platform_file_exists_and_says_why(self):
        for path, reason in guard.PLATFORM_LAYER.items():
            with self.subTest(path=path):
                self.assertTrue((REPO / path).is_file())
                self.assertGreater(len(reason.split()), 3)

    @unittest.skipUnless(NODE_MODULES, "needs node_modules/typescript")
    def test_the_command_fails_on_a_finding_and_passes_clean(self):
        root = self.export({"engine/fire_engine/a.py": "import os\nos.name\n",
                            "apps/fire/src/main.tsx": "import './b';\n", "apps/fire/src/b.ts": "export const b = 1;\n"})
        run = lambda: subprocess.run([sys.executable, "-I", "-B", str(SCRIPT), str(root), "--node-modules", NODE_MODULES],
                                     capture_output=True, text=True)
        failed = run()
        self.assertEqual(failed.returncode, 1, failed.stderr)
        self.assertEqual(failed.stdout.strip(), "engine/fire_engine/a.py:2:1 os.name")
        (root / "engine/fire_engine/a.py").write_text("from fire_engine.desktop_platform import platform_key\n")
        clean = run()
        self.assertEqual((clean.returncode, clean.stdout), (0, ""), clean.stderr)


@unittest.skipUnless(NODE_MODULES, "needs node_modules/typescript")
class Coverage(unittest.TestCase):
    """Regressions from review: every script extension, files the page reaches outside the folders, exit 2."""

    def export(self, files):
        root = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: subprocess.run(["rm", "-rf", str(root)]))
        for name, text in {"engine/fire_engine/__init__.py": "", **files}.items():
            (root / name).parent.mkdir(parents=True, exist_ok=True)
            (root / name).write_text(text)
        return root

    def run_guard(self, root, *extra):
        return subprocess.run([sys.executable, "-I", "-B", str(SCRIPT), str(root), *extra], capture_output=True,
                              text=True)

    def test_every_script_extension_in_every_shipped_folder(self):
        files = {}
        for ext in guard.SCRIPT_EXTENSIONS:
            files[f"packages/ui/src/a.{ext}"] = "export const p = process.platform;\n"
            files[f"engine/fire_engine/s.{ext}"] = "module.exports = process.platform;\n"
            files[f"packages/saint-elmo-contract/connect/c.{ext}"] = "export const p = process.platform;\n"
        findings, _ = guard.check(self.export(files), NODE_MODULES)
        self.assertEqual(sorted(f["file"] for f in findings), sorted(files))

    def test_a_file_the_page_reaches_outside_the_folders_is_read(self):
        root = self.export({
            "apps/fire/src/main.tsx": "import { x } from '../shared/x';\nimport '@elmo/ui/y';\nexport default x;\n",
            "apps/fire/shared/x.ts": "export const x = navigator.platform;\n",
            "packages/ui/src/y.ts": "import '../../layout/lib/z.mjs';\n",
            "packages/layout/lib/z.mjs": "export const z = navigator.userAgent;\n",
            "apps/fire/shared/unreached.ts": "export const u = navigator.platform;\n",
        })
        findings, inventory = guard.check(root, NODE_MODULES)
        self.assertEqual([(f["file"], f["kind"]) for f in findings],
                         [("apps/fire/shared/x.ts", "navigator.platform"),
                          ("packages/layout/lib/z.mjs", "navigator.userAgent")])
        self.assertEqual(inventory["webOutside"], ["apps/fire/shared/x.ts", "packages/layout/lib/z.mjs"])

    def test_a_check_that_cannot_run_exits_2(self):
        root = self.export({"engine/fire_engine/a.py": "x = 1\n"})
        empty = Path(tempfile.mkdtemp())
        self.addCleanup(empty.rmdir)
        missing = self.run_guard(root, "--node-modules", str(empty))
        self.assertEqual(missing.returncode, 2, missing.stderr)
        self.assertIn("needs the typescript package", missing.stderr)
        (root / "engine/fire_engine/broken.py").write_text("def (:\n")
        broken = self.run_guard(root, "--node-modules", NODE_MODULES)
        self.assertEqual(broken.returncode, 2, broken.stderr)
        self.assertIn("broken.py does not parse", broken.stderr)
        self.assertEqual(self.run_guard(empty, "--node-modules", NODE_MODULES).returncode, 2)  # not an export
        self.assertEqual(subprocess.run([sys.executable, "-I", "-B", str(SCRIPT), "--commit", "no-such-rev",
                                         "--repo", str(REPO)], capture_output=True).returncode, 2)


if __name__ == "__main__":
    unittest.main()
