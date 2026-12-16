"use client";

import { useSyncExternalStore } from "react";
import { VoiceSignalIndicator } from "./VoiceSignalIndicator";
import type {
  ListeningPresenceForm,
  VoiceIdGatePort,
  VoiceSignalPort,
} from "./voice-signal-ports";

/**
 * Live microphone energy, drawn where a surface says it belongs.
 *
 * It subscribes to the ports itself rather than taking a snapshot prop: the
 * signal changes per audio frame, and a door that re-rendered its whole dock at
 * that rate would be paying for the meter in every unrelated control.
 */
export interface ListeningVoicePresenceProps {
  port: VoiceSignalPort;
  voiceIdGate: VoiceIdGatePort;
  form: ListeningPresenceForm;
  /** What a screen reader is told this region is. App-owned. */
  regionLabel: string;
  /** What the meter itself is called. App-owned. */
  meterLabel: string;
}

export function ListeningVoicePresence({
  port,
  voiceIdGate,
  form,
  regionLabel,
  meterLabel,
}: ListeningVoicePresenceProps) {
  const signal = useSyncExternalStore(port.subscribe, port.getSnapshot, port.getSnapshot);
  const voiceId = useSyncExternalStore(
    voiceIdGate.subscribe,
    voiceIdGate.getSnapshot,
    voiceIdGate.getSnapshot,
  );

  return (
    <span data-status-presence="listening" role="status" aria-label={regionLabel}>
      <VoiceSignalIndicator
        form={form}
        active={signal.active}
        speaking={signal.speaking}
        level={signal.level}
        body={signal.body}
        presence={signal.presence}
        transient={signal.transient}
        trail={signal.trail}
        label={meterLabel}
        voiceId={voiceId}
      />
    </span>
  );
}
