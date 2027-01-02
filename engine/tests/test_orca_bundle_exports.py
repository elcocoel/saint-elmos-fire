"""Fire finds Orca's code by what it exports, wherever that Orca keeps it, and names what it can't find.

The checks against a real Orca run a private copy of it (tests/orca_copy.py), never the installed app."""
import asyncio
import json
import os
from pathlib import Path
import shutil
import subprocess

import pytest

from fire_engine import orca_live, orca_settings_apply
from fire_engine.desktop_platform import orca_parts
from fire_engine.orca_keeper import NODE_SERVE
from fire_engine.orca_rpc import OrcaUnavailable
from tests.orca_copy import orca_copy

ENGINE = Path(__file__).resolve().parents[1] / "fire_engine"
NODE = shutil.which("node")
needs_node = pytest.mark.skipif(NODE is None, reason="needs Node to run Fire's Orca helpers")


def _write(root: Path, files: dict[str, str]) -> None:
    for name, text in files.items():
        file = root / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text)


def _find(out: Path, name: str, places: list[str]) -> dict:
    script = ("const {bundleExports} = require(process.argv[1]); const {find, missing} = bundleExports(process.argv[2]);"
              "const value = find(process.argv[3], JSON.parse(process.argv[4]));"
              "console.log(JSON.stringify({value: value ? value() : null, missing}))")
    run = subprocess.run([NODE, "-e", script, ENGINE / "orca_bundle_exports.cjs", out, name, json.dumps(places)],
                         capture_output=True, text=True, check=True)
    return json.loads(run.stdout)


@needs_node
def test_a_moved_file_is_found_by_its_export(tmp_path):
    _write(tmp_path, {"main/persistence/profile-state/offline-access/profile-state-active-location.js":
                      "exports.getActiveProfileStateLocation = () => 'moved'"})
    got = _find(tmp_path, "getActiveProfileStateLocation", ["main/persistence/profile-state/profile-state-active-location"])
    assert got == {"value": "moved", "missing": []}


@needs_node
def test_the_known_place_wins_and_only_the_named_export_counts(tmp_path):
    _write(tmp_path, {"shared/a/tool.js": "exports.tool = () => 'known'", "shared/b/tool.js": "exports.tool = () => 'other'",
                      "shared/c/other.js": "exports.other = 1"})
    assert _find(tmp_path, "tool", ["shared/a/tool"])["value"] == "known"
    assert _find(tmp_path, "other", ["shared/c/other"]) == {"value": None, "missing": ["other"]}
    assert _find(tmp_path, "gone", ["shared/gone/tool"]) == {"value": None, "missing": ["gone"]}


# 1.4.329 builds its text-recipe functions into a chunk, under names that change with every build.
CHUNK = ("// words: recipe\nfunction a(e){return Object.hasOwn(e,`agentId`)}function b(e){throw Error(`not asked`)}"
         "function c(e){return Object.hasOwn(e,`agentId`)}exports.x=a;exports.y=b;")


@needs_node
@pytest.mark.parametrize("more, found", [("", "main/chunks/node-cli-1a2b.js"), ("exports.z=c;", None)])  # two that fit are none
def test_a_function_orca_built_into_a_chunk_is_known_by_its_own_text(tmp_path, more, found):
    _write(tmp_path, {"main/chunks/node-cli-1a2b.js": CHUNK + more,
                      "main/chunks/other.js": "throw Error('a chunk without the words is never loaded')"})
    script = ("const {bundleExports} = require(process.argv[1]); const {find, inChunks, missing, found} = bundleExports(process.argv[2]);"
              "const pick = inChunks(['recipe', 'agentId']);"
              "const value = find('has', ['shared/has'], undefined, name => pick(name, /hasOwn/, call => call({agentId: null}) && !call({})));"
              "console.log(JSON.stringify([typeof value, missing, found.has ?? null]))")
    run = subprocess.run([NODE, "-e", script, ENGINE / "orca_bundle_exports.cjs", tmp_path], capture_output=True, text=True, check=True)
    assert json.loads(run.stdout) == (["function", [], found] if found else ["undefined", ["has"], None])


@needs_node
def test_the_sidecar_finds_capabilities_moved_the_way_1_4_282_moved_them(tmp_path):
    fn = "exports.{} = () => {{}}"
    _write(tmp_path, {
        "remote-runtime/requests/remote-runtime-subscription-transport.js": fn.format("subscribeRemoteRuntimeTransport"),
        "remote-runtime/requests/remote-runtime-request-socket.js": fn.format("sendRemoteRuntimeRequestOnSocket"),
        "remote-runtime/pairing/pairing.js": fn.format("decodePairingOffer"),
        "remote-runtime/pairing/paired-runtime-connection.js": fn.format("pairedRuntimeConnectionFromOffer"),
        "agent-session/requests/agent-session-current-requests-reader.js": fn.format("createAgentSessionCurrentRequestsReader"),
        "agent-session/capabilities/structured-agent-session-renderer-client-capabilities.js":
            "exports.STRUCTURED_AGENT_SESSION_RENDERER_CLIENT_CAPABILITIES = []",
        "agent-session/capabilities/agent-session-runtime-capabilities.js":
            "exports.STRUCTURED_AGENT_SESSION_CLIENT_LAUNCH_MODE_CAPABILITY = 'x'",
    })

    def run():
        result = subprocess.run([NODE, orca_live.SIDECAR, tmp_path, tmp_path / "no-offer"], capture_output=True, text=True)
        return result.returncode, json.loads(result.stdout.splitlines()[0])

    assert run() == (4, {"t": "no-offer"})  # every capability found; only the offer is missing
    (tmp_path / "remote-runtime/pairing/pairing.js").unlink()
    assert run() == (3, {"t": "incompatible", "missing": ["decodePairingOffer"]})


# 1.4.291 bundles its stream client, its current-requests reader and its chat capability list into the app. Its
# out/shared/ keeps the pairing, the request socket, the handshake, the sealed channel and the framing, and Fire's
# stand-ins (orca_live_streams.cjs) are built on those.
ORCA_1_4_291 = {
    "remote-runtime/requests/remote-runtime-request-socket.js": "sendRemoteRuntimeRequestOnSocket",
    "remote-runtime/pairing/pairing.js": "decodePairingOffer",
    "remote-runtime/pairing/paired-runtime-connection.js": "pairedRuntimeConnectionFromOffer",
    "remote-runtime/remote-runtime-client-framing.js": "withRemoteRuntimeFramingFallback",
    "remote-runtime/remote-runtime-sealed-frame.js": ["readSealedFrame", "acceptSealedReady", "openSealedFrame"],
    "remote-runtime/remote-runtime-memory-limits.js": ["serializeRemoteRuntimeRpcRequest"],
    "remote-runtime/rpc/runtime-rpc-envelope.js": [],
    "remote-runtime/requests/remote-runtime-request-frames.js": "parseRemoteRuntimeJsonText",
    "remote-runtime/remote-runtime-client-capabilities.js": "remoteRuntimeClientCapabilities",
    "remote-runtime/remote-runtime-connect-bound.js": ["remoteRuntimeConnectOptions", "remoteRuntimeConnectFailureMessage"],
    "remote-runtime/remote-runtime-client-handshake.js": "formatRemoteRuntimeCloseMessage",
    "remote-runtime/remote-runtime-client-error.js": [],
    "agent-session/journal/agent-session-journal-schemas.js": "isAdmissibleAgentJournalRenderItem",
}


def _orca_1_4_291(root: Path) -> None:
    files = {}
    for name, exports in ORCA_1_4_291.items():
        exports = [exports] if isinstance(exports, str) else exports
        files[name] = "".join(f"exports.{export} = () => {{}};\n" for export in exports)
    files["remote-runtime/remote-runtime-memory-limits.js"] += "exports.REMOTE_RUNTIME_MAX_WEBSOCKET_FRAME_BYTES = 1;\n"
    files["remote-runtime/rpc/runtime-rpc-envelope.js"] += "exports.RuntimeRpcEnvelopeSchema = {safeParse: () => ({})};\n"
    files["remote-runtime/remote-runtime-client-error.js"] += "exports.RemoteRuntimeClientError = class extends Error {};\n"
    files["agent-session/requests/agent-session-current-requests-capability.js"] = \
        "exports.AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY = 'agent-session.current-requests.v1'"
    files["agent-session/capabilities/agent-session-runtime-capabilities.js"] = \
        "exports.STRUCTURED_AGENT_SESSION_CLIENT_LAUNCH_MODE_CAPABILITY = 'x'"
    files["node_modules/ws/index.js"] = "module.exports = class WebSocket {}"  # Orca's own ws, beside its client
    _write(root, files)


def _sidecar(shared: Path, offer: Path) -> tuple[int, dict]:
    result = subprocess.run([NODE, orca_live.SIDECAR, shared, offer], capture_output=True, text=True)
    return result.returncode, json.loads(result.stdout.splitlines()[0])


@needs_node
def test_the_sidecar_stands_in_for_what_1_4_291_bundled_into_the_app(tmp_path):
    _orca_1_4_291(tmp_path)
    assert _sidecar(tmp_path, tmp_path / "no-offer") == (4, {"t": "no-offer"})  # all found; only the offer is missing


@needs_node
def test_the_sidecar_takes_the_reply_check_1_4_327_made_a_function(tmp_path):
    _orca_1_4_291(tmp_path)
    (tmp_path / "remote-runtime/rpc/runtime-rpc-envelope.js").unlink()
    _write(tmp_path, {"remote-runtime/rpc/runtime-rpc-envelope-parse.js": "exports.parseRuntimeRpcEnvelope = () => null"})
    assert _sidecar(tmp_path, tmp_path / "no-offer") == (4, {"t": "no-offer"})


@needs_node
def test_both_forms_of_the_reply_check_answer_alike():
    script = ("const [now, [, , before]] = require(process.argv[1]).ENVELOPE_CHECK;"
              "const check = before({safeParse: m => m.ok ? {success: true, data: {id: m.id}} : {success: false}});"
              "console.log(JSON.stringify([now.length, check({ok: true, id: 'a', more: 1}), check({})]))")
    run = subprocess.run([NODE, "-e", script, Path(orca_live.SIDECAR).with_name("orca_live_streams.cjs")], capture_output=True, text=True, check=True)
    assert json.loads(run.stdout) == [1, {"id": "a"}, None]


@needs_node
@pytest.mark.parametrize("gone, missing", [
    ("remote-runtime/remote-runtime-client-framing.js", "subscribeRemoteRuntimeRequest"),
    ("remote-runtime/rpc/runtime-rpc-envelope.js", "subscribeRemoteRuntimeRequest"),
    ("node_modules/ws/index.js", "subscribeRemoteRuntimeRequest"),
    ("agent-session/journal/agent-session-journal-schemas.js", "createAgentSessionCurrentRequestsReader"),
    ("agent-session/requests/agent-session-current-requests-capability.js", "createAgentSessionCurrentRequestsReader"),
])
def test_a_stand_in_without_orcas_own_pieces_names_what_it_stands_in_for(tmp_path, gone, missing):
    _orca_1_4_291(tmp_path)
    (tmp_path / gone).unlink()
    assert _sidecar(tmp_path, tmp_path / "no-offer") == (3, {"t": "incompatible", "missing": [missing]})


@needs_node
def test_orcas_own_pieces_win_over_the_stand_ins(tmp_path):
    """An Orca that still ships the three (1.4.282 and older) keeps its own; Fire's stand-ins are never loaded."""
    _orca_1_4_291(tmp_path)
    _write(tmp_path, {
        "remote-runtime/requests/remote-runtime-subscription-transport.js":
            "exports.subscribeRemoteRuntimeTransport = () => { throw new Error('orca') }",
        "agent-session/requests/agent-session-current-requests-reader.js":
            "exports.createAgentSessionCurrentRequestsReader = () => 'orca'",
        "agent-session/capabilities/structured-agent-session-renderer-client-capabilities.js":
            "exports.STRUCTURED_AGENT_SESSION_RENDERER_CLIENT_CAPABILITIES = ['orca']",
    })
    for name in ORCA_1_4_291:
        (tmp_path / name).unlink()  # with Orca's own three, none of the stand-ins' pieces is needed
    _write(tmp_path, {
        "remote-runtime/requests/remote-runtime-request-socket.js": "exports.sendRemoteRuntimeRequestOnSocket = () => {}",
        "remote-runtime/pairing/pairing.js": "exports.decodePairingOffer = () => {}",
        "remote-runtime/pairing/paired-runtime-connection.js": "exports.pairedRuntimeConnectionFromOffer = () => {}",
    })
    assert _sidecar(tmp_path, tmp_path / "no-offer") == (4, {"t": "no-offer"})


@needs_node
def test_a_settings_writer_this_orca_lacks_is_said_plainly(tmp_path, caplog):
    app = tmp_path / "Orca.app"
    (app / "Contents/MacOS").mkdir(parents=True)
    (app / "Contents/MacOS/Orca").symlink_to(NODE)
    (orca_parts(app).unpacked / "out/main/chunks").mkdir(parents=True)
    with pytest.raises(OrcaUnavailable) as error:
        asyncio.run(orca_settings_apply.native(app, tmp_path, "read", {"keys": ["branchPrefix"]}))
    assert str(error.value) == orca_settings_apply.MISSING
    assert any("getActiveProfileStateLocation" in record.getMessage() for record in caplog.records)


@pytest.fixture(scope="module")
def orca_app():
    return orca_copy()


@pytest.mark.parametrize("helper", ["sidecar", "writer", "keeper"])
def test_this_orca_provides_everything_fire_runs(tmp_path, helper, orca_app):
    app = orca_app
    install = orca_live.find_orca((app,))
    assert isinstance(install, orca_live.OrcaInstall), install
    argv = {
        "sidecar": [orca_live.SIDECAR, install.shared, tmp_path / "no-offer"],
        "writer": [orca_settings_apply.WRITER, app / "Contents/Resources", tmp_path, "--check-bundle"],
        "keeper": [NODE_SERVE, orca_parts(app).unpacked, "--check-bundle"],
    }[helper]
    run = subprocess.run([install.binary, *argv], cwd=tmp_path, capture_output=True, text=True, timeout=30,
                         env={"HOME": str(tmp_path), "PATH": os.defpath, "ELECTRON_RUN_AS_NODE": "1"})
    if helper == "sidecar":
        assert (run.returncode, run.stdout.strip()) == (4, '{"t":"no-offer"}'), run.stdout
    else:
        assert run.returncode == 0, run.stderr


@needs_node
def test_a_stand_in_answers_only_for_what_this_orca_lacks(tmp_path):
    """Fire's own stands in for an export this Orca keeps inside the app; Orca's own still wins where it ships."""
    _write(tmp_path, {"shared/a/tool.js": "exports.tool = () => 'orca'"})
    script = ("const {bundleExports, FIRE_STAND_IN} = require(process.argv[1]); const {find, missing, found} ="
              " bundleExports(process.argv[2]); const fire = () => () => 'fire';"
              "const got = [find('tool', ['shared/a/tool'], undefined, fire)(), find('gone', ['shared/gone'], undefined, fire)(),"
              " find('none', ['shared/none'], undefined, () => undefined)];"
              "console.log(JSON.stringify({got, missing, gone: found.gone === FIRE_STAND_IN, tool: found.tool}))")
    run = subprocess.run([NODE, "-e", script, ENGINE / "orca_bundle_exports.cjs", tmp_path],
                         capture_output=True, text=True, check=True)
    assert json.loads(run.stdout) == {"got": ["orca", "fire", None], "missing": ["none"], "gone": True,
                                      "tool": "shared/a/tool.js"}


INSPECTION = Path(__file__).resolve().parents[1] / "connections/orca/mcp_inspection.cjs"


@needs_node
def test_fires_mcp_inspection_reads_a_project_file_as_orca_does():
    """The cases Orca 1.4.282's own inspection answered the same way, and 1.4.291's skip of a
    leading byte-order mark. The byte counter here stands in for Orca's own."""
    cases = {
        "missing": None, "invalid": "{", "noServers": "{}",
        "stdio": '{"mcpServers":{"a":{"command":"node"}}}', "commandArray": '{"mcpServers":{"a":{"command":["node"]}}}',
        "disabled": '{"mcpServers":{"a":{"command":"node","disabled":true}}}',
        "enabledFalse": '{"mcpServers":{"a":{"command":"node","enabled":false}}}',
        "httpUrl": '{"mcpServers":{"a":{"httpUrl":"https://x"}}}', "httpNoUrl": '{"mcpServers":{"a":{"type":"http"}}}',
        "nothing": '{"mcpServers":{"a":{}}}', "bigCommand": json.dumps({"mcpServers": {"a": {"command": "x" * 70000}}}),
        "manyServers": json.dumps({"mcpServers": {f"s{i}": {"command": "n"} for i in range(257)}}),
        "tooBig": json.dumps({"mcpServers": {}, "pad": "y" * 300000}),
        "byteOrderMark": '\ufeff{"mcpServers":{"a":{"command":"node"}}}',
    }
    script = ("const {mcpInspection} = require(process.argv[1]); const cases = JSON.parse(require('node:fs').readFileSync(0));"
              "const measure = (text, {stopAfterBytes}) => ({exceededLimit: Buffer.byteLength(text) > stopAfterBytes});"
              "const m = mcpInspection(measure); const c = m.MCP_CONFIG_CANDIDATES.find(x => x.relativePath === '.mcp.json');"
              "console.log(JSON.stringify(Object.fromEntries(Object.entries(cases).map(([k, v]) => {"
              " const r = m.inspectMcpConfigContent(c, v); return [k, [r.status, ...r.servers.slice(0, 1).map(s => s.transport + ' ' + s.status)]]}))))")
    run = subprocess.run([NODE, "-e", script, INSPECTION], input=json.dumps(cases), capture_output=True, text=True, check=True)
    assert json.loads(run.stdout) == {
        "missing": ["missing"], "invalid": ["invalid"], "noServers": ["valid"],
        "stdio": ["valid", "stdio enabled"], "commandArray": ["valid", "stdio enabled"],
        "disabled": ["valid", "stdio disabled"], "enabledFalse": ["valid", "stdio disabled"],
        "httpUrl": ["valid", "http enabled"], "httpNoUrl": ["valid", "http invalid"], "nothing": ["valid", "unknown invalid"],
        "bigCommand": ["valid", "unknown invalid"], "manyServers": ["invalid"], "tooBig": ["invalid"],
        "byteOrderMark": ["valid", "stdio enabled"],
    }


@needs_node
def test_the_project_mcp_inspector_stands_in_where_1_4_291_bundled_it(tmp_path):
    """1.4.291 keeps mcp-config.js inside the app; its UTF-8 counter and the disk signature are still shipped."""
    from connections.orca import mcp

    _write(tmp_path / "out", {
        "shared/text/utf8-byte-limits.js": "exports.measureUtf8ByteLength = (t, {stopAfterBytes}) =>"
            " ({exceededLimit: Buffer.byteLength(t) > stopAfterBytes})",
        "shared/file-write/disk-baseline-signature.js": "exports.getDiskBaselineSignature = text => 'sig' + text.length",
    })
    install = orca_live.OrcaInstall(tmp_path, Path(NODE), tmp_path / "out/shared", "9.9.9")
    text = json.dumps({"mcpServers": {"demo": {"command": "node", "args": ["server.js"]}}})
    assert asyncio.run(mcp.inspect(install, text, "demo")) == {"status": "valid", "server": "enabled",
                                                                 "signature": f"sig{len(text)}"}


@needs_node
def test_a_project_mcp_inspector_this_orca_lacks_is_said_plainly(tmp_path, caplog):
    from connections.orca import mcp

    shared = tmp_path / "out/shared"
    _write(shared.parent, {"shared/file-write/disk-baseline-signature.js": "exports.getDiskBaselineSignature = () => 's'"})
    install = orca_live.OrcaInstall(tmp_path, Path(NODE), shared, "9.9.9")
    with pytest.raises(ValueError, match="can’t find Orca’s project MCP inspector"):
        asyncio.run(mcp.inspect(install, "{}", "demo"))
    assert any("inspectMcpConfigContent" in record.getMessage() for record in caplog.records)


@needs_node
def test_the_project_mcp_inspector_is_found_where_1_4_282_moved_it(tmp_path):
    from connections.orca import mcp

    _write(tmp_path / "out", {
        "shared/mcp/configuration/mcp-config.js": "exports.MCP_CONFIG_CANDIDATES = [{relativePath: '.mcp.json'}];"
            "exports.inspectMcpConfigContent = (c, text) => ({status: 'valid', servers: [{name: 'demo', status: 'enabled'}]})",
        "shared/file-write/disk-baseline-signature.js": "exports.getDiskBaselineSignature = text => 'sig' + text.length",
    })
    install = orca_live.OrcaInstall(tmp_path, Path(NODE), tmp_path / "out/shared", "9.9.9")
    assert asyncio.run(mcp.inspect(install, "{}", "demo")) == {"status": "valid", "server": "enabled", "signature": "sig2"}


def test_this_orca_inspects_a_project_mcp_file(tmp_path, orca_app):
    from connections.orca import mcp

    install = orca_live.find_orca((orca_app,))
    text = json.dumps({"mcpServers": {"demo": {"command": "node", "args": ["server.js"]}}})
    got = asyncio.run(mcp.inspect(install, text, "demo"))
    assert got["status"] == "valid" and got["server"] == "enabled" and got["signature"]
