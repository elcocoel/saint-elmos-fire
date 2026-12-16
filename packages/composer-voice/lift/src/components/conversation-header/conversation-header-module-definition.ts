// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import { defineSovereignModuleFamily } from '../../lib/sovereign-modules.ts';
import type { ConversationHeaderModule } from './conversation-header-module-contract.ts';

export const CONVERSATION_HEADER_PRODUCTION_MODULE_ID = 'centered-session';

export function defineConversationHeaderModuleFamily<
  const TModules extends Readonly<Record<string, ConversationHeaderModule>>,
>(modules: TModules) {
  return defineSovereignModuleFamily({
    id: 'conversation/header',
    production: CONVERSATION_HEADER_PRODUCTION_MODULE_ID,
    modules,
  });
}
