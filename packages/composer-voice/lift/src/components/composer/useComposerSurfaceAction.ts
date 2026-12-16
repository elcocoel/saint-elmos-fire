// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

import { useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import type { useSwitchBoardVM } from '../../viewmodels/useSwitchBoardVM';
import { surfaceActions } from '../../lib/surface/actions';

type ComposerBinding = Pick<ReturnType<typeof useSwitchBoardVM>,
  'selectedEndpoint' | 'submissionSession' | 'submissionRealm' | 'creationReady' | 'selectedDraft' | 'setSelectedDraft'>;

/** Uses the same draft owner as typing; no submit and no permission interpretation. */
export function useComposerSurfaceAction(vm: ComposerBinding) {
  const latest = useRef(vm);
  latest.current = vm;
  useLayoutEffect(() => {
    if (!vm.creationReady || !vm.submissionSession) return;
    const endpoint = vm.selectedEndpoint;
    const conversation = vm.submissionSession;
    const realm = vm.submissionRealm;
    const unregisterRead = surfaceActions.register(endpoint, conversation, {
      name: 'composer.readDraft',
      description: 'Read the current unsent composer text before editing it.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      run() {
        const current = latest.current;
        if (!current.creationReady || current.selectedEndpoint !== endpoint
          || current.submissionSession !== conversation || current.submissionRealm !== realm) {
          return { ok: false, code: 'surface_unavailable', message: 'The composer moved to another conversation.' };
        }
        return { ok: true, code: 'ok', message: '', result: { text: current.selectedDraft.value, sent: false } };
      },
    });
    const unregisterWrite = surfaceActions.register(endpoint, conversation, {
      name: 'composer.setDraft',
      description: 'Set an unsent composer draft. Supply expectedText to preserve intervening user edits. Attachments are retained. Returns the observed text; does not send a message.',
      inputSchema: {
        type: 'object', required: ['text', 'expectedText'], additionalProperties: false,
        properties: { text: { type: 'string' }, expectedText: { type: 'string' } },
      },
      run(args) {
        const current = latest.current;
        if (!current.creationReady || current.selectedEndpoint !== endpoint
          || current.submissionSession !== conversation || current.submissionRealm !== realm) {
          return { ok: false, code: 'surface_unavailable', message: 'The composer moved to another conversation.' };
        }
        if (typeof args.text !== 'string' || typeof args.expectedText !== 'string') {
          return { ok: false, code: 'invalid_arguments', message: 'text and expectedText must be strings.' };
        }
        if (current.selectedDraft.pendingSubmission) return { ok: false, code: 'draft_busy', message: 'The composer has a pending submission.' };
        if (current.selectedDraft.value !== args.expectedText) return {
          ok: false, code: 'draft_changed', message: 'The current draft differs from expectedText; no edit was made.',
          result: { text: current.selectedDraft.value },
        };
        const text = args.text;
        flushSync(() => current.setSelectedDraft(draft =>
          draft.value === args.expectedText && !draft.pendingSubmission ? { ...draft, value: text } : draft));
        const observed = latest.current.selectedDraft.value;
        return observed === text
          ? { ok: true, code: 'ok', message: '', result: { text: observed, sent: false } }
          : { ok: false, code: 'draft_not_applied', message: 'The draft owner did not apply the requested text.' };
      },
    });
    return () => { unregisterRead(); unregisterWrite(); };
  }, [vm.creationReady, vm.selectedEndpoint, vm.submissionSession, vm.submissionRealm]);
}
