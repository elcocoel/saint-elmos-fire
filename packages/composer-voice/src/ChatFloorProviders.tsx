// fire host file: the providers
// Fire's entry puts around its floor (apps/fire/src/main.tsx: Fire's providers, plus the
// AgentProfilesProvider), for a door that draws Fire's chat
// (ChatFloor.tsx). The same three, with the same local voice token.
'use client';

import type { ReactNode } from 'react';
import { BabelTokenProvider } from '@/lib/auth/babel-token';
import { VoicePreferencesProvider } from '@/lib/voice/voice-preferences';
import { AgentProfilesProvider } from '@/lib/agents/profile-context';

/** As apps/fire/src/main.tsx: a fixed local marker the engine accepts and never validates, not a secret. */
const LOCAL_VOICE_TOKEN = 'fire-local';
const localVoiceToken = async () => LOCAL_VOICE_TOKEN;

export function ChatFloorProviders({ children }: { children: ReactNode }) {
  return (
    <BabelTokenProvider value={localVoiceToken}>
      <VoicePreferencesProvider>
        <AgentProfilesProvider>{children}</AgentProfilesProvider>
      </VoicePreferencesProvider>
    </BabelTokenProvider>
  );
}
