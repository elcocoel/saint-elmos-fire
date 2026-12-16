#!/usr/bin/env node
// Spacing check (tools/check.sh): one rhythm, owned by containers.
//
//   1. No raw spacing value: a margin, padding or gap in the page's CSS names a token (packages/tokens: --space-*,
//      --rhythm-*, --overlay-* …), never a length of its own. 0 is not a length.
//   2. No outer margin on a child of a guarded container: the layouts in tools/spacing-guarded.json set their gaps once,
//      on the container (gap, or a sibling rule whose selector names the container). A rule that gives one of their
//      children a block margin without naming the container fails, so a new kind of child can't bring its own gap.
//
// Scope: CSS under apps/*/src and packages/*/src. Not checked: packages/tokens/src (where the values are defined),
// *.generated.css, packages/composer-voice/lift (Fire's code, verbatim), an app whose package.json names a check of its own (ownTokenCheck).
// Exceptions: tools/spacing-allowlist.json, each with its reason; a line may also carry `ui-gate-ok: <reason>`.
//
//   node tools/check-spacing.mjs            exit 1 on any finding
//   node tools/check-spacing.mjs --list     every finding, grouped by file, exit 0
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIST = process.argv.includes('--list');
const guarded = JSON.parse(fs.readFileSync(path.join(REPO, 'tools/spacing-guarded.json'), 'utf8'));
const allow = JSON.parse(fs.readFileSync(path.join(REPO, 'tools/spacing-allowlist.json'), 'utf8'));

const ownCheck = fs.readdirSync(path.join(REPO, 'apps')).filter((app) => {
  try { return JSON.parse(fs.readFileSync(path.join(REPO, 'apps', app, 'package.json'), 'utf8')).ownTokenCheck; } catch { return false; }
});
const files = spawnSync('git', ['-C', REPO, 'ls-files', '-co', '--exclude-standard', 'apps', 'packages'], { encoding: 'utf8' }).stdout
  .split('\n').filter((f) => /^(apps|packages)\/[^/]+\/src\/.*\.css$/.test(f))
  .filter((f) => !/^packages\/tokens\/src\/|\.generated\.css$|^packages\/composer-voice\/lift\//.test(f))
  .filter((f) => !ownCheck.some((app) => f.startsWith(`apps/${app}/`)))
  .filter((f) => fs.existsSync(path.join(REPO, f)));

const SPACING = /^(margin|padding|gap|row-gap|column-gap|grid-gap|grid-row-gap|grid-column-gap)(-(top|right|bottom|left|block|inline|block-start|block-end|inline-start|inline-end))?$/;
const BLOCK_MARGIN = /^margin(-(top|bottom|block|block-start|block-end))?$/;
const LENGTH = /(?<![\w.#-])-?(?:\d*\.\d+|\d+)(?:px|rem|em|vh|vw|pt|ch|ex)\b/;
const ZERO_LENGTH = /^-?0*\.?0+(?:px|rem|em|vh|vw|pt|ch|ex)$/;

/** Declarations with their selector and line: a small CSS reader (comments out, nested at-rules flattened). */
function declarations(text) {
  const out = [];
  const lineAt = (i) => text.slice(0, i).split('\n').length;
  const source = text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const stack = [];
  let start = 0;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '{') { stack.push(source.slice(start, i).trim()); start = i + 1; }
    else if (c === '}') {
      const selector = stack.pop() ?? '';
      if (!selector.startsWith('@')) {
        const body = source.slice(start, i);
        let offset = start;
        for (const part of body.split(';')) {
          const m = part.match(/^\s*([-\w]+)\s*:\s*([\s\S]*?)\s*$/);
          if (m && !/[{}]/.test(part)) out.push({ selector, prop: m[1].toLowerCase(), value: m[2], line: lineAt(offset + part.search(/\S|$/)) });
          offset += part.length + 1;
        }
      }
      start = i + 1;
    } else if (c === ';' && stack.length === 0) start = i + 1;
  }
  return out;
}

/** The block part of a margin (top and bottom of the shorthand) when it is not zero or auto. */
function blockMargin(prop, value) {
  const parts = []; let depth = 0, cur = '';
  for (const ch of value.trim()) { if (ch === '(') depth++; if (ch === ')') depth--; if (/\s/.test(ch) && !depth) { if (cur) parts.push(cur); cur = ''; } else cur += ch; }
  if (cur) parts.push(cur);
  const block = prop === 'margin' ? [parts[0], parts[2] ?? parts[0]] : prop === 'margin-block' ? [parts[0], parts[1] ?? parts[0]] : [parts[0]];
  return block.some((part) => !/^(0|auto|initial|unset|inherit|-?0*\.?0+(px|rem|em))$/.test(part ?? '0'));
}

/** The selector's subject: the compound after its last combinator. */
const subject = (selector) => selector.replace(/\([^()]*(\([^()]*\)[^()]*)*\)/g, '()').split(/\s*[>+~]\s*|\s+/).filter(Boolean).pop() ?? '';
const splitSelectors = (list) => { const out = []; let depth = 0, cur = ''; for (const ch of list) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && !depth) { out.push(cur.trim()); cur = ''; } else cur += ch; } out.push(cur.trim()); return out.filter(Boolean); };
const hasClass = (text, cls) => new RegExp(`\\.${cls.replace(/^\./, '').replace(/[-]/g, '\\-')}(?![\\w-])`).test(text);

const findings = [];
for (const file of files) {
  const text = fs.readFileSync(path.join(REPO, file), 'utf8');
  const lines = text.split('\n');
  const fileAllow = allow.files?.[file];
  for (const d of declarations(text)) {
    if (/ui-gate-ok/.test(lines[d.line - 1] ?? '')) continue;
    const value = d.value.replace(/url\([^)]*\)/g, '').replace(/!important/, '');
    if (SPACING.test(d.prop) && !fileAllow) {
      const raw = value.split(/[\s,()*/+]+/).find((token) => LENGTH.test(token) && !ZERO_LENGTH.test(token));
      if (raw && !(allow.lines ?? []).some((a) => a.file === file && d.selector.includes(a.selector))) {
        findings.push({ file, line: d.line, rule: 'raw', text: `${d.prop}: ${d.value}`, selector: d.selector });
      }
    }
    if (BLOCK_MARGIN.test(d.prop) && blockMargin(d.prop, value)) {
      for (const selector of splitSelectors(d.selector)) {
        const last = subject(selector);
        for (const layout of guarded.layouts) {
          const child = layout.children.find((cls) => hasClass(last, cls));
          if (!child) continue;
          if (layout.containers.some((container) => hasClass(selector.slice(0, selector.length - last.length), container))) continue;
          if ((allow.margins ?? []).some((a) => a.file === file && selector.includes(a.selector))) continue;
          findings.push({ file, line: d.line, rule: 'margin', text: `${selector} { ${d.prop}: ${d.value} }`, selector: `${layout.name}: ${child} sets its own margin; the container (${layout.containers.join(', ')}) owns the gap` });
        }
      }
    }
  }
}

if (LIST) {
  const by = new Map();
  for (const f of findings) by.set(f.file, [...(by.get(f.file) ?? []), f]);
  for (const [file, list] of by) { console.log(`${file} (${list.length})`); for (const f of list) console.log(`  ${f.line} ${f.rule} ${f.text}`); }
  console.log(`${findings.length} findings in ${by.size} files`);
  process.exit(0);
}
if (findings.length) {
  for (const f of findings.slice(0, 80)) console.error(`${f.file}:${f.line}: ${f.rule === 'raw' ? 'raw spacing value' : 'outer margin'}: ${f.text}${f.rule === 'margin' ? `\n    ${f.selector}` : ''}`);
  if (findings.length > 80) console.error(`… ${findings.length - 80} more`);
  console.error(`check-spacing: ${findings.length} findings. Name a token (packages/tokens), let the container own the gap, or add a commented exception to tools/spacing-allowlist.json.`);
  process.exit(1);
}
console.log(`check-spacing: ${files.length} stylesheets, no raw spacing values, no outer margins in ${guarded.layouts.length} guarded layouts`);
