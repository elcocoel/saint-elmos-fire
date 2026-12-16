# Lifted from: Saint Elmo Systems
# Mode: verbatim
# Modifications: none
"""Long-lived IPC client for the isolated Nemotron MLX sibling environment."""

from __future__ import annotations

from fire_engine.worker_process import group_options, readline

import json
import os
import subprocess
import tempfile
import threading
import uuid
from pathlib import Path

import numpy as np
import soundfile as sf

from voice import transport


class NemotronSiblingTranscriber:
    """Serialize STT requests through one warm sibling process.

    The current Parakeet/Kokoro environment remains untouched. The worker owns
    the pinned ``mlx-audio`` Nemotron runtime and communicates only by JSON lines
    plus short-lived WAV files on the same machine.
    """

    def __init__(
        self,
        *,
        python_path: Path | None = None,
        worker_path: Path | None = None,
        startup_timeout_s: float = 120,
        response_timeout_s: float = 30,
    ) -> None:
        engine_root = Path(__file__).resolve().parents[1]
        configured_python = os.environ.get("NEMOTRON_MLX_PYTHON", "").strip()
        self.python_path = python_path or (
            Path(configured_python).expanduser()
            if configured_python
            else engine_root / ".venv-nemotron" / "bin" / "python"
        )
        self.worker_path = worker_path or engine_root / "tools" / "nemotron_mlx_worker.py"
        self.startup_timeout_s = startup_timeout_s
        self.response_timeout_s = response_timeout_s
        self._engine_root = engine_root
        self._process: subprocess.Popen[str] | None = None
        self._lock = threading.Lock()

    @property
    def available(self) -> bool:
        return self.python_path.is_file() and self.worker_path.is_file()

    def _readline(self, timeout_s: float) -> str:
        process = self._process
        if process is None or process.stdout is None:
            raise RuntimeError("Nemotron sibling is not running")
        return readline(process, timeout_s, "Nemotron sibling")

    def _ensure_started(self) -> None:
        if self._process is not None and self._process.poll() is None:
            return
        self.close()
        if not self.available:
            raise RuntimeError(
                "Nemotron MLX sibling is not installed; run tools/setup_nemotron_mlx.sh"
            )
        self._process = subprocess.Popen(
            [str(self.python_path), str(self.worker_path)],
            cwd=str(self._engine_root),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            # Own process group so transport.reap_sync can end the whole tree.
            **group_options(),
            bufsize=1,
        )
        ready = json.loads(self._readline(self.startup_timeout_s))
        if ready.get("event") != "ready":
            self.close()
            raise RuntimeError("Nemotron sibling did not report ready")

    def transcribe(
        self,
        audio: np.ndarray,
        sample_rate: int = 16_000,
        *,
        language: str | None = None,
    ) -> str:
        samples = np.asarray(audio, dtype=np.float32).reshape(-1)
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as handle:
            audio_path = Path(handle.name)
        try:
            sf.write(audio_path, samples, sample_rate)
            with self._lock:
                self._ensure_started()
                process = self._process
                if process is None or process.stdin is None:
                    raise RuntimeError("Nemotron sibling has no request pipe")
                request_id = uuid.uuid4().hex
                process.stdin.write(
                    json.dumps(
                        {
                            "id": request_id,
                            "audio_path": str(audio_path),
                            "language": language,
                        },
                        separators=(",", ":"),
                    )
                    + "\n"
                )
                process.stdin.flush()
                response = json.loads(self._readline(self.response_timeout_s))
                if response.get("id") != request_id:
                    raise RuntimeError("Nemotron sibling response id did not match request")
                if response.get("error"):
                    raise RuntimeError(str(response["error"]))
                return str(response.get("text") or "").strip()
        finally:
            audio_path.unlink(missing_ok=True)

    def close(self) -> None:
        process, self._process = self._process, None
        if process is None:
            return
        # Through the seam (voice/transport.py), like every other teardown in
        # the fleet: the whole process group, bounded waits, one owner.
        transport.reap_sync(process, label="nemotron-sibling", grace=2)
        for pipe in (process.stdin, process.stdout):
            if pipe is not None:
                pipe.close()
