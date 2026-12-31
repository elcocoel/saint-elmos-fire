import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import '@elmo/tokens/tokens.generated.css';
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
import '@elmo/ui/overlay.css';
import '@elmo/transcript/orca/native-chat.css';
import '@elmo/transcript/orca/native-chat-turns.css';
import '@elmo/transcript/orca/native-chat-tool-run.css';
import '@elmo/transcript/orca/native-chat-notices.css';
import '@elmo/transcript/orca/native-chat-queue.css';
import '@elmo/transcript/orca/native-chat-task-list.css';
import '@elmo/ui/overlay-skin.css';
import '@elmo/composer-voice/chat-voice.css';
import '@elmo/composer-voice/voice-boxes.css';
import '@elmo/composer-voice/voice-wave.css';
import '@elmo/ui/panel-facts.css';

import settingsManifest from '@/settings/manifest/constellation-settings.manifest.json';
import { useAppearanceController } from '@/lib/appearance/useAppearanceMode';
import type { SettingsManifest } from '@/settings/manifest';
import { AppearanceBootScript } from '@/components/AppearanceBootScript';
import { bootMadeThemes } from '@elmo/ui/made-themes-page';
import { BabelTokenProvider } from '@/lib/auth/babel-token';
import { VoicePreferencesProvider } from '@/lib/voice/voice-preferences';
import { AgentProfilesProvider } from '@/lib/agents/profile-context';
import '@elmo/transcript/orca/orca-theme.css';
import { Hud } from '../../../packages/hud/src/Hud';
import '../../../packages/hud/src/hud.css';

const BODY_CLASS_NAME =
  'min-h-screen bg-[var(--settings-page)] font-body text-[var(--settings-text)] antialiased transition-colors';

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

/** The voice session's token: a fixed local marker, not a secret (the engine never validates it). */
const LOCAL_VOICE_TOKEN = 'fire-local';
const localVoiceToken = async () => LOCAL_VOICE_TOKEN;

bootMadeThemes(settingsManifest);
runAppearanceBootScript();
document.body.className = BODY_CLASS_NAME;

function HudPage() {
  useAppearanceController(settingsManifest as unknown as SettingsManifest);
  return <Hud />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BabelTokenProvider value={localVoiceToken}>
      <VoicePreferencesProvider>
        <AgentProfilesProvider>
          <HudPage />
        </AgentProfilesProvider>
      </VoicePreferencesProvider>
    </BabelTokenProvider>
  </StrictMode>,
);
