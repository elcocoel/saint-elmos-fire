// A queued automation run as Fire draws it, against Orca 1.4.309's own projection
// (packages/orca-chat/lift/src/shared/agent-session/view/structured-agent-session-queued-cards.ts, lifted verbatim):
// the same line, `automationRun`, `notEditable` and `command` on the same queue; and the card offers no Edit for it.
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { QueuedMessage } from '@elmo/orca-client/companion-api.ts';
import { projectQueuedMessageCards as orcaProjectQueuedMessageCards } from '../../orca-chat/lift/src/shared/agent-session/view/structured-agent-session-queued-cards.ts';
import { projectQueuedMessageCards, queuedMessageCardLine } from '../src/orca/shared/queued-cards.ts';
import { queuedMessageCardLine as orcaQueuedMessageCardLine } from '../../orca-chat/lift/src/shared/agent-session/view/structured-agent-session-queued-cards.ts';
import { OrcaQueuedMessageCard } from '../src/orca/components/native-chat/queue/OrcaQueuedMessageCard.tsx';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const run = (name: string, extra: Record<string, unknown> = {}) => ({
  runId: 'run-1',
  automation: { id: 'auto-1', name },
  trigger: 'scheduled',
  instructionsLength: 12,
  ...extra,
});

const message = (messageId: string, position: number, body: Record<string, unknown>, extra: Partial<QueuedMessage> = {}): QueuedMessage => ({
  messageId,
  position,
  state: 'waiting',
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Sum up the day. Event: a push to main.' }], ...body },
  ...extra,
});

const QUEUE: QueuedMessage[] = [
  message('auto', 1, { origin: 'automation-run', automationRun: run('Daily summary') }),
  message('event', 2, { origin: 'automation-run', automationRun: run('PR watcher', { trigger: 'event', event: { source: 'github', event: 'pull_request.opened', occurredAt: 1 } }) }),
  // Malformed runs are no run: Orca reads anything it can't parse as the plain message.
  message('broken', 3, { origin: 'automation-run', automationRun: { runId: '', automation: { id: 'x', name: 'Bad' } } }),
  // An automation-run origin is never editable, even when its record can't be read.
  message('no-record', 4, { origin: 'automation-run' }),
  message('command', 5, { blocks: [{ type: 'text', text: '/compact' }], command: { name: 'compact' } }),
  message('plain', 6, {}),
  message('image', 7, { blocks: [{ type: 'text', text: 'see' }, { type: 'image-ref', path: '/a.png', mediaType: 'image/png' }] }),
  message('skill', 8, { blocks: [{ type: 'text', text: 'go' }, { type: 'skill', name: 'review' }] }),
  message('returned', 9, { origin: 'automation-run', automationRun: run('Nightly') }, { state: 'returned', returnedReason: 'provider_cancelled_before_start' }),
];

const fields = (card: { messageId: string; displayText?: string; automationRun?: true; notEditable?: true; command?: true }) => ({
  messageId: card.messageId,
  displayText: card.displayText,
  automationRun: card.automationRun,
  notEditable: card.notEditable,
  command: card.command,
});

test('a queued automation run: Fire\'s card fields equal Orca\'s projection on the same queue', () => {
  for (const agentWorking of [true, false]) {
    const orca = orcaProjectQueuedMessageCards(QUEUE as never, [], { agentWorking });
    const fire = projectQueuedMessageCards(QUEUE, { agentWorking });
    assert.deepEqual(fire.map(fields), orca.map(fields));
    assert.deepEqual(fire.map(queuedMessageCardLine), orca.map((card) => orcaQueuedMessageCardLine(card)));
  }
  const fire = projectQueuedMessageCards(QUEUE, { agentWorking: true });
  const byId = new Map(fire.map((card) => [card.messageId, card]));
  assert.equal(byId.get('auto')?.displayText, 'Daily summary', 'the card reads as its automation');
  assert.equal(byId.get('auto')?.automationRun, true);
  assert.equal(byId.get('auto')?.notEditable, true, 'an automation\'s run is not the person\'s words');
  assert.equal(byId.get('broken')?.automationRun, undefined, 'a malformed record is no run');
  assert.equal(byId.get('no-record')?.notEditable, true);
  assert.equal(byId.get('plain')?.notEditable, undefined);
  assert.equal(byId.get('image')?.notEditable, undefined, 'an image an edit keeps');
  assert.equal(byId.get('skill')?.notEditable, true, 'a block an edit can\'t carry refuses');
});

function render(card: ReturnType<typeof projectQueuedMessageCards>[number]) {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <OrcaQueuedMessageCard card={card} showsSteerShortcut={false} agentWorking onSteer={() => {}} onDelete={() => {}} onEdit={() => {}} />,
      { createNodeMock: () => ({ getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }), scrollWidth: 0, clientWidth: 0, addEventListener() {}, removeEventListener() {} }) },
    );
  });
  return renderer;
}

test('the card: an automation run shows its automation\'s name and no Edit; a plain message keeps Edit', () => {
  const [auto, , , , , plain] = projectQueuedMessageCards(QUEUE, { agentWorking: true });
  const autoRow = render(auto);
  const line = autoRow.root.findAll((node: TestRenderer.ReactTestInstance) => typeof node.props.className === 'string' && node.props.className === 'fm-queue-card-line');
  assert.equal(line[0]?.props.children, 'Daily summary');
  assert.equal(autoRow.root.findAll((node: TestRenderer.ReactTestInstance) => node.type === 'button' && node.props['aria-label'] === 'More actions').length, 0);
  assert.equal(autoRow.root.findAll((node: TestRenderer.ReactTestInstance) => node.type === 'button' && node.props['aria-label'] === 'Delete').length, 1);
  autoRow.unmount();
  const plainRow = render(plain);
  assert.equal(plainRow.root.findAll((node: TestRenderer.ReactTestInstance) => node.type === 'button' && node.props['aria-label'] === 'More actions').length, 1);
  plainRow.unmount();
});
