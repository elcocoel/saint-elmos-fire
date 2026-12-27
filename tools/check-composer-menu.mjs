#!/usr/bin/env node
// One list over the message box (tools/check.sh): what opens there while the user types, an app's "/" commands and prompts
// or "@" files and skills, is drawn by packages/ui/src/ComposerMenu.tsx, and looks as packages/ui/src/overlay.css says.
//
// It fails a component that draws the list itself (its classes; commands mapped to elements; a "/" before a name; the
// message box's field pointed at a list of its own; a pop-over named for commands or mentions), and a stylesheet that
// restyles it. There are no exceptions: a new kind of thing to pick while typing gives ComposerMenu its rows.
//
// Scope: .tsx, .ts and .css under apps/*/src and packages/*/src, without tests and the copies in lift/.
//
//   node tools/check-composer-menu.mjs         exit 1 on any finding
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OWN = /^packages\/ui\/src\/(?:ComposerMenu\.tsx|overlay\.css)$/;
/** The iPhone app's keyboard only asks whether the list is open. */
const ASKS = /querySelector(?:All)?\(|^\s*const LISTS = '\.fm-composer-menu';/;

const DRAWN = [
  /(?<![\w-])fm-(?:composer-menu|chat-commands|file-mentions|slash|mention)[\w-]*/, // its classes, and those it replaced
  />\s*\/\{[\w.?!]*name\}/i, // <code>/{entry.name}</code>
  /\b(?:slash\w*|commands|prompts|mentions)\??\.map\(\(?[^=]*=>\s*\(?\s*</i, // commands.map((row) => <button>
  /setAttribute\(\s*['"]aria-activedescendant['"]/, // the box's field pointed at another list
  /<(?:Popover|PopupMenu)\b[^>]*\blabel="[^"]*\b(?:slash|commands|mentions?)\b/i,
];

/** The text with comments blanked, every line kept in its place. */
const withoutComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
  .replace(/(^|[\s;{}(,])\/\/[^\n]*/g, (c, before) => before + ' '.repeat(c.length - before.length));

/** Every second drawing in one file: { line, text }. */
export function scan(file, src) {
  if (OWN.test(file)) return [];
  const text = withoutComments(src), rules = file.endsWith('.css') ? DRAWN.slice(0, 1) : DRAWN, lines = new Set();
  for (const rule of rules) {
    for (const found of text.matchAll(new RegExp(rule.source, `${rule.flags}g`))) {
      const at = text.slice(0, found.index + found[0].search(/\S/)).split('\n').length;
      if (!ASKS.test(text.split('\n')[at - 1])) lines.add(at);
    }
  }
  return [...lines].sort((a, b) => a - b).map((line) => ({ line, text: src.split('\n')[line - 1].trim() }));
}

function main() {
  const files = spawnSync('git', ['-C', REPO, 'ls-files', '-co', '--exclude-standard', 'apps', 'packages'], { encoding: 'utf8' }).stdout
    .split('\n').filter((f) => /^(apps|packages)\/[^/]+\/src\/.*\.(tsx?|css)$/.test(f) && !/\/lift\/|\/generated\/|\.test\.tsx?$/.test(f))
    .filter((f) => fs.existsSync(path.join(REPO, f)));
  const findings = files.flatMap((file) => scan(file, fs.readFileSync(path.join(REPO, file), 'utf8')).map((f) => ({ file, ...f })));
  for (const f of findings) console.log(`${f.file}:${f.line}  ${f.text.slice(0, 160)}`);
  if (findings.length) {
    console.log(`\ncomposer-menu: ${findings.length} second drawing(s) of the list over the message box. Give its rows to ComposerMenu (@elmo/ui/ComposerMenu) instead.`);
    process.exit(1);
  }
  console.log(`composer-menu: the list over the message box is drawn once, ${files.length} files clean`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
