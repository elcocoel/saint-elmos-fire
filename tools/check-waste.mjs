#!/usr/bin/env node
// Waste check (tools/check.sh): work done on every input that nobody sees.
//
//   1. No custom property written from script on the window's root or shell: `document.documentElement`, or an element
//      named `root` or `shell` (`root.style.setProperty('--x', …)`, `shell.current?.style.setProperty('--x', …)`). An
//      inherited variable there restyles every element of the window on every write (a divider drag, the phone sheet's
//      swipe). Write it on the few elements that read it, as a non-inherited @property (shell.css).
//   2. No state update or storage write in a handler of a stream of events (pointermove, mousemove, touchmove, scroll,
//      wheel, dragover) without requestAnimationFrame in it: each event would render. Coalesce to a frame.
//   3. No storage write in a typing handler (input, keydown, change): it runs on every key. Write when typing pauses
//      (draft-keeper.ts).
//   4. No `:not(:has(…))` whose argument starts with a bare element type or `*` (`:not(:has(h2, p))`) in a stylesheet:
//      in WebKit every such element added anywhere in the window restyles it (pane focus: Settings' heads,
//      not even on screen, made about a third of the frame when the other pane of a split took focus). Say it in the
//      markup instead (a data attribute set where the element is drawn, SettingsPage.tsx `data-copy`), or name a class.
//   5. No `useFloorVM(` outside FloorVMHost (floor-vm-store.tsx): a component that holds the window's view model draws
//      everything under it on each of its commits (about ten as focus moves between panes, one per lane frame). Read it
//      by selector (useFloorVMSelector), or the whole of it only where the chat is shown (useFloorVMValue).
//
// Scope: .ts and .tsx (rules 1 to 3) and .css (rule 4) under apps/*/src and packages/*/src. Not checked: tests, packages/composer-voice/lift (Fire's code,
// verbatim). Exceptions: tools/waste-allowlist.json (and an app's own apps/<app>/tools/waste-allowlist.json), each with its reason (file + a piece of the line); a line may also
// carry `waste-ok: <reason>`.
//
//   node tools/check-waste.mjs            exit 1 on any finding
//   node tools/check-waste.mjs --list     every finding, exit 0
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const STREAM_EVENTS = ['pointermove', 'mousemove', 'touchmove', 'scroll', 'wheel', 'dragover'];
const TYPING_EVENTS = ['input', 'keydown', 'change'];
const JSX = { PointerMove: 'pointermove', MouseMove: 'mousemove', TouchMove: 'touchmove', Scroll: 'scroll', Wheel: 'wheel', DragOver: 'dragover',
  Input: 'input', KeyDown: 'keydown', Change: 'change' };
// a React state setter: a bare call `setX(` (not a method such as `style.setProperty(`), never a timer
const SET_STATE = /(?<![.\w$])set(?!Timeout\b|Interval\b|Immediate\b)[A-Z]\w*\(|\.setState\(/;
const STORAGE = /\b(localStorage|sessionStorage)\s*\??\.\s*setItem\(/;
// a frame: requestAnimationFrame itself, or packages/ui/src/frame-latest.ts (`<name>Frame.push(…)`)
const RAF = /requestAnimationFrame|\w*Frame\.(?:push|flush)\(/;
// a call of useFloorVM (its definition is `function useFloorVM(`)
const VIEW_MODEL_HELD = /(?<!function\s+)\buseFloorVM\(/;
const ROOT_PROPERTY = /(?:documentElement|\b\w*(?:[Rr]oot|[Ss]hell)\w*(?:\.current)?)\s*\??\.\s*style\s*\.\s*setProperty\(\s*['"`]--/;

/** From the opening bracket at `i`, the text up to its matching close (strings and comments skipped). */
function balanced(src, i) {
  const open = src[i]; const close = { '{': '}', '(': ')' }[open];
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    const c = src[j];
    if (c === '"' || c === "'" || c === '`') { const q = c; for (j++; j < src.length && src[j] !== q; j++) if (src[j] === '\\') j++; continue; }
    if (c === '/' && src[j + 1] === '/') { j = src.indexOf('\n', j); if (j < 0) return src.slice(i); continue; }
    if (c === '/' && src[j + 1] === '*') { j = src.indexOf('*/', j); if (j < 0) return src.slice(i); j++; continue; }
    if (c === open) depth++;
    else if (c === close && --depth === 0) return src.slice(i, j + 1);
  }
  return src.slice(i);
}

/** The body of a handler named in this file: `const name = (…) => …`, `function name(…) {…}`, or `name = useCallback(…)`. */
function bodyOf(src, name) {
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return null;
  const decl = new RegExp(`(?:const|let|var)\\s+${name}\\s*=\\s*|function\\s+${name}\\s*\\(`).exec(src);
  if (!decl) return null;
  let i = decl.index + decl[0].length;
  if (decl[0].startsWith('function')) { i = src.indexOf('{', i); return i < 0 ? null : balanced(src, i); }
  // an arrow or a useCallback / useEvent wrapper: everything up to the end of the expression
  const rest = src.slice(i);
  const first = rest.search(/[({]/);
  if (first < 0) return rest.split('\n')[0];
  let text = balanced(rest, first);
  const after = rest.slice(first + text.length);
  if (/^\s*=>\s*\{/.test(after)) text += balanced(after, after.indexOf('{'));
  else if (/^\s*=>/.test(after)) text += after.split('\n')[0];
  return text;
}

const lineAt = (src, i) => src.slice(0, i).split('\n').length;

/** Every finding in one file's text: { line, rule, text }. */
export function scan(src) {
  const out = [];
  const lines = src.split('\n');
  lines.forEach((line, n) => {
    if (/^\s*(\/\/|\*)/.test(line)) return;
    if (ROOT_PROPERTY.test(line)) out.push({ line: n + 1, rule: 'root-property', text: line.trim() });
    if (VIEW_MODEL_HELD.test(line)) out.push({ line: n + 1, rule: 'view-model-held', text: line.trim() });
  });
  const handlers = [];
  for (const m of src.matchAll(/\bon(PointerMove|MouseMove|TouchMove|Scroll|Wheel|DragOver|Input|KeyDown|Change)(?:Capture)?=\{/g)) {
    const expr = balanced(src, m.index + m[0].length - 1).slice(1, -1).trim();
    handlers.push({ event: JSX[m[1]], at: m.index, expr });
  }
  for (const m of src.matchAll(/addEventListener\(\s*['"](\w+)['"]\s*,\s*/g)) {
    if (![...STREAM_EVENTS, ...TYPING_EVENTS].includes(m[1])) continue;
    const start = m.index + m[0].length;
    const rest = src.slice(start);
    const name = rest.match(/^([\w$]+)\s*[,)]/);
    let expr = name ? name[1] : '';
    if (!name) {
      const arrow = rest.match(/^(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*(?::\s*[\w$<>[\] |]+)?\s*=>\s*/);
      if (arrow) {
        const after = rest.slice(arrow[0].length);
        expr = after.startsWith('{') ? balanced(after, 0) : after.split('\n')[0];
      } else if (rest.startsWith('function')) expr = balanced(rest, rest.indexOf('{'));
    }
    handlers.push({ event: m[1], at: m.index, expr });
  }
  for (const h of handlers) {
    const named = /^[\w$]+$/.test(h.expr) ? bodyOf(src, h.expr) : null;
    const body = named ?? h.expr;
    const stream = STREAM_EVENTS.includes(h.event);
    const line = lineAt(src, h.at);
    if (stream && SET_STATE.test(body) && !RAF.test(body)) out.push({ line, rule: 'state-per-event', text: `${h.event}: ${lines[line - 1].trim()}` });
    if (STORAGE.test(body) && !(stream && RAF.test(body))) out.push({ line, rule: stream ? 'storage-per-event' : 'storage-per-key', text: `${h.event}: ${lines[line - 1].trim()}` });
  }
  return out.filter((f) => !/waste-ok:/.test(lines[f.line - 1] ?? '') && !/waste-ok:/.test(lines[f.line - 2] ?? ''));
}

/** Every `:not(:has(…))` in one stylesheet whose argument starts with a bare element type or `*`: { line, rule, text }. */
export function scanCss(src) {
  const out = [];
  const text = src.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
  for (const m of text.matchAll(/:not\(/g)) {
    const not = balanced(text, m.index + 4);
    for (const h of not.matchAll(/:has\(/g)) {
      const arg = balanced(not, h.index + 4).slice(1, -1);
      const bare = arg.split(',').some((part) => /^\s*(?:[>+~]\s*)?(?:\*|[a-z][a-z0-9-]*)(?![\w-]*\()/.test(part));
      if (!bare) continue;
      const line = lineAt(text, m.index);
      out.push({ line, rule: 'negated-has', text: src.split('\n')[line - 1].trim() });
    }
  }
  const lines = src.split('\n');
  return out.filter((f, i, all) => all.findIndex((g) => g.line === f.line) === i)
    .filter((f) => !/waste-ok:/.test(lines[f.line - 1] ?? '') && !/waste-ok:/.test(lines[f.line - 2] ?? ''));
}

function main() {
  const list = process.argv.includes('--list');
  // The repo's exceptions, and those an app outside the public set keeps with itself (apps/<app>/tools/), so a tree
  // without that app (the public repository) has none of its exceptions either.
  const lists = ['tools/waste-allowlist.json', ...fs.readdirSync(path.join(REPO, 'apps')).map((app) => `apps/${app}/tools/waste-allowlist.json`)]
    .filter((list) => fs.existsSync(path.join(REPO, list)))
  const allow = lists.flatMap((list) => JSON.parse(fs.readFileSync(path.join(REPO, list), 'utf8')).exceptions.map((a) => ({ ...a, list })))
  const files = spawnSync('git', ['-C', REPO, 'ls-files', '-co', '--exclude-standard', 'apps', 'packages'], { encoding: 'utf8' }).stdout
    .split('\n').filter((f) => /^(apps|packages)\/[^/]+\/src\/.*\.(tsx?|css)$/.test(f))
    .filter((f) => !/^packages\/composer-voice\/lift\/|\.test\.tsx?$|\.d\.ts$/.test(f))
    .filter((f) => fs.existsSync(path.join(REPO, f)));
  const used = new Set();
  const findings = [];
  for (const file of files) {
    const src = fs.readFileSync(path.join(REPO, file), 'utf8');
    for (const f of file.endsWith('.css') ? scanCss(src) : scan(src)) {
      const ok = allow.findIndex((a) => a.file === file && a.rule === f.rule && f.text.includes(a.line));
      if (ok >= 0) { used.add(ok); continue; }
      findings.push({ file, ...f });
    }
  }
  const stale = allow.filter((_, i) => !used.has(i));
  for (const f of findings) console.log(`${f.file}:${f.line}  ${f.rule}  ${f.text.slice(0, 160)}`);
  for (const a of stale) console.log(`${a.list}: no longer needed: ${a.file} (${a.rule}) "${a.line}"`);
  if (findings.length || stale.length) {
    console.log(`\nwaste: ${findings.length} finding(s)${stale.length ? `, ${stale.length} stale exception(s)` : ''}. Coalesce to a frame or a pause, or write`
      + ' on the elements that read it (tools/check-waste.mjs says how); a real exception goes in tools/waste-allowlist.json with its reason.');
    if (!list) process.exit(1);
  } else console.log(`waste: ${files.length} files clean`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
