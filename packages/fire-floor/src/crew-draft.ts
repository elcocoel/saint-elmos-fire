import { useCallback, useMemo, useRef } from 'react';
import type { FloorViewModel } from '@elmo/composer-voice/ChatFloor';
import type { CrewRow } from '@elmo/orca-client/crew';
import { chatTitleText } from '@elmo/orca-client/chat-title';
import { crewReferenceText, type CrewReference } from '@elmo/orca-client/crew-reference';

/** `mention` and `project` keep their identity (the floor's props stay steady: floor-vm-store.tsx); they read the lane's
 *  chat when they run. */
export function useCrewDraft(selected: string | null, setSelectedDraft: FloorViewModel['setSelectedDraft']) {
  const tracked = useRef(new Map<string, CrewReference[]>());
  const lane = useRef(selected);
  lane.current = selected;
  const mention = useCallback((rows: readonly CrewRow[]) => {
    const id = lane.current;
    if (!id) return;
    const current = tracked.current.get(id) ?? [];
    const additions: CrewReference[] = [];
    for (const row of rows) {
      if (!row.sendAddress) continue;
      const prior = current.find((entry) => entry.address === row.sendAddress);
      const name = chatTitleText(row.label).trim() || 'Agent';
      let label = prior?.label ?? name;
      let suffix = 1;
      while (!prior && [...current, ...additions].some((entry) => entry.label === label)) {
        label = `${name} (${++suffix})`;
      }
      if (additions.some((entry) => entry.address === row.sendAddress)) continue;
      additions.push({ label, address: row.sendAddress });
    }
    if (!additions.length) return;
    tracked.current.set(id, [...current.filter((entry) => !additions.some((added) => added.address === entry.address)), ...additions]);
    setSelectedDraft((previous) => ({
      ...previous,
      value: [previous.value.trimEnd(), ...additions.map(({ label }) => `@${label}`)].filter(Boolean).join(' ') + ' ',
    }));
    document.querySelector<HTMLTextAreaElement>('[data-tab-group-id][data-focused] .se-control-dock textarea')?.focus();
  }, [setSelectedDraft]);
  const project = useCallback((text: string) => {
    const id = lane.current;
    const references = id ? tracked.current.get(id) : undefined;
    return references ? crewReferenceText(text, references) : text;
  }, []);
  return useMemo(() => ({ mention, project }), [mention, project]);
}
