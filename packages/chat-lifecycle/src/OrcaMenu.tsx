// Fire host file: the rail's "Open in Orca" menu for what stays in
// Orca: settings and signing in. Each brings Orca to the front
// (POST /api/orca/open: select the spot over RPC, then `open -a Orca`) and says in one line what to do there.
// Drawn with the rail's own appearance-menu classes (shell.css .fm-menu).
// Adding a project no longer opens Orca: the panel head's "Add project" and the New
// chat dialog add it here, Orca's own way (AddProject.tsx).
'use client';

import { useEffect, useRef, useState } from 'react';
import { surfaceActions } from '@elmo/surface/actions';
import { commandButton } from '@elmo/surface/commands';
import { toggleCommand } from '@elmo/side-pane/frame-commands';
import { useDismiss } from '@elmo/ui/dismiss';
import { SurfaceHead } from '@elmo/ui/SurfaceHead';
import { ArrowSquareOut } from '@phosphor-icons/react';
import { Tooltip } from '@elmo/ui/Tooltip';
import { useChatLifecycle } from './lifecycle-context';
import type { OrcaAction } from '@elmo/orca-client/chat-lifecycle-api';

const ITEMS: readonly { action: OrcaAction; label: string }[] = [
  { action: 'settings', label: 'Settings' },
  { action: 'sign-in', label: 'Sign in to an agent' },
];

export function OrcaMenu() {
  const lifecycle = useChatLifecycle();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), [root]);
  // The rail's button as a command (the window as data): orca.menu.
  const isOpen = useRef(open);
  isOpen.current = open;
  useEffect(() => surfaceActions.register(toggleCommand('orca.menu', 'Open or close the rail’s “Open in Orca” menu: what stays in Orca (its settings, signing in to an agent).', 'the Open in Orca menu',
    () => isOpen.current, setOpen)), []);
  if (!lifecycle) return null;
  return (
    <div className="fm-orca-menu" ref={root}>
      <Tooltip label={'Open in Orca'} side="right">
        <button
          type="button"
          className="fm-icon"
          aria-label="Open in Orca"
          aria-haspopup="menu"
          aria-expanded={open}
          {...commandButton('orca.menu')}
        >
          <ArrowSquareOut aria-hidden="true" focusable="false" />
        </button>
      </Tooltip>
      {open ? (
        <div className="fm-menu fm-menu--orca" role="menu" aria-label="Open in Orca">
          <SurfaceHead icon={<ArrowSquareOut aria-hidden="true" />} title="Open in Orca" onClose={() => setOpen(false)} />
          {ITEMS.map((item) => (
            <button
              key={item.action}
              type="button"
              role="menuitem"
              className="fm-menu-item"
              onClick={() => {
                setOpen(false);
                lifecycle.openInOrca(item.action);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
