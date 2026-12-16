#!/bin/bash
# Serves the surfaces page (gallery.tsx) on 127.0.0.1: Vite from apps/fire, Fire's own config. No engine is started.
#   apps/fire/tests/surfaces/serve.sh [port]      then open http://127.0.0.1:<port>/tests/surfaces/
cd "$(dirname "$0")/../.." && exec npx vite --host 127.0.0.1 --port "${1:-19180}" --strictPort
