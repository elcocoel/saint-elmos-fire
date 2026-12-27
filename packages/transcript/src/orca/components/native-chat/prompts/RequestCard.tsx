// The parts of the one card an agent, its server or a worker asks the user with: a permission, a question, a form, a page
// to open, a plan, a worker's request, a goal. Whoever draws such a card puts it together from these, so every app's has the
// same box, title, field, option and button (native-chat-notices.css, .fm-approval-* and .fm-question-*), and the same
// order: the question, what it is about, the answers. Only the middle gives way and scrolls, however long it is or however
// low the window, so the question and its answers are in view together. No other file
// writes that markup: packages/transcript/test/one-request-card.test.mts.
'use client';

import { useRef, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode, type Ref, type TextareaHTMLAttributes } from 'react';
import { argumentLines } from '../../../shared/native-chat-approval-request';
import { useTabStripReveal } from '../../tab-bar/tab-strip-reveal';
import { TranscriptBox } from '../TranscriptBox';

type CardProps = Omit<HTMLAttributes<HTMLDivElement>, 'title'> & {
  /** What asks, in the round place before the title. */
  mark?: ReactNode;
  /** The question, in one plain sentence. */
  title: string;
  /** What is said before the question (a form's own words). */
  intro?: string | null;
  /** What stands under the question. */
  under?: ReactNode;
  /** The end of the title's row: the way out. */
  end?: ReactNode;
  /** The way between several questions, over the title (RequestSteps). */
  steps?: ReactNode;
  /** The way to answer: the user's own words, the buttons, a line about them. Always in view. */
  answers: ReactNode;
  /** The card itself. */
  box?: Ref<HTMLDivElement>;
  /** Marks for what finds the card (data-widget-body, data-worker-approval-card). */
  [mark: `data-${string}`]: string | undefined;
};

export function RequestCard({ mark, title, intro, under, end, steps, answers, className, children, box, ...rest }: CardProps) {
  return (
    <div ref={box} className={`fm-agent-card fm-approval-card${className ? ` ${className}` : ''}`} role="group" aria-label={title} {...rest}>
      {steps}
      <div className="fm-agent-card-head fm-approval-head">
        {mark ? <span className="fm-agent-card-avatar" aria-hidden="true">{mark}</span> : null}
        <div className="fm-approval-titles">
          {intro ? <div className="fm-approval-intro"><RequestFact>{intro}</RequestFact></div> : null}
          <p className="fm-approval-title">{title}</p>
          {under}
        </div>
        {end}
      </div>
      <div key={title} className="fm-agent-card-body fm-approval-content">{children}</div>
      <div className="fm-agent-card-body fm-approval-answers">{answers}</div>
    </div>
  );
}

/** The card as the transcript's newest item. */
export function TranscriptRequestCard(props: CardProps) {
  return <TranscriptBox><RequestCard {...props} /></TranscriptBox>;
}

/** The way between several questions: one line, which scrolls sideways as the tab strip does, the open one in view. */
export function RequestSteps({ at, count, children }: { at: string; count: number; children: ReactNode }) {
  const line = useRef<HTMLDivElement>(null);
  useTabStripReveal(line, at, count);
  return <div ref={line} className="fm-question-steps">{children}</div>;
}

/** Plain words under the title: what the app says of the request, a reason, a path. */
export function RequestFact({ label, children }: { label?: string; children: ReactNode }) {
  return <p className="fm-approval-fact">{label ? <><b>{label}</b> </> : null}{children}</p>;
}

/** Words of the user's own on the card (a goal). */
export function RequestText({ children }: { children: ReactNode }) {
  return <p className="fm-approval-text">{children}</p>;
}

/** A smaller line that is not part of the request: what went wrong, a countdown. */
export function RequestNote({ alert = false, children }: { alert?: boolean; children: ReactNode }) {
  return <p className="fm-approval-note" role={alert ? 'alert' : undefined}>{children}</p>;
}

/** What the agent wants to use, whole: a command, a path or an address exactly as it is; a call's arguments as
 *  "name: value" lines; anything that can't be read that way as it came. */
export function RequestDetail({ children, drawn }: { children: string;
  /** Arguments already on the card (a drawn diff has the file's path and its new words). */
  drawn?: (name: string, value: unknown) => boolean }) {
  const lines = argumentLines(children);
  if (!lines) return <pre className="fm-approval-detail">{children}</pre>;
  const left = drawn ? lines.filter((line) => !drawn(line.name, line.value)) : lines;
  if (!left.length) return null;
  return (
    <dl className="fm-approval-detail fm-approval-lines">
      {left.map((line) => <div key={line.name}><dt>{line.name}: </dt><dd data-exact={line.exact || undefined}>{line.text}</dd></div>)}
    </dl>
  );
}

/** A choice of a question, over the full width. */
export function RequestOption({ label, description, picked, ...button }: {
  label: string; description?: string; picked: boolean } & Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'disabled' | 'onClick'>) {
  return (
    <button type="button" className="fm-question-option" aria-pressed={picked} {...button}>
      <span>{label}</span>
      {description ? <small>{description}</small> : null}
    </button>
  );
}

/** The field a question is typed in. */
export function RequestField({ multiline, value, disabled, placeholder, onText }: {
  multiline?: boolean; value: string; disabled?: boolean; placeholder?: string; onText: (value: string) => void }) {
  const field = { 'aria-label': 'Type your answer', placeholder: placeholder ?? 'Type your answer', value, disabled };
  return multiline
    ? <textarea className="fm-question-field" {...field} onChange={(event) => onText(event.target.value)} />
    : <input className="fm-question-field" {...field} onChange={(event) => onText(event.target.value)} />;
}

/** The line for what the agent should do in place of what it asked: as tall as its words. */
export function RequestWords({ ask, value, onText, line, ...field }: { ask: string; value: string; onText: (value: string) => void; line?: Ref<HTMLTextAreaElement> }
  & Pick<TextareaHTMLAttributes<HTMLTextAreaElement>, 'maxLength' | 'disabled' | 'onKeyDown'>) {
  return (
    <div className="fm-approval-words" data-words={value} data-surface-human-only="">
      <textarea ref={line} className="fm-question-field" rows={1} aria-label={ask} placeholder={ask} value={value} {...field}
        onChange={(event) => onText(event.target.value)} />
    </div>
  );
}

/** A plan, drawn as an answer in the chat is. */
export function RequestPlan({ children }: { children: ReactNode }) {
  return <div className="fm-approval-plan">{children}</div>;
}

export function RequestActions({ children, ...rest }: { children: ReactNode; 'data-surface-human-only'?: string }) {
  return <div className="fm-approval-actions" {...rest}>{children}</div>;
}

export function RequestButton({ primary = false, ...button }: { primary?: boolean; [mark: `data-${string}`]: string | undefined }
  & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'className'>) {
  return <button type="button" className="fm-approval-button" data-primary={primary ? 'true' : undefined} {...button} />;
}
