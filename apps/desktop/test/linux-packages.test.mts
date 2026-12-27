// Fire's Linux packages as builder.cjs and packaging/ describe them, on the Mac in seconds: the three formats from one
// build, the .deb's and .rpm's names, dependencies and maintainer scripts (run against stand-in system commands), and
// the AUR package rendered from a release's provenance. The built files themselves are checked by package-desktop.sh's
// provenance and, on a Linux machine, by lintian, rpmlint and namcap.
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {renderPkgbuild, srcinfo, parsePkgbuild, fromProvenance, TEMPLATE} from '../packaging/aur/render.mjs';

const require = createRequire(import.meta.url);
process.env.FIRE_PACKAGE_INPUT ??= '/input';
const here = path.dirname(fileURLToPath(import.meta.url));
const shell = path.join(here, '..');
const packaging = path.join(shell, 'packaging', 'linux');

function builder(flag = '--linux') {
  const code = 'console.log(JSON.stringify(require(process.argv[1])))';
  return JSON.parse(execFileSync(process.execPath, ['-e', code, path.join(shell, 'builder.cjs'), flag],
    {encoding: 'utf8', env: {PATH: process.env.PATH, FIRE_PACKAGE_INPUT: '/input'}}));
}

test('One Linux build makes the AppImage, a .deb and an .rpm, named by their systems\' conventions', () => {
  const b = builder();
  assert.deepEqual(b.linux.target, ['AppImage', 'deb', 'rpm']);
  assert.equal(b.linux.executableName, 'fire-desktop');
  assert.equal(b.linux.artifactName, 'Fire-linux-${arch}.${ext}', 'the AppImage keeps the name the release tools know');
  assert.equal(b.linux.icon, path.join('/input', 'icons'), 'one PNG per hicolor size (package.sh)');
  assert.equal(b.linux.syncDesktopName, true, 'the entry is com.elementarycomplexity.fire.desktop');
  for (const kind of ['deb', 'rpm']) assert.equal(b[kind].packageName, 'fire-desktop', kind);
  assert.equal(b.deb.artifactName, '${name}_${version}_${arch}.${ext}');
  assert.equal(b.rpm.artifactName, '${name}-${version}-1.${arch}.${ext}', 'name-version-release.arch, as rpmlint checks');
  const pkg = JSON.parse(fs.readFileSync(path.join(shell, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'fire-desktop', '${name} in the artifact names');
  assert.match(pkg.homepage, /^https:\/\//, 'fpm needs the project\'s homepage');
});

test('The package metadata a Debian or Fedora user reads: maintainer, synopsis, description', () => {
  const {linux} = builder();
  assert.match(linux.maintainer, /^[^<>]+ <[^@\s<>]+@[^@\s<>]+\.[a-z]+>$/);
  assert(linux.synopsis.length <= 80 && !/\.$/.test(linux.synopsis), 'Debian: a synopsis under 80 characters, no full stop');
  assert.doesNotMatch(linux.description, /\n\s*\n/, 'one paragraph: an .rpm shows Debian\'s dot between two');
  for (const line of linux.description.split('\n')) assert(line.length + 2 <= 80, 'the extended description\'s lines (fpm indents them)');
  assert.equal(builder().deb.packageCategory, 'utils', 'a Debian section, not fpm\'s "default"');
  assert.equal(linux.desktop.entry.Comment, linux.synopsis, 'the menu entry\'s one line');
});

test('The app stores know Fire: both packages carry one AppStream file, with the packages\' own words', () => {
  const {linux, deb, rpm, appId} = builder();
  const place = `/usr/share/metainfo/${appId}.metainfo.xml`;
  const files = [deb, rpm].map(kind => kind.fpm.find((a: string) => a.endsWith('=' + place))?.split('=')[0]);
  assert(files[0] && files[0] === files[1], 'the .deb and the .rpm');
  const xml = fs.readFileSync(files[0], 'utf8');
  const one = (tag: string) => new RegExp(`<${tag}(?: [^>]*)?>([^<]*)</${tag}>`).exec(xml)?.[1];
  assert.equal(one('id'), appId);
  assert.equal(one('launchable'), `${appId}.desktop`, 'the menu entry both packages install: the store ties them by it');
  assert.equal(one('name')?.trim(), 'Fire');
  assert.equal(one('icon'), linux.executableName, 'the hicolor icon\'s name');
  assert.equal(one('project_license'), JSON.parse(fs.readFileSync(path.join(shell, 'package.json'), 'utf8')).license);
  assert.equal(one('summary'), linux.synopsis);
  assert.equal([...xml.matchAll(/<p>([^<]*)<\/p>/g)].map(m => m[1]).join(' '), linux.description.replaceAll('\n', ' '));
});

test('Dependencies: Electron\'s libraries, ALSA and GBM, with Debian 13\'s and Ubuntu 24.04\'s t64 names', () => {
  const {deb, rpm} = builder();
  assert.equal(deb.depends[0], 'libc6 (>= 2.28)', 'the newest glibc symbol any of its binaries uses (uv\'s)');
  for (const name of ['libnss3', 'libgbm1', 'xdg-utils', 'libsecret-1-0'])
    assert(deb.depends.includes(name), `deb: ${name}`);
  for (const [t64, old] of [['libasound2t64', 'libasound2'], ['libgtk-3-0t64', 'libgtk-3-0'], ['libatspi2.0-0t64', 'libatspi2.0-0']])
    assert(deb.depends.includes(`${t64} | ${old}`), `deb: ${t64} | ${old}`);
  for (const name of ['gtk3', 'nss', 'alsa-lib', '(mesa-libgbm or libgbm1)', 'xdg-utils'])
    assert(rpm.depends.includes(name), `rpm: ${name}`);
  // Electron loads libpulse by name, so no tool finds it missing: without it Fire opens and has no microphone.
  assert(deb.depends.includes('libpulse0') && rpm.depends.includes('(pulseaudio-libs or libpulse0)'), 'the microphone');
  assert.match(fs.readFileSync(path.join(shell, 'packaging/aur/PKGBUILD.in'), 'utf8'), /^depends=\([^)]*'libpulse'/m);
  // The Better voice links the system's libgomp, and a fresh Ubuntu has none: without it the voice's self-check fails.
  assert(deb.depends.includes('libgomp1') && rpm.depends.includes('(libgomp or libgomp1)'), 'the Better voice');
  assert.match(fs.readFileSync(path.join(shell, 'packaging/aur/PKGBUILD.in'), 'utf8'), /^depends=\([^)]*'libgomp'/m);
  assert.deepEqual(deb.recommends, [], 'Electron\'s tray speaks StatusNotifier itself: no libappindicator');
});

test('The .deb lays out its description as Debian reads it, with its own changelog and lintian\'s overrides', () => {
  const {deb, linux} = builder();
  const at = deb.fpm.indexOf('--description');
  assert.equal(deb.fpm[at + 1], linux.synopsis + '\n' + linux.description);
  assert.equal(deb.fpm[deb.fpm.indexOf('--deb-changelog') + 1], path.join('/input', 'changelog'), 'package.sh writes it');
  const [from, to] = deb.fpm.find((a: string) => a.includes('=/usr/share/lintian/')).split('=');
  assert.equal(to, '/usr/share/lintian/overrides/fire-desktop');
  for (const line of fs.readFileSync(from, 'utf8').split('\n').filter(l => l && !l.startsWith('#')))
    assert.match(line, /^fire-desktop: [a-z0-9-]+( .+)?$/, line);
});

test('Electron\'s shared libraries lose the execute bit after packing, on Linux only', async () => {
  const b = require(path.join(shell, 'builder.cjs'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fire-pack-'));
  try {
    for (const name of ['libffmpeg.so', 'libvulkan.so.1', 'fire-desktop', 'chrome-sandbox']) fs.writeFileSync(path.join(dir, name), '', {mode: 0o755});
    await b.afterPack({electronPlatformName: 'win32', appOutDir: dir});
    assert.equal(fs.statSync(path.join(dir, 'libffmpeg.so')).mode & 0o777, 0o755);
    await b.afterPack({electronPlatformName: 'linux', appOutDir: dir});
    for (const name of ['libffmpeg.so', 'libvulkan.so.1']) assert.equal(fs.statSync(path.join(dir, name)).mode & 0o777, 0o644, name);
    for (const name of ['fire-desktop', 'chrome-sandbox']) assert.equal(fs.statSync(path.join(dir, name)).mode & 0o777, 0o755, name);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

/** The sizes scripts/icons.sh cuts for a system, from its "size:body" list. */
function iconSizes(system: string): string[] {
  const script = fs.readFileSync(path.join(shell, 'scripts', 'icons.sh'), 'utf8');
  const part = script.slice(script.indexOf(`\n    ${system})`));
  return /for pair in ([\d: ]+); do/.exec(part)![1].split(' ').map(pair => pair.split(':')[0]);
}

test('Windows\' .ico holds every size Windows draws from 100 to 200 percent, and the 256 px one', () => {
  const sizes = iconSizes('win');
  for (const size of ['16', '20', '24', '30', '32', '36', '40', '48', '64', '256']) assert(sizes.includes(size), size);
});

test('The .deb carries its copyright file; the .rpm its own sandbox mode and no shared build-id links', () => {
  const {deb, rpm} = builder();
  const [from, to] = deb.fpm.find((a: string) => a.includes('=/usr/share/doc/')).split('=');
  assert.equal(to, '/usr/share/doc/fire-desktop/copyright');
  assert.match(fs.readFileSync(from, 'utf8'), /^Format: https:\/\/www\.debian\.org\/doc\/packaging-manuals\/copyright-format\/1\.0\/$/m);
  assert(rpm.fpm.includes('--rpm-attr=4755,root,root:/opt/Fire/chrome-sandbox'));
  assert(rpm.fpm.includes('--rpm-rpmbuild-define=_build_id_links none'));
  assert(rpm.fpm.includes('--rpm-rpmbuild-define=_buildhost fire'), 'the header never names the build computer');
  assert(rpm.fpm.includes('--rpm-auto-add-directories'), 'an erase leaves no empty folders behind');
  const excluded = rpm.fpm.filter((_: string, i: number) => rpm.fpm[i - 1] === '--rpm-auto-add-exclude-directories');
  const sizes = iconSizes('linux');
  assert.deepEqual(excluded, ['/usr/share/polkit-1', '/usr/share/polkit-1/actions', '/usr/share/metainfo', '/usr/share/icons/hicolor', ...sizes.flatMap(n => [`/usr/share/icons/hicolor/${n}x${n}`,
    `/usr/share/icons/hicolor/${n}x${n}/apps`])], 'every hicolor folder icons.sh fills stays hicolor-icon-theme\'s, polkit\'s polkit\'s, and the AppStream folder the system\'s');
  assert(rpm.depends.includes('hicolor-icon-theme'));
});

test('The password window for an update: Fire\'s own words in the .deb and .rpm, and nothing looser than before', () => {
  const b = builder(), name = 'com.elementarycomplexity.fire.update';
  const entries = (args: string[]) => args.filter(a => a.includes('polkit') && a.includes('='));
  const own = [`${path.join(packaging, name + '.policy')}=/usr/share/polkit-1/actions/${name}.policy`];
  assert.deepEqual([entries(b.deb.fpm), entries(b.rpm.fpm)], [own, own], 'the package\'s own file: its removal takes it');
  assert.doesNotMatch(JSON.stringify([b.extraResources, b.win, b.appImage ?? null]), /polkit|\.policy/, 'the AppImage and Windows need none');
  const text = fs.readFileSync(path.join(packaging, name + '.policy'), 'utf8').replace(/<!--[^]*?-->/g, '');
  const all = (tag: string) => [...text.matchAll(new RegExp(`<${tag}(?: [^>]*)?>([^<]*)</${tag}>`, 'g'))].map(m => m[1]);
  assert.deepEqual([...text.matchAll(/<action id="([^"]*)"/g)].map(m => m[1]), [name], 'one action, the one app-update.cjs asks about');
  assert(fs.readFileSync(path.join(shell, 'app-update.cjs'), 'utf8').includes(`'--action-id', '${name}'`));
  assert.deepEqual(all('message'), ['Fire needs your password to install its update.']);
  assert.deepEqual(all('icon_name'), [b.linux.executableName], 'the packages\' hicolor icon');
  assert.deepEqual(['allow_any', 'allow_inactive', 'allow_active'].flatMap(all), ['auth_admin', 'auth_admin', 'auth_admin'], 'asked every time, never kept');
  assert.deepEqual([...text.matchAll(/<annotate key="([^"]*)">([^<]*)</g)].map(m => m.slice(1)),
    [['org.freedesktop.policykit.exec.path', '/opt/Fire/resources/update-package.sh']], 'this one script');
  assert.equal(fs.statSync(path.join(packaging, name + '.policy')).mode & 0o777, 0o644);
  assert(!fs.readdirSync(packaging).some(file => file.endsWith('.rules')));
});

// A maintainer script as electron-builder writes it into the package (FpmTarget writeConfigFile): ${name} filled in,
// and any other ${name} is an error there, so it is here.
function rendered(file: string) {
  const values: Record<string, string> = {executable: 'fire-desktop', sanitizedProductName: 'Fire'};
  return fs.readFileSync(file, 'utf8').replace(/\$\{([a-zA-Z]+)\}/g, (_, name) => {
    assert(name in values, `${path.basename(file)} uses \${${name}}, which electron-builder can't fill`);
    return values[name];
  });
}

// Run a rendered script with stand-in system commands that only record their arguments. The real /usr/bin, /opt and /etc
// are only read (none of Fire's files are there on this machine).
function run(file: string, arg: string, {apparmor = false} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fire-maint-'));
  try {
    const bin = path.join(root, 'bin'), log = path.join(root, 'log');
    fs.mkdirSync(bin);
    for (const name of ['update-alternatives', 'apparmor_parser', 'chmod', 'chown', 'ln', 'cp'])
      fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\n`, {mode: 0o755});
    fs.writeFileSync(path.join(bin, 'apparmor_status'), `#!/bin/sh\nexit ${apparmor ? 0 : 1}\n`, {mode: 0o755});
    const script = path.join(root, path.basename(file));
    fs.writeFileSync(script, rendered(file), {mode: 0o755});
    const r = spawnSync('/bin/sh', [script, arg], {encoding: 'utf8', env: {PATH: `${bin}:/usr/bin:/bin`}});
    return {status: r.status, stderr: r.stderr, calls: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []};
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
}

test('The maintainer scripts are plain sh, executable, and fill in only what electron-builder knows', () => {
  for (const name of ['after-install.sh', 'deb-prerm.sh', 'deb-postrm.sh', 'rpm-postun.sh']) {
    const file = path.join(packaging, name);
    assert.equal(fs.statSync(file).mode & 0o111, 0o111, `${name} is executable`);
    assert.match(fs.readFileSync(file, 'utf8'), /^#!\/bin\/sh\n/);
    const r = spawnSync('/bin/sh', ['-n', '-c', rendered(file)]);
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
  }
  const {deb, rpm} = builder();
  assert.equal(deb.afterInstall, path.join(packaging, 'after-install.sh'));
  assert.equal(rpm.afterInstall, path.join(packaging, 'after-install.sh'));
  assert.equal(deb.fpm[deb.fpm.indexOf('--before-remove') + 1], path.join(packaging, 'deb-prerm.sh'), 'Debian: prerm');
  assert.equal(deb.afterRemove, path.join(packaging, 'deb-postrm.sh'));
  assert.equal(rpm.afterRemove, path.join(packaging, 'rpm-postun.sh'), 'Fedora: %postun');
  assert(!rpm.fpm.includes('--before-remove'));
  for (const when of ['post', 'postun'])
    assert(rpm.fpm.includes(`Requires(${when}): /usr/sbin/update-alternatives`), when);
  for (const name of ['after-install.sh', 'rpm-postun.sh'])
    assert.doesNotMatch(fs.readFileSync(path.join(packaging, name), 'utf8'), /(^|[\s;|&(])rpm\s|~\/|\$HOME/m, `${name}: rpmlint reads its words as commands`);
});

test('Install and upgrade: the command through update-alternatives; no AppArmor where it is off', () => {
  for (const arg of ['configure', '1', '2']) {
    const r = run(path.join(packaging, 'after-install.sh'), arg);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.calls, ['update-alternatives --install /usr/bin/fire-desktop fire-desktop /opt/Fire/fire-desktop 100']);
  }
});

test('Install where AppArmor is on: the profile is checked before it is copied and loaded', () => {
  const r = run(path.join(packaging, 'after-install.sh'), 'configure', {apparmor: true});
  assert.equal(r.status, 0, r.stderr);
  // /opt/Fire/resources/apparmor-profile is not on this machine, so the profile step leaves it alone, as it must.
  assert.deepEqual(r.calls, ['update-alternatives --install /usr/bin/fire-desktop fire-desktop /opt/Fire/fire-desktop 100']);
  const text = rendered(path.join(packaging, 'after-install.sh'));
  assert(text.indexOf('--skip-kernel-load') < text.indexOf('cp -f'), 'parsed before it is installed');
  assert.match(text, /chmod 4755 "\$sandbox"/);
  assert.match(text, /\[ ! -L "\$sandbox" \]/, 'never through a link');
});

test('Upgrade never removes what the new version just set up (RPM runs the old %postun after the new %post)', () => {
  for (const [script, args] of [['deb-prerm.sh', ['upgrade', 'failed-upgrade', 'deconfigure']],
    ['deb-postrm.sh', ['upgrade', 'failed-upgrade', 'abort-upgrade', 'abort-install']], ['rpm-postun.sh', ['1', '2']]])
    for (const arg of args) {
      const r = run(path.join(packaging, script), arg);
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(r.calls, [], `${script} ${arg}`);
    }
});

test('Removal: the alternative goes (Debian before the files, RPM after); the user\'s own folders are never touched', () => {
  const remove = ['update-alternatives --remove fire-desktop /opt/Fire/fire-desktop'];
  assert.deepEqual(run(path.join(packaging, 'deb-prerm.sh'), 'remove').calls, remove);
  for (const arg of ['remove', 'purge']) assert.deepEqual(run(path.join(packaging, 'deb-postrm.sh'), arg).calls, [], arg);
  assert.deepEqual(run(path.join(packaging, 'rpm-postun.sh'), '0').calls, remove);
  for (const script of ['deb-prerm.sh', 'deb-postrm.sh', 'rpm-postun.sh'])
    // The one folder they take is an update's own copy of /opt/Fire, left when the power went out in the middle.
    assert.doesNotMatch(rendered(path.join(packaging, script)).replace('rm -rf /opt/.Fire-before\n', ''), /\$HOME|\/home\/|rm -rf/);
});

test('deb-prerm.sh, which fpm ships unfilled, names the same command and folder as builder.cjs', () => {
  const b = builder();
  const text = fs.readFileSync(path.join(packaging, 'deb-prerm.sh'), 'utf8');
  assert.match(text, new RegExp(`--remove ${b.linux.executableName} /opt/${b.productName}/${b.linux.executableName}\\b`));
  assert.doesNotMatch(text, /\$\{[a-zA-Z]+\}/);
});

// ---- the AUR package --------------------------------------------------------------------------------------------
const digest = (c: string) => c.repeat(64);
const provenance = {targets: {
  'linux-x64': {packages: {deb: {file: 'linux-x64/fire-desktop_0.2.1_amd64.deb', sha256: digest('a')}}},
  'linux-arm64': {packages: {deb: {file: 'linux-arm64/fire-desktop_0.2.1_arm64.deb', sha256: digest('b')}}},
}};

test('AUR: PKGBUILD and .SRCINFO for a release, from package-desktop.sh\'s provenance', () => {
  const pkgbuild = renderPkgbuild(fromProvenance(provenance, 'v0.2.7'));
  assert.doesNotMatch(pkgbuild, /@[A-Z0-9_]+@/, 'every value filled in');
  const v = parsePkgbuild(pkgbuild);
  assert.equal(v.pkgname, 'fire-desktop-bin');
  assert.equal(v.pkgver, '0.2.1');
  assert.deepEqual(v.arch, ['x86_64', 'aarch64']);
  assert.deepEqual(v.source_x86_64, ['https://github.com/elcocoel/fire-releases/releases/download/v0.2.7/fire-desktop_0.2.1_amd64.deb']);
  assert.deepEqual(v.source_aarch64, ['https://github.com/elcocoel/fire-releases/releases/download/v0.2.7/fire-desktop_0.2.1_arm64.deb']);
  assert.deepEqual(v.sha256sums_x86_64, [digest('a')]);
  assert.deepEqual(v.sha256sums_aarch64, [digest('b')]);
  const info = srcinfo(pkgbuild);
  assert.match(info, /^pkgbase = fire-desktop-bin\n\tpkgdesc = .+\n\tpkgver = 0\.2\.1\n\tpkgrel = 1\n/);
  assert.match(info, /\n\tsource_x86_64 = https:\/\/github\.com\/elcocoel\/fire-releases\/releases\/download\/v0\.2\.7\/fire-desktop_0\.2\.1_amd64\.deb\n\tsha256sums_x86_64 = a{64}\n/);
  assert.match(info, /\n\tdepends = hicolor-icon-theme\n/);
  assert.match(info, /\n\npkgname = fire-desktop-bin\n$/);
});

test('AUR: the package\'s description and homepage are the .deb\'s; its sources are the .deb\'s file names', () => {
  const {linux, deb} = builder();
  const v = parsePkgbuild(renderPkgbuild(fromProvenance(provenance, 'v0.2.7')));
  assert.equal(v.pkgdesc, linux.synopsis);
  assert.equal(v.url, JSON.parse(fs.readFileSync(path.join(shell, 'package.json'), 'utf8')).homepage);
  const name = deb.artifactName.replace('${name}', deb.packageName).replace('${version}', '0.2.1').replace('${ext}', 'deb');
  assert(v.source_x86_64[0].endsWith('/' + name.replace('${arch}', 'amd64')));
  assert(v.source_aarch64[0].endsWith('/' + name.replace('${arch}', 'arm64')));
});

test('AUR: refused without both .deb files of one version, a real tag and real digests', () => {
  assert.throws(() => fromProvenance({targets: {'linux-x64': provenance.targets['linux-x64']}}, 'v0.2.7'), /no \.deb for linux-arm64/);
  const mixed = structuredClone(provenance);
  mixed.targets['linux-arm64'].packages.deb.file = 'linux-arm64/fire-desktop_0.2.2_arm64.deb';
  assert.throws(() => fromProvenance(mixed, 'v0.2.7'), /different versions/);
  assert.throws(() => renderPkgbuild(fromProvenance(provenance, 'latest')), /not a release tag/);
  assert.throws(() => renderPkgbuild({pkgver: '0.2.1', release: 'v0.2.7', sha256: {x86_64: digest('a')}}), /no sha256 for aarch64/);
  assert.throws(() => renderPkgbuild({pkgver: '0.2.1', release: 'v0.2.7', sha256: {x86_64: digest('a'), aarch64: digest('b')}},
    'pkgver=@PKGVER@\n_x=@OTHER@\n'), /@OTHER@/);
});

test('AUR: the template keeps to what Arch\'s guidelines and the .deb ask for', () => {
  const text = fs.readFileSync(TEMPLATE, 'utf8');
  assert.match(text, /^# Maintainer: .+ <.+ at .+ dot .+>$/m);
  assert.match(text, /^options=\('!strip' '!debug'\)$/m, 'Electron\'s binaries are stripped upstream');
  assert.match(text, /bsdtar -xpf data\.tar\.xz -C "\$pkgdir"/);
  assert.match(text, /\/usr\/share\/licenses\/\$pkgname\//);
  assert.doesNotMatch(text, /^(install|pkgver\(\))/m, 'no install script, no VCS version');
});
