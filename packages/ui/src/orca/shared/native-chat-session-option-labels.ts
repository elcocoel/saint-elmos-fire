// Ported from stablyai/orca @ ccd4592: src/shared/native-chat/input/native-chat-session-option-labels.ts
//   (the English copy, the level names and their short forms)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: only the pieces Fire's pickers use; plain functions over a level's raw value instead of
//   Orca's option descriptors. The words for a model whose name is typed are Fire's.

export const NATIVE_CHAT_SESSION_OPTION_COPY = {
  model: 'Model',
  effort: 'Effort',
  fastMode: 'Fast mode',
  speed: 'Speed',
  standard: 'Standard',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  ultra: 'Ultra',
  ultracode: 'Ultracode',
  minimalShort: 'Min',
  mediumShort: 'Med',
  xhighShort: 'XHigh',
  fast: 'Fast',
  searchModels: 'Search models…',
  noModelsMatch: 'No matches',
  searchOrType: 'Search or type…',
  useTyped: (name: string) => `Use ${name}`,
} as const;

const LEVELS: Readonly<Record<string, string>> = {
  minimal: NATIVE_CHAT_SESSION_OPTION_COPY.minimal,
  low: NATIVE_CHAT_SESSION_OPTION_COPY.low,
  medium: NATIVE_CHAT_SESSION_OPTION_COPY.medium,
  high: NATIVE_CHAT_SESSION_OPTION_COPY.high,
  xhigh: NATIVE_CHAT_SESSION_OPTION_COPY.xhigh,
  max: NATIVE_CHAT_SESSION_OPTION_COPY.max,
  ultra: NATIVE_CHAT_SESSION_OPTION_COPY.ultra,
  ultracode: NATIVE_CHAT_SESSION_OPTION_COPY.ultracode,
};

const SHORT_LEVELS: Readonly<Record<string, string>> = {
  minimal: NATIVE_CHAT_SESSION_OPTION_COPY.minimalShort,
  medium: NATIVE_CHAT_SESSION_OPTION_COPY.mediumShort,
  xhigh: NATIVE_CHAT_SESSION_OPTION_COPY.xhighShort,
};

/** A level's full name ("Extra high"); the host's own label for a value Orca doesn't name. */
export function nativeChatLevelLabel(value: string, hostLabel?: string | null): string {
  return Object.hasOwn(LEVELS, value) ? LEVELS[value]! : hostLabel || value;
}

/** A level's short name, as the trigger and the segmented row show it ("XHigh", "Med"). */
export function nativeChatLevelShortLabel(value: string, hostLabel?: string | null): string {
  return Object.hasOwn(SHORT_LEVELS, value) ? SHORT_LEVELS[value]! : nativeChatLevelLabel(value, hostLabel);
}
