// The one report a person can choose to send: whether it is open and what they have written so far, for its two ways in
// (Help's row; an agent's help.report, which may fill in what happened and nothing more), and its facts as readable text.
import { useSyncExternalStore } from 'react';
import { action, fail, ok } from '@elmo/surface/command-kit';

export type Draft = { happened: string; answerTo: string };
export type Facts = { [name: string]: unknown };
export const HAPPENED_MAX = 8000;

let draft: Draft | undefined;
const listeners = new Set<() => void>();
function set(next: Draft | undefined): void {
  draft = next;
  for (const listener of listeners) listener();
}
export const useReport = () => useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => draft);
export const openReport = (happened = ''): void => set({ happened, answerTo: '' });
export const writeReport = (changes: Partial<Draft>): void => { if (draft) set({ ...draft, ...changes }); };
export const closeReport = (): void => set(undefined);

/** An agent opens the report for its user. It fills in one field, never over words that are there, and can't send. */
export const reportAction = action('help.report',
  'Open the report about Fire for your user to read, change and send. happened: what went wrong, in plain words, for the field “What happened?”. '
  + 'Only your user can send it. First read help.facts and try to help.',
  { happened: { type: 'string', description: 'What went wrong, as your user told it. They can change it.' } }, [], ({ happened = '' }) => {
    if (typeof happened !== 'string' || happened.length > HAPPENED_MAX) return fail('invalid_arguments', `happened is text of at most ${HAPPENED_MAX} characters.`);
    if (draft?.happened.trim()) return fail('unavailable', 'The report is open and has words in it. They stay.');
    if (draft) writeReport({ happened }); else openReport(happened);
    return ok({ said: 'The report is open. Only you can send it.' });
  });

/** "memoryFreeGb" as a person reads it: "memory free GB". */
const words = (name: string) => name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/\bgb$/, 'GB');
const isGroup = (value: unknown): value is Facts => typeof value === 'object' && value !== null && !Array.isArray(value);

function line(value: unknown): string {
  if (Array.isArray(value)) return value.length ? value.map(line).join(', ') : 'none';
  if (isGroup(value)) return Object.entries(value).map(([name, one]) => `${words(name)} ${line(one)}`).join(', ');
  return String(value);
}

/** Every fact there is, whatever it is called: what is not known here is shown too, so nothing is sent unseen. */
export function factsText(facts: Facts): string {
  const lone: string[] = [], groups: string[] = [];
  for (const [name, value] of Object.entries(facts)) {
    if (isGroup(value)) {
      groups.push([words(name), ...Object.entries(value).map(([key, one]) => Array.isArray(one) && one.some(isGroup)
        ? `  ${words(key)}:\n${one.map(row => `    ${line(row)}`).join('\n')}` : `  ${words(key)}: ${line(one)}`)].join('\n'));
    } else if (Array.isArray(value) && value.some(isGroup)) groups.push([words(name), ...value.map(row => `  ${line(row)}`)].join('\n'));
    else lone.push(`${words(name)}: ${line(value)}`);
  }
  return [lone.join('\n'), ...groups].filter(Boolean).join('\n\n');
}
