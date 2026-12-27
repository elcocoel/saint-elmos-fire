// Every app Fire can show anywhere has its own logo, offered in setup or not. The answers are each connection's own (features.json, places.logo), and here
// they are held against what AgentIcon draws; engine/tests/test_app_places.py holds the other places, and lets no app
// through with a letter.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { AgentIcon, agentIconKind, agentIconName } from '../src/orca/components/agent/AgentIcon';

const FOLDER = new URL('../../../engine/connections/', import.meta.url);
const read = (path: string) => JSON.parse(readFileSync(new URL(path, FOLDER), 'utf8'));
const shared = read('acp/features.json');
const rows: { id: string; name: string; bridge?: string; verified: boolean }[] = read('acp/agents.json').agents;

/** app -> does its features.json say it has its logo. A folder of its own, or a row users can see on the shared bridge. */
const said = new Map<string, boolean>();
for (const folder of readdirSync(FOLDER)) {
  if (folder === 'acp' || !existsSync(new URL(`${folder}/bridge.py`, FOLDER))) continue;
  said.set(rows.find((row) => row.bridge === folder)?.id ?? folder, read(`${folder}/features.json`).places.yes.includes('logo'));
}
for (const row of rows) {
  if (!row.verified || said.has(row.id) || row.bridge) continue;
  said.set(row.id, (shared.apps[row.id]?.places ?? shared.places).yes.includes('logo'));
}

test('every connected app draws the logo its features.json says it has, and says so when it has one', () => {
  assert.ok(said.size > 5);
  for (const [app, logo] of said) {
    assert.equal(agentIconKind(app) !== 'letter', logo,
      `${app}: features.json says it ${logo ? 'has' : 'has no'} logo, and AgentIcon.tsx draws ${logo ? 'the letter ' + agentIconName(app).charAt(0) : 'one'}`);
  }
});

/** Every list of apps Fire shows from: the connections, Settings' Updates and the pages an app brings. */
const HOMES = new URL('../../saint-elmo-contract/world/homes/', import.meta.url);
const updates: { home: string }[] = JSON.parse(readFileSync(new URL('update-sources.json', HOMES), 'utf8')).apps;
const pages = readdirSync(HOMES, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
const shownAnywhere = [...new Set([...said.keys(), ...updates.map((row) => row.home), ...pages])].sort();

test('no app Fire can show anywhere is drawn with a letter, offered in setup or not', () => {
  assert.ok(updates.length > 5 && pages.length > 5);
  const letters = shownAnywhere.filter((app) => agentIconKind(app) === 'letter');
  assert.deepEqual(letters, [], `${letters.join(', ')}: drawn with a letter. Give it its makers' logo in AgentIcon.tsx`);
});

test('a logo is a file that is there', () => {
  for (const [app, logo] of said) {
    if (!logo || agentIconKind(app) !== 'favicon') continue;
    const src = String(AgentIcon({ agent: app }).props.src);
    const file = src.startsWith('/') ? new URL(`../../composer-voice/lift/public${src}`, import.meta.url) : new URL(src);
    assert.ok(existsSync(file), `${app}: ${src} is gone`);
  }
});
