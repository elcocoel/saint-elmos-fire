import assert from 'node:assert/strict';
import test from 'node:test';
import { boundStatusActions, boundStatusDetail, boundStatusReview, checkRunTime, elapsedTime, jobStepGroups, statusDayGrid, statusProviderUrl, statusRows, statusValue, type StatusDescription } from '../src/checks-and-status.ts';
import checks from '../../saint-elmo-contract/world/homes/orca/checks.json';

const description = checks as unknown as StatusDescription;

test('checks use the described severity order and keep distinct observations', () => {
  const items = statusRows(description, { reviewHead: 'abc', checks: [
    { name: 'Matrix', status: 'success', checkRunId: 1 },
    { name: 'Manual approval', status: 'action_required' },
    { name: 'Matrix', status: 'failure', checkRunId: 2, observedHeadSha: 'previous' },
    { name: 'Lint', status: 'queued' },
  ] });
  assert.deepEqual(items.map(row => row.status), ['action_required', 'failure', 'queued', 'success']);
  assert.equal(items[1].older, true);
  assert.equal(new Set(items.map(row => row.key)).size, items.length);
});

test('details require a discovered read, a matching reference and real row arguments', () => {
  const entity = { detailTarget: { home: 'orca', kind: 'githubRepository', id: 'repo' }, repo: 'id:repo' };
  const read = { name: 'github.prCheckDetails', family: 'github', target: 'githubRepository',
    effect: 'read', confirm: 'none', support: { state: 'supported' } } as const;
  const row = { name: 'Run', checkRunId: 91 };
  assert.equal(boundStatusDetail(description, [read], 'other', entity, row), undefined);
  assert.equal(boundStatusDetail(description, [{ ...read, effect: 'write' }], 'orca', entity, row), undefined);
  assert.equal(boundStatusDetail(description, [read], 'orca', entity, { name: 'Run' }), undefined);
  assert.equal(boundStatusDetail(description, [read], 'orca', entity, row)?.args.checkRunId, 91);
});

test('step groups use described outcomes and count steps without a conclusion', () => {
  const failed = { name: 'Build', status: 'completed', conclusion: 'failure' };
  const cancelled = { name: 'Tests', status: 'completed', conclusion: 'cancelled' };
  const succeeded = { name: 'Setup', status: 'completed', conclusion: 'success' };
  const skipped = { name: 'Upload', status: 'completed', conclusion: 'neutral' };
  const pending = { name: 'Deploy', status: 'queued' };
  const groups = jobStepGroups(description, { steps: [succeeded, failed, skipped, cancelled, pending] },
    { items: 'steps', title: 'name', status: 'status', conclusion: 'conclusion' });
  assert.deepEqual(groups, { failed: [failed, cancelled], succeeded: [succeeded], skipped: [skipped], pending: [pending], total: 5 });
});

test('measured values and elapsed time never infer an unavailable denominator or finish', () => {
  assert.deepEqual(statusValue({ used: 0, max: 512 }, { field: 'used', total: 'max', unit: 'MB' }),
    { value: 0, total: 512, text: '0 / 512 MB' });
  assert.equal(elapsedTime({ start: '2026-11-26T10:00:00Z' }, { started: 'start' }, Date.parse('2026-11-26T10:01:07Z'), true), '1m 7s');
  assert.equal(elapsedTime({ start: '2026-11-26T10:00:00Z' }, { started: 'start' }, 0, false), '');
});

test('the Orca chips follow the installed sidebar counts, including skipped and action required', () => {
  const rows = statusRows(description, { checks: ['success', 'failure', 'queued', 'action_required', 'skipped', 'cancelled', 'neutral']
    .map(status => ({ name: status, status })) });
  const totals = rows.reduce<Record<string, number>>((all, row) => {
    const key = description.vocabulary.statuses[row.status].total!;
    all[key] = (all[key] ?? 0) + 1;
    return all;
  }, {});
  assert.deepEqual(totals, { passing: 2, failing: 2, pending: 1, cancelled: 1, unresolved: 1 });
});

test('row time distinguishes a finished check from an active run without a finish time', () => {
  const now = Date.parse('2026-11-26T10:09:00Z');
  const fields = { started: 'started', finished: 'finished' };
  const row = { started: '2026-11-26T10:01:00Z', finished: '2026-11-26T10:01:46Z' };
  assert.equal(checkRunTime(row, fields, now, false), '46s · 7m ago');
  assert.equal(checkRunTime(row, fields, now, true), '8m');
  assert.equal(checkRunTime(row, fields, now - 7.5 * 60_000, true), '<1m');
  assert.equal(checkRunTime({ started: row.started }, fields, now, false), '');
});

test('review mutations require human confirmation and the provider repository', () => {
  const action = description.reviewControls?.autoMerge?.binding;
  const entity = { detailTarget: { home: 'orca', kind: 'githubRepository', id: 'repo' },
    repo: 'id:repo', reviewNumber: 42, prRepo: { owner: 'fork', repo: 'example' } };
  const command = { name: 'github.setPRAutoMerge', family: 'github', target: 'githubRepository',
    effect: 'write', confirm: 'human', support: { state: 'supported' } } as const;
  assert.equal(boundStatusReview(description, action, [{ ...command, confirm: 'none' }], 'orca', entity, 'write'), undefined);
  assert.equal(boundStatusReview(description, action, [command], 'orca', { ...entity, prRepo: undefined }, 'write'), undefined);
  const call = boundStatusReview(description, action, [command], 'orca', entity, 'write', { enabled: false });
  assert.deepEqual(call?.arguments, { repo: 'id:repo', prNumber: 42, prRepo: entity.prRepo, enabled: false });
});

const activityGrid = {
  field: 'activity', date: 'date', count: 'count', label: 'Activity', singular: 'step', plural: 'steps', less: 'Less', more: 'More',
};

test('an explicit year-to-date calendar fills inactive days and uses Monday-first weeks', () => {
  const grid = statusDayGrid({
    start: '2026-01-01', end: '2026-11-27', activity: [{date: '2026-11-27', count: 3}, {date: '2025-12-31', count: 99}],
  }, {...activityGrid, range: {start: 'start', end: 'end'}});
  assert.equal(grid?.days, 331);
  assert.equal(grid?.weeks.length, 48);
  assert.equal(grid?.weeks[0][3]?.key, '2026-01-01');
  assert.equal(grid?.weeks[12][0]?.count, 0);
  assert.equal(grid?.weeks.at(-1)?.[4]?.count, 3);
  assert.equal(grid?.total, 3);
  assert.equal(statusDayGrid({start: '2026-02-31', end: '2026-03-02'}, {...activityGrid, range: {start: 'start', end: 'end'}}), undefined);
});

test('the Copilot-style grid keeps its observed days and Sunday-first weeks', () => {
  const grid = statusDayGrid({activity: [{date: '2026-11-23', count: 4}, {date: '2026-11-27', count: 6}]}, activityGrid);
  assert.equal(grid?.days, 2);
  assert.equal(grid?.weeks[0][1]?.count, 4);
  assert.equal(grid?.weeks[0][2], undefined);
  assert.equal(grid?.weeks[0][5]?.count, 6);
  assert.equal(grid?.total, 10);
});

test('check actions use the selected workspace, provider, and current check status', () => {
  const entity = { workspace: 'child', state: 'ready', reviewNumber: 42, reviewHead: 'abc',
    repo: 'id:repo', detailTarget: { home: 'orca', kind: 'githubRepository', id: 'repo' },
    checks: [{ name: 'Build', key: 'failed-item', status: 'failure', workflowRunId: 88 }] };
  const commands = [
    { name: 'hostedReview.fixChecks', family: 'hostedReview', target: 'workspace' },
    { name: 'github.rerunPRChecks', family: 'github', target: 'githubRepository' },
  ].map(command => ({ ...command, effect: 'write' as const, confirm: 'human' as const, support: { state: 'supported' } as const }));
  const rows = statusRows(description, entity);
  const [fix] = boundStatusActions(description, commands, 'orca', entity, rows, 'detail');
  assert.equal(fix.prepare, undefined);
  const read = { ...commands[0], name: 'hostedReview.prepareCheckFix', effect: 'read' as const, confirm: 'none' as const };
  const [alternate] = boundStatusActions(description, [...commands, read], 'orca', entity, rows, 'detail');
  assert.equal(alternate.prepare?.action, read.name);
  assert.deepEqual(alternate.prepare?.arguments, fix.call?.arguments);
  assert.deepEqual(alternate.prepare?.target, fix.call?.target);
  assert.equal(fix.call?.target.id, 'child');
  assert.equal(fix.call?.arguments.checkKey, 'failed-item');
  const reruns = boundStatusActions(description, commands, 'orca', entity, rows, 'review');
  assert.deepEqual(reruns.map(({ call }) => call?.arguments.failedOnly), [true, false]);
  const pending = rows.map(row => ({ ...row, status: 'queued' }));
  assert.equal(boundStatusActions(description, commands, 'orca', entity, pending, 'failure').length, 0);
  assert.equal(boundStatusActions(description, commands, 'orca', { ...entity, stale: true }, rows, 'review').length, 0);
});

test('full details can choose a provider link without accepting active schemes or embedded credentials', () => {
  const valid = 'https://ci.example/jobs/42';
  assert.equal(statusProviderUrl('javascript:alert(1)', 'https://user:secret@ci.example', valid), valid);
  assert.equal(statusProviderUrl('/jobs/42'), undefined);
});
