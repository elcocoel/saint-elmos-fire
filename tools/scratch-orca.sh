#!/bin/zsh
# A scratch Orca world for a worker: its own orcad, profile, HOME, pairing offer and Fire engine.
#
#   tools/scratch-orca.sh up       start it (idempotent), verify it is not the real Orca, print URLs and PIDs
#   tools/scratch-orca.sh status   print the same; exit 1 if it is down or not provably scratch
#   tools/scratch-orca.sh check    only the "not the real Orca" proof
#   tools/scratch-orca.sh down     stop exactly the PIDs `up` recorded
#   tools/scratch-orca.sh restart-orcad  restart only orcad on its port (as Orca restarting); its terminal daemon and the
#                                  engine keep running
#   tools/scratch-orca.sh run CMD  run CMD in the scratch world only (clean env, scratch HOME; e.g. the orca CLI), after the proof
#   tools/scratch-orca.sh env      print the exports a test run needs (eval "$(tools/scratch-orca.sh env)")
#   tools/scratch-orca.sh app      make (or refresh) a private copy of Orca.app and print its path; tests that run Orca's
#                                  own code as Node run the copy, never the installed app
#   tools/scratch-orca.sh prepare  make both copies `up` runs (Orca.app and the orcad build) without starting anything
#   tools/scratch-orca.sh fence CMD  run CMD inside the fence (below) with the caller's own environment; for checks that
#                                  make their own profile
#
# README: tools/scratch-orca.md. Never touches the real Orca, its profile, or a running Fire. Nothing here runs the
# installed Orca: the world runs a private copy of Orca.app and of the orcad build (copy-on-write on APFS).
# The fence: everything the world starts runs under sandbox-exec with $S/fence.sb, which denies the installed Orca.app
# and Fire.app (read, write, run), the installed browsers and their profiles (a test drives only Playwright's bundled
# headless browsers, through tools/test-browser.mjs), the real Orca profile and its socket, Fire's and Mini-Elmo's folders, the real
# Fire's loopback ports, a listener on the real Orca's ports, `open` and `osascript`, and the services a program needs to
# show a window or a Dock icon (LaunchServices, the window server, the Dock). Dialing the real Orca's ports stays open:
# before orcad binds a loopback port it dials it, and moves to another when something answers there (the real app
# listens on every interface, so a scratch orcad on 127.0.0.1:6768 would take its loopback callers).
set -u
REPO=${0:A:h:h}
S=${SCRATCH_ORCA_DIR:-$REPO/.gate/scratch-orca}
S=${S:A}
SH=$S/home                                   # the scratch HOME
PROFILE=$SH/Library/Application\ Support/orca # orcad's user data = where HOME-relative code looks for Orca
RUNTIME=$PROFILE/orca-runtime.json
OFFER=$S/pairing/serve.out
STATE=$S/state.json
WORKSPACE=$S/repo/.claude/worktrees/fire-e2e
APP=/Applications/Orca.app
# Git worktrees share the primary checkout's ignored, installed assets.
COMMON_GIT=$(git -C "$REPO" rev-parse --path-format=absolute --git-common-dir)
ASSETS=${SCRATCH_ORCA_ASSETS:-${COMMON_GIT:h}}
REAL_HOME=$(dscl . -read /Users/$(id -un) NFSHomeDirectory 2>/dev/null | awk '{print $2}')
REAL_HOME=${REAL_HOME:-/Users/$(id -un)}
REAL_PROFILE=$REAL_HOME/Library/Application\ Support/orca
REAL_RUNTIME=$REAL_PROFILE/orca-runtime.json
# PATH for everything started here: the login PATH, plus the agent CLIs a login shell doesn't see (Codex ships inside the
# ChatGPT / Codex app). Without it a scratch chat fails with "spawn codex ENOENT".
SPATH=$PATH
for d in /Applications/ChatGPT.app/Contents/Resources/codex-cli/bin /Applications/Codex.app/Contents/Resources/codex-cli/bin; do
  [[ -x $d/codex ]] && { SPATH=$d:$SPATH; break }
done
ARTIFACTS=$REAL_PROFILE/orcad-artifacts/darwin-arm64   # read-only: copied, never run; the world runs $ORCAD
ORCAD=$S/orcad                              # the world's copy of the orcad build and its node

CLONE=$S/app/Orca.app                       # the private copy of Orca.app (copy-on-write on APFS)
BUNDLE_CLI=$CLONE/Contents/Resources/bin/orca  # the copy's CLI: it finds its app by its own path

die() { print -u2 "scratch-orca: $*"; exit 1 }
say() { print "$*" }
jget() { python3 -I -c 'import json,sys;d=json.load(open(sys.argv[1]));print(d.get(sys.argv[2],""))' "$1" "$2" 2>/dev/null }
alive() { [[ -n "${1:-}" ]] && kill -0 "$1" 2>/dev/null }

refuse_real() {
  [[ $S != $REAL_PROFILE* && $SH != $REAL_HOME && ${PROFILE:A} != ${REAL_PROFILE:A} && ${RUNTIME:A} != ${REAL_RUNTIME:A} ]] \
    || die "refusing: the scratch world would be the real Orca's profile ($REAL_PROFILE)"
  [[ ${SH:A} == "$SH" && ${PROFILE:A} == "$PROFILE" ]] || die "refusing: scratch HOME or profile is a symlink"
  return 0
}

free_port() { python3 -I -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])' }

# Give each server its own session so it survives the shell that ran up.
start_detached() {
  exec python3 -I -c 'import os,sys; os.setsid(); os.execvp(sys.argv[1], sys.argv[1:])' "$@"
}

FENCE_SB=$S/fence.sb
# Writes the fence (see the top). The real Orca's websocket ports come from its runtime file, read only.
write_fence() {
  [[ -x /usr/bin/sandbox-exec ]] || die "no sandbox-exec: the world can't be fenced off the installed Orca"
  local orca_ports fire_ports port
  q() { print -rn -- "\"${${1//\\/\\\\}//\"/\\\"}\"" }
  fire_ports=(8847 8848 {18848..18999})  # Fire's doors, and the Mac and desktop shells' account ports
  orca_ports=(6768 6769)                  # Orca's websocket, and its development one
  [[ -f $REAL_RUNTIME ]] && orca_ports+=(${(f)"$(python3 -I -c 'import json,re,sys
for t in json.load(open(sys.argv[1])).get("transports", []):
    m = re.search(r":(\d+)$", str(t.get("endpoint", "")))
    if t.get("kind") == "websocket" and m: print(m.group(1))' "$REAL_RUNTIME" 2>/dev/null)"})
  mkdir -p "$S" || die "cannot make $S"
  {
    print -r -- '(version 1)'
    print -r -- '(allow default)'
    print -r -- "(deny file-read* file-write* process-exec* (subpath $(q $APP)) (subpath $(q /Applications/Fire.app)) (subpath $(q $REAL_HOME/Applications/Orca.app)))"
    print -r -- "(deny file-read* file-write* process-exec* (subpath $(q $REAL_PROFILE)) (subpath $(q $REAL_HOME/Library/Application\ Support/Fire)) (subpath $(q $REAL_HOME/Library/Application\ Support/Mini-Elmo)) (subpath $(q $REAL_HOME/Library/Application\ Support/fire-mini)))"
    print -r -- '(deny file-read* file-write* process-exec* (regex #"^/Applications/(Google Chrome|Microsoft Edge|Brave Browser|Chromium|Arc|Opera|Firefox)[^/]*\.app(/|$)"))'
    print -r -- "(deny file-read* file-write* (subpath $(q $REAL_HOME/Library/Application\ Support/Google)) (subpath $(q $REAL_HOME/Library/Application\ Support/Chromium)) (subpath $(q $REAL_HOME/Library/Application\ Support/BraveSoftware)) (subpath $(q $REAL_HOME/Library/Application\ Support/Arc)))"
    print -r -- '(deny file-read* file-write* (regex #"/Library/Application Support/Microsoft Edge[^/]*(/|$)"))'
    print -r -- "(deny network-outbound (remote unix-socket (subpath $(q $REAL_PROFILE))))"
    for port in ${(u)fire_ports}; do
      print -r -- "(deny network-outbound (remote tcp \"localhost:$port\"))"
      print -r -- "(deny network-bind (local ip \"*:$port\"))"
    done
    for port in ${(u)orca_ports}; do print -r -- "(deny network-bind (local ip \"*:$port\"))"; done
    print -r -- '(deny process-exec* (literal "/usr/bin/open") (literal "/usr/bin/osascript"))'
    print -r -- '(deny mach-lookup (global-name "com.apple.coreservices.launchservicesd") (global-name "com.apple.windowserver.active") (global-name "com.apple.dock.server"))'
  } > "$FENCE_SB.partial" && mv "$FENCE_SB.partial" "$FENCE_SB" || die "cannot write $FENCE_SB"
  # Prove it before anything runs inside it: it loads, and the installed Orca can't be read from inside.
  fenced /usr/bin/true || die "the fence does not load ($FENCE_SB)"
  fenced /bin/test -r "$APP/Contents/Info.plist" 2>/dev/null && die "the fence does not keep $APP out"
  [[ ! -d $APP ]] || /bin/test -r "$APP/Contents/Info.plist" || die "cannot check the fence: $APP is unreadable outside it too"
  return 0
}
fenced() { /usr/bin/sandbox-exec -f "$FENCE_SB" "$@" }

# ── the proof: this engine and this orcad are the scratch ones, not the real ones ─────────────────────────
cmd_check() {
  refuse_real
  [[ -f $STATE ]] || die "check: no scratch world (run: tools/scratch-orca.sh up)"
  local epid=$(jget $STATE engine_pid) opid=$(jget $STATE orcad_pid) eport=$(jget $STATE engine_port)
  local fail=0
  bad() { print -u2 "  FAIL: $*"; fail=1 }
  alive $epid || bad "scratch engine (pid ${epid:-?}) is not running"
  alive $opid || bad "scratch orcad (pid ${opid:-?}) is not running"
  # 1. which runtime file does the engine process use? (read from the process's own environment)
  local eenv=$(ps eww -p $epid -o command= 2>/dev/null)
  [[ $eenv == *"FIRE_ORCA_RUNTIME=$RUNTIME"* ]] || bad "engine's FIRE_ORCA_RUNTIME is not the scratch file ($RUNTIME)"
  [[ $eenv == *"HOME=$SH "* || $eenv == *"HOME=$SH" ]] || bad "engine's HOME is not the scratch HOME ($SH)"
  # 2. the runtime file names our orcad, and it is not the real one
  local rpid=$(jget $RUNTIME pid) real_pid=""
  [[ -f $REAL_RUNTIME ]] && real_pid=$(jget $REAL_RUNTIME pid)
  [[ -f $RUNTIME ]] || bad "scratch runtime file missing: $RUNTIME"
  [[ $rpid == $opid ]] || bad "scratch runtime file names pid $rpid, not the orcad this script started ($opid)"
  [[ ${RUNTIME:A} != ${REAL_RUNTIME:A} ]] || bad "the runtime file in use IS the real one"
  [[ -z $real_pid || $real_pid != $opid ]] || bad "scratch orcad pid equals the real orcad pid ($real_pid)"
  # 3. nothing in this world runs the installed Orca: orcad is the copy, and no process with the scratch HOME runs
  #    from /Applications/Orca.app
  local ocmd=$(ps -o command= -p $opid 2>/dev/null)
  [[ $ocmd == "$ORCAD/"* ]] || bad "scratch orcad does not run from the copy ($ORCAD): $ocmd"
  local p
  for p in $(pgrep -f '^/Applications/Orca.app/' 2>/dev/null); do
    [[ $(ps eww -o command= -p $p 2>/dev/null) == *"HOME=$SH"* ]] && bad "pid $p runs the installed Orca in the scratch world"
  done
  # 4. the engine holds no socket to the real orcad
  local real_ep=""
  [[ -f $REAL_RUNTIME ]] && real_ep=$(python3 -I -c 'import json,sys;[print(t.get("endpoint","")) for t in json.load(open(sys.argv[1])).get("transports",[])]' $REAL_RUNTIME 2>/dev/null)
  if [[ -n $real_ep ]] && alive $epid; then
    local held=$(lsof -nP -p $epid 2>/dev/null)
    for ep in ${(f)real_ep}; do [[ -n $ep && $held == *"$ep"* ]] && bad "engine holds a connection to the REAL orcad endpoint $ep"; done
  fi
  say "scratch-orca check:"
  say "  engine pid $epid (:$eport) HOME=$SH"
  say "  runtime file in use  $RUNTIME"
  say "  scratch orcad pid    $opid (runtime file says $rpid)"
  say "  real runtime file    $REAL_RUNTIME  real orcad pid ${real_pid:-none running}  — not used"
  (( fail )) && { print -u2 "scratch-orca: NOT PROVABLY SCRATCH. Do not run tests against this world."; return 1 }
  say "  OK: this engine reads the scratch runtime file and talks to the scratch orcad only."
}

cmd_status() {
  [[ -f $STATE ]] || { say "scratch-orca: down (no state)"; return 1 }
  local e=$(jget $STATE engine_port)
  say "engine    http://127.0.0.1:$e/   pid $(jget $STATE engine_pid)"
  say "orcad     ws://127.0.0.1:$(jget $STATE orcad_port)   pid $(jget $STATE orcad_pid)"
  say "HOME      $SH"
  say "profile   $PROFILE"
  say "offer     $OFFER"
  say "repo      $S/repo"
  say "e2e       $WORKSPACE"
  say "codex     $(jget $STATE codex)"
  say "logs      $S/orcad.log  $S/engine.log"
  [[ -f $PROFILE/codex-runtime-home/home/auth.json ]] && say "codex     a COPY of the real Codex login is in the scratch profile (removed by: tools/scratch-orca.sh down)"
  cmd_check
}

fixture_ports() {
  python3 -I - "$REPO" <<'PYPORTS'
from contextlib import ExitStack
from pathlib import Path
import json
import socket
import sys

fixtures = {
    "FIRE_E2E_PORT": 1, "FIRE_TWO_DOOR_PORTS": 2, "FIRE_REPLAY_PORT": 1,
    "FIRE_VOICE_CARRY_PORT": 1, "FIRE_VOICE_FLOOR_PORT": 1, "FIRE_PTT_PORT": 1,
    "FIRE_CHATTERBOX_PORT": 1, "FIRE_VOICE_ENGINES_PORT": 1, "FIRE_AGENCY_PORT": 1,
    "FIRE_NO_ORCA_PORT": 1, "FIRE_THEMES_PORT": 1, "FIRE_THEMES_OTHER_PORT": 1,
    "FIRE_VOICES_BOX_PORT": 1, "FIRE_FIRST_RUN_PORT": 1, "FIRE_STOP_RELOAD_PORT": 1,
    "FIRE_HUD_E2E_PORT": 1,
}
# another app in this checkout names its own suites' ports in apps/<app>/tests/e2e/suites.json
for spec in sorted(Path(sys.argv[1]).glob("apps/*/tests/e2e/suites.json")):
    fixtures.update(json.loads(spec.read_text()).get("ports", {}))
with ExitStack() as stack:
    for name, count in fixtures.items():
        ports = []
        for _ in range(count):
            sock = stack.enter_context(socket.socket())
            sock.bind(("127.0.0.1", 0))
            sock.listen()
            ports.append(str(sock.getsockname()[1]))
        print(f"{name}={','.join(ports)}")
PYPORTS
}

world_env() {
  local world_path=$SPATH
  local provider=${1:-$(jget "$STATE" codex)} preview_port=${2:-$(jget "$STATE" engine_port)}
  world=()
  if [[ $provider == fixture ]]; then
    world_path=$S/bin:$world_path
    world+=("FIRE_E2E_CODEX_FIXTURE=1")
  fi
  [[ -z ${SCRATCH_ORCA_ACP_TRY:-} ]] || world+=("FIRE_ACP_TRY=$SCRATCH_ORCA_ACP_TRY")
  [[ -z ${FIRE_MCP_CONNECTORS:-} ]] || world+=("FIRE_MCP_CONNECTORS=$FIRE_MCP_CONNECTORS")
  # A phone door for a Simulator to pair with: on loopback only, on its own port (never the real Fire's 8851).
  [[ -z ${SCRATCH_ORCA_PHONE_PORT:-} ]] || world+=("FIRE_PHONE_HOST=127.0.0.1" "FIRE_PHONE_PORT=$SCRATCH_ORCA_PHONE_PORT")
  # No Orca window runs here: Orca's web client follows Fire's latest state as the window would (fire_engine/orca_landing.py).
  [[ -z ${FIRE_CONTINUITY_ORCA_NAVIGATION:-} ]] || world+=("FIRE_CONTINUITY_ORCA_NAVIGATION=$FIRE_CONTINUITY_ORCA_NAVIGATION")
  world+=(
    "HOME=$SH" "USER=$USER" "PATH=$world_path" "TMPDIR=$SH/tmp"
    "FIRE_ORCA_RUNTIME=$RUNTIME" "FIRE_ORCA_LIVE=$OFFER" "FIRE_ORCA_APPS="
    "FIRE_ORCA_CONNECTED=1"  # the world's own Orca is connected from the start, as after the person's press
    "ORCA_USER_DATA=$PROFILE" "ORCA_USER_DATA_PATH=$PROFILE" "FIRE_NO_OPEN=1"
    "FIRE_E2E_WORKSPACE=$WORKSPACE" "FIRE_SCRATCH=1" "SCRATCH_ORCA_APP=$CLONE"
    "FIRE_ORCA_LIVE_APP=$CLONE"  # the live sidecar runs as Node from the copy, never the installed app
    "FIRE_SCRATCH_PORT=$preview_port"
    "FIRE_MODELS=$SH/models" "FIRE_RUNTIME=$SH/voice-runtime"
    "FIRE_ASR_LATEST_PYTHON=$SH/voice-runtime/.venv-asr-latest/bin/python"
    "FIRE_KITTEN_PYTHON=$SH/voice-runtime/.venv-kitten/bin/python"
    "HF_HUB_OFFLINE=1" "TRANSFORMERS_OFFLINE=1" "HF_HUB_DISABLE_IMPLICIT_TOKEN=1" "PYTHONDONTWRITEBYTECODE=1"
    # Playwright's bundled browsers are shared read-only; each browser profile stays temporary in the scratch world.
    "PLAYWRIGHT_BROWSERS_PATH=${PLAYWRIGHT_BROWSERS_PATH:-$REAL_HOME/Library/Caches/ms-playwright}"
  )
}

cmd_env() {
  [[ -f $STATE ]] || die "env: no scratch world"
  local -a world
  world_env
  local ports
  ports=$(fixture_ports) || die "could not allocate fixture ports"
  world+=("${(@f)ports}")
  print -r -- "export ${(j: :)${(@qq)world}}"
}

# The bundle CLI honours the profile unlike the desktop launcher on PATH.
cmd_run() {
  [[ -f $STATE ]] || die "run: no scratch world (run: tools/scratch-orca.sh up)"
  cmd_check >/dev/null || die "run: not provably scratch; refusing"
  local -a world
  world_env
  local ports
  ports=$(fixture_ports) || die "could not allocate fixture ports"
  write_fence
  exec /usr/bin/sandbox-exec -f "$FENCE_SB" env -i "${world[@]}" "${(@f)ports}" "$@"
}
cmd_fence() {
  refuse_real
  write_fence
  exec /usr/bin/sandbox-exec -f "$FENCE_SB" "$@"
}

# A private copy of the installed Orca.app, for tests that run Orca's own code (ELECTRON_RUN_AS_NODE). Reading the
# installed bundle to copy it starts nothing; every test process then runs the copy. Copied again when the installed
# build changes. Refuses a copy that is, or links back into, the installed app.
ensure_clone() {
  refuse_real
  # SCRATCH_ORCA_SRC_APP: another Orca.app to copy (a newer release than the installed one, unpacked by hand).
  local SRCAPP=${SCRATCH_ORCA_SRC_APP:-$APP}
  [[ -d $SRCAPP ]] || die "app: no Orca.app at $SRCAPP to copy"
  local plist=Contents/Info.plist version
  version() { /usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' -c 'Print :CFBundleVersion' "$1/$plist" 2>/dev/null | tr '\n' ' ' }
  local want=$(version $SRCAPP) have=$(version $CLONE)
  # An unreadable installed version (inside the fence, say) keeps the copy there is; never a reason to remove it.
  if [[ ! -d $CLONE || ( -n $want && $want != $have ) ]]; then
    rm -rf "$CLONE" "$CLONE.partial"
    mkdir -p "${CLONE:h}" || die "app: cannot make ${CLONE:h}"
    cp -cR "$SRCAPP" "$CLONE.partial" 2>/dev/null || { rm -rf "$CLONE.partial"; ditto "$SRCAPP" "$CLONE.partial" } \
      || die "app: could not copy $SRCAPP"
    mv "$CLONE.partial" "$CLONE" || die "app: could not place the copy"
  fi
  [[ ${CLONE:A} != ${APP:A} && ${CLONE:A} != /Applications/* && ${CLONE:A} != /System/Volumes/Data/Applications/* ]] \
    || die "app: the copy resolves to the installed app"
  local l
  for l in $CLONE/**/*(ND@); do
    [[ ${l:A} != ${APP:A} && ${l:A} != ${APP:A}/* ]] || die "app: $l links into the installed app"
  done
}
cmd_app() { ensure_clone; print -r -- "$CLONE" }
cmd_prepare() {
  ensure_clone
  local src=("${(@f)$(orcad_source)}")
  [[ -n ${src[2]:-} ]] || die "no orcad build for the Orca.app copy"
  ensure_orcad "${src[1]}" "${src[2]}"
  print -r -- "$CLONE"; print -r -- "$ORCAD/${src[2]}/orcad-server.js"
}

# The orcad build that belongs to the Orca.app copy: the one in the profile's artifacts with the copy's version, else
# the one the copy's own serve-runtime selection makes in this world. An updated Orca makes its build only when it
# first serves, and the last folder by name is not the newest build. Prints the artifacts folder, then the build.
orcad_source() {
  local want=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$CLONE/Contents/Info.plist" 2>/dev/null)
  [[ -n $want ]] || die "the Orca.app copy has no version"
  local built=$S/orcad-build/$want
  local root=$built/profile/orcad-artifacts/darwin-arm64 d
  matching() {
    for d in $1/*(N/); do
      [[ ${d:t} != runtimes && $(jget "$d/out/package.json" version) == "$want" ]] && { print -r -- "$1"; print -r -- "${d:t}"; return 0 }
    done
    return 1
  }
  matching "$ARTIFACTS" && return 0
  matching "$root" && return 0
  mkdir -p "$root/runtimes" "$built/home/tmp" || die "cannot make $built"
  mark_commonjs || die "cannot write $S/package.json"
  for d in $ARTIFACTS/runtimes/*(N/); do  # the pinned Node is usually there already, so nothing downloads
    [[ -e $root/runtimes/${d:t} ]] || cp -cR "$d" "$root/runtimes/" 2>/dev/null || ditto "$d" "$root/runtimes/${d:t}" \
      || die "cannot copy $d"
  done
  local app=$CLONE/Contents/Resources/app.asar.unpacked
  write_fence
  ( cd "$built/home" && fenced env -i HOME="$built/home" USER="$USER" PATH=/usr/bin:/bin TMPDIR="$built/home/tmp" \
      ORCA_USER_DATA="$built/profile" ORCA_USER_DATA_PATH="$built/profile" ORCA_SERVE_RUNTIME=orcad \
      ELECTRON_RUN_AS_NODE=1 BUN_BE_BUN=1 "$CLONE/Contents/MacOS/Orca" \
      "$app/out/main/orcad/orcad-local-serve-selection-entry.js" --user-data "$built/profile" --app-root "$app" ) \
    > "$built/selection.out" 2> "$built/selection.log" \
    || die "the Orca.app copy could not make its orcad build (see $built/selection.log)"
  matching "$root" || die "the Orca.app copy made no orcad build for $want (see $built/selection.out)"
}

# The world's orcad: a copy of the shipped orcad build and its node. orcad starts a browser host from an installed Orca
# it looks for at /Applications/Orca.app first, with no setting to change that. That host is Orca.app's Electron serve
# mode, which shows in the Dock and runs Orca's updater, so the copy names a path that doesn't exist there: the world
# runs no browser host at all (Fire's e2e drives its own headless browser). A build where that path isn't found
# exactly once is refused.
# A world inside the repo would read the repo's "type": "module" and load Orca's builds (the copy, and those Orca
# installs into the scratch profile) as ES modules.
mark_commonjs() { mkdir -p "$S" && print -r -- '{"type":"commonjs"}' > "$S/package.json" }

ensure_orcad() {
  local root=$1 ver=$2 old=/Applications/Orca.app/Contents/MacOS/Orca
  mark_commonjs || die "cannot write $S/package.json"
  [[ -f $ORCAD/$ver/.from && $(<$ORCAD/$ver/.from) == "$ver ${CLONE} stamped no-browser-host" ]] && return 0
  rm -rf "$ORCAD" "$ORCAD.partial"
  mkdir -p "$ORCAD.partial" || die "cannot make $ORCAD"
  cp -cR "$root/$ver" "$root/runtimes" "$ORCAD.partial/" 2>/dev/null \
    || { rm -rf "$ORCAD.partial"/*; ditto "$root/$ver" "$ORCAD.partial/$ver" && ditto "$root/runtimes" "$ORCAD.partial/runtimes" } \
    || die "cannot copy the orcad build"
  python3 -I - "$ORCAD.partial/$ver/orcad-server.js" "$old" "$S/no-browser-host/Orca" <<'PYPATCH' || die "this orcad build can't be kept off the installed Orca"
import json, sys
file, old, new = sys.argv[1:]
text = open(file, encoding="utf-8").read()
quoted = json.dumps(old)
if text.count(quoted) != 1 or text.count(old) != 1:
    sys.exit(f"{old} appears {text.count(old)} times in {file}")
open(file, "w", encoding="utf-8").write(text.replace(quoted, json.dumps(new)))
PYPATCH
  # orcad checks its files against the hash in .version before it serves; the patch changed one file. Ask the copy's
  # own startup probe for the new identity (in a throwaway HOME and profile) and record it.
  local node=$(orcad_node "$ORCAD.partial" "$ver") probe=$S/identity-probe
  rm -rf "$probe"; mkdir -p "$probe/home" "$probe/profile" || die "cannot make $probe"
  write_fence
  local identity=$(fenced env -i HOME="$probe/home" USER="$USER" PATH=/usr/bin:/bin TMPDIR="$probe/home" \
      ORCA_USER_DATA="$probe/profile" ORCA_USER_DATA_PATH="$probe/profile" ORCA_BACKGROUND_LAUNCH=1 \
      "$node" "$ORCAD.partial/$ver/orcad-server.js" --orcad-startup-preflight "$(uuidgen | tr A-Z a-z)" 2>>"$probe/log" \
    | python3 -I -c 'import json,sys;print(json.loads(sys.stdin.read().strip().splitlines()[-1])["artifactVersion"])' 2>>"$probe/log")
  rm -rf "$probe/home" "$probe/profile"
  [[ $identity == ${ver%%+*}+* ]] || die "the copied orcad build gave no identity (see $probe/log)"
  print -r -- "$identity" > "$ORCAD.partial/$ver/.version" && chmod 600 "$ORCAD.partial/$ver/.version"
  print -r -- "$ver ${CLONE} stamped no-browser-host" > "$ORCAD.partial/$ver/.from"
  mv "$ORCAD.partial" "$ORCAD" || die "cannot place the orcad copy"
}

# The Node a build pins (.runtime-node); older builds name none, and the one runtime there is theirs.
orcad_node() {
  local pinned=$1/$2/.runtime-node
  if [[ -f $pinned ]]; then print -r -- "$1/runtimes/node-$(<$pinned)/bin/node"
  else ls -d $1/runtimes/node-*/bin/node 2>/dev/null | tail -1; fi
}

link_asset() {
  [[ ! -e $1 || -e $2 || -L $2 ]] || ln -s "$1" "$2"
}

prepare_assets() {
  # Older worlds linked the entire cache, which can include auth files.
  local scratch_cache=$SH/.cache
  [[ -L $scratch_cache && ${scratch_cache:A} == "$REAL_HOME/.cache" ]] && unlink "$scratch_cache"
  [[ ! -L $scratch_cache ]] || die "scratch cache must be a directory"
  local hub=$scratch_cache/huggingface/hub
  [[ -L $hub && ${hub:A} == "$REAL_HOME/.cache/huggingface/hub" ]] && unlink "$hub"
  [[ ! -L $hub ]] || die "scratch Hugging Face hub must be a directory"
  mkdir -p "$scratch_cache/huggingface/hub" "$SH/voice-runtime" || return 1
  local cache model venv
  for model in "$REAL_HOME"/.cache/huggingface/hub/models--*(N); do
    link_asset "$model" "$scratch_cache/huggingface/hub/${model:t}" || return 1
  done
  for cache in mlx_audio whisper torch; do
    link_asset "$REAL_HOME/.cache/$cache" "$scratch_cache/$cache" || return 1
  done
  # The engine can adopt boxes and write receipts. Give it private copies of the
  # on-disk models and receipts (copy-on-write on APFS), with nothing linked.
  [[ ! -L $SH/models ]] || unlink "$SH/models" || return 1
  mkdir -p "$SH/models" || return 1
  for model in chatterbox-voices fish-voices voice-library voice-boxes \
    parakeet-unified-en-0.6b-mlx pvad silero_vad.onnx smart_turn_v3.onnx; do
    if [[ -e $ASSETS/engine/models/$model && ! -e $SH/models/$model ]]; then
      cp -cRP "$ASSETS/engine/models/$model" "$SH/models/$model" || return 1
    fi
  done
  for venv in .venv .venv-asr-latest .venv-kitten .venv-chatterbox .venv-voxcpm2; do
    link_asset "$ASSETS/$venv" "$SH/voice-runtime/$venv" || return 1
  done
  # what another app in this checkout reads from the home folder (its tests/e2e/suites.json "home": path -> the
  # variable that names another source)
  local row name
  for row in "${(@f)$(python3 -I -c 'import json,pathlib,sys
for spec in sorted(pathlib.Path(sys.argv[1]).glob("apps/*/tests/e2e/suites.json")):
    for path, name in json.loads(spec.read_text()).get("home", {}).items(): print(f"{name} {path}")' "$REPO")}"; do
    [[ -n $row ]] || continue
    name=${row%% *} row=${row#* }
    mkdir -p "$SH/${row:h}" || return 1
    link_asset "${(P)name:-$REAL_HOME/$row}" "$SH/$row"
  done
}

# Start the world's orcad on a port; its pid in $REPLY. Used by `up` and `restart-orcad`.
start_orcad() {
  local orcad_path=$1 node=$2 server=$3 stamp=$4 oport=$5
  rm -f $RUNTIME
  : > $OFFER; chmod 600 $OFFER
  start_detached /usr/bin/sandbox-exec -f "$FENCE_SB" env -i HOME="$SH" USER="$USER" PATH="$orcad_path" \
    ORCA_USER_DATA="$PROFILE" ORCA_USER_DATA_PATH="$PROFILE" \
    ORCA_SERVE_RUNTIME=orcad ORCA_VERSION="$stamp" \
    ORCA_SPEECH_RECOGNIZER_DIR="$CLONE/Contents/Resources/node_modules/sherpa-onnx-darwin-arm64" \
    "$node" "$server" --bind 127.0.0.1 --port "$oport" --json \
    --web-client-root "$CLONE/Contents/Resources/app.asar.unpacked/out/renderer" > "$OFFER" 2> "$S/orcad.log" &
  local opid=$!
  REPLY=$opid
  local i=0
  until grep -q orca_server_ready $OFFER 2>/dev/null && [[ -f $RUNTIME ]]; do
    alive $opid || { cat $S/orcad.log >&2; die "scratch orcad exited at start"; }
    (( ++i > 120 )) && { kill $opid 2>/dev/null; die "scratch orcad not ready after 60 s (see $S/orcad.log)"; }
    sleep 0.5
  done
  grep -q '"pairing":{"available":true' $OFFER || { kill $opid; die "scratch orcad gave no pairing offer"; }
  # the runtime file must name the orcad we started (the pid after the exec chain), else stop
  [[ $(jget $RUNTIME pid) == $opid ]] || { kill $opid 2>/dev/null; die "runtime file pid $(jget $RUNTIME pid) is not our orcad ($opid)"; }

}

cmd_up() {
  refuse_real
  if [[ -f $STATE ]] && alive $(jget $STATE engine_pid) && alive $(jget $STATE orcad_pid); then
    say "scratch-orca: already up"; cmd_status; return $?
  fi
  [[ -f $STATE ]] && cmd_down quiet   # half-up: clear what is left (our PIDs only)
  ensure_clone
  local src=("${(@f)$(orcad_source)}")
  [[ -n ${src[2]:-} ]] || die "no orcad build for the Orca.app copy"
  local ver=${src[2]}
  ensure_orcad "${src[1]}" "$ver"
  local node=$(orcad_node "$ORCAD" "$ver")
  local server=$ORCAD/$ver/orcad-server.js
  local stamp=$ver
  [[ -f $ORCAD/$ver/.version ]] && stamp=$(<$ORCAD/$ver/.version)
  [[ -x $node && -f $server ]] || die "no orcad copy under $ORCAD"
  [[ -x $BUNDLE_CLI ]] || die "no bundle CLI at $BUNDLE_CLI"

  [[ -x $REPO/.venv/bin/python ]] || die "no $REPO/.venv"

  local codex=${SCRATCH_ORCA_CODEX:-stock}
  [[ $codex == stock || $codex == fixture ]] || die "SCRATCH_ORCA_CODEX must be stock or fixture"
  [[ $codex != fixture || ${SCRATCH_ORCA_CODEX_AUTH:-} != copy ]] || die "the fixture does not use Codex authentication"
  mkdir -p "$PROFILE" "$S/pairing" "$SH/tmp" "$S/state" && chmod 700 "$S" "$SH" || die "cannot create scratch folders"
  prepare_assets || die "cannot prepare scratch assets"
  if [[ ! -d $S/repo/.git ]]; then
    mkdir -p "$S/repo" && git -C "$S/repo" init -q -b main && print "# scratch" > "$S/repo/README.md" \
      && git -C "$S/repo" add README.md && git -C "$S/repo" -c user.name=scratch -c user.email=scratch@localhost commit -qm init \
      || die "cannot create scratch repo"
  fi
  [[ -f $WORKSPACE/.git ]] || git -C "$S/repo" worktree add -q --detach "$WORKSPACE" || die "cannot create e2e worktree"
  rm -f $RUNTIME $OFFER
  local codex_auth=$PROFILE/codex-runtime-home/home/auth.json
  rm -f "$codex_auth"
  # A copied login can rotate the real login's refresh token. Keep it opt-in in stock mode.
  if [[ ${SCRATCH_ORCA_CODEX_AUTH:-} == copy && -f $REAL_HOME/.codex/auth.json ]]; then
    mkdir -p "${codex_auth:h}" && install -m 600 "$REAL_HOME/.codex/auth.json" "$codex_auth" || die "cannot copy Codex login"
  fi
  local orcad_path=$SPATH
  if [[ $codex == fixture ]]; then
    mkdir -p "$S/bin" || die "cannot create scratch bin"
    {
      print '#!/bin/zsh'
      print -r -- "export FIRE_SCRATCH_CODEX_HOME=${(qq)SH}"
      # It runs as "codex", as the real one does: Orca sends to an agent in a terminal by the program it sees there.
      print -r -- "exec -a codex ${(qq)REPO}/.venv/bin/python ${(qq)REPO}/engine/tests/fake_apps/scratch_codex.py \"\$@\""
    } > "$S/bin/codex"
    chmod 700 "$S/bin/codex" || die "cannot install fixture codex"
    orcad_path=$S/bin:$orcad_path
  fi

  local oport=$(free_port) eport=$(free_port)
  write_fence
  start_orcad "$orcad_path" "$node" "$server" "$stamp" "$oport" || return 1
  local opid=$REPLY

  local web=$REPO/apps/fire/dist; [[ -d $web ]] || web=${FIRE_WEB_DIST:-}
  local -a world
  world_env "$codex" "$eport"
  ( cd "$REPO/engine" && start_detached /usr/bin/sandbox-exec -f "$FENCE_SB" env -i "${world[@]}" FIRE_DIR="$S/state" FIRE_STATE="$S/state" \
      FIRE_WEB_DIST="$web" FIRE_LIBRARY=off \
      "$REPO/.venv/bin/python" -m fire_engine --door "fire=$eport" --no-warm ) > "$S/engine.log" 2>&1 &
  local epid=$!
  python3 -I - "$STATE" "$opid" "$epid" "$oport" "$eport" "$codex" <<'PY'
import json,sys,time
p,o,e,op,ep,codex=sys.argv[1:]
json.dump({"orcad_pid":int(o),"engine_pid":int(e),"orcad_port":int(op),"engine_port":int(ep),
           "started":int(time.time()),"codex":codex},open(p,"w"))
PY
  i=0
  until curl -sf -o /dev/null http://127.0.0.1:$eport/api/tree; do
    alive $epid || { tail -20 $S/engine.log >&2; cmd_down quiet; die "scratch engine exited at start"; }
    (( ++i > 60 )) && { cmd_down quiet; die "scratch engine not answering after 30 s (see $S/engine.log)"; }
    sleep 0.5
  done
  if ! cmd_check >/dev/null ||
     ! fenced env -i "${world[@]}" "$BUNDLE_CLI" repo add --path "$S/repo" --json > "$S/repo-add.json"; then
    cmd_down quiet
    die "cannot register scratch repo (see $S/repo-add.json)"
  fi
  cmd_status || { print -u2 "scratch-orca: proof failed, stopping what I started"; cmd_down quiet; return 1 }
}

# Restart only the world's orcad, on its port, as Orca restarting: its terminal daemon and the engine keep running.
cmd_restart_orcad() {
  refuse_real
  [[ -f $STATE ]] && alive $(jget $STATE orcad_pid) || die "scratch-orca: not up"
  local src=("${(@f)$(orcad_source)}")
  local ver=${src[2]}
  local node=$(orcad_node "$ORCAD" "$ver") server=$ORCAD/$ver/orcad-server.js stamp=$ver
  [[ -f $ORCAD/$ver/.version ]] && stamp=$(<$ORCAD/$ver/.version)
  local orcad_path=$SPATH
  [[ $(jget $STATE codex) == fixture ]] && orcad_path=$S/bin:$orcad_path
  local p=$(jget $STATE orcad_pid) oport=$(jget $STATE orcad_port)
  local process=$(ps eww -p "$p" -o command= 2>/dev/null)
  [[ $process == *orcad-server.js*"ORCA_USER_DATA_PATH=$PROFILE"* ]] || die "scratch-orca: pid $p is no longer ours"
  kill "$p" 2>/dev/null
  local n=0
  while alive "$p" && (( ++n < 40 )); do sleep 0.25; done
  alive "$p" && die "scratch orcad $p did not stop"
  write_fence
  start_orcad "$orcad_path" "$node" "$server" "$stamp" "$oport" || return 1
  python3 -I - "$STATE" "$REPLY" <<'PY'
import json,sys
p,o=sys.argv[1:]
state=json.load(open(p)); state["orcad_pid"]=int(o); json.dump(state,open(p,"w"))
PY
  say "scratch-orca: orcad restarted (pid $REPLY, port $oport)"
}

cmd_down() {
  rm -f $PROFILE/codex-runtime-home/home/auth.json   # also when the world is already down or half-up
  [[ -f $STATE ]] || { [[ ${1:-} == quiet ]] || say "scratch-orca: already down"; return 0 }
  local p process
  for k in engine_pid orcad_pid; do
    p=$(jget $STATE $k)
    if alive $p; then
      process=$(ps eww -p "$p" -o command= 2>/dev/null)
      if [[ $k == engine_pid && $process == *fire_engine*"FIRE_ORCA_RUNTIME=$RUNTIME"* ||
            $k == orcad_pid && $process == *orcad-server.js*"ORCA_USER_DATA_PATH=$PROFILE"* ]]; then
        kill "$p" 2>/dev/null
        local n=0
        while alive "$p" && (( ++n < 40 )); do sleep 0.25; done
        # Verify the process did not exit and leave its pid to a different process.
        [[ $(ps eww -p "$p" -o command= 2>/dev/null) == "$process" ]] && kill -9 "$p" 2>/dev/null
      else
        print -u2 "scratch-orca: pid $p is no longer ours; leaving it"
      fi
    fi
  done
  sweep
  rm -f $STATE $RUNTIME $PROFILE/codex-runtime-home/home/auth.json   # never leave a copied login behind
  [[ ${1:-} == quiet ]] || say "scratch-orca: down"
}

# Everything else this world started: orcad's terminal daemon, agent CLIs and app-servers it spawned. Matched by the
# scratch HOME only: a process whose command line names a path in it, or whose environment has HOME set to it. This
# script and the shells above it are never touched.
world_pids() {
  local -a mine
  local p=$$
  while [[ -n $p && $p != 0 && $p != 1 ]]; do mine+=($p); p=$(ps -o ppid= -p $p 2>/dev/null | tr -d ' '); done
  ps axeww -o pid=,command= 2>/dev/null | while read -r pid rest; do
    (( ${mine[(Ie)$pid]} )) && continue
    [[ $rest == *"$SH/"* || $rest == *" HOME=$SH "* || $rest == *" HOME=$SH" ]] && print $pid
  done
}

sweep() {
  local -a pids
  pids=(${(f)"$(world_pids)"})
  (( ${#pids} )) || return 0
  kill ${pids[@]} 2>/dev/null
  local n=0
  while (( ++n < 20 )); do
    pids=(${(f)"$(world_pids)"})
    (( ${#pids} )) || return 0
    sleep 0.25
  done
  # Still there after 5 s: matched again just now, so still this world's.
  kill -9 ${pids[@]} 2>/dev/null
  pids=(${(f)"$(world_pids)"})
  (( ${#pids} )) && print -u2 "scratch-orca: still running in this world: ${pids[*]}"
  return 0
}

case ${1:-} in
  up) cmd_up ;;
  down) refuse_real; cmd_down ;;
  status) cmd_status ;;
  check) cmd_check ;;
  env) cmd_env ;;
  run) shift; cmd_run "$@" ;;
  app) cmd_app ;;
  prepare) cmd_prepare ;;
  fence) shift; cmd_fence "$@" ;;
  restart-orcad) cmd_restart_orcad ;;
  *) print -u2 "usage: tools/scratch-orca.sh up|down|status|check|run|env|app|prepare|fence|restart-orcad"; exit 2 ;;
esac
