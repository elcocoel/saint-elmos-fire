'use client';

import { createContext } from 'react';

/** Puts away the page open over the chats (SectionPage.tsx); true when one was. A row in the panel that is already the
 *  current one has nothing to open, so its press asks this: it returns to the chat behind the page. ``toChat``: the row is
 *  that chat's own, so a phone's sheet over it goes too. */
export const LeavePageContext = createContext<(toChat?: boolean) => boolean>(() => false);
