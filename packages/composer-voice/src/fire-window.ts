// fire host file (A): Fire's window setup, one import. What
// apps/fire/src/main.tsx did before it rendered: Fire's CSS in Fire's order (the one token layer first), the made themes,
// the appearance boot script and Fire's <body> classes. Fire's entry and every door that draws Fire's window
// import this first, then render inside ChatFloorProviders (the voice token, voice preferences, agent profiles).
// Importing this file brings the CSS; bootFireWindow() does the rest and runs once.
import '@elmo/tokens/tokens.generated.css'; // the one token layer (a drop-in for Fire's file, plus the new names)
import '@/shared/control-dock-widgets/control-dock.css';
import '@/shared/conversation-widgets/conversation-header.css';
import '@/shared/conversation-widgets/workspace-request.css';
import '@/shared/birth-widgets/birth-ceremony.css';
import '@/shared/transcript-widgets/transcript.css';
import '@/app/globals.css';
import '@/shared/control-dock-widgets/top-bar.css';
import '@/shared/web-ui/surfaces.css';
import '@elmo/tokens/fonts.css';
import '@elmo/side-pane/shell.css';
import '@elmo/ui/overlay.css'; // one overlay language: the --overlay-* primitives every popup draws from
import '@elmo/transcript/orca/native-chat.css'; // Orca's chat settings, where line and width modes
import '@elmo/transcript/orca/native-chat-turns.css'; // Orca's turn bar and reasoning row
import '@elmo/transcript/orca/native-chat-tool-run.css'; // Orca's tool runs
import '@elmo/transcript/orca/native-chat-notices.css'; // Orca's notices and the inter-agent card
import '@elmo/transcript/orca/native-chat-queue.css'; // Orca's queued messages, above the dock
import '@elmo/transcript/orca/native-chat-task-list.css'; // Orca's to-do list, above the message box
import '@elmo/ui/overlay-skin.css'; // the overlay language on Fire's lifted popups (voice settings, enrolment, devices, sheets)
import '@elmo/composer-voice/chat-voice.css'; // "Voice for this chat" (ChatVoicePicker)
import '@elmo/composer-voice/voice-boxes.css'; // Voice settings' voice boxes (VoiceBoxes)
import '@elmo/composer-voice/voice-wave.css'; // Fire's listening wave, a little less tall
import '@elmo/ui/panel-facts.css'; // Orca's provider logos in the glyph slots, and the side panel's optional model line
import '@elmo/first-run/first-run.css'; // the first run's four panes

import { installTitleTooltips } from '@elmo/ui/Tooltip';
import settingsManifest from '@/settings/manifest/constellation-settings.manifest.json';
import { AppearanceBootScript } from '@/components/AppearanceBootScript';
import { bootMadeThemes } from '@elmo/ui/made-themes-page'; // the themes the user made, and the material layer

/** The body classes (also in index.html; named here so Tailwind emits them). */
export const BODY_CLASS_NAME =
  'min-h-screen bg-[var(--settings-page)] font-body text-[var(--settings-text)] antialiased transition-colors';

/** Fire's AppearanceBootScript run as a real <script> (React would not execute a rendered one). */
function runAppearanceBootScript(): void {
  const appearance = settingsManifest.appearanceProjection;
  const element = AppearanceBootScript({
    themeStorageKey: appearance.themeSettingsKey,
    modeStorageKey: appearance.modeSettingsKey,
    defaultTheme: appearance.defaultThemeId,
    defaultMode: appearance.defaultMode,
    themes: settingsManifest.themeCatalog.map((theme) => theme.id),
    modes: appearance.modes.map((mode) => mode.id),
  });
  const script = document.createElement('script');
  script.textContent = (element.props as { dangerouslySetInnerHTML: { __html: string } })
    .dangerouslySetInnerHTML.__html;
  document.head.appendChild(script);
}

/** Fire's window setup before the first render. */
export function bootFireWindow(): void {
  installTitleTooltips(); // fast tooltips: a native title shows as Orca's bubble (400 ms), not the system's slow one
  bootMadeThemes(settingsManifest); // first: a made theme in use is in the catalog before the boot checks it
  runAppearanceBootScript();
  document.body.className = BODY_CLASS_NAME;
}
