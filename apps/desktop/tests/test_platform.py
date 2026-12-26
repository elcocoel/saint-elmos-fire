"""Cross-target checks for the installer, saved origin, native pipes and workspace paths."""
import importlib.util
import json
from pathlib import Path, PureWindowsPath
import queue
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

DESKTOP = Path(__file__).resolve().parents[1]
ENGINE = DESKTOP.parents[1] / "engine"
sys.path.insert(0, str(ENGINE))
from fire_engine import desktop_gpu, desktop_paths, named_paths
from fire_engine.desktop_platform import interpreter, target
from fire_engine.worker_process import windows_readline
from types import SimpleNamespace

spec = importlib.util.spec_from_file_location("broker", DESKTOP / "broker.py")
broker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(broker)


class Platform(unittest.TestCase):
    def test_relaunch_and_busy_saved_origin(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            with broker.reserve(folder, 580) as listener:
                port = listener.getsockname()[1]
                self.assertGreaterEqual(port, 18927)
                self.assertEqual((folder / "port").read_text(), f"{port}\n")
                with self.assertRaisesRegex(RuntimeError, "saved port"):
                    broker.reserve(folder, 501, wait=0)
            with broker.reserve(folder, 501) as next_launch:
                self.assertEqual(next_launch.getsockname()[1], port)
            for damaged in (b"", b"1", b"188", b"\0\0\0\0\0\0", b"18848\n18849\n", b"\xff"):
                (folder / "port").write_bytes(damaged)
                with broker.reserve(folder, 580) as healed:
                    self.assertGreaterEqual(healed.getsockname()[1], 18927)
                    self.assertEqual((folder / "port").read_text(), f"{healed.getsockname()[1]}\n")

    def test_reopening_waits_for_the_engine_a_forced_quit_left(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            old = broker.reserve(folder, 580)
            port = old.getsockname()[1]
            threading.Timer(0.5, old.close).start()
            with broker.reserve(folder, 580) as listener:
                self.assertEqual(listener.getsockname()[1], port)

    def test_windows_launcher_paths(self):
        folder = PureWindowsPath("C:/Users/Zoë Sample/AppData/Local/Fire")
        python = interpreter(folder / "rt/environments/release/.venv", windows=True)
        self.assertEqual(python, folder / "rt/environments/release/.venv/Scripts/python.exe")
        self.assertEqual(target("win32", "AMD64"), "win-x64")
        self.assertEqual(target("linux", "aarch64"), "linux-arm64")
        self.assertEqual(target("linux", "x86_64"), "linux-x64")
        actual = [str(folder / "shell"), str(folder / "port"), str(python)]
        print("Windows launcher path dry run", json.dumps(actual, ensure_ascii=False))

    def test_paths_and_named_refs(self):
        drive = "C:/Users/Zoë Sample/project/a.txt"
        unc = "//server/share/team folder/file.txt"
        for path in (drive, unc):
            self.assertEqual(desktop_paths.from_uri(desktop_paths.to_uri(path)), path)
        self.assertTrue(desktop_paths.contains("c:/Users/Zoë Sample/project", drive))
        self.assertFalse(desktop_paths.contains("c:/Users/Zoë Sample/pro", drive))
        for invalid in ("C:drive-relative", "C:/a/../secret", "//?/C:/file", "C:/a/file:stream", "C:/folder/CON"):
            self.assertIsNone(desktop_paths.absolute(invalid))
        with patch.object(named_paths, "_WINDOWS", True):
            self.assertEqual(named_paths.resolve_ref("docs/a.txt", "repo::C:/my folder"), "C:/my folder/docs/a.txt")
            self.assertEqual(named_paths.clean_ref(r"docs\..\outside"), None)
            self.assertIn(drive, list(named_paths.paths_in_text('Opened "' + drive + '"')))
            self.assertIn(unc, list(named_paths.paths_in_text(desktop_paths.to_uri(unc))))
            self.assertIn(drive, list(named_paths.markdown_link_destinations("[note](<"+drive+":4>)")))

    def test_gpu_profiles(self):
        with patch.object(desktop_gpu, "driver_version", return_value=13000):
            self.assertEqual(desktop_gpu.profile("chatterbox","win-x64"), ("chatterbox-cuda","cu126"))
            self.assertEqual(desktop_gpu.profile("voxcpm2","linux-x64"), ("voxcpm2-cuda","cu130"))
            self.assertEqual(desktop_gpu.profile("core","linux-arm64"), ("core","cpu"))
        with patch.object(desktop_gpu, "driver_version", return_value=0):
            self.assertEqual(desktop_gpu.profile("voxcpm2","win-x64"), ("voxcpm2","cpu"))

    def test_pipe_timeout_and_reuse(self):
        proc = SimpleNamespace(_response_lines=queue.Queue(), poll=lambda: 0)
        with self.assertRaises(TimeoutError):
            windows_readline(proc, 0.01)
        proc._response_lines.put("ready")
        self.assertEqual(windows_readline(proc, 0.01), "ready")
        proc._response_lines.put(None)
        with self.assertRaises(RuntimeError):
            windows_readline(proc, 0.01)


if __name__ == "__main__":
    unittest.main(verbosity=2)
