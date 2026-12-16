import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

/**
 * The Highlander boundary (ADR-0018 / ADR-0109): this package is the one
 * neutral web VOICE runtime. It must stay React-free, UI-free and door-free —
 * no door path, no product topology, no widget/UI package, no generated door
 * artifact may be imported here. And it must stay neutral: the runtime and
 * selection authority may not learn product conversation kinds.
 */

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) yield* walk(full);
    else if (full.endsWith('.ts')) yield full;
  }
}

const FORBIDDEN_IMPORTS = [
  /from\s+['"]react['"]/,
  /from\s+['"]react-dom/,
  /from\s+['"]next[/'"]/,
  /from\s+['"]@clerk\//,
  /from\s+['"]@\//,
  /from\s+['"]@saint-elmo\//,
];

test('voice-web imports nothing from React, doors, or sibling packages', () => {
  for (const file of walk(src)) {
    const source = readFileSync(file, 'utf8');
    for (const forbidden of FORBIDDEN_IMPORTS) {
      assert.doesNotMatch(
        source,
        forbidden,
        `${path.relative(src, file)} must not import ${forbidden}`,
      );
    }
  }
});

test('the whole package is neutral about product topology — code AND comments', () => {
  // Comments are not exempt: a product word in a shared comment is the seed
  // of a product branch. Wire literals are the wire's own vocabulary and are
  // not product topology.
  const FORBIDDEN_WORDS = [
    /\brooms?\b/i,
    /\bagents?\b/i,
    /\bfire\b/i,
    /\bcouncils?\b/i,
    /\bboardrooms?\b/i,
    /\bparticipants?\b/i,
    /\bbeats?\b/i,
  ];
  for (const file of walk(src)) {
    const source = readFileSync(file, 'utf8');
    for (const word of FORBIDDEN_WORDS) {
      assert.doesNotMatch(
        source,
        word,
        `${path.relative(src, file)} must not know product vocabulary ${word}`,
      );
    }
  }
});

test('exactly ONE module owns the capture lifecycle', () => {
  // The stop-corrected law: one executable capture/lifecycle implementation.
  // Only conversation-session may claim the mic, hold barge state, or drive
  // attach/detach/start/stop policy. A second lifecycle owner is a defect,
  // wherever it lives in this package.
  const owners = { acquire: [], claim: [], barge: [], helpers: [] };
  for (const file of walk(src)) {
    const name = path.relative(src, file);
    if (name === 'mic-bus.ts' || name === 'capture-utils.ts') continue; // the definitions
    const source = readFileSync(file, 'utf8');
    if (/\bacquireMic\(/.test(source)) owners.acquire.push(name);
    if (/\bclaimMicTarget\(/.test(source)) owners.claim.push(name);
    if (/BARGE_IN_/.test(source)) owners.barge.push(name);
    if (/function f32ToB64\(/.test(source)) owners.helpers.push(name);
  }
  assert.deepEqual(owners.acquire, ['conversation-session.ts'], 'one mic acquirer');
  assert.deepEqual(owners.claim, ['conversation-session.ts'], 'one mic-route claimant');
  assert.deepEqual(owners.barge, ['conversation-session.ts'], 'one barge-in implementation');
  assert.deepEqual(owners.helpers, [], 'frame helpers live only in capture-utils');
});

test('exactly ONE module owns the posture control plane', () => {
  // The same law one plane up (ADR-0109 §4): the named voice mode, its live
  // transition, the Push-to-Talk hold and where an accepted utterance goes
  // exist ONCE. A second holder — here or in any door — is what let a group
  // conversation quietly run a narrower instrument than an ordinary one.
  const owners = { hold: [], transition: [], modes: [] };
  for (const file of walk(src)) {
    const name = path.relative(src, file);
    const source = readFileSync(file, 'utf8');
    if (/\bheld = (?:true|false)\b/.test(source)) owners.hold.push(name);
    if (/micAttachAllowed\s*[:(]/.test(source)) owners.transition.push(name);
    if (name !== 'conversation-voice-controls.ts' && /conversationVoiceModes\(/.test(source)) {
      owners.modes.push(name);
    }
  }
  assert.deepEqual(owners.hold, ['conversation-voice-controls.ts'], 'one hold');
  assert.deepEqual(owners.transition, ['conversation-voice-controls.ts'], 'one route gate');
  assert.deepEqual(owners.modes, [], 'the offerable postures are derived in one place');
});

test('exactly ONE module owns the recognized-speech → committed-utterance boundary', () => {
  // The transaction is an internal of the control plane, not a package export:
  // anything that could construct its own would be a second answer to "is this
  // a turn yet", which is the exact drift that let one wire dispatch behind a
  // hold while the other withheld.
  const importers = [];
  for (const file of walk(src)) {
    const name = path.relative(src, file);
    if (name === 'utterance-transaction.ts') continue;
    if (/utterance-transaction/.test(readFileSync(file, 'utf8'))) importers.push(name);
  }
  assert.deepEqual(importers, ['conversation-voice-controls.ts'], 'one owner');
  assert.doesNotMatch(
    readFileSync(path.join(src, 'index.ts'), 'utf8'),
    /utterance-transaction/,
    'the transaction is reached through the control plane, never constructed beside it',
  );
});

test('a capability fact is the only way to behave differently', () => {
  // No module may branch on WHICH protocol it is talking to. The session and
  // the control plane read resolved facts; a name-check would be a second
  // policy hiding inside the one implementation.
  for (const file of walk(src)) {
    const name = path.relative(src, file);
    if (name.startsWith('destinations/')) continue; // a wire may name itself
    const source = readFileSync(file, 'utf8');
    assert.doesNotMatch(
      source,
      /transcribeWireAdapter|wire\s*===|wire\?\.\w+\s*===/,
      `${name} must degrade against a typed capability, never against a wire's identity`,
    );
  }
});

test('wire adapters are mechanical — no audio policy, no lifecycle state', () => {
  const destinations = path.join(src, 'destinations');
  for (const file of walk(destinations)) {
    const source = readFileSync(file, 'utf8');
    for (const forbidden of [
      /acquireMic|releaseMic|claimMicTarget|addMicConsumer/,
      /enqueue|dropFloor|grantFloor|isFloorHolder|GainNode|AudioContext/,
      /BARGE_IN|rolling|preRoll|rms\(/i,
      /attachMic|detachMic|abortMic/,
    ]) {
      assert.doesNotMatch(
        source,
        forbidden,
        `${path.relative(src, file)} must stay a mechanical wire translation (${forbidden})`,
      );
    }
  }
});
