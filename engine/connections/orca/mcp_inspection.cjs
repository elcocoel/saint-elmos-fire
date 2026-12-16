// Orca's project MCP inspection, for an Orca that keeps it inside the app (1.4.291 bundles it into its settings page;
// 1.4.282 shipped it as shared/mcp/configuration/mcp-config.js). The same candidates, limits and server statuses as
// both, and 1.4.291's skip of a leading byte-order mark. Byte limits are measured with Orca's own UTF-8 counter, which
// 1.4.291 still ships. Only what inspect.cjs reads is kept: the status, and each server's name, transport and status.
'use strict';

const MCP_CONFIG_CANDIDATES = Object.freeze([
  { format: 'workspace', label: 'Workspace', relativePath: '.mcp.json', serversPath: ['mcpServers'] },
  { format: 'cursor', label: 'Cursor', relativePath: '.cursor/mcp.json', serversPath: ['mcpServers'] },
  { format: 'claude', label: 'Claude', relativePath: '.claude.json', serversPath: ['mcpServers'] },
  { format: 'claude', label: 'Claude workspace', relativePath: '.claude/mcp.json', serversPath: ['mcpServers'] },
]);
const KIB = 1024;
const MAX_TEXT = 256 * KIB;
const MAX_NAME = 4 * KIB;
const MAX_FIELD = 64 * KIB;
const MAX_SERVERS = 256;
const MAX_ENV_FIELDS = 256;

function mcpInspection(measureUtf8ByteLength) {
  const within = limit => text => text.length <= limit && !measureUtf8ByteLength(text, { stopAfterBytes: limit }).exceededLimit;
  const [textOk, nameOk, fieldOk] = [within(MAX_TEXT), within(MAX_NAME), within(MAX_FIELD)];
  const bounded = value => value === undefined || fieldOk(value) ? { value } : { oversized: true };

  function envOversized(env) {
    if (!env || typeof env !== 'object' || Array.isArray(env)) return false;
    let fields = 0;
    for (const key in env) {
      if (!Object.hasOwn(env, key)) continue;
      fields += 1;
      if (fields > MAX_ENV_FIELDS || !nameOk(key) || !fieldOk(typeof env[key] === 'string' ? env[key] : String(env[key]))) {
        return true;
      }
    }
    return false;
  }

  function server(name, entry) {
    const invalid = (transport = 'unknown') => ({ name, transport, status: 'invalid' });
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return invalid();
    const command = bounded(typeof entry.command === 'string' ? entry.command
      : Array.isArray(entry.command) && typeof entry.command[0] === 'string' ? entry.command[0] : undefined);
    const url = bounded(typeof entry.url === 'string' ? entry.url
      : typeof entry.httpUrl === 'string' ? entry.httpUrl : undefined);
    if (command.oversized || url.oversized || envOversized(entry.env)) return invalid();
    const transport = entry.type === 'http' || entry.type === 'remote' || url.value ? 'http'
      : entry.type === 'local' || command.value ? 'stdio' : 'unknown';
    if (transport === 'unknown' || (transport === 'http' && !url.value) || (transport === 'stdio' && !command.value)) {
      return invalid(transport);
    }
    return { name, transport, status: entry.enabled !== false && entry.disabled !== true ? 'enabled' : 'disabled' };
  }

  function inspectMcpConfigContent(candidate, content) {
    if (content === null) return { candidate, exists: false, status: 'missing', servers: [] };
    if (!textOk(content)) return { candidate, exists: true, status: 'invalid', servers: [] };
    let parsed;
    try {
      parsed = JSON.parse(content.charCodeAt(0) === 0xfeff ? content.slice(1) : content);
    } catch {
      return { candidate, exists: true, status: 'invalid', servers: [] };
    }
    let servers = parsed;
    for (const segment of candidate.serversPath) {
      servers = servers && typeof servers === 'object' && !Array.isArray(servers) ? servers[segment] : null;
    }
    if (!servers || typeof servers !== 'object' || Array.isArray(servers)) {
      return { candidate, exists: true, status: 'valid', servers: [] };
    }
    const entries = [];
    for (const name in servers) {
      if (!Object.hasOwn(servers, name)) continue;
      if (entries.length >= MAX_SERVERS || !nameOk(name)) return { candidate, exists: true, status: 'invalid', servers: [] };
      entries.push([name, servers[name]]);
    }
    return { candidate, exists: true, status: 'valid', servers: entries.map(([name, entry]) => server(name, entry)) };
  }

  return { MCP_CONFIG_CANDIDATES, inspectMcpConfigContent };
}

module.exports = { mcpInspection };
