import type { VoiceMode } from './conversation-session.ts';

export type VoiceModeConsumer = {
  setVoiceMode(mode: VoiceMode): void;
};

export type VoiceModeAuthority = {
  desired(): VoiceMode;
  select(mode: VoiceMode): void;
  register(consumer: VoiceModeConsumer): () => void;
};

export function createVoiceModeAuthority(initialMode: VoiceMode): VoiceModeAuthority {
  let desiredMode = initialMode;
  const consumers = new Set<VoiceModeConsumer>();

  return {
    desired: () => desiredMode,
    select(mode) {
      desiredMode = mode;
      for (const consumer of [...consumers]) consumer.setVoiceMode(mode);
    },
    register(consumer) {
      consumers.add(consumer);
      consumer.setVoiceMode(desiredMode);
      return () => consumers.delete(consumer);
    },
  };
}
