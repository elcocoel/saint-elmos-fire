import { useContext, useEffect, useRef, useState } from 'react';
import { readHandoffStatus } from '@elmo/orca-client/live-chat-controls';
import { OrcaLiveContext } from '@elmo/orca-client/orca-live';
import { onHandoffChange } from '@elmo/orca-client/handoff-api';
import type { OrcaNotice } from '../../shared/native-chat-notice';

type Status = Awaited<ReturnType<typeof readHandoffStatus>>;

export function useHandoffProgress(chatId: string | null | undefined): OrcaNotice | null {
  const streams = useContext(OrcaLiveContext);
  const owner = chatId ? streams.statuses.get(chatId) : undefined;
  const [reading, setReading] = useState<{ chatId: string; status: Status }>();
  const follow = useRef<() => void>();
  const priorOwner = useRef({ chatId, runtime: streams.runtimeId, phase: owner?.hostExecutionPhase, owned: owner?.hostExecutionOwned });
  useEffect(() => {
    if (!chatId) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let deadline = Date.now() + 120_000;
    let pending = false;
    let changed = false;
    let switching = false;
    const refresh = async () => {
      clearTimeout(timer);
      if (pending) {
        changed = true;
        return;
      }
      pending = true;
      try {
        const status = await readHandoffStatus(chatId);
        if (current) {
          switching = status.phase === 'switching';
          setReading({ chatId, status });
        }
      } catch {
        // A live handoff can briefly leave the old owner before the replacement answers.
      } finally {
        pending = false;
      }
      if (!current) return;
      if (changed) {
        changed = false;
        void refresh();
      } else if (switching && Date.now() < deadline) timer = setTimeout(refresh, 3_000);
    };
    const followHandoff = () => {
      deadline = Date.now() + 120_000;
      void refresh();
    };
    follow.current = followHandoff;
    const stop = onHandoffChange((id) => { if (id === chatId) followHandoff(); });
    void refresh();
    return () => { current = false; clearTimeout(timer); stop(); follow.current = undefined; };
  }, [chatId]);

  useEffect(() => {
    const prior = priorOwner.current;
    const runtime = streams.runtimeId ?? (prior.chatId === chatId ? prior.runtime : null);
    const phase = owner?.hostExecutionPhase;
    const owned = owner?.hostExecutionOwned;
    if (prior.chatId === chatId && (
      (prior.runtime != null && runtime !== prior.runtime)
      || (prior.phase !== phase && (prior.phase === 'starting' || phase === 'starting'))
      || (prior.owned !== undefined && owned !== prior.owned)
    )) follow.current?.();
    priorOwner.current = { chatId, runtime, phase, owned };
  }, [chatId, owner?.hostExecutionOwned, owner?.hostExecutionPhase, streams.runtimeId]);

  const value = reading?.chatId === chatId ? reading?.status : undefined;
  if (value?.phase === 'failed') return { look: 'line', tone: 'error', text: 'Chat handoff failed.' };
  if (value?.phase !== 'switching') return null;
  return { look: 'line', tone: 'notice', text: value.stage === 'recovering' ? 'Recovering chat handoff…' : 'Handing off chat…' };
}
