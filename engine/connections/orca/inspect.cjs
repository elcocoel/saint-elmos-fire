// Load the same inspector and disk signature that Orca's editor uses, without starting Orca.
// Run as: inspect.cjs <Orca out/shared> <fire_engine/orca_bundle_exports.cjs> [--check-bundle]
// Each export is found by its name, wherever this Orca keeps it (1.4.282 moved mcp-config.js into
// mcp/configuration/). Whatever this Orca doesn't provide is printed as {status:"missing"} with exit 3.
const { readFileSync } = require('node:fs');
const { dirname } = require('node:path');
const [shared, finder, action] = process.argv.slice(2);
const { find, missing, found } = require(finder).bundleExports(dirname(shared));
const config = ['shared/mcp/configuration/mcp-config', 'shared/mcp-config'];
// 1.4.291 keeps the inspection inside the app: Fire's (mcp_inspection.cjs) then measures with Orca's UTF-8 counter.
let own;
const fire = () => own ??= (() => {
  const measure = find('measureUtf8ByteLength', ['shared/text/utf8-byte-limits']);
  return measure ? require('./mcp_inspection.cjs').mcpInspection(measure) : {};
})();
const MCP_CONFIG_CANDIDATES = find('MCP_CONFIG_CANDIDATES', config, Array.isArray, () => fire().MCP_CONFIG_CANDIDATES);
const inspectMcpConfigContent = find('inspectMcpConfigContent', config, undefined, () => fire().inspectMcpConfigContent);
const getDiskBaselineSignature = find('getDiskBaselineSignature', ['shared/file-write/disk-baseline-signature']);
const candidate = MCP_CONFIG_CANDIDATES?.find(entry => entry.relativePath === '.mcp.json');
if (MCP_CONFIG_CANDIDATES && !candidate) missing.push('MCP_CONFIG_CANDIDATES (.mcp.json)');
if (missing.length) {
  process.stdout.write(JSON.stringify({ status: 'missing', missing }));
  process.exit(3);
}
if (action === '--check-bundle') {
  process.stdout.write(JSON.stringify({ status: 'ok', found }));
  process.exit(0);
}
const [content, name] = JSON.parse(readFileSync(0, 'utf8'));
const result = inspectMcpConfigContent(candidate, content);
process.stdout.write(JSON.stringify({
  status: result.status,
  server: result.servers.find(entry => entry.name === name)?.status ?? null,
  signature: getDiskBaselineSignature(content),
}));
