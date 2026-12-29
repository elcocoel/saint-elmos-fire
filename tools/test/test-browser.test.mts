import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync, rmSync } from 'node:fs';
// @ts-expect-error plain .mjs module
import { launchTestBrowser } from '../../apps/fire/tests/e2e/test_browser.mjs';

// @ts-expect-error plain .mjs module
import { testBrowserOptions } from '../test-browser.mjs';

test('every script avoids installed browser selections', () => {
  const result = spawnSync('node', ['tools/check-generic.mjs'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('the normal check rejects an installed browser in a new script', () => {
  const fixture = `tools/test/.browser-policy-${process.pid}.mjs`;
  try {
    for (const channel of ['chrome', 'chrome-beta', 'msedge', 'msedge-dev']) {
      writeFileSync(fixture, `const options = ${JSON.stringify({ channel })};\n`);
      const result = spawnSync('node', ['tools/check-generic.mjs'], { encoding: 'utf8' });
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /bundled browser/i);
      assert.ok(result.stderr.includes(fixture), result.stderr);
    }
    writeFileSync(fixture, 'chromium.' + 'launch({ headless: true });\n');
    const bypass = spawnSync('node', ['tools/check-generic.mjs'], { encoding: 'utf8' });
    assert.equal(bypass.status, 1, bypass.stdout + bypass.stderr);
    assert.match(bypass.stderr, /bundled browser/i);
    writeFileSync(fixture, ['launch(', '  channel ' + '= "msedge"', ')'].join('\n'));
    const pythonStyle = spawnSync('node', ['tools/check-generic.mjs'], { encoding: 'utf8' });
    assert.equal(pythonStyle.status, 1, pythonStyle.stdout + pythonStyle.stderr);
    assert.match(pythonStyle.stderr, /bundled browser/i);
    const executablePath = '/Applications/' + 'Google Chrome.app/Contents/MacOS/Google Chrome';
    writeFileSync(fixture, `const options = ${JSON.stringify({ executablePath })};\n`);
    const result = spawnSync('node', ['tools/check-generic.mjs'], { encoding: 'utf8' });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /bundled browser/i);
  } finally { rmSync(fixture, { force: true }); }
});

test('an extensionless tool cannot select an installed browser', () => {
  const fixture = `tools/.browser-policy-${process.pid}`;
  try {
    const installedChannel = 'msedge';
    writeFileSync(fixture, `#!/usr/bin/env node\nconst options = ${JSON.stringify({ channel: installedChannel })};\n`);
    const result = spawnSync('node', ['tools/check-generic.mjs'], { encoding: 'utf8' });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /bundled browser/i);
  } finally { rmSync(fixture, { force: true }); }
});

test('the fake microphone helper refuses installed browser overrides before launch', async () => {
  const chromium = { launchServer() { throw new Error('unexpected launch'); } };
  const installedChannel = 'chrome';
  await assert.rejects(launchTestBrowser(chromium, { channel: installedChannel }), /bundled browser/i);
  const executablePath = '/Applications/' + 'Google Chrome.app/Contents/MacOS/Google Chrome';
  await assert.rejects(launchTestBrowser(chromium, { executablePath }), /bundled browser/i);
});


test('bundled Chromium remains headless and muted with fake microphone and GPU flags', () => {
  const args = ['--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=/tmp/silence.wav', '--disable-gpu'];
  const options = testBrowserOptions({ name: () => 'chromium' }, { args });
  assert.equal(options.headless, true);
  assert.deepEqual(options.args, [...args, '--disable-audio-output']);
  assert.equal(options.channel, undefined);
  assert.equal(options.executablePath, undefined);
  assert.equal(args.length, 3);
  assert.throws(() => testBrowserOptions({ name: () => 'chromium' }, { headless: false }), /bundled browser/i);
});

test('no page in Chromium reaches the real microphone or camera, whatever the script passes', () => {
  for (const options of [undefined, {}, { args: ['--disable-gpu'] }, { args: ['--use-fake-ui-for-media-stream'] }]) {
    const { args } = testBrowserOptions({ name: () => 'chromium' }, options);
    assert.equal(args.filter((flag: string) => flag === '--use-fake-device-for-media-stream').length, 1);
  }
});

test('WebKit retains its own backend without Chromium flags', () => {
  assert.deepEqual(testBrowserOptions({ name: () => 'webkit' }), { headless: true, args: [] });
});
