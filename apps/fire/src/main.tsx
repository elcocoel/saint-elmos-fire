// Fire host entry (the Fire door's). Stands in for the original page's Next root
// (layout.tsx and providers.tsx), from Saint Elmo Systems.
//
// 1. Fire's AppearanceBootScript, run first. It is the same component and the same
//    code string; React would not execute a rendered <script>, so its text is put
//    into a real <script> element here (with the layout's props).
// 2. The CSS of layout.tsx, in layout.tsx's order, plus fonts.css (next/font).
//    Fire's tokens.generated.css is replaced by packages/tokens (the approved layer, a
//    superset under Fire's names), and shell.css draws the rail and panel.
// 3. Fire's provider tree (the shape of providers.tsx): the voice token context, the
//    voice preferences, plus the AgentProfilesProvider SwitchBoard mounts.
//    The token: the lifted voice session refuses to start without one
//    (shared/voice-web/voice-auth.ts requireVoiceToken), so a token is supplied. It is a
//    fixed local marker, not a secret: the companion accepts the `bearer` subprotocol and
//    never validates it.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

// Fire's window setup (CSS in Fire's order, made themes, appearance boot, body classes) is one import shared with the
// doors that draw Fire's window: packages/composer-voice/src/fire-window.ts. Imported first, so its CSS comes first.
import '@elmo/composer-voice/fire-window';
import { ChatFloorProviders } from '@elmo/composer-voice/ChatFloorProviders';
import { CompanionFloor } from '@elmo/fire-floor/CompanionFloor';
import { AgentDashboardWindow } from '@elmo/fire-floor/appearance/AgentDashboard';
import { startFireWindow } from '@elmo/fire-floor/fire-boot';
import '@elmo/fire-floor/workspace-explorer.css';
import '@elmo/side-pane/list-with-details.css';

// The settings shared across devices, the world's commands, Fire's window setup and the page following the Mac's: the
// same start every door that draws Fire's window makes (@elmo/fire-floor/fire-boot).
startFireWindow(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ChatFloorProviders>
        {new URLSearchParams(location.search).get('view') === 'agent-dashboard' ? <AgentDashboardWindow /> : <CompanionFloor />}
      </ChatFloorProviders>
    </StrictMode>,
  );
});
