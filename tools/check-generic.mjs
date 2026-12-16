#!/usr/bin/env node
// It's the user and the machine, never one person or one computer.
//
// This check counts, in every file the repo ships (code, styles, tests, fixtures, configs), the
// words that tie the product to one person or one computer: a person's name and home-folder
// paths (/Users/<name>/). docs/ and Markdown notes are history and stay out of it.
//
// It is a ratchet. tools/generic-baseline.json holds today's count per file. A file may only go
// down; a new file starts at zero. Heal a file, then run with --update to lower its count.
//
//   node tools/check-generic.mjs            check (exit 1 on any growth)
//   node tools/check-generic.mjs --update   write the lower counts into the baseline

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASELINE = join(ROOT, "tools/generic-baseline.json");
// The maintainers' own names, and the folders of this checkout that ship in nothing, are kept in a private file
// (tools/generic.private.json: {"names": [regex, ...], "skip": [regex, ...]}), so this check never spells them out.
// Without it, the check counts home folders only.
const PRIVATE = (() => {
  try {
    return JSON.parse(readFileSync(join(ROOT, "tools/generic.private.json"), "utf8"));
  } catch {
    return {};
  }
})();
const PATTERNS = [...(PRIVATE.names ?? []).map((n) => new RegExp(n, "gi")), /\/Users\/(?!Shared\/)[A-Za-z0-9._-]+\//g];
const SKIP = [/^docs\//, /\.md$/i, /^tools\/generic-baseline\.json$/, /^tools\/check-generic\.mjs$/, /^tools\/generic\.private\.json$/,
  ...(PRIVATE.skip ?? []).map((s) => new RegExp(s))];
const BINARY = /\.(png|jpe?g|gif|webp|ico|icns|woff2?|ttf|otf|wav|mp3|ogg|opus|m4a|mp4|onnx|bin|zip|gz|dmg|pdf|sqlite|db)$/i;

export function files() {
  const out = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: ROOT, maxBuffer: 1 << 26 });
  return [...new Set(out.toString().split("\0").filter(Boolean))]
    .filter((f) => !BINARY.test(f) && !SKIP.some((re) => re.test(f)));
}

/** Every matching line, per file: { file: [ "line: text", ... ] }. */
export function scan() {
  const found = {};
  for (const file of files()) {
    let text;
    try { text = readFileSync(join(ROOT, file), "utf8"); } catch { continue; }
    if (text.includes("\0")) continue;
    text.split("\n").forEach((line, i) => {
      const hits = PATTERNS.reduce((n, re) => n + (line.match(re)?.length ?? 0), 0);
      for (let k = 0; k < hits; k++) (found[file] ??= []).push(`${i + 1}: ${line.trim().slice(0, 160)}`);
    });
  }
  return found;
}

// Scan scripts, including new untracked scripts, independently of the personal-name ratchet.
// Match quoted/unquoted keys and multiline options. Browser paths also catch Python preflight checks.
const FENCE = 'tools/scratch-orca.sh';

export function browserViolations() {
  const patterns = [
    /["']?\bchannel["']?\s*[:=]\s*["'](?:chrome|msedge)(?:-[a-z]+)?["']/gi,
    /\/Applications\/[^"'\n]*(?:Chrome|Chromium|Safari|Firefox|Edge|Brave|Opera)[^"'\n]*/gi,
  ];
  const found = [];
  for (const file of files()) {
    let source;
    try { source = readFileSync(join(ROOT, file), 'utf8'); } catch { continue; }
    if (source.includes('\0')) continue;
    const policy = file === 'tools/test-browser.mjs' ? patterns : [...patterns,
      /\b(?:chromium|webkit|firefox|type|browserType)\.launch(?:Server|PersistentContext)?\s*\(/g];
    for (const pattern of policy) {
      for (const match of source.matchAll(pattern)) {
        const at = source.slice(0, match.index).split('\n').length;
        // The scratch world's fence names the installed browsers only to deny them (a sandbox deny rule).
        if (file === FENCE && pattern === patterns[1] && /^\s*print -r -- '\(deny /.test(source.split('\n')[at - 1])) continue;
        found.push(`${file}:${at}: ${match[0]}`);
      }
    }
  }
  return found;
}

export function readBaseline() {
  try { return JSON.parse(readFileSync(BASELINE, "utf8")); } catch { return {}; }
}

/** Files whose count went up: [{ file, was, now, lines }]. */
export function growth(found = scan(), baseline = readBaseline()) {
  return Object.entries(found)
    .filter(([file, lines]) => lines.length > (baseline[file] ?? 0))
    .map(([file, lines]) => ({ file, was: baseline[file] ?? 0, now: lines.length, lines }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const browsers = browserViolations();
  if (browsers.length) {
    console.error(browsers.join('\n'));
    console.error('Use a headless bundled browser via tools/test-browser.mjs; installed browsers are forbidden.');
    process.exit(1);
  }
  const found = scan();
  const baseline = readBaseline();
  if (process.argv.includes("--update")) {
    const grown = growth(found, baseline);
    if (Object.keys(baseline).length && grown.length) {
      for (const g of grown) console.error(`${g.file}: ${g.was} → ${g.now}\n  ${g.lines.join("\n  ")}`);
      console.error("\nThe baseline only goes down. Say 'the user' or 'this machine' instead.");
      process.exit(1);
    }
    const next = Object.fromEntries(Object.entries(found).map(([f, l]) => [f, l.length]).sort(([a], [b]) => a.localeCompare(b)));
    writeFileSync(BASELINE, JSON.stringify(next, null, 1) + "\n");
    const total = Object.values(next).reduce((a, b) => a + b, 0);
    console.log(`baseline: ${total} left in ${Object.keys(next).length} files`);
  } else {
    const grown = growth(found, baseline);
    for (const g of grown) console.error(`${g.file}: ${g.was} → ${g.now}\n  ${g.lines.join("\n  ")}`);
    const total = Object.values(found).reduce((a, l) => a + l.length, 0);
    if (grown.length) {
      console.error("\nA person's name or a home-folder path was added. Say 'the user' or 'this machine' instead.");
      process.exit(1);
    }
    console.log(`generic: no growth (${total} left in ${Object.keys(found).length} files to heal)`);
  }
}
