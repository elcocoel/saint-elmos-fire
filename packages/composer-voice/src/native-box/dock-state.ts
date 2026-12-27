// fire: what today's message box and voice controls show, read from them, for the iPhone's own.
//
// The page's dock stays mounted while the app's box stands in for it, so its buttons are the truth about what can be
// pressed and what is on: the app shows that and presses them. Nothing about the voice is worked out twice.
export interface DockState {
  hint: string;
  send: { on: boolean; name: string; state: string };
  plus: boolean;
  files: boolean;
  orb: { mode: string; state: string; name: string; on: boolean; slash: boolean; transcribing: boolean };
  modes: { id: string; name: string; chosen: boolean; on: boolean }[];
  stop: { name: string; on: boolean; text: string } | null;
  model: { text: string; short: string; more: string; name: string } | null;
  voice: { code: string; text: string; name: string } | null;
  quiet: boolean;
  /** The chat's permission and what else it could be; null when the chat has none. `mode`: one of Orca's four, which have
   *  an icon each, else '' (another app's own choices). */
  permission: { name: string; mode: string; choices: { id: string; name: string; mode: string; chosen: boolean; on: boolean }[] } | null;
  /** How much of the context is used, as the folded box's meter shows it (ComposerFit.tsx, syncMeter): 0 to 1. */
  context: { part: number; critical: boolean; name: string } | null;
  /** The voice bay's left column, as on the Mac: the reply's speaker, the voice's settings, Voice ID. */
  aside: { speaker: Aside | null; settings: Aside | null; id: Aside | null };
}

export interface Aside { name: string; on: boolean; pressed: boolean }

/** The buttons of the voice bay's left column, top to bottom (VoiceControlsWidget, VoiceOutputMute). */
export const ASIDE = {
  speaker: '.fm-voice-output-mute',
  settings: '.se-voice-settings-trigger',
  id: '.se-voice-id-dock-toggle:not(.fm-voice-output-mute)',
} as const;

/** Fire's colours the app draws with, by their tokens' names (apps/ios/Sources/FireLook.generated.swift uses no other:
 *  ios-look.test.mts). */
export const LOOK = ['background', 'surface-card', 'surface-muted', 'surface-overlay', 'border', 'border-subtle', 'text-primary', 'text-secondary',
  'text-tertiary', 'accent', 'accent-subtle', 'accent-foreground', 'status-error', 'status-warning'] as const;

/** The icon says which mode a button is: the lifted rail names them for people only. */
const MODES: Readonly<Record<string, string>> = { microphone: 'conversation', 'push-to-talk': 'push-to-talk', dictation: 'dictation' };

/** What the empty box says: what to do with the orb beside it. */
export function boxHint(mode: string, state: string): string {
  if (state === 'unsupported') return 'Write a message';
  if (mode === 'push-to-talk') {
    return state === 'transmitting' ? 'Release to send' : state === 'arming' ? 'Opening…' : state === 'sending' ? 'Sending…' : 'Write, or hold to talk';
  }
  if (mode === 'dictation') return state === 'listening' ? 'Speak to type' : state === 'muted' ? 'Write, or tap to unmute' : 'Write, or tap to dictate';
  return state === 'listening' ? 'Write, or just talk' : state === 'muted' ? 'Write, or tap to unmute' : 'Write, or tap to talk';
}

const label = (node: Element | null | undefined): string => node?.getAttribute('aria-label') ?? '';
const text = (node: Element | null | undefined): string => node?.textContent?.trim() ?? '';

/** In dictation the app's orb finishes; today's, which names itself, mutes there (AppBox.tsx). */
const orbName = (mode: string, state: string) => (mode === 'dictation' && state === 'listening' ? 'Listening — tap to finish' : undefined);

const aside = (node: HTMLButtonElement | null, name = ''): Aside | null =>
  node ? { name: label(node) || node.title || name, on: !node.disabled, pressed: node.getAttribute('aria-pressed') === 'true' } : null;

/** The folded box's own reading of the wheel: its share, its colour's threshold and its words. */
function readContext(wheel: HTMLElement | null): DockState['context'] {
  const left = parseFloat(wheel?.querySelector<HTMLElement>('.se-context-window')?.style.getPropertyValue('--context-window-progress-offset') ?? '');
  return wheel && Number.isFinite(left) ? { part: 1 - left, critical: wheel.dataset.critical === 'true', name: label(wheel) } : null;
}

function readPermission(trigger: HTMLButtonElement | null): DockState['permission'] {
  if (!trigger?.dataset.choices) return null;
  return { name: label(trigger), mode: trigger.dataset.mode ?? '', choices: JSON.parse(trigger.dataset.choices) };
}

export function readDock(dock: Element, facts: { quiet: boolean; files: boolean }): DockState {
  const button = (selector: string) => dock.querySelector<HTMLButtonElement>(selector);
  const orb = button('.se-voice-orb');
  const mode = orb?.dataset.mode ?? 'conversation';
  const state = orb?.dataset.state ?? 'unsupported';
  const send = button('.se-composer-send');
  const stop = button('.se-composer-turn-stop');
  const model = button('.fm-model-trigger');
  const voice = button('.fm-voice-chip');
  return {
    hint: boxHint(mode, state),
    send: { on: !!send && !send.disabled, name: label(send), state: send?.dataset.state ?? '' },
    plus: !!button('.fm-attach-plus button:not(:disabled)'),
    files: facts.files,
    orb: { mode, state, name: orbName(mode, state) ?? label(orb), on: !!orb && !orb.disabled,
      slash: !!orb?.querySelector('.se-voice-orb-mute-slash'), transcribing: orb?.dataset.transcribing === 'true' },
    modes: [...dock.querySelectorAll<HTMLButtonElement>('.se-voice-mode-rail button')].flatMap((node) => {
      const id = MODES[node.querySelector('[data-semantic-icon-role]')?.getAttribute('data-semantic-icon-role') ?? ''];
      return id ? [{ id, name: label(node), chosen: node.getAttribute('aria-pressed') === 'true', on: !node.disabled }] : [];
    }),
    stop: stop ? { name: label(stop), on: !stop.disabled, text: text(stop) } : null,
    model: model ? { text: text(model.querySelector('.fm-model-label-full')) || text(model), short: text(model.querySelector('.fm-model-label-short')) || text(model), more: text(model.querySelector('small')), name: label(model) } : null,
    voice: voice ? { code: text(voice.querySelector('.fm-voice-chip-code')), text: text(voice.querySelector('.fm-picker-trigger-label')), name: label(voice) } : null,
    quiet: facts.quiet,
    permission: readPermission(button('.fm-permission-trigger')),
    context: readContext(button('.fm-context-wheel')),
    aside: {
      speaker: aside(button(ASIDE.speaker)),
      settings: aside(button(ASIDE.settings), 'Voice settings'),
      id: aside(button(ASIDE.id)),
    },
  };
}

export const modeButton = (dock: Element, mode: string): HTMLButtonElement | undefined =>
  [...dock.querySelectorAll<HTMLButtonElement>('.se-voice-mode-rail button')]
    .find((node) => MODES[node.querySelector('[data-semantic-icon-role]')?.getAttribute('data-semantic-icon-role') ?? ''] === mode);
