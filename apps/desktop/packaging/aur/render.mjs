#!/usr/bin/env node
// The AUR package fire-desktop-bin for one release: PKGBUILD from PKGBUILD.in, with the shell's version, the release
// tag and the two .deb files' sha256 from package-desktop.sh's provenance.json, and the .SRCINFO the AUR reads, written
// from that same PKGBUILD (what `makepkg --printsrcinfo` prints for it, without needing Arch to run).
//
//   node apps/desktop/packaging/aur/render.mjs --release vX.Y.Z --installers <package-desktop.sh output> --out <folder>
//
// Publishing (by hand, with the maintainer's AUR account): copy PKGBUILD and .SRCINFO into a clone of
// ssh://aur@aur.archlinux.org/fire-desktop-bin.git, check with `namcap PKGBUILD` and `makepkg -si`, commit, push.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const TEMPLATE = path.join(here, 'PKGBUILD.in');
// Arch's name for each chip, and the target and Debian arch of the .deb it installs.
export const ARCHES = {x86_64: {target: 'linux-x64', deb: 'amd64'}, aarch64: {target: 'linux-arm64', deb: 'arm64'}};

/** PKGBUILD's text for one release. */
export function renderPkgbuild({pkgver, release, sha256}, template = fs.readFileSync(TEMPLATE, 'utf8')) {
  if (!/^\d+\.\d+\.\d+$/.test(pkgver)) throw Error(`not a shell version: ${pkgver}`);
  if (!/^v\d+\.\d+\.\d+$/.test(release)) throw Error(`not a release tag: ${release}`);
  const values = {PKGVER: pkgver, RELEASE: release};
  for (const arch of Object.keys(ARCHES)) {
    if (!/^[0-9a-f]{64}$/.test(sha256?.[arch] ?? '')) throw Error(`no sha256 for ${arch}`);
    values['SHA256_' + arch.toUpperCase()] = sha256[arch];
  }
  return template.replace(/@([A-Z0-9_]+)@/g, (_, name) => {
    if (!(name in values)) throw Error(`PKGBUILD.in names @${name}@, which nothing fills`);
    return values[name];
  });
}

// The assignments before package(): name=word or name=(words), words single- or double-quoted or bare, with $name and
// ${name} expanded inside double quotes and bare words. Enough for this PKGBUILD; anything else is refused.
export function parsePkgbuild(text) {
  const head = text.slice(0, text.search(/^package\(\)/m));
  const vars = {};
  const expand = word => word.replace(/\$\{(\w+)\}|\$(\w+)/g, (_, a, b) => {
    const value = vars[a ?? b];
    if (typeof value !== 'string') throw Error(`$${a ?? b} is not set before it is used`);
    return value;
  });
  const words = source => [...source.matchAll(/'([^']*)'|"([^"]*)"|([^\s'"()]+)/g)]
    .map(([, single, double, bare]) => single ?? expand(double ?? bare));
  const statement = /^(\w+)=(\((?:[^()'"]|'[^']*'|"[^"]*")*\)|'[^']*'|"[^"]*"|\S+)[ \t]*(?:#.*)?$/gm;
  const lines = head.split('\n').filter(l => l.trim() && !l.trim().startsWith('#'));
  let consumed = 0;
  for (const [all, name, value] of head.matchAll(statement)) {
    vars[name] = value.startsWith('(') ? words(value.slice(1, -1)) : words(value)[0];
    consumed += all.split('\n').filter(l => l.trim()).length;
  }
  if (consumed !== lines.length) throw Error('PKGBUILD has a line before package() this parser does not read');
  return vars;
}

/** .SRCINFO for a PKGBUILD, in makepkg's order and layout. */
export function srcinfo(pkgbuild) {
  const v = parsePkgbuild(pkgbuild);
  const out = [`pkgbase = ${v.pkgname}`];
  const add = (key, value) => { for (const item of [value ?? []].flat()) out.push(`\t${key} = ${item}`); };
  for (const key of ['pkgdesc', 'pkgver', 'pkgrel', 'url', 'arch', 'license', 'depends', 'provides', 'conflicts', 'options'])
    add(key, v[key]);
  for (const arch of v.arch) {
    add(`source_${arch}`, v[`source_${arch}`]);
    add(`sha256sums_${arch}`, v[`sha256sums_${arch}`]);
  }
  out.push('', `pkgname = ${v.pkgname}`, '');
  return out.join('\n');
}

/** Version, tag and digests from package-desktop.sh's provenance.json. */
export function fromProvenance(provenance, release) {
  const sha256 = {};
  let pkgver;
  for (const [arch, {target, deb}] of Object.entries(ARCHES)) {
    const p = provenance.targets?.[target]?.packages?.deb;
    if (!p) throw Error(`provenance has no .deb for ${target}`);
    const m = new RegExp(`^${target}/fire-desktop_(\\d+\\.\\d+\\.\\d+)_${deb}\\.deb$`).exec(p.file);
    if (!m) throw Error(`${target}: ${p.file} is not fire-desktop_<version>_${deb}.deb`);
    if (pkgver && pkgver !== m[1]) throw Error(`the two .deb files hold different versions: ${pkgver}, ${m[1]}`);
    pkgver = m[1];
    sha256[arch] = p.sha256;
  }
  return {pkgver, release, sha256};
}

function main(argv) {
  const opt = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--') || argv[i + 1] == null) throw Error(`usage: render.mjs --release vX.Y.Z --installers DIR --out DIR`);
    opt[argv[i].slice(2)] = argv[i + 1];
  }
  for (const key of ['release', 'installers', 'out']) if (!opt[key]) throw Error(`--${key} is missing`);
  const provenance = JSON.parse(fs.readFileSync(path.join(opt.installers, 'provenance.json'), 'utf8'));
  const pkgbuild = renderPkgbuild(fromProvenance(provenance, opt.release));
  fs.mkdirSync(opt.out, {recursive: true});
  fs.writeFileSync(path.join(opt.out, 'PKGBUILD'), pkgbuild);
  fs.writeFileSync(path.join(opt.out, '.SRCINFO'), srcinfo(pkgbuild));
  console.log(path.join(opt.out, 'PKGBUILD') + '\n' + path.join(opt.out, '.SRCINFO'));
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exit(1); }
}
