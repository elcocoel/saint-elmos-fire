import { reasonForPeople } from '@elmo/orca-client/request-error';
import type { BoundListAction, FormArguments } from './list-with-details';

/** The app said no; `reason` is its own sentence, when it gave one a person can read. */
export class CommandRefused extends Error {
  readonly reason?: string;
  constructor(said?: unknown, readonly code?: string) {
    super('Unavailable');
    this.reason = reasonForPeople(said) ?? undefined;
  }
}

/** What a view says when something failed: the app's own reason, else the view's general sentence. Every view asks this. */
export function refusal(error: unknown, general: string): string {
  return error instanceof CommandRefused && error.reason || general;
}

/** One command to the engine, and what it answered (the `view` of its result). A refusal is a `CommandRefused`. */
export async function postCommand<T = unknown>(call: object, signal?: AbortSignal): Promise<T | undefined> {
  const response = await fetch('/api/commands', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal, body: JSON.stringify(call),
  });
  const answer = await response.json().catch(() => undefined) as
    { ok?: boolean; code?: string; message?: unknown; result?: { view?: T } } | undefined;
  if (!response.ok || !answer?.ok) throw new CommandRefused(answer?.message, answer?.code);
  return answer.result?.view;
}

export function invokeViewCommand(command: string, target: BoundListAction['target'],
  args: FormArguments, signal?: AbortSignal): Promise<unknown> {
  return postCommand({ operation: 'invoke', action: command, target, arguments: args }, signal);
}
