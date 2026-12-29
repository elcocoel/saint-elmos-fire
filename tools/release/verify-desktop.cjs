// Runs the released desktop updater (apps/desktop/payload.cjs at the release commit) on a signed "active" feed and a
// signed "new" feed, with a transport fixture: GitHub serves the new files, and the archive's first try answers 503.
// usage: node verify-desktop.cjs <payload.cjs> <commit> <repo> <activeFeeds> <newFeeds> <nativeRoot> <target> <shell>
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const [payloadFile, commit, repo, activeFeeds, newFeeds, nativeRoot, target, shell] = process.argv.slice(2);
const {Payloads, readManifest} = require(payloadFile);
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const exists = f => fs.access(f).then(() => true, () => false);

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'verify-desktop-'));
  const realFetch = globalThis.fetch;
  try {
    const manifestName = `manifest-${target}.json`;
    // Active: the previous signed release, installed from its seed as a first launch.
    const first = new Payloads(root, activeFeeds, target, shell);
    await first.prepare();
    await first.painted();
    const active = readManifest(await fs.readFile(path.join(activeFeeds, manifestName)), target);
    assert.equal(first.state.current, active.version);

    const bytes = await fs.readFile(path.join(newFeeds, manifestName));
    const release = readManifest(bytes, target);
    const archive = await fs.readFile(path.join(newFeeds, first.filename(release)));
    assert(release.sequence > active.sequence, 'sequence did not advance');
    assert.equal(release.version, execFileSync('git', ['-C', repo, 'rev-parse', commit], {encoding: 'utf8'}).trim(), 'manifest is not the commit');
    const xc = execFileSync('git', ['-C', repo, 'show', `${commit}:apps/mac/Release.xcconfig`], {encoding: 'utf8'});
    const slug = (xc.match(/^FIRE_RELEASE_REPO = (\S+)/m) || [])[1];
    const latest = `https://github.com/${slug}/releases/latest/download/${first.filename(release)}`;
    assert.deepEqual(release.archives, [latest, latest], 'archives are not GitHub\'s latest link twice');

    const requests = [];
    globalThis.fetch = async (url, options) => {
      requests.push(String(url));
      if (!String(url).startsWith('https://github.com/')) return new Response('not a release host', {status: 404});
      if (String(url).endsWith('.json')) return new Response(bytes);
      return requests.filter(u => !u.endsWith('.json')).length === 1 ? new Response('unavailable', {status: 503}) : new Response(archive);
    };
    await first.check();
    assert(first.status().available && !first.status().needsShell, 'update was not offered');
    const staged = await first.stage();
    assert(staged.restart, 'restart was not offered');
    assert.equal(first.state.current, active.version, 'active changed before restart');
    assert.deepEqual(requests.map(u => u.endsWith('.json') ? 'manifest' : 'archive'),
                     ['manifest', 'manifest', 'archive', 'archive'], requests.join(' '));  // check(), then stage() looks again (the latest alias can move), then the archive: 503, then its second URL
    globalThis.fetch = realFetch;

    const restarted = new Payloads(root, activeFeeds, target, shell);   // a fresh launch
    await restarted.prepare();
    assert.equal(restarted.state.current, release.version, 'restart did not activate the new release');
    const tree = path.join(root, release.version), prior = path.join(root, active.version);

    // The signed bytes are the commit: core lock, ACP table and bridge, Parakeet library and licenses.
    const lock = execFileSync('git', ['-C', repo, 'show', `${commit}:engine/fire_engine/boxes/locks/desktop/${target}/core.txt`]);
    assert.equal(sha(await fs.readFile(path.join(tree, 'engine/requirements.lock'))), sha(lock), 'core lock differs from the commit');
    for (const f of ['engine/connections/acp/agents.json', 'engine/connections/acp/bridge.pyc', 'engine/fire_engine/cli_launch.pyc']) {
      assert(await exists(path.join(tree, f)), `${f} missing`);
    }
    const table = JSON.parse(execFileSync('git', ['-C', repo, 'show', `${commit}:engine/connections/acp/agents.json`]));
    assert.equal(sha(await fs.readFile(path.join(tree, 'engine/connections/acp/agents.json'))),
                 sha(execFileSync('git', ['-C', repo, 'show', `${commit}:engine/connections/acp/agents.json`])), 'agents.json differs from the commit');
    const pins = JSON.parse(execFileSync('git', ['-C', repo, 'show', `${commit}:apps/desktop/scripts/parakeet-pins.json`]))[target];
    for (const [f, want] of Object.entries(pins)) {
      assert.equal(sha(await fs.readFile(path.join(tree, 'engine/native', f))), want, `${f} is not the one the commit names`);
    }
    for (const f of ['PARAKEET-LICENSE', 'GGML-LICENSE']) {
      const expected = await fs.readFile(path.join(nativeRoot, target, f));
      assert.equal(sha(await fs.readFile(path.join(tree, 'engine/native', f))), sha(expected), `${f} differs from the signed previous release`);
      assert.equal(sha(await fs.readFile(path.join(prior, 'engine/native', f))), sha(expected), `${f} differs in the previous release`);
    }
    // Damaged archive rejected.
    const bad = Buffer.from(archive); bad[0] ^= 1;
    await assert.rejects(require(payloadFile).install(root, release, bad), /digest/);
    const count = Array.isArray(table) ? table.length : Object.keys(table.agents || table).length;
    console.log(`${target} shell ${shell} verified manifest and archive signatures, size, digest, compatibility, the manifest from GitHub, and the archive after a 503 from its second GitHub URL. ` +
      `Active stayed ${active.sequence} until simulated restart then switched to ${release.sequence} ${release.version}; core lock matches the commit; ` +
      `Parakeet libraries match the commit, their licenses the previous signed release; ACP bridge and agents.json (${count} entries) packaged.`);
  } finally {
    globalThis.fetch = realFetch;
    await fs.rm(root, {recursive: true, force: true});
  }
})().catch(e => { console.error('FAIL:', e.stack || e); process.exit(1); });
