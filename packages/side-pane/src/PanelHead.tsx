'use client';

import type { ReactNode } from 'react';
import { ORCA_HOME, type Home } from '@elmo/orca-client/homes';
import './panel-head.css';

/** The head of every page a connected app has on the strips: its name, a line under it when it has one, and its buttons at
 *  the end. Whatever kind of page it is, this draws it, so no app's page looks different from its neighbours
 *  `own`: what stands there on Orca's own page of that kind, which looks as it does in Orca. */
export function PanelHead({ home, title, note, own, children }: {
  home: Pick<Home, 'id'>; title: string; note?: string; own?: ReactNode; children?: ReactNode;
}) {
  if (own && home.id === ORCA_HOME) return <>{own}</>;
  return <div className="fm-panel-head">
    <div><h2 title={title}>{title}</h2>{note && <p>{note}</p>}</div>
    {children}
  </div>;
}
