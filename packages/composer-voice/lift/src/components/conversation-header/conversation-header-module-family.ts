// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import {
  centeredSessionConversationHeaderModule,
  incumbentConversationHeaderModule,
} from './conversation-header-module-contract.ts';
import { defineConversationHeaderModuleFamily } from './conversation-header-module-definition.ts';

export const conversationHeaderModuleFamily = defineConversationHeaderModuleFamily({
  incumbent: incumbentConversationHeaderModule,
  'centered-session': centeredSessionConversationHeaderModule,
});
