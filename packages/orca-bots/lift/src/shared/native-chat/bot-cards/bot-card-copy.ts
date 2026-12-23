// Lifted from: orca src/shared/native-chat/bot-cards/bot-card-copy.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
// Bot cards share their English copy; each platform passes a `say` that translates an id under its own key.

export type BotCardCopyValues = Record<string, string | number>

export type BotCardSay<Id extends string> = (id: Id, values?: BotCardCopyValues) => string
