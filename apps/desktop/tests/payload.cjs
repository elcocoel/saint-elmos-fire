const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {Payloads,compatible,readManifest,install} = require('../payload.cjs');

test('minimum shell uses numeric components', () => {
  assert(compatible({minimumShell:'0.1.0'},'0.1'));
  assert(!compatible({minimumShell:'0.1.1'},'0.1'));
  assert(compatible({minimumShell:'0.9'},'0.10'));
});

test('signed seed, target, tamper checks, staged activation and last-good recovery', async () => {
  const target = 'win-x64';
  const feed = path.join(process.env.FIRE_TEST_FEEDS, target);
  const bytes = await fs.readFile(path.join(feed,'manifest-win-x64.json'));
  const m = readManifest(bytes,target);
  assert.throws(() => readManifest(bytes,'linux-x64'));
  const modified = JSON.parse(bytes);
  modified.content = Buffer.from(JSON.stringify({...m,minimumShell:'0'})).toString('base64');
  assert.throws(() => readManifest(JSON.stringify(modified),target));
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'fire-feed-'));
  try {
    const store = new Payloads(temp,feed,target,'0.1.0');
    await store.prepare();
    const archive = await fs.readFile(path.join(feed,store.filename(m)));
    archive[0] ^= 1;
    await assert.rejects(install(temp,m,archive), /digest/);
    await store.painted();
    assert.equal(store.state.good,m.version);
    const candidate = '1'.repeat(40);
    await Promise.all([store.save({staged:candidate}),store.save({sequence:m.sequence+1})]);
    await store.prepare();
    assert.equal(store.state.current,candidate);
    assert(await store.rollback());
    assert.equal(store.state.current,m.version);
    assert.equal(store.state.sequence,m.sequence, 'lowered until the version returned to works');
    await store.painted();
    assert.equal(store.state.sequence,m.sequence+1, 'then the version left behind is blocked');
    assert(!await store.rollback());
  } finally {
    await fs.rm(temp,{recursive:true,force:true});
  }
});

test('updates come from GitHub only, and a damaged download is retried before staging', async () => {
  const {FEEDS} = require('../payload.cjs');
  assert.deepEqual(FEEDS, ['https://github.com/elcocoel/fire-releases/releases/latest/download/']);
  const target = 'linux-x64';
  const feed = path.join(process.env.FIRE_TEST_FEEDS, target);
  const bytes = await fs.readFile(path.join(feed,'manifest-linux-x64.json'));
  const release = readManifest(bytes,target);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'fire-update-'));
  const store = new Payloads(temp,feed,target,'0.1.0');
  const archive = await fs.readFile(path.join(feed,store.filename(release)));
  const previous = 'a'.repeat(40);
  const fetch = globalThis.fetch;
  const requests = [];
  try {
    await store.save({good:previous,current:previous,sequence:release.sequence-1});
    globalThis.fetch = async url => {
      requests.push(url);
      if (url.endsWith('.json')) return url.startsWith(FEEDS[0]) ? new Response(bytes) : new Response('', {status: 404});
      const tries = requests.filter(u => !u.endsWith('.json')).length;
      return new Response(tries === 1 ? archive.subarray(1) : archive);   // the first copy is damaged
    };
    await store.check();
    assert(store.status().available);
    const result = await store.stage();
    assert(result.restart);
    assert.equal(store.state.current,previous);
    assert.equal(store.state.staged,release.version);
    await store.prepare();
    assert.equal(store.state.current,release.version);
    assert(await store.rollback());
    assert.equal(store.state.current,previous);
    // The feed twice (staging looks again before it downloads), then the manifest's two archive URLs in order.
    assert.deepEqual(requests, [FEEDS[0] + 'fire-manifest-linux-x64.json', FEEDS[0] + 'fire-manifest-linux-x64.json', ...release.archives]);
  } finally {
    globalThis.fetch = fetch;
    await fs.rm(temp,{recursive:true,force:true});
  }
});

// One behaviour: every launch starts on the newest signed payload, downloaded under the splash with its
// share shown; a first launch keeps the app's own payload to go back to; with no network, or nothing newer, it starts
// on what it has.
const NEWER = process.env.FIRE_TEST_NEWER_FEED;
function serve(feedDir, {down = false} = {}) {
  const requests = [];
  globalThis.fetch = async url => {
    requests.push(url);
    if (down) throw Error('offline');
    const name = url.endsWith('.json') ? 'manifest-linux-x64.json' : path.basename(new URL(url).pathname);
    try { return new Response(await fs.readFile(path.join(feedDir, name))); }
    catch { return new Response('', {status: 404}); }
  };
  return requests;
}

test('a launch starts on the newest payload, and a first one keeps the app\'s own to go back to', {skip: !NEWER}, async () => {
  const target = 'linux-x64';
  const seed = path.join(process.env.FIRE_TEST_FEEDS, target);
  const own = readManifest(await fs.readFile(path.join(seed,'manifest-linux-x64.json')),target);
  const newest = readManifest(await fs.readFile(path.join(NEWER,'manifest-linux-x64.json')),target);
  assert(newest.sequence > own.sequence);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'fire-first-'));
  const fetch = globalThis.fetch;
  try {
    serve(NEWER);
    const store = new Payloads(temp,seed,target,'0.1.0',['https://feed.invalid/']);
    const shares = [];
    assert(await store.prepareNewest(share => shares.push(share)));
    assert.equal(shares.at(-1),1, 'the download\'s share reached the splash');
    await store.prepare();
    assert.equal(store.state.current,newest.version);
    assert.equal(store.state.previous,own.version);
    assert.equal(store.state.staged,null);
    assert(!await store.prepareNewest(), 'nothing newer: the launch goes on with what it has');
    // L3: the first paint keeps the app's own payload to go back to.
    await store.painted();
    assert.equal(store.state.good,newest.version);
    assert.equal(store.state.previous,own.version);
    // The newest fails three times: back to the app's own payload. Once that one works, the failed one is blocked.
    assert(await store.rollback());
    assert.equal(store.state.current,own.version);
    await store.check();
    assert.equal(store.status().available,false, 'R2: not offered while its blame is pending');
    await store.clearBlame();  // the version returned to failed too (machine fault): offered again
    await store.check();
    assert.equal(store.status().available,true);
    await store.save({blame: newest.sequence});  // back to the pending blame, and the version returned to works
    await store.painted();
    await store.check();
    assert.equal(store.status().available,false);
    await store.prepare();
    assert.equal(store.state.current,own.version, 'the app\'s own older payload does not undo the return');
  } finally {
    globalThis.fetch = fetch;
    await fs.rm(temp,{recursive:true,force:true});
  }
});

test('a launch keeps the app\'s own payload when the feed is down or no newer', async () => {
  const target = 'linux-x64';
  const seed = path.join(process.env.FIRE_TEST_FEEDS, target);
  const own = readManifest(await fs.readFile(path.join(seed,'manifest-linux-x64.json')),target);
  const fetch = globalThis.fetch;
  for (const [name, options, feed] of [['down',{down:true},seed],['same',{},seed]]) {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(),'fire-first-' + name + '-'));
    try {
      serve(feed, options);
      const store = new Payloads(temp,seed,target,'0.1.0',['https://feed.invalid/']);
      assert(!await store.prepareNewest(), name);
      await store.prepare();
      assert.equal(store.state.current,own.version, name);
    } finally {
      globalThis.fetch = fetch;
      await fs.rm(temp,{recursive:true,force:true});
    }
  }
});

test('two callers of stage() share one download, and a staged release is not offered again', {skip: !NEWER}, async () => {
  const target = 'linux-x64';
  const seed = path.join(process.env.FIRE_TEST_FEEDS, target);
  const newest = readManifest(await fs.readFile(path.join(NEWER,'manifest-linux-x64.json')),target);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'fire-share-'));
  const fetch = globalThis.fetch;
  try {
    const store = new Payloads(temp,seed,target,'0.1.0',['https://feed.invalid/']);
    await store.prepare();
    const requests = serve(NEWER);
    await store.check();
    assert(store.status().available);
    const [a, b] = await Promise.all([store.stage(), store.stage()]);
    assert(a.restart && b.restart && !a.available);
    assert.equal(requests.filter(url => url.endsWith('.tar.gz')).length,1);
    assert.equal(store.state.staged,newest.version);
    await store.check();
    assert.equal(store.status().available,false);
  } finally {
    globalThis.fetch = fetch;
    await fs.rm(temp,{recursive:true,force:true});
  }
});

test('a setup that only lacked a connection never skips a release for good (M2)', {skip: !NEWER}, async () => {
  const target = 'linux-x64';
  const seed = path.join(process.env.FIRE_TEST_FEEDS, target);
  const own = readManifest(await fs.readFile(path.join(seed,'manifest-linux-x64.json')),target);
  const newest = readManifest(await fs.readFile(path.join(NEWER,'manifest-linux-x64.json')),target);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'fire-blip-'));
  const fetch = globalThis.fetch;
  try {
    serve(NEWER);
    const store = new Payloads(temp,seed,target,'0.1.0',['https://feed.invalid/']);
    assert(await store.prepareNewest());
    await store.prepare();
    assert.equal(store.state.current,newest.version);
    // Setup exits 78 three times: back to the app's own payload, without blame.
    assert(await store.rollback({reject: false}));
    assert.equal(store.state.current,own.version);
    await store.painted();
    await store.check();
    assert(store.status().available, 'offered again');
    await store.stage();
    await store.prepare();
    assert.equal(store.state.current,newest.version, 'and taken at the next launch');
    // Setup failures that happened online are counted per version, launch by launch.
    assert.equal(await store.countSetupFailure(newest.version),1);
    assert.equal(await store.countSetupFailure(newest.version),2);
    assert.equal(await store.countSetupFailure(own.version),1);
    // R3: the version running works through probation: its count is cleared, the others stay.
    await store.painted();
    assert.equal(store.state.setupFailures[newest.version],undefined);
    assert.equal(store.state.setupFailures[own.version],1);
  } finally {
    globalThis.fetch = fetch;
    await fs.rm(temp,{recursive:true,force:true});
  }
});

test('when every version fails here, nothing is blocked (H2)', async () => {
  const target = 'win-x64';
  const feed = path.join(process.env.FIRE_TEST_FEEDS, target);
  const m = readManifest(await fs.readFile(path.join(feed,'manifest-win-x64.json')),target);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'fire-every-'));
  try {
    const store = new Payloads(temp,feed,target,'0.1.0');
    await store.prepare();
    await store.painted();
    const candidate = '2'.repeat(40);
    await store.save({staged: candidate, sequence: m.sequence + 1, sequences: store.known({version: candidate, sequence: m.sequence + 1})});
    await store.prepare();
    assert(await store.rollback());
    // The version returned to fails too: it never paints, so the candidate stays unblocked for a later try.
    assert.equal(store.state.sequence,m.sequence);
    assert.equal(store.state.blame,m.sequence + 1);
    // R2: its streak ends on the dialog, and the pending blame goes; a later paint (Try again, a relaunch) blames nobody.
    await store.clearBlame();
    await store.painted();
    assert.equal(store.state.sequence,m.sequence);
    assert.equal(store.state.blame,null);
  } finally {
    await fs.rm(temp,{recursive:true,force:true});
  }
});
