#!/usr/bin/env node
// Token check: finds literals (colours, lengths, durations) in packages/*/src and apps/*/src.
// An app whose package.json names a check of its own (ownTokenCheck) is left to it; this one covers every other
// package, and has a mode that looks only at lines ADDED in your diff, so existing debt blocks nobody.
//
//   node tools/ui-gate/check-literals.mjs --diff                      lines added since this branch left main
//   node tools/ui-gate/check-literals.mjs --diff --base <commit>
//   node tools/ui-gate/check-literals.mjs --files list.txt [--files-root dir]   those files' added lines (vs the base), optionally read from a snapshot folder
//   node tools/ui-gate/check-literals.mjs --all [--package transcript]          every line (the debt; never gating)
// Exit 1 when it finds a literal on an added line (--diff, --files); --all always exits 0 and prints counts.
// A line that must keep a literal carries `ui-gate-ok: <reason>` in a comment. Skipped: packages/tokens/src (where values are
// defined), *.generated.css, packages/composer-voice/lift (Fire's code, verbatim), tests, comments, @media queries, url(), 0 and 1.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultBase } from './base.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i < 0 ? d : args[i + 1]; };
const flag = (n) => args.includes(`--${n}`);
const git = (...a) => { const r = spawnSync('git', ['-C', REPO, ...a], { encoding: 'utf8', maxBuffer: 1 << 28 }); return r; };

const IN_SCOPE = /^(packages|apps)\/[^/]+\/src\/.*\.(css|tsx|ts)$/;
const OUT_OF_SCOPE = /^packages\/tokens\/src\/|\.generated\.css$|^packages\/composer-voice\/lift\/|\.d\.ts$|\.test\.|\/test\/|\/tests\//;
const ownCheck = fs.readdirSync(path.join(REPO, 'apps')).filter((app) => {
  try { return JSON.parse(fs.readFileSync(path.join(REPO, 'apps', app, 'package.json'), 'utf8')).ownTokenCheck; } catch { return false; }
});
const inScope = (f) => IN_SCOPE.test(f) && !OUT_OF_SCOPE.test(f) && !ownCheck.some((app) => f.startsWith(`apps/${app}/`));

const NAMED = 'red|blue|green|yellow|orange|purple|pink|white|black|gray|grey|cyan|magenta|teal|navy|maroon|olive|lime|aqua|silver|gold|brown|coral|salmon|crimson|indigo|violet';
const RULES = [
  ['colour', /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/],
  ['colour', /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(\s*[-\d.]/],
  ['colour', new RegExp(`(?:color|background(?:-color)?|border(?:-[a-z]+)?|fill|stroke|outline(?:-color)?)\\s*:\\s*(?:${NAMED})\\b`)],
  ['size', /(?<![\w.#-])-?(?:\d*\.\d+|[2-9]\d*|1\d+)(?:px|rem|em|vh|vw|pt|ch|ex)\b/],
  ['size', /(?<![\w.#-])-?1(?:px|rem|em|vh|vw|pt|ch|ex)\b/], // a 1px line is still a literal: give it a token or a ui-gate-ok
  ['duration', /(?<![\w.#-])(?:\d*\.\d+|[1-9]\d*)(?:ms|s)\b(?!\s*[-\w]*\s*\))/],
];
// In TS/TSX only lines that read like CSS: a property name with a quoted or numeric value
const TS_CSSY = /\b(?:style|transition|animation|duration|delay|color|background|border|shadow|fill|stroke|width|height|margin|padding|gap|top|left|right|bottom|inset|fontSize|lineHeight|opacity|radius|translate|rotate|scale)\b/i;

function strip(line, ext) {
  let s = line.replace(/\/\*.*?\*\//g, ' ');
  if (ext !== 'css') s = s.replace(/(^|[^:])\/\/.*$/, '$1'); else s = s.replace(/^\s*\/\*.*$/, ' ');
  return s.replace(/url\([^)]*\)/g, 'url()').replace(/(import|from)\s+['"][^'"]*['"]/g, '$1 ');
}

function scanLine(file, text) {
  if (/ui-gate-ok/.test(text)) return [];
  const ext = file.endsWith('.css') ? 'css' : 'ts';
  const s = strip(text, ext);
  if (!s.trim() || /^\s*@(media|container|supports|import|charset)/.test(s) || /^\s*\*/.test(s)) return [];
  if (ext === 'ts' && !TS_CSSY.test(s)) return [];
  const found = [];
  for (const [kind, re] of RULES) { const m = s.match(re); if (m && !found.some((f) => f.kind === kind)) found.push({ kind, literal: m[0].trim() }); }
  return found;
}

// ------------------------------------------------------------ which lines
/** [file, line number, text][] added since the base. */
function addedLines() {
  const base = opt('base') ?? defaultBase(REPO);
  const out = [];
  const parse = (file, patch) => {
    let n = 0;
    for (const l of patch.split('\n')) {
      const h = l.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
      if (h) { n = Number(h[1]); continue; }
      if (l.startsWith('+') && !l.startsWith('+++')) { out.push([file, n, l.slice(1)]); n++; } else if (!l.startsWith('-') && !l.startsWith('\\')) n++;
    }
  };
  if (opt('files')) {
    const root = path.resolve(opt('files-root', REPO));
    const list = fs.readFileSync(path.resolve(opt('files')), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'literals-'));
    for (const f of list.filter(inScope)) {
      const now = path.join(root, f); if (!fs.existsSync(now)) continue;
      const was = git('show', `${base}:${f}`);
      const old = path.join(tmp, 'was'); fs.writeFileSync(old, was.status ? '' : was.stdout);
      const d = spawnSync('git', ['diff', '--no-index', '-U0', '--no-color', old, now], { encoding: 'utf8', maxBuffer: 1 << 28 });
      parse(f, d.stdout);
    }
    return { base, lines: out };
  }
  // A moved file is compared with its old path at the base: its lines came with it, only what changed on the way is added.
  const moved = new Map(git('diff', '-M', '--name-status', base).stdout.split('\n')
    .map((l) => l.split('\t')).filter(([status]) => status?.startsWith('R')).map(([, from, to]) => [to, from]));
  const tmp = moved.size ? fs.mkdtempSync(path.join(os.tmpdir(), 'literals-')) : null;
  for (const f of git('diff', '--name-only', base).stdout.split('\n').filter(inScope)) {
    if (!fs.existsSync(path.join(REPO, f))) continue;
    const from = moved.get(f);
    if (from) {
      const old = path.join(tmp, 'was'); fs.writeFileSync(old, git('show', `${base}:${from}`).stdout);
      parse(f, spawnSync('git', ['diff', '--no-index', '-U0', '--no-color', old, path.join(REPO, f)], { encoding: 'utf8', maxBuffer: 1 << 28 }).stdout);
    } else parse(f, git('diff', '-U0', '--no-color', base, '--', f).stdout);
  }
  for (const f of git('ls-files', '-o', '--exclude-standard').stdout.split('\n').filter(inScope)) {
    fs.readFileSync(path.join(REPO, f), 'utf8').split('\n').forEach((t, i) => out.push([f, i + 1, t]));
  }
  return { base, lines: out };
}

function allLines() {
  const only = opt('package');
  const out = [];
  const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name); if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); } else { const rel = path.relative(REPO, p); if (inScope(rel) && (!only || rel.startsWith(`packages/${only}/`) || rel.startsWith(`apps/${only}/`))) fs.readFileSync(p, 'utf8').split('\n').forEach((t, i) => out.push([rel, i + 1, t])); }
  } };
  for (const top of ['packages', 'apps']) for (const pkg of fs.readdirSync(path.join(REPO, top))) { const src = path.join(REPO, top, pkg, 'src'); if (fs.existsSync(src)) walk(src); }
  return { base: null, lines: out };
}

if (!(flag('diff') || flag('all') || opt('files'))) { console.error('Give --diff, --files <list.txt> or --all (see the header of tools/ui-gate/check-literals.mjs).'); process.exit(2); }
const { base, lines } = flag('all') ? allLines() : addedLines();
const hits = [];
for (const [file, n, text] of lines) for (const f of scanLine(file, text)) hits.push({ file, line: n, ...f, text: text.trim().slice(0, 140) });
if (flag('all')) {
  const per = {}; for (const h of hits) per[h.file.split('/').slice(0, 2).join('/')] = (per[h.file.split('/').slice(0, 2).join('/')] ?? 0) + 1;
  console.log(`${hits.length} literal(s) in ${lines.length} line(s) of existing code (debt, not gating):`);
  for (const [k, v] of Object.entries(per).sort((a, b) => b[1] - a[1])) console.log(`  ${String(v).padStart(5)}  ${k}`);
  if (flag('list')) for (const h of hits) console.log(`${h.file}:${h.line}  ${h.kind}  ${h.literal}   ${h.text}`);
  process.exit(0);
}
for (const h of hits) console.log(`${h.file}:${h.line}  ${h.kind} literal ${h.literal}   ${h.text}`);
console.log(`\nlines added since ${base}: ${lines.length}; literals on them: ${hits.length}${hits.length ? ' (use a token, or add `ui-gate-ok: <reason>` in a comment on the line)' : ' — clean'}`);
process.exit(hits.length ? 1 : 0);
