#!/usr/bin/env node
// One choice, one component (tools/check.sh): a choice that has a standard is drawn by the standard's own file, everywhere.
//
//   appearance   System, Light or Dark, and the theme: packages/ui/src/AppearanceChoice.tsx (its list is ThemePicker.tsx).
//   model        a model, with its effort and speed: packages/transcript/src/orca/components/native-chat/ModelPicker.tsx,
//                the message box's own picker (its list is packages/ui ModelChoiceList.tsx).
//   card         one of a few, each with a comment: packages/first-run/src/ChoiceCard.tsx, setup's Light and Better.
//
// For each it fails a component that draws the choice's own data or classes itself, and a stylesheet that restyles them. A
// place renders the standard and gives it its own contents. Exceptions: tools/one-choice.json, each with its reason; one
// that no longer matches anything fails too, so the list only gets shorter.
//
// Scope: .tsx and .css under apps/*/src and packages/*/src, without tests and packages/composer-voice/lift (verbatim); and
// the settings and forms the connected apps describe (packages/saint-elmo-contract/world/homes), where a choice of a model
// says `"presentation": "model"` and names its effort in `effortField`.
//
//   node tools/check-one-choice.mjs            exit 1 on any finding
//   node tools/check-one-choice.mjs --list     every finding, the excepted ones too, exit 0
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Each choice: its own files, how a component names its data or classes, what a line that hands them to the standard
 *  looks like, and the classes only the standard's stylesheet gives a look. */
export const CHOICES = {
  appearance: {
    use: 'AppearanceChoice (@elmo/ui/AppearanceChoice)',
    own: /^packages\/ui\/src\/(?:AppearanceChoice|ThemePicker)\.tsx$|^packages\/ui\/src\/theme-picker\.css$/,
    drawn: /appearanceProjection\.modes|\bthemeCatalog\b|<ThemePicker\b|\bdata-(?:theme|mode)-choice\b|(?<![\w-])fm-(?:themes?-[\w-]+|modes)(?![\w-])/,
    given: (line, src) => src.includes('<AppearanceChoice') && /\b(?:modes|themes)=\{/.test(line) && !/<(?!AppearanceChoice\b)\w/.test(line),
    look: /\.fm-(?:themes-(?:row|choice|label)|theme-face[\w-]*|modes)(?![\w-])/,
  },
};

CHOICES.model = {
  use: 'ModelPicker (@elmo/transcript/orca/components/native-chat/ModelPicker)',
  own: /^packages\/transcript\/src\/orca\/(?:components\/native-chat\/(?:ModelPicker|ChatSettingsPicker)\.tsx|native-chat\.css)$|^packages\/ui\/src\/orca\/components\/native-chat\/ModelChoiceList\.tsx$/,
  drawn: /<(?:ModelChoiceList|OptionSelect|DefaultPin)\b|<EffortSegments\b[^\n]*\befforts=\{[^[}\n]*\befforts\b|\befforts=\{[\w.?]*\.efforts\}|\.\.\.\w+\??\.efforts\b|\b(?:models|efforts)\??\.map\(|(?<![\w.-])fm-(?:model-(?:item|list|row|option|controls|trigger|pin)|agent-rail)(?![\w]*-(?!tab|check|body|label))/,
  given: (line, src) => /<Model(?:Picker|Body)\b/.test(src) && !/<(?!Model(?:Picker|Body)\b)[A-Za-z]/.test(line) && !/fm-(?:model|agent-rail)-/.test(line),
  look: /\.fm-(?:model-(?:item|list|row|option|controls|pin)|agent-rail)[\w-]*/,
};

CHOICES.card = {
  use: 'ChoiceCard (@elmo/first-run/ChoiceCard)',
  own: /^packages\/first-run\/src\/(?:ChoiceCard\.tsx|first-run\.css)$/,
  drawn: /(?<![\w-])fr-(?:tile--holds|tile-pick|option-(?:copy|name|ram))(?![\w-])/,
  given: () => false,
  look: /\.fr-(?:tile--holds|tile-pick|option-(?:copy|name|ram))(?![\w-])/,
  // an option of its own (a radio) that says something about itself a few lines on
  near: { from: /\brole="radio"/, to: /<small\b|className="[^"]*-(?:detail|description|desc|comment|help|line|note|secondary)"/, within: 14 },
};

/** A model or an effort a connected app describes as a plain menu: { choice, text } for each. */
export function scanForm(form) {
  const fields = [], out = [];
  const walk = (node) => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === 'object') {
      if (typeof node.id === 'string' && (node.kind === 'choice' || node.kind === 'select')) fields.push(node);
      Object.values(node).forEach(walk);
    }
  };
  walk(form);
  const efforts = new Set(fields.map((field) => field.effortField).filter(Boolean));
  for (const field of fields) {
    const name = field.id.split('.').at(-1);
    if (/^(?:model|\w+Model|model(?:Default|Ref)|defaultModel\w*)$/.test(name) && field.presentation !== 'model') out.push({ choice: 'model', text: `"id": "${field.id}"` });
    if (/^(?:effort|\w*Effort\w*|effortLevel|\w*ThinkingLevel|thinkingLevel)$/.test(name) && !efforts.has(field.id)) out.push({ choice: 'model', text: `"id": "${field.id}"` });
  }
  return out;
}

/** The text with comments blanked, every line kept in its place. */
const withoutComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
  .replace(/(^|[\s;{}(,])\/\/[^\n]*/g, (c, before) => before + ' '.repeat(c.length - before.length));

/** Every second drawing in one file: { line, choice, text }. */
export function scan(file, src) {
  const lines = src.split('\n'), out = [];
  withoutComments(src).split('\n').forEach((line, n, all) => {
    for (const [choice, rule] of Object.entries(CHOICES)) {
      if (rule.own.test(file)) continue;
      const found = file.endsWith('.css') ? rule.look?.test(line) : rule.drawn.test(line) && !rule.given(line, src);
      const own = rule.near?.from.test(line) && !file.endsWith('.css') ? all.slice(n, n + rule.near.within).join('\n').split(/<\/button>|\n\s*\)\)\}/)[0] : '';
      const second = rule.near?.to.test(own);
      if (found || second) out.push({ line: n + 1, choice, text: lines[n].trim() });
    }
  });
  return out;
}

function main() {
  const list = process.argv.includes('--list');
  const allow = JSON.parse(fs.readFileSync(path.join(REPO, 'tools/one-choice.json'), 'utf8')).exceptions
    .filter((a) => fs.existsSync(path.join(REPO, a.file))); // a public export leaves some out
  const files = spawnSync('git', ['-C', REPO, 'ls-files', '-co', '--exclude-standard', 'apps', 'packages'], { encoding: 'utf8' }).stdout
    .split('\n').filter((f) => /^(apps|packages)\/[^/]+\/src\/.*\.(tsx|css)$/.test(f) && !/^packages\/composer-voice\/lift\/|\.test\.tsx$/.test(f))
    .filter((f) => fs.existsSync(path.join(REPO, f)));
  const homes = 'packages/saint-elmo-contract/world/homes';
  const forms = fs.readdirSync(path.join(REPO, homes), { recursive: true }).map((f) => `${homes}/${String(f).split(path.sep).join('/')}`).filter((f) => f.endsWith('.json'));
  const used = new Set(), findings = [];
  const read = (file) => fs.readFileSync(path.join(REPO, file), 'utf8');
  const lineOf = (file, text) => read(file).split('\n').findIndex((line) => line.replace(/":\s*"/g, '": "').includes(text)) + 1;
  const all = [...files.flatMap((file) => scan(file, read(file)).map((f) => ({ file, ...f }))),
    ...forms.flatMap((file) => scanForm(JSON.parse(read(file))).map((f) => ({ file, line: lineOf(file, f.text), ...f })))];
  for (const { file, ...f } of all) {
    const ok = allow.flatMap((a, i) => a.file === file && a.choice === f.choice && f.text.includes(a.line) ? [i] : []);
    ok.forEach((i) => used.add(i));
    if (!ok.length || list) findings.push({ file, ...f, reason: ok.length ? allow[ok[0]].reason : undefined });
  }
  const stale = allow.filter((_, i) => !used.has(i));
  for (const f of findings) console.log(`${f.file}:${f.line}  ${f.choice}  ${f.text.slice(0, 160)}${f.reason ? `\n    excepted: ${f.reason}` : ''}`);
  for (const a of stale) console.log(`tools/one-choice.json: no longer needed: ${a.file} (${a.choice}) "${a.line}"`);
  if (list) return;
  if (findings.length || stale.length) {
    console.log(`\none-choice: ${findings.length} second drawing(s)${stale.length ? `, ${stale.length} stale exception(s)` : ''}. Render the standard instead: `
      + `${[...new Set(findings.map((f) => CHOICES[f.choice].use))].join(', ') || 'see tools/one-choice.json'}.`);
    process.exit(1);
  }
  console.log(`one-choice: ${Object.keys(CHOICES).join(', ')} drawn once, ${files.length + forms.length} files clean, ${allow.length} exceptions`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
