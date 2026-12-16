"""Run the selected Pi installation's mcp CLI handler with a private input pipe."""
import asyncio
import json
import re

from saint_elmo_kit.host import CONFLICT, INVALID_PARAMS, RpcError
from .pi_native import sdk_root


_NAME = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_-]{0,159}\Z")
_ENV_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]*\Z")


UNSUPPORTED = "Pi cannot preserve all settings for this server."
SCOPE_NOTE = "trusted projects can replace or narrow it"


def native_config(name, config):
    if (not isinstance(name, str) or not _NAME.fullmatch(name)
            or not config or name in ("__proto__", "constructor", "prototype")
            or config.keys() - {"command", "args", "env", "cwd", "url", "http_headers",
                                "bearer_token_env_var", "env_http_headers"}):
        return None
    if "url" in config:
        headers = dict(config.get("http_headers", {}))
        for key, variable in config.get("env_http_headers", {}).items():
            if not _ENV_NAME.fullmatch(variable) or key.casefold() in {k.casefold() for k in headers}:
                return None
            headers[key] = "${" + variable + "}"
        if "bearer_token_env_var" in config:
            variable = config["bearer_token_env_var"]
            if not _ENV_NAME.fullmatch(variable) or any(k.casefold() == "authorization" for k in headers):
                return None
            headers["Authorization"] = "Bearer ${" + variable + "}"
        result = {"url": config["url"], **({"headers": headers} if headers else {})}
        values = headers
    else:
        result = config
        values = config.get("env", {})
    # Pi interprets a leading ! as a shell command and parses KEY=VALUE at the first '='.
    if any(not k or "=" in k or k == "__proto__" or v.startswith("!") for k, v in values.items()):
        return None
    # Pi treats these as help even after the command separator.
    if any(arg in ("--help", "-h") for arg in [result.get("command"), *result.get("args", [])]):
        return None
    return result


# Pi's executable calls runMcpCommand(args, {cwd, agentDir}). Its add/remove
# branches are synchronous file edits. Keep the collision check beside that edit
# and use its loader in user scope so readback never starts a server.
CLI = r"""
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
const [root, agentDir] = process.argv.slice(1);
const moduleAt = file => import(pathToFileURL(join(root, 'extensions/mcp', file)).href);
const {runMcpCommand} = await moduleAt('cli.js');
const {loadMcpConfig} = await moduleAt('config.js');
const {name, config, remove} = JSON.parse(readFileSync(0, 'utf8'));
const options = {agentDir, cwd: process.cwd(), projectTrusted: false, log() {}, error() {}};
function read() {
  const {servers, errors} = loadMcpConfig(options);
  if (errors.length) throw new Error('Invalid MCP configuration');
  return servers;
}
process.umask(0o077);
const before = read();
const find = servers => servers.find(row => row.name === name)?.config;
const namespace = key => key.replaceAll('-', '_');
if (remove ? !isDeepStrictEqual(find(before), config) :
    before.some(row => namespace(row.name) === namespace(name))) process.exit(3);
const args = [remove ? 'remove' : 'add', name];
if (!remove) {
  for (const [key, value] of Object.entries(config.env ?? {})) args.push('--env', key + '=' + value);
  for (const [key, value] of Object.entries(config.headers ?? {})) args.push('--header', key + '=' + value);
  if (config.cwd) args.push('--cwd', config.cwd);
  if (config.url) args.push('--url', config.url);
  else args.push('--', config.command, ...(config.args ?? []));
}
if (await runMcpCommand(args, options) !== 0) process.exit(1);
if (!isDeepStrictEqual(find(read()), remove ? undefined : config)) process.exit(1);
"""


async def change(program, agent_dir, params):
    name, config, remove = params.get("name"), params.get("config"), params.get("remove")
    if (not isinstance(name, str) or not _NAME.fullmatch(name)
            or not isinstance(config, dict) or type(remove) is not bool):
        raise RpcError(INVALID_PARAMS, "Choose a configured MCP server.")
    if not remove:
        config = native_config(name, config)
        if config is None:
            raise RpcError(INVALID_PARAMS, "Pi cannot represent this registration.")
    node, root, env = sdk_root(program)
    process = await asyncio.create_subprocess_exec(
        node, "--input-type=module", "-e", CLI, str(root), str(agent_dir),
        env=env, stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL,
    )
    try:
        await asyncio.wait_for(process.communicate(json.dumps({"name": name, "config": config, "remove": remove}).encode()), timeout=20)
    finally:
        if process.returncode is None:
            process.kill()
            await process.wait()
    if process.returncode == 3:
        raise RpcError(CONFLICT, "The Pi registration changed.", {"status": 409})
    if process.returncode:
        raise RpcError(INVALID_PARAMS, "Pi couldn’t verify its user MCP configuration.")
    return {"registered": not remove}
