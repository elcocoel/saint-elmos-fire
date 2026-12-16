// fire host file (C): Fire's first run
// as one mount, so a door that draws Fire's window carries it over (its "Run setup again" is the same SetupRailButton
// on its rail). Setup connects apps and downloads the voice; it starts no chat, sends nothing and leaves the microphone
// off: after it the person is in the window and starts their own chat.
//   const setup = useFireSetup();
//   {setup.workspaceReady && <Workspace />}
//   {setup.firstRun}
// <SetupRailButton /> (from @elmo/first-run/SetupRailButton) goes among the rail's tools.
import { useState, type ReactNode } from 'react';
import { FirstRun } from '@elmo/first-run/FirstRun';
import { OutsideSetup } from '@elmo/first-run/OutsideSetup';
import { askedInAddress } from '@elmo/first-run/setup-store';

export function useFireSetup({ permissions }: { permissions?: ReactNode } = {}): {
  /** The window's floor may mount (a tab opened straight into setup starts its connections only once the user enters). */
  workspaceReady: boolean;
  /** The first run's panes, over the window. */
  firstRun: ReactNode;
} {
  const [workspaceReady, setWorkspaceReady] = useState(() => !askedInAddress());
  const start = () => setWorkspaceReady(true);
  return { workspaceReady, firstRun: <><FirstRun onClose={start} permissions={permissions} /><OutsideSetup onStart={start} /></> };
}
