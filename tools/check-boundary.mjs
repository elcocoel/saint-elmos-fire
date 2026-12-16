#!/usr/bin/env node
// The publication boundary: which files may enter the public repository, and what they may not contain.
// .publication-boundary holds the rules and says how they read; .publication-boundary.private (private, where present)
// adds denials only.
//
//   node tools/check-boundary.mjs           every public file (tracked or new, not ignored): exit 1 on denied content
//   node tools/check-boundary.mjs --staged  only staged files that are public (the pre-commit hook)
//   node tools/check-boundary.mjs --list    print the public files, one per line

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BINARY = /\.(png|jpe?g|gif|webp|ico|icns|woff2?|ttf|otf|wav|mp3|ogg|opus|m4a|mp4|mov|onnx|bin|zip|gz|dmg|pdf|sqlite|db|ckpt|pt|safetensors)$/i;

/** Private additions, where the file exists (this private repository; never the public export): [deny] and
 * [deny-content] lines only, so it narrows the public set and never widens it. It names what a public file may not,
 * such as a private app's name, without any public file naming it. */
export const PRIVATE_RULES = ".publication-boundary.private";

/** The boundary's sections: { allow, deny, denyContent, exempt }. With no ``text``, the repository's rules and its
 * private additions; with ``text``, those rules and ``extra`` (private additions) alone. */
export function readBoundary(text, extra = "") {
  if (text === undefined) {
    text = readFileSync(join(ROOT, ".publication-boundary"), "utf8");
    const additions = join(ROOT, PRIVATE_RULES);
    extra = existsSync(additions) ? readFileSync(additions, "utf8") : "";
  }
  const out = { allow: [], deny: [], denyContent: [], exempt: [] };
  read(text, ".publication-boundary", out, ["allow", "deny", "denyContent", "exempt"]);
  read(extra, PRIVATE_RULES, out, ["deny", "denyContent"]);
  return out;
}

function read(text, name, out, sections) {
  const names = { "[allow]": "allow", "[deny]": "deny", "[deny-content]": "denyContent", "[deny-content-exempt]": "exempt" };
  let section = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line in names) {
      section = names[line];
      if (!sections.includes(section)) throw new Error(`${name}: ${line} is not allowed here`);
      continue;
    }
    if (!section) throw new Error(`${name}: a rule before any section: ${line}`);
    out[section].push(section === "denyContent" ? new RegExp(line, "i") : line);
  }
}

/** A glob on the whole path, case-insensitive; `*` crosses `/`; a trailing `/` means the folder's contents. */
export function matches(path, patterns) {
  return patterns.some((p) => {
    if (p.endsWith("/")) return path.toLowerCase().startsWith(p.toLowerCase());
    const re = new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i");
    return re.test(path);
  });
}

export function isPublic(path, boundary = readBoundary()) {
  return matches(path, boundary.allow) && !matches(path, boundary.deny);
}

function gitFiles(staged) {
  const args = staged
    ? ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"]
    : ["ls-files", "--cached", "--others", "--exclude-standard", "-z"];
  const out = execFileSync("git", args, { cwd: ROOT, maxBuffer: 1 << 26 }).toString();
  return [...new Set(out.split("\0").filter(Boolean))];
}

/** Every public file's denied content: [{ file, line, rule }] (never the matched text itself). ``root``: the tree the
 * files are read from (this repository, else an export's checkout). */
export function scan({ staged = false, boundary = readBoundary(), files = gitFiles(staged), root = ROOT } = {}) {
  const found = [];
  for (const file of files) {
    if (!isPublic(file, boundary) || matches(file, boundary.exempt) || BINARY.test(file)) continue;
    const full = join(root, file);
    if (!existsSync(full) || !statSync(full).isFile()) continue;
    const text = readFileSync(full, "utf8");
    if (text.includes("\0")) continue;
    text.split("\n").forEach((line, i) => {
      for (const rule of boundary.denyContent) {
        if (rule.test(line)) found.push({ file, line: i + 1, rule: rule.source });
      }
    });
  }
  return found;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const boundary = readBoundary();
  if (process.argv.includes("--list")) {
    for (const file of gitFiles(false)) if (isPublic(file, boundary)) console.log(file);
    process.exit(0);
  }
  const staged = process.argv.includes("--staged");
  const files = gitFiles(staged);
  const found = scan({ staged, boundary, files });
  for (const { file, line, rule } of found) console.log(`boundary: ${file}:${line} matches /${rule}/`);
  if (found.length) {
    console.error("boundary: denied content in a public file. Say it plainly without it, or change .publication-boundary (reviewed).");
    process.exit(1);
  }
  const count = files.filter((f) => isPublic(f, boundary)).length;
  console.log(`boundary: ${count} public file${count === 1 ? "" : "s"}, no denied content`);
}
