#!/usr/bin/env bash
# Fire host script (newest ASR): builds what the two newest-ASR pipelines need
# (fire_engine/stacks/newest_asr.py). Idempotent; leaves .venv alone.
#
#   1. .venv-asr-latest (repo root)   Python 3.12 + mlx-audio 0.6.5 (the runtime for both workers)
#   2. nvidia/NVIDIA-Nemotron-3.5-Transcribe-30B-A4B-NVFP4 into the local Hugging Face cache (~21.6 GB)
#   3. nvidia/parakeet-unified-en-0.6b (.nemo) -> engine/models/parakeet-unified-en-0.6b-mlx,
#      converted by mlx-audio 0.6.5's own converter in a throwaway venv that has torch.
#      One fix after converting: the converter gives every checkpoint Nemotron's 128-way
#      language prompt; Parakeet has none, so the prompt is set to 0 (otherwise the untrained
#      prompt projection scrambles the encoder output and every transcript comes back empty).
set -euo pipefail

SERVER="$(cd "$(dirname "$0")/.." && pwd)"
C="$(cd "${SERVER}/.." && pwd)"
VENV="${C}/.venv-asr-latest"
MODEL_DIR="${SERVER}/models/parakeet-unified-en-0.6b-mlx"
MLX_AUDIO="mlx-audio==0.6.5"
PY="${PYTHON:-python3.12}"

command -v uv >/dev/null || { echo "uv is required (brew install uv)"; exit 1; }

if [[ ! -x "${VENV}/bin/python" ]]; then
  uv venv --python "${PY}" "${VENV}"
fi
VIRTUAL_ENV="${VENV}" uv pip install "${MLX_AUDIO}" huggingface_hub

unset HF_HUB_OFFLINE TRANSFORMERS_OFFLINE
"${VENV}/bin/python" - <<'EOF'
from huggingface_hub import snapshot_download
for repo, allow in [("nvidia/NVIDIA-Nemotron-3.5-Transcribe-30B-A4B-NVFP4", None),
                    ("nvidia/parakeet-unified-en-0.6b", ["*.nemo", "README.md"])]:
    print("download:", repo, snapshot_download(repo, allow_patterns=allow, max_workers=8), flush=True)
EOF

if [[ ! -f "${MODEL_DIR}/model.safetensors" ]]; then
  WORK="$(mktemp -d)"
  trap 'rm -rf "${WORK}"' EXIT
  uv venv --python "${PY}" "${WORK}/convert"
  VIRTUAL_ENV="${WORK}/convert" uv pip install "${MLX_AUDIO}" torch pyyaml
  NEMO="$("${VENV}/bin/python" -c "from huggingface_hub import hf_hub_download; print(hf_hub_download('nvidia/parakeet-unified-en-0.6b', 'parakeet-unified-en-0.6b.nemo'))")"
  (cd "${WORK}" && "${WORK}/convert/bin/python" -m mlx_audio.stt.models.nemotron_asr.convert \
      --nemo-path "${NEMO}" --mlx-path "${MODEL_DIR}" --dtype bfloat16)
fi

"${VENV}/bin/python" - "${MODEL_DIR}/config.json" <<'EOF'
import json, sys
path = sys.argv[1]
config = json.load(open(path))
config["prompt"] = {"num_prompts": 0, "prompt_hidden": 0, "prompt_dictionary": {}}
json.dump(config, open(path, "w"), indent=2)
print("parakeet config: language prompt off")
EOF

echo "ready: ${VENV} (mlx-audio $("${VENV}/bin/python" -c 'import importlib.metadata as m; print(m.version("mlx-audio"))'))"
