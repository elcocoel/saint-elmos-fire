#!/usr/bin/env node
// Settings check (tools/check.sh): every settings and options screen is drawn by the one set of parts,
// packages/ui/src/settings (parts.tsx, described.tsx, settings.css).
//
// A settings screen is a .tsx file that imports the parts, or one named or kept as one (SCREENS). In it:
//   1. own-control  no control drawn by hand: <button>, <input>, <select>, <textarea>, <details>, or role="switch",
//                   "radio", "radiogroup", "slider", "tablist", "checkbox".
//   2. own-header   no <h1> to <h4>, <header>: a page, group or fold draws its own title.
//   3. own-row      no <table>, <form>, <dl>, and no class of the parts (fm-settings-…, fr-row) written by hand: a class
//                   copied from the parts is a second drawing of the same thing.
// Everywhere:
//   4. look-alike   no class named as a settings row, field, group, card, head or section (`fm-bot-settings-row`,
//                   `fm-setting-field`) in a component or a stylesheet: that is how the row came to be drawn six ways.
//   5. own-style    no stylesheet but settings.css styles a class of the parts.
//
// Scope: .tsx and .css under apps/*/src and packages/*/src. Not checked: tests, packages/composer-voice/lift (Fire's code,
// verbatim), the parts themselves, and the first run's own frames (packages/first-run, which owns .fr-row). Exceptions:
// tools/settings-allowlist.json (and an app's own apps/<app>/tools/settings-allowlist.json), each with its reason; an
// exception that no longer matches anything fails too.
//
//   node tools/check-settings.mjs            exit 1 on any finding
//   node tools/check-settings.mjs --list     every finding, exit 0
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const PARTS = /^packages\/ui\/src\/settings\//;
const SCREENS = /^packages\/fire-floor\/src\/appearance\/|\/settings\/[^/]+\.tsx$|\/[A-Z]\w*Settings?\w*\.tsx$/;
const IMPORTS_PARTS = /from\s+['"](?:@elmo\/ui|[./\w-]*)\/settings\/(?:parts|described)['"]/;
const PART_CLASS = /(?<![\w-])(?:fm-settings-[\w-]+|fr-row(?:-[\w-]+)?)/;
const LOOK_ALIKE = /(?<![\w-])fm-(?:[\w-]+-)?settings?-(?:row|field|group|card|head|header|section)(?![\w-])/;

const RULES = [
  ['own-control', /<(?:button|input|select|textarea|details)(?=[\s/>]|$)|\brole=(?:\{\s*)?['"](?:switch|radio|radiogroup|slider|tablist|checkbox)['"]/],
  ['own-header', /<(?:h[1-4]|header)(?=[\s/>]|$)/],
  ['own-row', /<(?:table|form|dl)(?=[\s/>]|$)/],
];

/** The text with comments blanked, every line kept in its place. */
const withoutComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
  .replace(/(^|[\s;{}(,])\/\/[^\n]*/g, (c, before) => before + ' '.repeat(c.length - before.length));

/** The class names written on a line of a component: what stands in a className, or in any string of the line. */
const strings = (line) => (line.match(/'[^']*'|"[^"]*"|`[^`]*`/g) ?? []).join(' ');

/** Every finding in one component: { line, rule, text }. `screen`: it is a settings screen. */
export function scan(src, screen) {
  const out = [];
  const lines = src.split('\n');
  withoutComments(src).split('\n').forEach((line, n) => {
    const add = (rule) => out.push({ line: n + 1, rule, text: lines[n].trim() });
    if (screen) for (const [rule, pattern] of RULES) if (pattern.test(line)) add(rule);
    const names = strings(line);
    if (screen && /class(?:Name|List)/.test(line) && PART_CLASS.test(names)) add('own-row');
    else if (/class(?:Name|List)/.test(line) && LOOK_ALIKE.test(names.replace(new RegExp(PART_CLASS, 'g'), ''))) add('look-alike');
  });
  return out;
}

/** Every selector of one stylesheet that names a class of the parts, or a look-alike of one. */
export function scanCss(src) {
  const out = [];
  const lines = src.split('\n');
  withoutComments(src).split('\n').forEach((line, n) => {
    const names = (line.match(/\.[A-Za-z][\w-]*/g) ?? []).map((name) => name.slice(1));
    if (names.some((name) => PART_CLASS.test(name))) out.push({ line: n + 1, rule: 'own-style', text: lines[n].trim() });
    else if (names.some((name) => LOOK_ALIKE.test(name))) out.push({ line: n + 1, rule: 'look-alike', text: lines[n].trim() });
  });
  return out;
}

/** Is this component a settings screen? */
export const isScreen = (file, src) => SCREENS.test(file) || IMPORTS_PARTS.test(src);

function main() {
  const list = process.argv.includes('--list');
  const lists = ['tools/settings-allowlist.json', ...fs.readdirSync(path.join(REPO, 'apps')).map((app) => `apps/${app}/tools/settings-allowlist.json`)]
    .filter((name) => fs.existsSync(path.join(REPO, name)));
  const allow = lists.flatMap((name) => JSON.parse(fs.readFileSync(path.join(REPO, name), 'utf8')).exceptions.map((a) => ({ ...a, list: name })));
  const files = spawnSync('git', ['-C', REPO, 'ls-files', '-co', '--exclude-standard', 'apps', 'packages'], { encoding: 'utf8' }).stdout
    .split('\n').filter((f) => /^(apps|packages)\/[^/]+\/src\/.*\.(tsx|css)$/.test(f))
    .filter((f) => !/^packages\/(composer-voice\/lift|first-run)\/|\.test\.tsx$/.test(f) && !PARTS.test(f))
    .filter((f) => fs.existsSync(path.join(REPO, f)));
  const used = new Set();
  const findings = [];
  let screens = 0;
  for (const file of files) {
    const src = fs.readFileSync(path.join(REPO, file), 'utf8');
    const screen = file.endsWith('.tsx') && isScreen(file, src);
    if (screen) screens++;
    for (const f of file.endsWith('.css') ? scanCss(src) : scan(src, screen)) {
      const ok = allow.flatMap((a, i) => a.file === file && (!a.rule || a.rule === f.rule) && (!a.line || f.text.includes(a.line)) ? [i] : []);
      if (ok.length) { ok.forEach((i) => used.add(i)); continue; }
      findings.push({ file, ...f });
    }
  }
  const stale = allow.filter((_, i) => !used.has(i));
  for (const f of findings) console.log(`${f.file}:${f.line}  ${f.rule}  ${f.text.slice(0, 160)}`);
  for (const a of stale) console.log(`${a.list}: no longer needed: ${a.file} (${a.rule ?? 'any'}) "${a.line ?? ''}"`);
  if (findings.length || stale.length) {
    console.log(`\nsettings: ${findings.length} finding(s)${stale.length ? `, ${stale.length} stale exception(s)` : ''}. Use the parts in`
      + ' @elmo/ui/settings (parts.tsx says what each is for); a piece that is truly the page\'s own goes in tools/settings-allowlist.json with its reason.');
    if (!list) process.exit(1);
  } else console.log(`settings: ${screens} screens drawn by the parts, ${files.length} files clean`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
