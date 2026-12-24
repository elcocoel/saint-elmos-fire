// Adapted from Orca's NativeChatQuestionCard and NativeChatStructuredQuestionCard
// (stablyai/orca @ ccd45926, MIT, Copyright (c) 2026 Lovecast Inc.).
'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, Question, X } from '@phosphor-icons/react';
import { fieldAnswer, questionFields, questionResponse, type LiveRequest, type QuestionAnswer } from '@elmo/orca-client/chat-requests';
import { TranscriptBox } from '../TranscriptBox';

/** The user picked or typed something here; a step that may stay empty, or that the app filled in, isn't answered yet. */
const answered = (choice: { optionIds: readonly string[]; other: string; typed: boolean }) =>
  choice.optionIds.length > 0 || (choice.typed && choice.other.trim() !== '');

export function OrcaQuestionCard({ request, app = 'Orca', onAnswer, onCancel }: {
  request: LiveRequest;
  /** The chat's app, by name. */
  app?: string;
  onAnswer: (answers: readonly QuestionAnswer[]) => Promise<void>;
  onCancel: () => Promise<void>;
}) {
  const fields = questionFields(request.body);
  const [step, setStep] = useState(0);
  const [choices, setChoices] = useState(() => fields.map((field) => ({
    optionIds: [] as string[], other: field.freeText?.initialValue ?? '', typed: false,
  })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const gate = useRef(false);
  const container = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const field = fields[step];
  const choice = choices[step];
  if (!field || !choice) return null;
  const isLast = step === fields.length - 1;
  const answer = questionResponse(fields, choices);
  const hasAny = fields.some((field, i) => fieldAnswer(field, choices[i]!) !== null);

  async function submit(action: () => Promise<void>) {
    if (gate.current) return;
    gate.current = true;
    clearTimeout(timer.current);
    setBusy(true);
    setError(null);
    try {
      await action();
      // The next currentRequests snapshot removes this card. Keep the gate shut until then.
    } catch (error) {
      gate.current = false;
      setBusy(false);
      setError(error instanceof Error ? error.message : `${app} did not receive the answer.`);
    }
  }

  function go(index: number) {
    clearTimeout(timer.current);
    setStep(index);
  }

  function select(optionId: string) {
    if (gate.current || !field || !choice) return;
    clearTimeout(timer.current);
    const selected = choice.optionIds.includes(optionId);
    const optionIds = selected ? choice.optionIds.filter((id) => id !== optionId)
      : field.multiSelect ? [...choice.optionIds, optionId] : [optionId];
    const next = choices.map((value, index) => index === step ? { ...value, optionIds } : value);
    setChoices(next);
    if (selected || field.multiSelect) return;
    timer.current = setTimeout(() => {
      if (!isLast) go(step + 1);
      else {
        const picked = questionResponse(fields, next);
        if (picked) void submit(() => onAnswer(picked));
      }
    }, 160);
  }

  function changeText(other: string) {
    clearTimeout(timer.current);
    setChoices((previous) => previous.map((value, index) => index === step
      ? { optionIds: field?.multiSelect ? value.optionIds : [], other, typed: true } : value));
  }

  return (
    <TranscriptBox>
      <div ref={container} className="fm-agent-card fm-approval-card fm-question-card" role="group" data-surface-human-only=""
        aria-label={field.label} aria-busy={busy} tabIndex={0}
        onKeyDown={(event) => {
          if (event.target !== container.current || event.nativeEvent.isComposing || busy) return;
          const option = /^[1-9]$/.test(event.key) ? field.options[Number(event.key) - 1] : undefined;
          if (option) {
            event.preventDefault();
            select(option.id);
          }
        }}>
        {fields.length > 1 && <div className="fm-question-steps">
          {fields.map((entry, index) => <button type="button" className="fm-approval-button" key={entry.id}
            aria-current={step === index ? 'step' : undefined} data-primary={step === index ? 'true' : undefined}
            disabled={busy} onClick={() => go(index)}>
            {entry.header || `Step ${index + 1}`}{answered(choices[index]!) ? <Check aria-hidden /> : null}
          </button>)}
        </div>}
        <div className="fm-agent-card-head fm-approval-head">
          <span className="fm-agent-card-avatar" aria-hidden><Question /></span>
          <p className="fm-approval-title">{field.label}</p>
          <button className="fm-transcript-action" type="button" title="Cancel request" aria-label="Cancel request"
            disabled={busy} onClick={() => void submit(onCancel)}><X aria-hidden /></button>
        </div>
        <div className="fm-agent-card-body fm-approval-body fm-question-body">
          {field.options.map((option) => <button type="button" key={option.id} className="fm-question-option"
            disabled={busy} aria-pressed={choice.optionIds.includes(option.id)} onClick={() => select(option.id)}>
            <span>{option.label}</span>
            {option.description && <small>{option.description}</small>}
          </button>)}
          {field.freeText && (field.freeText.multiline
            ? <textarea aria-label="Type your answer" placeholder={field.freeText.placeholder ?? 'Type your answer'}
                value={choice.other} disabled={busy} onChange={(event) => changeText(event.target.value)} />
            : <input aria-label="Type your answer" placeholder={field.freeText.placeholder ?? 'Type your answer'}
                value={choice.other} disabled={busy} onChange={(event) => changeText(event.target.value)} />)}
          {error && <p role="alert" className="fm-approval-note">{error}</p>}
          <div className="fm-approval-actions">
            {!isLast ? <button type="button" className="fm-approval-button" data-primary="true" disabled={busy}
              onClick={() => go(step + 1)}>{fieldAnswer(field, choice) ? 'Next' : 'Skip'}</button>
              : <button type="button" className="fm-approval-button" data-primary="true"
                  disabled={busy || (hasAny && !answer)} onClick={() => void (answer ? submit(() => onAnswer(answer)) : submit(onCancel))}>
                  {busy ? 'Answering…' : hasAny ? 'Submit' : 'Skip'}
                </button>}
          </div>
        </div>
      </div>
    </TranscriptBox>
  );
}
