/** Per-admission context for gateways that can carry a client surface separately
 * from the operator's message. Orca's current send path accepts text and files. */
type Send = (content: string, attachments?: string[]) => Promise<boolean>;
export type HudAdmission = { surface: 'hud'; chat: string; note?: string };
export type HudAdmissionAdapter = {
  tools: readonly string[];
  deferred?: readonly string[];
  admit: (context: HudAdmission, send: () => Promise<boolean>) => Promise<boolean>;
};

export function hudSurfaceNote(direct: readonly string[], deferred: readonly string[] = []): string | undefined {
  const names = new Set([...direct, ...deferred]);
  if (!names.has('read_window_below')) return undefined;
  const sentences = [
    'This turn came from the floating Fire HUD. An unqualified “this” or “here” usually refers to the app under the HUD. read_window_below identifies that app.',
    'The HUD can move between apps during a conversation. An earlier window can still be the target, and a message can span both.',
  ];
  if (names.has('computer_use')) {
    sentences.push('Use computer_use with that app’s name to work in it.');
    if (names.has('browser_navigate')) sentences.push('When the app is a browser, work in that browser.');
  }
  sentences.push('Follow any target named in the request.');
  const bridged = ['read_window_below', 'computer_use'].filter(t => deferred.includes(t) && !direct.includes(t));
  if (bridged.length) sentences.push('Call ' + bridged.join(' and ') + ' through the tool_call bridge.');
  return sentences.join(' ');
}

/** With no admission adapter, preserve the normal Fire send, including its acknowledgement. */
export function hudSubmit(send: Send, chat: string | null, adapter?: HudAdmissionAdapter): Send {
  if (!adapter || !chat) return send;
  return (text, files) => adapter.admit({surface: 'hud', chat, note: hudSurfaceNote(adapter.tools, adapter.deferred)},
    () => send(text, files));
}
