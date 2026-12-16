import type { BoundListAction, FormArguments } from './list-with-details';

export async function invokeViewCommand(command: string, target: BoundListAction['target'],
  args: FormArguments, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch('/api/commands', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
    body: JSON.stringify({ operation: 'invoke', action: command, target, arguments: args }),
  });
  if (!response.ok) throw new Error('Unavailable');
  const answer = await response.json();
  if (!answer.ok) throw new Error('Unavailable');
  return answer.result?.view;
}
