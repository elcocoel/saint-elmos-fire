// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

import { useEffect, useState } from 'react';

import {
  createTabAudioAuthority,
  type TabAudioAuthorityMessage,
} from './tab-audio-authority';

const AUDIO_AUTHORITY_CHANNEL = 'fire:audio-authority:v1';

function newTabId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `fire-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/**
 * True when THIS Switchboard tab holds the browser-wide audio authority.
 * Visible Fire tabs elect one most-recently-activated owner over a
 * BroadcastChannel, so two selected tabs in separate windows can never both
 * stream the microphone. Losing OS focus to another app does not release the
 * authority; selecting another Fire window explicitly claims it there.
 *
 * Feeding this into a surface's `audioFocused` makes the elected tab own the one
 * mic + speaker; a backgrounded tab detaches the mic + mutes output (reasoning
 * keeps running). So: a 1:1 in one tab + a boardroom in another, audio following
 * whichever you've selected — without muting when you tab away from the browser.
 */
export function useTabAudioFocus(): boolean {
  // Fail closed until the browser-wide election runs. A transient silent frame
  // is safe; a transient second microphone owner is not.
  const [selected, setSelected] = useState(false);

  useEffect(() => {
    const visible = () => document.visibilityState === 'visible';

    // Old/embedded browsers fail safe: only the OS-focused visible window may
    // own audio. That loses background-app continuity, but never permits two
    // microphone owners. Supported browsers take the richer authority path.
    if (typeof BroadcastChannel === 'undefined') {
      const update = () => setSelected(visible() && document.hasFocus());
      update();
      window.addEventListener('focus', update);
      window.addEventListener('blur', update);
      document.addEventListener('visibilitychange', update);
      return () => {
        window.removeEventListener('focus', update);
        window.removeEventListener('blur', update);
        document.removeEventListener('visibilitychange', update);
      };
    }

    const channel = new BroadcastChannel(AUDIO_AUTHORITY_CHANNEL);
    const authority = createTabAudioAuthority({
      id: newTabId(),
      publish: (message) => channel.postMessage(message),
      onOwnershipChange: setSelected,
    });

    channel.onmessage = (event: MessageEvent<unknown>) => {
      const message = event.data as Partial<TabAudioAuthorityMessage> | null;
      if (
        !message
        || (message.type !== 'claim' && message.type !== 'release')
        || typeof message.ownerId !== 'string'
        || typeof message.epoch !== 'number'
      ) return;
      authority.receive(message as TabAudioAuthorityMessage);
    };

    const claimIfVisible = () => {
      if (visible()) authority.activate();
    };
    const updateVisibility = () => {
      if (visible()) authority.activate();
      else authority.deactivate();
    };
    const release = () => authority.deactivate();

    updateVisibility();
    window.addEventListener('focus', claimIfVisible);
    window.addEventListener('pagehide', release);
    document.addEventListener('visibilitychange', updateVisibility);
    return () => {
      authority.deactivate();
      channel.close();
      window.removeEventListener('focus', claimIfVisible);
      window.removeEventListener('pagehide', release);
      document.removeEventListener('visibilitychange', updateVisibility);
    };
  }, []);

  return selected;
}
