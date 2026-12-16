// The turn bar's wall-clock time (Fire) and Orca's quiet bot answers (NO_REPLY), Orca v1.4.301
// src/shared/bot-quiet-result.ts and native-chat-quiet-turns.ts.
import assert from 'node:assert/strict';
import test from 'node:test';

import { formatTurnClock, selectTurnBars } from '../src/orca/shared/native-chat-turn-status.ts';
import { isQuietBotResult, quietBotAnswer, stripQuietBotMarker } from '../src/orca/shared/bot-quiet-result.ts';
import type { ItemView } from '@elmo/orca-client/companion-api.ts';

const at = (y: number, mo: number, d: number, h: number, mi: number) => new Date(y, mo - 1, d, h, mi).getTime();
const NOW = at(2026, 12, 10, 18, 0); // a Thursday

test('the turn clock: the time today, the weekday within a week, the date before that', () => {
  assert.equal(formatTurnClock(at(2026, 12, 10, 14, 32), NOW, 'en-GB').text, '14:32');
  assert.equal(formatTurnClock(at(2026, 12, 10, 14, 32), NOW, 'en-US').text, '2:32 PM');
  assert.equal(formatTurnClock(at(2026, 12, 8, 14, 32), NOW, 'en-GB').text, 'Tue 14:32');
  assert.equal(formatTurnClock(at(2026, 12, 9, 23, 59), NOW, 'en-GB').text, 'Wed 23:59');
  assert.equal(formatTurnClock(at(2026, 12, 4, 9, 5), NOW, 'en-GB').text, 'Fri 9:05');
  assert.equal(formatTurnClock(at(2026, 12, 3, 9, 5), NOW, 'en-GB').text, '3 Dec');
  assert.equal(formatTurnClock(at(2026, 12, 3, 9, 5), NOW, 'en-US').text, 'Dec 3');
  assert.equal(formatTurnClock(at(2025, 12, 3, 9, 5), NOW, 'en-US').text, 'Dec 3, 2025');
});

test('the turn clock: hover says the whole date and time; dateTime is exact', () => {
  const clock = formatTurnClock(at(2026, 12, 8, 14, 32), NOW, 'en-GB');
  assert.match(clock.title, /Tuesday.*8 December 2026.*14:32/);
  assert.equal(clock.iso, new Date(at(2026, 12, 8, 14, 32)).toISOString());
});

const turn = (itemId: string, body: Record<string, unknown>, sequence: number): ItemView =>
  ({ itemId, kind: 'turn', sequence, orca: { body: { kind: 'turn', ...body } } }) as unknown as ItemView;

test('the bar shows when a settled reply finished and when a working turn started', () => {
  const bars = selectTurnBars([
    turn('t1', { state: 'completed', startedAt: 1_000, completedAt: 61_000 }, 1),
    turn('t2', { state: 'running', startedAt: 90_000 }, 2),
    turn('t3', { state: 'completed', startedAt: 100_000 }, 3),
  ]);
  assert.equal(bars.get('t1')!.clockAt, 61_000);
  assert.equal(bars.get('t2')!.clockAt, 90_000);
  // A settled turn whose end was never observed shows no time.
  assert.equal(bars.get('t3')!.clockAt, null);
});

test('NO_REPLY: the whole marker, with dressing or a glued token, is quiet; prose and identifiers are not', () => {
  for (const quiet of ['NO_REPLY', '  NO_REPLY\n', '**NO_REPLY**', '`NO_REPLY`', 'NO_REPLY.', 'NO_REPLYgm']) {
    assert.equal(isQuietBotResult(quiet), true, quiet);
  }
  for (const words of ['NO_REPLY_TOKEN', 'NO_REPLY because nothing changed', 'Done.', '']) {
    assert.equal(isQuietBotResult(words), false, words);
  }
});

test('NO_REPLY: mixed words lose the marker; streaming holds back what could still become it', () => {
  assert.equal(stripQuietBotMarker('All set.\n\nNO_REPLY'), 'All set.');
  assert.equal(stripQuietBotMarker('NO_REPLY\nThe shortlist is ready.'), 'The shortlist is ready.');
  assert.equal(stripQuietBotMarker('All set. NO_REPLY'), 'All set.');
  assert.deepEqual(quietBotAnswer('NO_REPLY', { streaming: false }), { quiet: true, words: '' });
  assert.deepEqual(quietBotAnswer('Done.\nNO_REP', { streaming: true }), { quiet: false, words: 'Done.' });
  assert.deepEqual(quietBotAnswer('NO_', { streaming: true }), { quiet: false, words: '' });
  assert.deepEqual(quietBotAnswer('Done.', { streaming: false }), { quiet: false, words: 'Done.' });
});
