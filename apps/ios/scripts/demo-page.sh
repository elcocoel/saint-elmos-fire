#!/bin/bash
# Puts the demo in the app (an Xcode build step): Fire's page as built, without what the demo never opens, and demo/'s answers.
set -euo pipefail
cd "$(dirname "$0")/.."
page="${FIRE_DEMO_PAGE:-../fire/dist}" out="$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH/fire-demo"
[ -f "$page/index.html" ] || { echo "error: the demo needs Fire's page: npm run build"; exit 1; }
mkdir -p "$out"
rsync -a --delete --exclude pdfjs --exclude hud.html --exclude '*.map' --exclude 'KaTeX*.ttf' --exclude 'KaTeX*.woff' "$page/" "$out/page/"
cp demo/demo.js demo/answers.json "$out/"
# The story's pictures and the sound of its replies, where demo.js asks for them.
rm -rf "$out/page/demo"
mkdir -p "$out/page/demo/voice"
cp demo/pictures/*.webp "$out/page/demo/"
cp demo/voice/*.ogg "$out/page/demo/voice/"
