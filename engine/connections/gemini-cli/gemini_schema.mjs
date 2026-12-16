// Print Gemini CLI's own settings list (`getSettingsSchema()`) from an installed bundle, as JSON, without running Gemini.
// Usage: node gemini_schema.mjs <bundle folder>. Prints `null` when no file in the bundle exports the function.
// The engine runs this with a scratch HOME. Network and child processes are refused before any bundle code loads.
import childProcess from 'node:child_process';
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { pathToFileURL } from 'node:url';

const refuse = () => { throw new Error('Reading the settings list is offline.'); };
const blocked = [
  [net, ['connect', 'createConnection', 'createServer']], [tls, ['connect', 'createServer']],
  [http, ['request', 'get', 'createServer']], [https, ['request', 'get', 'createServer']],
  [dns, ['lookup', 'resolve', 'resolve4', 'resolve6', 'resolveAny']], [dns.promises, ['lookup', 'resolve', 'resolve4', 'resolve6', 'resolveAny']],
  [childProcess, ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']],
];
for (const [module, names] of blocked) for (const name of names) if (typeof module[name] === 'function') module[name] = refuse;
net.Socket.prototype.connect = refuse;
// Gone, not throwing: bundled code (an Emscripten WebAssembly loader) reads its own files when `fetch` is absent.
for (const name of ['fetch', 'WebSocket', 'EventSource']) delete globalThis[name];
syncBuiltinESMExports();

const bundle = path.resolve(process.argv[2] ?? '');
const exporting = /export\s*\{[^}]*\bgetSettingsSchema\b[^}]*\}/;
const files = fs.readdirSync(bundle).filter(name => name.endsWith('.js')).sort();
let schema = null;
for (const name of files) {
  const file = path.join(bundle, name);
  if (!exporting.test(fs.readFileSync(file, 'utf8'))) continue;
  const module = await import(pathToFileURL(file).href);
  const read = Object.values(module).find(value => typeof value === 'function' && value.name === 'getSettingsSchema');
  if (read) { schema = read(); break; }
}
const text = JSON.stringify(schema, (_key, value) => typeof value === 'function' ? undefined : value);
process.stdout.write(text, () => process.exit(0));
