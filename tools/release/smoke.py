"""Compiled smoke test: boot the extracted Mac payload's compiled engine in a scratch home with the development
interpreter, then check the ACP table, the agent token and the Host/Origin guard.
usage: python3 -I smoke.py <mac payload tar.gz> <python> <engine log>"""
import http.client, json, os, socket, stat, subprocess, sys, tarfile, tempfile, time
from pathlib import Path

archive, python, log = sys.argv[1:]

def fail(message):
    print("FAIL:", message, file=sys.stderr); sys.exit(1)

work = Path(tempfile.mkdtemp(prefix="smoke-"))
home, payload = work / "home", work / "payload"
home.mkdir(); payload.mkdir()
with tarfile.open(archive) as tar:
    tar.extractall(payload, filter="data")
engine = payload / "engine"
# Run from the release machine's HOME for installed app discovery, against the extracted payload.
gate = Path(__file__).with_name("check_orca_live.py")
checked = subprocess.run([python, "-I", gate, engine])
if checked.returncode:
    sys.exit(checked.returncode)

table = json.loads((engine / "connections/acp/agents.json").read_text())
ids = sorted(row["id"] for row in table["agents"])
for needed in ("connections/acp/bridge.pyc", "connections/acp/agents.json", "fire_engine/cli_launch.pyc", "fire_engine/acp_agents.pyc"):
    if not (engine / needed).is_file(): fail(f"{needed} missing from the payload")
if (engine / "fire_engine/__init__.py").exists(): fail("payload is not compiled (found source)")

env = {k: v for k, v in os.environ.items() if not k.startswith(("ORCA_", "FIRE_", "FIRE_"))}
env.update(HOME=str(home), PYTHONDONTWRITEBYTECODE="1", PYTHONPATH=str(engine),
           FIRE_ORCA_APPS="", FIRE_ORCA_RUNTIME=str(home / "orca-runtime.json"))
# The engine never starts the installed Orca (tools/engine_env.py); check_orca_live.py above is the real-install check.
sys.path.append(str(Path(__file__).resolve().parents[1]))
from engine_env import fence  # noqa: E402
fence(env)
listed = subprocess.run([python, "-c", "import json;from fire_engine import acp_agents, cli_launch;print(json.dumps(sorted(acp_agents.names())))"],
                        cwd=engine, env=env, capture_output=True, text=True)
if listed.returncode: fail("compiled modules did not load: " + listed.stderr)
if json.loads(listed.stdout) != ids: fail(f"compiled engine lists {listed.stdout.strip()} not {ids}")

with socket.socket() as s:
    s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]
folder = home / "Library/Application Support/Fire"
secret = "smoke-secret"
env.update(FIRE_PORT=str(port), FIRE_STATE=str(folder / "state"), FIRE_WEB_DIST=str(payload / "web"),
           FIRE_DIR=str(folder), FIRE_SESSION_SECRET=secret, PYTHONUNBUFFERED="1")
(folder / "state").mkdir(parents=True)
with open(log, "w") as out:
    server = subprocess.Popen([python, "-m", "fire_engine"], cwd=engine, env=env, stdout=out, stderr=subprocess.STDOUT)
    try:
        def get(path, headers):
            c = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
            c.request("GET", path, headers={"Host": f"127.0.0.1:{port}", **headers})
            r = c.getresponse(); return r.status, r.read()
        for _ in range(120):
            try:
                if get("/api/surface", {"Cookie": f"fire_session={secret}"})[0] == 200: break
            except OSError: pass
            if server.poll() is not None: fail("engine exited: see " + log)
            time.sleep(0.5)
        else: fail("engine did not start")
        tokens = list(folder.rglob("agent-token"))
        if len(tokens) != 1: fail(f"expected one agent-token, found {tokens}")
        if stat.S_IMODE(tokens[0].stat().st_mode) != 0o600: fail("agent token is not mode 0600")
        token = tokens[0].read_text().strip()
        status, body = get("/api/homes", {"Authorization": f"Bearer {token}"})
        if status != 200: fail(f"authenticated /api/homes returned {status}")
        listing = body.decode()
        if get("/api/surface", {"Origin": f"http://127.0.0.1:{port}"})[0] != 403: fail("Origin alone was not refused")
        if get("/api/surface", {"Authorization": "Bearer wrong"})[0] != 403: fail("wrong token was not refused")
        seen = [i for i in ids if i in listing]
        print(f"Compiled Mac loaded the ACP bridge entry point, agents.json and CLI launch module; the compiled engine lists {len(ids)} ACP agents "
              f"({', '.join(ids)}); /api/homes named {len(seen)} of them. Agent token mode 0600, bearer token authenticated, Origin alone and a wrong token received HTTP 403.")
    finally:
        server.terminate()
        try: server.wait(10)
        except subprocess.TimeoutExpired: server.kill()
