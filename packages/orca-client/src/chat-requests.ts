import type { ItemView } from './companion-api';
import { appNameOf } from './homes';

/** The revisioned request snapshot is separate from the transcript's paged journal. */
export type LiveRequest = Readonly<{
  itemId: string;
  revision: number;
  body: Readonly<Record<string, unknown>>;
}>;

/** What waits for the user in a chat that has no Orca journal and can be dismissed: another app's questions and the pages its
 *  servers ask for, held on the chat's own items. */
export function questionsOfItems(items: readonly ItemView[]): readonly LiveRequest[] {
  return items.flatMap((item) => {
    const body = item.orca?.body;
    const page = body?.kind === 'approval' && record(body.subject).kind === 'url';
    return body && (page || body.kind === 'question') && record(body.resolution).state === 'pending' && typeof item.revision === 'number'
      ? [{ itemId: item.itemId, revision: item.revision, body }] : [];
  });
}

type Option = Readonly<{ id: string; label: string; description?: string }>;
type FreeText = Readonly<{ allowEmpty?: boolean; multiline?: boolean; initialValue?: string; placeholder?: string }>;
type Question = Readonly<{
  id: string;
  label: string;
  /** What the app says before its first question. */
  introduction?: string;
  header?: string;
  multiSelect: boolean;
  /** The app takes the rest without it. */
  optional: boolean;
  options: readonly Option[];
  freeText: FreeText | null;
}>;
export type QuestionChoice = Readonly<{ optionIds: readonly string[]; other: string }>;
export type QuestionAnswer = Readonly<{ questionId: string; optionIds: readonly string[]; other?: string }>;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function strings(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function questionFields(body: LiveRequest['body']): readonly Question[] {
  if (body.kind !== 'question') return [];
  const grouped = Array.isArray(body.questions);
  return (grouped ? body.questions as unknown[] : [body]).flatMap((raw) => {
    const field = record(raw);
    const label = strings(field.question);
    const custom = strings(field.freeTextQuestionId);
    const id = grouped ? strings(field.id) : custom ?? 'q1';
    if (!label || !id) return [];
    const options = (Array.isArray(field.options) ? field.options : []).flatMap((rawOption) => {
      const option = record(rawOption);
      const id = strings(option.id);
      const label = strings(option.label);
      return id && label ? [{ id, label, description: strings(option.description) }] : [];
    });
    const input = record(field.freeTextInput);
    return [{
      id, label, introduction: strings(field.introduction), header: strings(field.header), multiSelect: field.multiSelect === true,
      optional: field.optional === true, options,
      freeText: custom ? {
        allowEmpty: input.allowEmpty === true, multiline: input.multiline === true,
        initialValue: strings(input.initialValue), placeholder: strings(input.placeholder),
      } : null,
    }];
  });
}

export function fieldAnswer(field: Question, choice: QuestionChoice): QuestionAnswer | null {
  const other = field.freeText && (field.freeText.allowEmpty || choice.other.trim()) &&
    (field.multiSelect || choice.optionIds.length === 0) ? choice.other : undefined;
  if (!choice.optionIds.length && other === undefined) return null;
  return {
    questionId: field.id, optionIds: choice.optionIds,
    ...(other === undefined ? {} : { other }),
  };
}

export function questionResponse(fields: readonly Question[], choices: readonly QuestionChoice[]): readonly QuestionAnswer[] | null {
  const given = fields.map((field, index) => fieldAnswer(field, choices[index] ?? { optionIds: [], other: '' }));
  if (given.every((answer) => answer === null)) return null;
  const answers = given.map((answer, index) => answer ?? (fields[index]!.optional ? { questionId: fields[index]!.id, optionIds: [] } : null));
  return answers.every((answer) => answer !== null) ? answers : null;
}

/** Orca owns exact interaction-mode commands on chats advertising that option. */
export function interactionSlashMode(agent: string, text: string, supported: boolean): 'plan' | 'default' | null {
  if (!supported) return null;
  const command = text.trimEnd();
  if (command === '/plan' && (agent === 'codex' || agent === 'claude')) return 'plan';
  return command === '/default' && agent === 'codex' ? 'default' : null;
}

export type ThreadGoal = Readonly<{ objective: string; status: string }>;
export type RecoveryOptions = Readonly<{
  conversationCommands?: readonly ('clear' | 'compact')[];
  compactInstructions?: boolean;
  rewind?: Readonly<{ supported: boolean }>;
  threadGoal?: Readonly<{ current: ThreadGoal | null }>;
  reportedThreadGoal?: Readonly<{ current: ThreadGoal }>;
  contextFloor?: Readonly<{ epoch: string; sequence: number }> | null;
}>;

/** The write receipt and the subsequent host publication are distinct. */
export async function chatAction<T>(chat: string, path: string, body?: object, signal?: AbortSignal): Promise<T> {
  const url = chat ? `/api/chats/${encodeURIComponent(chat)}/${path}` : `/api/orca/${path}`;
  const result = await fetch(url, body === undefined ? { signal } : {
    signal,
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const value = await result.json().catch(() => null);
  if (!result.ok || value?.ok === false || !value || typeof value !== 'object') {
    // Orca's own error code rides along when the engine passed one on (orca_requests.py `refusal`).
    throw Object.assign(new Error(typeof value?.error === 'string' ? value.error : `${appNameOf(chat)} didn’t do that`),
      typeof value?.code === 'string' ? { code: value.code } : {});
  }
  return ('value' in value ? value.value : value) as T;
}
