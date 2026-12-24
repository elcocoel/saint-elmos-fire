// One rule for where an app's pages stand (section-places.ts).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { HomeSection } from '@elmo/orca-client/homes';
import { sectionPlaces, sectionSettingsPage } from '../src/section-places.ts';

const page = (id: string, more: Partial<HomeSection> = {}): HomeSection => ({ id, label: id, icon: 'files', view: id, ...more });
const ids = (sections: readonly HomeSection[]) => sections.map(section => section.id);

test('each page stands where its app says, and one that can’t be used here stands last in its place', () => {
  const places = sectionPlaces([page('sessions', { view: 'workspace-tree' }), page('cloud', { unavailable: 'Not here.' }), page('jobs'),
    page('phone', { placement: 'right', unavailable: 'Not here.' }), page('diff', { placement: 'right' }), page('skills', { placement: 'settings' }),
    page('news', { placement: 'project-header' }), page('board', { placement: 'project-footer' }), page('stats', { placement: 'left' })], { settings: true });
  assert.deepEqual(ids(places.left), ['jobs', 'stats', 'cloud']);
  assert.deepEqual(ids(places.right), ['diff', 'phone']);
  assert.deepEqual(ids(places.settings), ['skills']);
  assert.equal(places.header?.id, 'news');
  assert.equal(places.footer?.id, 'board');
});

test('a search kept above the logos stands there alone, and is not lost from the strip', () => {
  const places = sectionPlaces([page('search', { placement: 'top' }), page('jobs')], { settings: true });
  assert.deepEqual([ids(places.top), ids(places.left)], [['search'], ['jobs']]);
});

test('the chat panel has no button, its filter does', () => {
  const lists = [page('sessions', { view: 'workspace-tree' }), page('projects', { view: 'workspace-tree' }), page('search', { view: 'workspace-tree', filter: true })];
  assert.deepEqual(ids(sectionPlaces(lists, { settings: true }).left), ['search']);
  assert.deepEqual(ids(sectionPlaces([lists[2]], { settings: true }).left), ['search']);
});

test('a window without Settings keeps those pages on the left strip: none is lost', () => {
  const places = sectionPlaces([page('jobs'), page('skills', { placement: 'settings' })], { settings: false });
  assert.deepEqual(ids(places.left), ['jobs', 'skills']);
  assert.deepEqual(places.settings, []);
});

test('forty pages of an app nobody knows: each has one place', () => {
  const kinds = [undefined, 'right', 'settings'] as const;
  const many = Array.from({ length: 40 }, (_, n) => page('p' + n, { placement: kinds[n % 3] }));
  const places = sectionPlaces(many, { settings: true });
  assert.deepEqual([...ids(places.left), ...ids(places.right), ...ids(places.settings)].sort(), ids(many).sort());
});

test('the rule names no app', () => {
  const source = readFileSync(new URL('../src/section-places.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /['"`](?:orca|claude|claude-code|codex|copilot|gemini|hermes|nod|opencode|pi|cursor)['"`]/);
  assert.equal(sectionSettingsPage('app', 'skills'), 'app:app:@section-skills');
});
