// Adapted from Orca's NativeChatQuestionCard and NativeChatStructuredQuestionCard
// (stablyai/orca @ ccd45926, MIT, Copyright (c) 2026 Lovecast Inc.).
// A double-click answers once, as Orca's does since its #89103: its later clicks only put back a pick the first took back,
// and never reach the question the first one led to. A finger's double tap counts too (RequestCard.tsx).
'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, Question, X } from '@phosphor-icons/react';
import { fieldAnswer, questionFields, questionResponse, type LiveRequest, type QuestionAnswer } from '@elmo/orca-client/chat-requests';
import { beganElsewhere, repeats, RequestActions, RequestButton, RequestField, RequestNote, RequestOption, RequestSteps, TranscriptRequestCard } from './RequestCard';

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
  /** The newest click on a choice took it back. */
  const tookBack = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const field = fields[step];
  const choice = choices[step];
  if (!field || !choice) return null;
  const asks = `${request.itemId}:${request.revision}:${field.id}`;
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
      setError(error instanceof Error ? error.message : `${app} didn’t get the answer`);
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

  function click(optionId: string) {
    if (beganElsewhere(asks) || (repeats() && !field?.multiSelect && !tookBack.current)) return;
    tookBack.current = !!choice?.optionIds.includes(optionId);
    select(optionId);
  }

  function changeText(other: string) {
    clearTimeout(timer.current);
    setChoices((previous) => previous.map((value, index) => index === step
      ? { optionIds: field?.multiSelect ? value.optionIds : [], other, typed: true } : value));
  }

  return (
    <TranscriptRequestCard box={container} asks={asks} className="fm-question-card" data-surface-human-only="" title={field.label} intro={field.introduction}
      aria-busy={busy} tabIndex={0} mark={<Question />}
      onKeyDown={(event) => {
        if (event.target !== container.current || event.nativeEvent.isComposing || busy) return;
        const option = /^[1-9]$/.test(event.key) ? field.options[Number(event.key) - 1] : undefined;
        if (option) {
          event.preventDefault();
          select(option.id);
        }
      }}
      steps={fields.length > 1 && <RequestSteps at={field.id} count={fields.length}>{fields.map((entry, index) => <RequestButton key={entry.id} primary={step === index}
        data-tab-id={entry.id} aria-current={step === index ? 'step' : undefined} disabled={busy} onClick={() => go(index)}>
        {entry.header || `Step ${index + 1}`}{answered(choices[index]!) ? <Check aria-hidden /> : null}
      </RequestButton>)}</RequestSteps>}
      end={<button className="fm-transcript-action" type="button" title="Cancel request" aria-label="Cancel request"
        disabled={busy} onClick={() => void submit(onCancel)}><X aria-hidden /></button>}
      answers={<>
        {error && <RequestNote alert>{error}</RequestNote>}
        <RequestActions>
          {!isLast ? <RequestButton primary disabled={busy} onClick={() => go(step + 1)}>{fieldAnswer(field, choice) ? 'Next' : 'Skip'}</RequestButton>
            : <RequestButton primary disabled={busy || (hasAny && !answer)}
                onClick={() => void (answer ? submit(() => onAnswer(answer)) : submit(onCancel))}>
                {busy ? 'Answering…' : hasAny ? 'Submit' : 'Skip'}
              </RequestButton>}
        </RequestActions>
      </>}>
      {field.options.map((option) => <RequestOption key={option.id} label={option.label} description={option.description}
        picked={choice.optionIds.includes(option.id)} disabled={busy} onClick={() => click(option.id)} />)}
      {field.freeText && <RequestField multiline={field.freeText.multiline} placeholder={field.freeText.placeholder}
        value={choice.other} disabled={busy} onText={changeText} />}
    </TranscriptRequestCard>
  );
}
