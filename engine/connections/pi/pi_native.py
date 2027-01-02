"""Read metadata through the installed Pi SDK without starting a session."""

import asyncio
import hashlib
import json
import os
from pathlib import Path
import shutil
from urllib.parse import urlsplit

from fire_engine import desktop_platform
from fire_engine.acp_client import AcpError
from fire_engine.cli_launch import launch

from connections.pi.pi_schema import package_root


# The installed npm CLI points into dist/bundle. Resolve SDK imports beside
# that binary so a user's selected Pi and the inventory use the same version.
SDK_READ = r"""
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [root, kind] = process.argv.slice(1);
const sdk = file => import(pathToFileURL(join(root, file)).href);
const pi = await sdk('index.js');
const cwd = process.cwd(), agentDir = pi.getAgentDir();
const projectTrusted = new pi.ProjectTrustStore(agentDir).get(cwd) === true;
let result;
switch (kind) {
  case 'plugin': {
    const settingsManager = pi.SettingsManager.create(cwd, agentDir, {projectTrusted});
    result = new pi.DefaultPackageManager({cwd, agentDir, settingsManager}).listConfiguredPackages();
    break;
  }
  case 'agentSkill': {
    const settingsManager = pi.SettingsManager.create(cwd, agentDir, {projectTrusted});
    const loader = new pi.DefaultResourceLoader({cwd, agentDir, settingsManager,
      noExtensions: true, noThemes: true, noContextFiles: true, packageCommandOutput: 'capture'});
    await loader.reload();
    const skills = loader.getSkills().skills.map(skill => ({
      ...skill, command: '/skill:' + skill.name, group: 'Skills'
    }));
    const prompts = loader.getPrompts().prompts.map(prompt => ({
      ...prompt, command: '/' + prompt.name, group: 'Prompt templates'
    }));
    result = [...skills, ...prompts];
    break;
  }
  case 'mcpServer': {
    const {loadMcpConfig} = await sdk('extensions/mcp/config.js');
    const loaded = loadMcpConfig({agentDir, cwd, projectTrusted});
    if (loaded.errors.length) throw new Error('Pi reported invalid MCP configuration.');
    result = loaded.servers.map(({name, scope, source, override, config}) => ({
      name, scope, source, override, enabled: config.enabled !== false,
      transport: 'url' in config ? 'HTTP' : 'stdio', exposure: config.exposure ?? 'codemode',
      description: config.description, toolExposure: config.toolExposure
    }));
    break;
  }
  case 'authScope': {
    const {ReadOnlyAuthStorage} = await sdk('core/auth-storage.js');
    const credentials = new ReadOnlyAuthStorage(join(agentDir, 'auth.json'));
    const runtime = await pi.ModelRuntime.create({credentials, refreshOnCreate: false, allowModelNetwork: false});
    const stored = new Map((await credentials.list()).map(({providerId, type}) => [providerId, type]));
    result = runtime.getProviders().map(({id, name, auth}) => ({
      id, name, oauth: !!auth.oauth, apiKey: !!auth.apiKey, subscription: !!auth.oauth?.isSubscription,
      stored: stored.get(id)
    }));
    break;
  }
  case 'nativeCommand': {
    const {BUILTIN_SLASH_COMMANDS} = await sdk('core/slash-commands.js');
    const {KeybindingsManager} = await sdk('core/keybindings.js');
    const {formatKeyText} = await sdk('modes/interactive/components/keybinding-hints.js');
    const keys = KeybindingsManager.create(agentDir);
    // The order and copy of InteractiveMode.handleHotkeysCommand.
    const groups = {
      Navigation: [
        ['Move cursor / browse history', 'tui.editor.cursorUp', 'tui.editor.cursorDown', 'tui.editor.cursorLeft', 'tui.editor.cursorRight'],
        ['Move by word', 'tui.editor.cursorWordLeft', 'tui.editor.cursorWordRight'],
        ['Start of line', 'tui.editor.cursorLineStart'], ['End of line', 'tui.editor.cursorLineEnd'],
        ['Jump forward to character', 'tui.editor.jumpForward'], ['Jump backward to character', 'tui.editor.jumpBackward'],
        ['Scroll by page', 'tui.editor.pageUp', 'tui.editor.pageDown']
      ],
      Editing: [
        ['Send message', 'tui.input.submit'], ['New line', 'tui.input.newLine'],
        ['Delete word backwards', 'tui.editor.deleteWordBackward'], ['Delete word forwards', 'tui.editor.deleteWordForward'],
        ['Delete to start of line', 'tui.editor.deleteToLineStart'], ['Delete to end of line', 'tui.editor.deleteToLineEnd'],
        ['Paste the most-recently-deleted text', 'tui.editor.yank'],
        ['Cycle through the deleted text after pasting', 'tui.editor.yankPop'], ['Undo', 'tui.editor.undo']
      ],
      Other: [
        ['Path completion / accept autocomplete', 'tui.input.tab'], ['Cancel autocomplete / abort streaming', 'app.interrupt'],
        ['Clear editor (first) / exit (second)', 'app.clear'], ['Exit (when editor is empty)', 'app.exit'],
        ['Suspend to background', 'app.suspend'], ['Cycle thinking level', 'app.thinking.cycle'],
        ['Cycle models', 'app.model.cycleForward', 'app.model.cycleBackward'], ['Open model selector', 'app.model.select'],
        ['Toggle tool output expansion', 'app.tools.expand'], ['Toggle thinking block visibility', 'app.thinking.toggle'],
        ['Edit message in external editor', 'app.editor.external'], ['Copy selection or last assistant message', 'app.message.copy'],
        ['Queue follow-up message', 'app.message.followUp'], ['Restore queued messages', 'app.message.dequeue'],
        ['Paste files on macOS, images, or text from clipboard', 'app.clipboard.pasteImage'],
        ['Slash commands', '/'], ['Run bash command', '!'], ['Run bash command (excluded from context)', '!!']
      ]
    };
    result = [
      ...Object.entries(groups).flatMap(([group, rows]) => rows.map(([name, ...bindings]) => ({
        id: bindings[0], name, description: bindings.map(id => id.includes('.')
          ? formatKeyText(keys.getKeys(id).join('/'), {capitalize:true}) : id).join(' / '), group
      }))),
      ...BUILTIN_SLASH_COMMANDS.map(({name, description, argumentHint}) => ({
        id: 'slash:' + name, name: '/' + name, description, argumentHint, group: 'Slash commands'
      }))
    ];
    break;
  }
}
if (!Array.isArray(result)) throw new Error('Unsupported Pi inventory.');
process.stdout.write(JSON.stringify(result));
"""


def own_node(env):
    """Where Pi's installer keeps the Node.js it adds itself."""
    home = Path.home()
    return desktop_platform.for_system(
        mac=lambda: [Path(env.get("XDG_DATA_HOME") or home / ".local/share") / "pi-node/current/bin"],
        windows=lambda: [Path(env.get("LOCALAPPDATA") or home / "AppData/Local") / "pi-node/current"],
        linux=lambda: [Path(env.get("XDG_DATA_HOME") or home / ".local/share") / "pi-node/current/bin"])()


def sdk_root(program):
    argv, env = launch([program], app="pi")
    source = Path(argv[1] if len(argv) > 1 and Path(argv[1]).suffix in (".js", ".mjs") else argv[0]).resolve()
    node = argv[0] if len(argv) > 1 and Path(argv[0]).stem == "node" else shutil.which("node", path=env.get("PATH"))
    for candidate in (source.parent, source.parent.parent):
        if node and candidate.name == "dist" and (candidate / "index.js").is_file():
            return node, candidate, env
    # Pi's own installer puts a launcher there instead of the program, and Node.js beside it where there was none.
    package = package_root(program)
    if package and (package / "dist" / "index.js").is_file():
        # That one first, as the launcher has it: the machine's own may be too old for Pi (Ubuntu's is).
        node = shutil.which("node", path=os.pathsep.join([*map(str, own_node(env)), env.get("PATH") or ""]))
        if node:
            return node, package / "dist", env
    raise AcpError("The installed Pi executable does not expose its SDK.")


async def read_inventory(program, folder, kind):
    node, root, env = sdk_root(program)
    process = await asyncio.create_subprocess_exec(
        node, "--input-type=module", "-e", SDK_READ, str(root), kind, cwd=folder,
        env=env,
        stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
    )
    try:
        stdout, _ = await asyncio.wait_for(process.communicate(), timeout=12)
        if process.returncode == 0:
            return project_inventory(kind, json.loads(stdout))
        raise AcpError("Pi could not read its native inventory.")
    finally:
        if process.returncode is None:
            process.kill()
            await process.wait()


def safe_reference(value):
    # A package source can be a Git URL. Preserve the source users recognize
    # without publishing embedded credentials, query strings or fragments.
    prefix, url = ("git:", value[4:]) if value.startswith("git:") else ("", value)
    if "://" in url:
        fields = urlsplit(url)
        if fields.username or fields.password:
            return prefix + fields._replace(netloc=fields.netloc.rsplit("@", 1)[-1], query="", fragment="").geturl()
        return prefix + fields._replace(query="", fragment="").geturl()
    return value


# Pi 1.6.1's interactive command names (dist/core/slash-commands.js). RPC also
# advertises extension handlers shadowed by these names in the terminal picker.
INTERACTIVE_COMMANDS = frozenset("""
    settings model tree thinking scoped-models export import share bug copy name session changelog
    hotkeys fork clone trust login logout new compact resume reload quit
""".split())


def composer_prompts(commands):
    """Pi orders get_commands by dispatch precedence. Keep the winning invocation and its provenance."""
    prompts = {}
    for cmd in commands:
        name, source = cmd.get("name"), cmd.get("source")
        if source not in ("extension", "prompt") or not isinstance(name, str) or not name or name in prompts:
            continue
        if name.split(":", 1)[0] in INTERACTIVE_COMMANDS and (name in INTERACTIVE_COMMANDS or name.rpartition(":")[2].isdigit()):
            continue
        info = cmd.get("sourceInfo") or {}
        prompts[name] = {"name": name, "kind": "command", "source": source,
                         "description": cmd.get("description") or "",
                         "sourceInfo": {key: safe_reference(info[key]) for key in ("path", "scope", "source", "origin")
                                        if isinstance(info.get(key), str)}}
        scope = {"project": "p", "user": "u", "temporary": "t"}.get(info.get("scope"))
        package = prompts[name]["sourceInfo"].get("source", "")
        if scope and package != "builtin":
            prompts[name]["sourceTag"] = f"{scope}:{package}" if package.startswith("npm:") else scope
    # The native autocomplete puts templates before extension commands.
    return sorted(prompts.values(), key=lambda row: row["source"] != "prompt")


def project_inventory(kind, data):
    def row(ident, **fields):
        return {"kind": kind, "id": ident, "fields": fields}

    if kind == "plugin":
        return [row(f"{item['scope']}:{safe_reference(item['source'])}", name=safe_reference(item["source"]),
                    group="User packages" if item["scope"] == "user" else "Project packages",
                    status="Filtered" if item["filtered"] else "Configured",
                    **({"origin": item["installedPath"]} if item.get("installedPath") else {})) for item in data]
    if kind == "agentSkill":
        return [row(item["command"], name=item["name"], description=item["description"], command=item["command"],
                    path=item["sourceInfo"]["path"], origin=safe_reference(item["sourceInfo"]["source"]),
                    group=item["group"], builtin=item["sourceInfo"]["path"].startswith("builtin:"),
                    **{key: item[key][:20000] for key in ("argumentHint", "content") if isinstance(item.get(key), str)})
                for item in data]
    if kind == "mcpServer":
        return [row(item["name"], name=item["name"], origin=item["scope"], configPath=item["source"],
                    transport=item["transport"], status="Configured" if item["enabled"] else "Disabled",
                    exposure=item["exposure"], **{key: item[key] for key in ("override", "description") if isinstance(item.get(key), str)})
                for item in data]
    if kind == "nativeCommand":
        return [row(item["id"], **{key: item[key] for key in ("name", "description", "group", "argumentHint") if key in item})
                for item in data]
    methods = ("oauth", "apiKey")
    values = {key: {"state": "read-only", "records": [
        {"source": item["name"], "matcher": item["id"] if item["id"] != item["name"] else "",
         "type": ("Stored credential" if item.get("stored") == ("oauth" if key == "oauth" else "api_key")
                  else "No stored credential")}
        for item in sorted(data, key=lambda item: item["name"].casefold()) if item[key] and item["id"] != "radius"
    ]} for key in methods}
    if radius := next((item for item in data if item["id"] == "radius" and item["oauth"]), None):
        values["radius"] = {"state": "read-only", "value": "Stored credential" if radius.get("stored") else "Not configured"}
    digest = hashlib.sha256(json.dumps(values, sort_keys=True).encode()).hexdigest()
    return [row("pi~auth", label="Sign in with /login in Pi’s terminal", revision=digest, access="read-only", values=values)]
