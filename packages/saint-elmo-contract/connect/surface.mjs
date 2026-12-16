#!/usr/bin/env node
// Operate the open Fire page from any agent's shell.
// The original Fire gave its agents one tool, surface_action: discover what the window offers, invoke one action, read
// the answer back. This is that tool as a command any agent can run. It calls the engine's relay (POST /api/surface,
// engine/fire_engine/surface.py), which hands the command to the page the user has open and returns the page's answer.
//
//   node tools/surface.mjs list                      what the page offers (actions, their arguments)
//   node tools/surface.mjs read                      what is on screen now (panes, tabs, focus, chats, hidden, open)
//   node tools/surface.mjs act <action> [k=v ...]    run one action, e.g.
//        act chats.hide chats='["Worker A","Worker B"]'
//        act chats.open chat="Coordinator"
//        act panes.split chat="Worker A" side=right
//        act voice.pickBox box=Chatterbox
//        act undo
//   node tools/surface.mjs inspect [css-selector]    the window's visible controls (Fire's controls.inspect / find),
//                                                    then: act controls.activate handle=<handle>
//   node tools/surface.mjs state                     which doors have a page open, and the current door
//   node tools/surface.mjs <action> [args]           the same as act <action> (any name with a dot, from list);
//                                                    plain words fill the action's arguments in order:
//        chats.hide "Worker A"    panes.split "Worker A" 1 right    voice.pickBox Chatterbox
//
// Options: --url http://127.0.0.1:8848 (or FIRE_URL), --door fire|<name> (default: the door the user is talking in),
//          --json (print the raw answer). Arguments: k=v, where v is a string, or JSON when it starts with [ { or is
//          true/false; or one JSON object as the only argument. Exit status 0 when the page says ok.
// Every change answers `said` (one short sentence to tell the user) and `view` (what the page shows now).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appFolder } from './app-folder.mjs';

const HELP = `usage: node tools/surface.mjs list | read | state | inspect [selector] | act <action> [k=v ... | '{json}']
       options: --url <development engine url> (default: the installed app)  --door <door>  --json`;

function parseArgs(argv) {
  const out = { url: process.env.FIRE_URL, door: null, json: false, rest: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--url') {
      if (!argv[i + 1]) throw new Error('--url needs an engine URL');
      out.url = argv[++i];
    } else if (arg.startsWith('--url=')) out.url = arg.slice(6);
    else if (arg === '--door') out.door = argv[++i];
    else if (arg.startsWith('--door=')) out.door = arg.slice(7);
    else if (arg === '--json') out.json = true;
    else if (arg === '-h' || arg === '--help') out.help = true;
    else out.rest.push(arg);
  }
  return out;
}

function connection(url) {
  if (url !== undefined) return { url: url.replace(/\/+$/, ''), headers: { Origin: new URL(url).origin } };
  const dir = appFolder();
  const port = readFileSync(join(dir, 'port'), 'utf8').trim();
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) throw new Error('Invalid saved Fire port.');
  const token = readFileSync(join(dir, 'agent-token'), 'utf8').trim();
  if (!/^[0-9a-f]{64}$/.test(token)) throw new Error('Invalid Fire agent token.');
  return { url: `http://127.0.0.1:${port}`, redirect: 'error', headers: { Authorization: `Bearer ${token}` } };
}

function value(text) {
  const trimmed = text.trim();
  if (/^[[{]/.test(trimmed) || trimmed === 'true' || trimmed === 'false') {
    try {
      return JSON.parse(trimmed);
    } catch {
      throw new Error(`not valid JSON: ${text}`);
    }
  }
  return text;
}

function actionArgs(items, order = []) {
  if (items.length === 1 && items[0].trim().startsWith('{')) return value(items[0]);
  const args = {};
  let position = 0;
  for (const item of items) {
    const at = /^[A-Za-z_][\w]*=/.test(item) ? item.indexOf('=') : -1;
    if (at < 1) {
      // A plain word fills the action's next argument, in its schema's order.
      const key = order[position++];
      if (!key) throw new Error(`too many plain arguments (the action takes: ${order.join(', ') || 'none'})`);
      args[key] = value(item);
      continue;
    }
    const key = item.slice(0, at);
    const next = value(item.slice(at + 1));
    args[key] = key in args ? [].concat(args[key], next) : next;
  }
  return args;
}

async function call(options, body) {
  const response = await fetch(`${options.url}/api/surface`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...options.headers },
    redirect: options.redirect,
    body: JSON.stringify(options.door ? { ...body, door: options.door } : body),
  });
  const answer = await response.json().catch(() => ({ ok: false, code: 'bad_response', message: `The engine answered ${response.status}.` }));
  return answer;
}

function print(options, answer) {
  if (options.json || !answer || typeof answer !== 'object') {
    process.stdout.write(`${JSON.stringify(answer, null, 2)}\n`);
    return;
  }
  if (!answer.ok) process.stdout.write(`refused (${answer.code}): ${answer.message}\n`);
  else if (answer.result && typeof answer.result === 'object' && typeof answer.result.said === 'string') process.stdout.write(`${answer.result.said}\n`);
  process.stdout.write(`${JSON.stringify(answer.result ?? {}, null, 2)}\n`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const [command, ...rest] = options.rest;
  if (options.help || !command) {
    process.stdout.write(`${HELP}\n`);
    return command ? 0 : 2;
  }
  Object.assign(options, connection(options.url));
  let answer;
  if (command === 'state') {
    const response = await fetch(`${options.url}/api/surface`, { headers: options.headers, redirect: options.redirect });
    process.stdout.write(`${JSON.stringify(await response.json(), null, 2)}\n`);
    return response.ok ? 0 : 1;
  } else if (command === 'list') {
    answer = await call(options, { operation: 'discover' });
    if (answer.ok && !options.json) {
      process.stdout.write(`On ${answer.door}:\n`);
      for (const item of answer.result.actions) {
        const props = Object.entries(item.inputSchema?.properties ?? {});
        const required = new Set(item.inputSchema?.required ?? []);
        const sig = props.map(([key]) => (required.has(key) ? key : `[${key}]`)).join(' ');
        process.stdout.write(`  ${item.name}${sig ? ` ${sig}` : ''}\n      ${item.description}\n`);
      }
      return 0;
    }
  } else if (command === 'read') {
    answer = await call(options, { operation: 'invoke', action: 'view.read', arguments: {} });
  } else if (command === 'inspect') {
    answer = rest.length
      ? await call(options, { operation: 'invoke', action: 'controls.find', arguments: { selector: rest.join(' ') } })
      : await call(options, { operation: 'invoke', action: 'controls.inspect', arguments: {} });
  } else if (command === 'act' || command.includes('.') || command === 'undo') {
    const [action, ...items] = command === 'act' ? rest : [command, ...rest];
    if (!action) throw new Error('act needs an action name (see list)');
    let order = [];
    if (items.some((item) => !/^[A-Za-z_][\w]*=/.test(item) && !item.trim().startsWith('{'))) {
      const found = await call(options, { operation: 'discover' });
      const schema = found.ok ? found.result.actions.find((a) => a.name === action)?.inputSchema : null;
      const props = Object.keys(schema?.properties ?? {});
      const required = schema?.required ?? [];
      order = [...required, ...props.filter((key) => !required.includes(key))];
    }
    answer = await call(options, { operation: 'invoke', action, arguments: actionArgs(items, order) });
  } else {
    process.stderr.write(`${HELP}\n`);
    return 2;
  }
  print(options, answer);
  return answer && answer.ok ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    process.stderr.write(`surface: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  },
);
