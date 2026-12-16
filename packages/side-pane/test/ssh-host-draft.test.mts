import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectSshHostDraft, normalizeSshHostDraft } from '../src/ssh-host-draft';

const draft = { label: '', host: '', username: '', port: '22' };

test('pasted SSH destinations expose the parsed fields before save', () => {
  assert.deepEqual(normalizeSshHostDraft({ ...draft, host: 'deploy@build.invalid:2222' }),
    { ...draft, host: 'build.invalid', username: 'deploy', port: '2222' });
  assert.deepEqual(normalizeSshHostDraft({ ...draft, host: 'deploy@2001:db8::1' }),
    { ...draft, host: '2001:db8::1', username: 'deploy' });
  assert.deepEqual(normalizeSshHostDraft({ ...draft, host: 'ssh://build%2Duser@[2001:db8::1]:2200/' }),
    { ...draft, host: '2001:db8::1', username: 'build-user', port: '2200' });
});

test('explicit username and port win when a destination is pasted', () => {
  const pasted = { ...draft, host: 'deploy@build.invalid:2222', username: 'operator', port: '2201' };
  assert.deepEqual(normalizeSshHostDraft(pasted), { ...pasted, host: 'build.invalid' });
  assert.deepEqual(inspectSshHostDraft(pasted, 'build-alias'),
    { ...pasted, host: 'build.invalid', label: 'operator@build.invalid' });
});

test('blank labels use username and host, then the saved alias', () => {
  assert.equal(inspectSshHostDraft({ ...draft, host: 'deploy@build.invalid:2222' }, 'build-alias')?.label,
    'deploy@build.invalid');
  assert.equal(inspectSshHostDraft({ ...draft, host: 'build.invalid' }, 'build-alias')?.label, 'build-alias');
  assert.equal(inspectSshHostDraft({ ...draft, host: 'build.invalid' })?.label, 'build.invalid');
});

test('out-of-range ports remain in the host field and are refused on save', () => {
  for (const host of ['deploy@build.invalid:65536', 'ssh://deploy@build.invalid:65536', '[2001:db8::1]:0']) {
    const pasted = { ...draft, host };
    assert.equal(normalizeSshHostDraft(pasted), pasted);
    assert.equal(inspectSshHostDraft(pasted), null);
  }
  assert.equal(inspectSshHostDraft({ ...draft, host: 'build.invalid', port: '' }), null);
});
