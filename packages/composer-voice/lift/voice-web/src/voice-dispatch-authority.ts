export type VoiceDispatchMode = 'auto' | 'manual' | 'release';

export type VoiceDispatchAuthority = {
  desired(): VoiceDispatchMode;
  select(mode: VoiceDispatchMode): boolean;
  confirm(mode: VoiceDispatchMode): boolean;
  resetConnection(): void;
  canTransmit(): boolean;
};

export function createVoiceDispatchAuthority(
  initialMode: VoiceDispatchMode = 'auto',
): VoiceDispatchAuthority {
  let desiredMode = initialMode;
  let confirmedMode: VoiceDispatchMode | null = null;

  return {
    desired: () => desiredMode,
    select(mode) {
      if (mode === desiredMode) return false;
      desiredMode = mode;
      confirmedMode = null;
      return true;
    },
    confirm(mode) {
      if (mode !== desiredMode) return false;
      confirmedMode = mode;
      return true;
    },
    resetConnection() {
      confirmedMode = null;
    },
    canTransmit: () => confirmedMode === desiredMode,
  };
}
