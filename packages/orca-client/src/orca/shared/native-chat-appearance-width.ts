// Ported from stablyai/orca @ ccd4592:
//   src/shared/native-chat/native-chat-appearance-settings.ts (the width values and their normalising)
//   src/renderer/src/components/settings/appearance/chat/chat-appearance-search.ts:131-140 (the labels)
//   src/renderer/src/components/native-chat/appearance/native-chat-appearance-style.ts:173 (the widths)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: one global setting in this browser's localStorage, as Orca's own web client keeps it
//   (web/preload-api/web-storage.ts), not Orca's settings file. Comfortable is Fire's reading width
//   (--size-chat-comfortable, 47.5rem) rather than Orca's 46rem, so the default view does not move.

export const NATIVE_CHAT_WIDTHS = ['comfortable', 'wide', 'full'] as const;
export type NativeChatWidth = (typeof NATIVE_CHAT_WIDTHS)[number];

export const DEFAULT_NATIVE_CHAT_WIDTH: NativeChatWidth = 'comfortable';
export const NATIVE_CHAT_WIDTH_STORAGE_KEY = 'fire.chat-width';

/** Anything that isn't Wide or Full reads as Comfortable, as Orca normalises it. */
export function normalizeNativeChatWidth(value: unknown): NativeChatWidth {
  return value === 'wide' || value === 'full' ? value : DEFAULT_NATIVE_CHAT_WIDTH;
}

export function getChatWidthOptions(): readonly { value: NativeChatWidth; label: string }[] {
  return [
    { value: 'comfortable', label: 'Comfortable' },
    { value: 'wide', label: 'Wide' },
    { value: 'full', label: 'Full' },
  ];
}

/** The transcript's max width for a mode, from the token layer. */
export function nativeChatContentMaxWidth(width: NativeChatWidth): string {
  return width === 'full' ? 'none' : width === 'wide' ? 'var(--size-chat-wide)' : 'var(--size-chat-comfortable)';
}
