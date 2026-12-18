// The iPhone's and iPad's own message box shows the voice bay's left column as the Mac does (native-box/dock-state.ts):
// the reply's speaker, the voice's settings and Voice ID, read from today's dock and pressed there.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ASIDE, readDock } from '../src/native-box/dock-state.ts';
import { VoiceControlsWidget } from '../lift/src/shared/control-dock-widgets/VoiceControlsWidget.tsx';
import { VoiceOutputMuteButton } from '../src/VoiceOutputMute.tsx';

type Button = { disabled: boolean; title: string; attrs: Record<string, string> };
const button = (attrs: Record<string, string>, disabled = false, title = ''): Button => ({ disabled, title, attrs });
/** A dock with only the column's buttons in it, found by the selectors the box uses. */
const dock = (found: Record<string, Button | null>) => ({
  querySelector: (selector: string) => {
    const one = found[selector];
    return one ? { ...one, getAttribute: (name: string) => one.attrs[name] ?? null, dataset: {}, querySelector: () => null, textContent: '' } : null;
  },
  querySelectorAll: () => [],
}) as unknown as Element;

test('the three are read from the dock: their names, whether they can be pressed and whether they are on', () => {
  const said = readDock(dock({
    [ASIDE.speaker]: button({ 'aria-label': 'Unmute the spoken reply', 'aria-pressed': 'true' }),
    [ASIDE.settings]: button({}, false, 'Open voice settings'),
    [ASIDE.id]: button({ 'aria-label': 'Turn Voice ID on', 'aria-pressed': 'false' }, true),
  }), { quiet: false, files: false });
  assert.deepEqual(said.aside, {
    speaker: { name: 'Unmute the spoken reply', on: true, pressed: true },
    settings: { name: 'Open voice settings', on: true, pressed: false },
    id: { name: 'Turn Voice ID on', on: false, pressed: false },
  });
  assert.deepEqual(readDock(dock({}), { quiet: false, files: false }).aside, { speaker: null, settings: null, id: null });
});

test('the selectors are the buttons Fire draws in the voice bay, the speaker apart from Voice ID', () => {
  const bay = renderToStaticMarkup(createElement(VoiceControlsWidget, {
    regionLabel: 'Voice', orb: { icon: 'microphone', mode: 'conversation', state: 'idle', label: 'Start' },
    voiceId: { label: 'ID', ariaLabel: 'Turn Voice ID on', active: false },
    settingsPanel: createElement('button', { className: 'se-voice-settings-trigger' }),
  }));
  const speaker = renderToStaticMarkup(createElement(VoiceOutputMuteButton, { outputMuted: false, listening: true, onToggle: () => {} }));
  assert.match(bay, /class="se-voice-settings-trigger"/);
  assert.match(bay, /class="se-voice-id-dock-toggle"/);
  assert.match(speaker, /class="se-voice-id-dock-toggle fm-voice-output-mute"/);
  assert.equal(ASIDE.id, '.se-voice-id-dock-toggle:not(.fm-voice-output-mute)', 'Voice ID never takes the speaker, which wears its shape');
});
