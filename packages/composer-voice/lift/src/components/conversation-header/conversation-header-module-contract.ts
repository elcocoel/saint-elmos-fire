// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import type { ConversationHeaderPresentation } from '@/shared/conversation-widgets';

export type ConversationHeaderModule = Readonly<{
  presentation: ConversationHeaderPresentation;
}>;

export const incumbentConversationHeaderModule: ConversationHeaderModule = Object.freeze({
  presentation: 'incumbent',
});

export const centeredSessionConversationHeaderModule: ConversationHeaderModule = Object.freeze({
  presentation: 'centered-session',
});
