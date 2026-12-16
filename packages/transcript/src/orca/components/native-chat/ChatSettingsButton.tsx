// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/appearance/NativeChatSettingsButton.tsx
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: the same gear ("Chat settings") and its one setting,
//   Width: Comfortable / Wide / Full, as a small menu in our tokens instead of Orca's Radix dropdown;
//   one global setting in localStorage (chat-settings.ts) instead of Orca's settings file; a Phosphor gear.
'use client';

import { useDismiss } from '@elmo/ui/dismiss';
import { useEffect, useId, useRef, useState } from 'react';
import { ArrowsHorizontal, GearSix } from '@phosphor-icons/react';
import { SurfaceHead } from '@elmo/ui/SurfaceHead';
import { EffortSegments } from '@elmo/ui/orca/components/native-chat/ModelChoiceList';

import { useChatWidth } from '@elmo/orca-client/chat-settings';
import { getChatWidthOptions } from '@elmo/orca-client/orca/shared/native-chat-appearance-width';

export function ChatSettingsButton() {
  const [width, setWidth] = useChatWidth();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const label = 'Chat settings';

  useDismiss(open, (how) => {
    setOpen(false);
    if (how === 'escape') button.current?.focus();
  }, [root]);
  useEffect(() => {
    if (open) root.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ focusVisible: false } as FocusOptions);
  }, [open]);

  return (
    <div className="fm-chat-gear" ref={root} onPointerDown={(event) => event.stopPropagation()}>
      <button
        ref={button}
        type="button"
        className="fm-chat-gear-button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((was) => !was);
        }}
      >
        <GearSix aria-hidden="true" />
      </button>
      {open ? (
        <div className="fm-chat-gear-menu" id={menuId} role="menu" aria-label={label}>
          <SurfaceHead icon={<ArrowsHorizontal aria-hidden="true" />} title="Width" onClose={() => setOpen(false)} />
          <div className="fm-option-row" id={`${menuId}-width`}>
            <span className="fm-sr-only">Width</span>
            <EffortSegments efforts={getChatWidthOptions().map((option) => ({ value: option.value, label: option.label }))}
              current={width} labelledBy={`${menuId}-width`} onChoose={(value) => { setWidth(value as typeof width); setOpen(false); }} />
          </div>
        </div>
      ) : null}
    </div>
  );
}
