// fire: the preview harness, not part of the
// door. It lays the real first run (FirstRun.tsx, the engine's facts and routes) over the real Fire window
// (apps/fire/first-run.html renders the door as it is, then this), held open, and adds one bar at the top: which Mac
// to try the sets on (this one, or a 16 GB or 8 GB one, through the engine's memory override). The door itself opens
// the first run on a fresh install, from the rail's setup button, or with ?first-run.
import { useState } from 'react';
import { FirstRun } from './FirstRun';
import { PREVIEW_MACS } from './fixtures';

export function FirstRunPreview() {
  const [macId, setMacId] = useState<string>(PREVIEW_MACS[0].id);
  const mac = PREVIEW_MACS.find((m) => m.id === macId) ?? PREVIEW_MACS[0];
  return (
    <>
      <FirstRun key={mac.id} alwaysOpen memoryGb={mac.memoryGb} />
      <div className="fr-preview" role="toolbar" aria-label="First-run preview">
        <div className="fr-preview-group" aria-label="Try on a Mac">
          {PREVIEW_MACS.map((m) => (
            <button key={m.id} type="button" aria-pressed={m.id === macId} onClick={() => setMacId(m.id)}>{m.label}</button>
          ))}
        </div>
      </div>
    </>
  );
}
