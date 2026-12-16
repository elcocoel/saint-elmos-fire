export type InferenceSourceChoice = 'portable' | 'device_native';
export type VoiceInferenceSourceIntentFrame = {
  event: 'inference_source';
  source: InferenceSourceChoice | null;
};

export type VoiceInferenceSourceIntentAuthority = {
  desired(): InferenceSourceChoice | null;
  select(source: InferenceSourceChoice | null): boolean;
  frame(): VoiceInferenceSourceIntentFrame | null;
  replayFrame(): VoiceInferenceSourceIntentFrame | null;
  resetConnection(): void;
};

function normalize(source: InferenceSourceChoice | null): InferenceSourceChoice | null {
  if (source === null || source === 'portable' || source === 'device_native') return source;
  throw new Error(`unknown inference source: ${String(source)}`);
}

export function createVoiceInferenceSourceIntent(
  initialSource: InferenceSourceChoice | null = null,
): VoiceInferenceSourceIntentAuthority {
  let desired = normalize(initialSource);
  let asserted = desired !== null;
  return {
    desired: () => desired,
    select(source) {
      const next = normalize(source);
      if (next === desired) return false;
      desired = next;
      asserted = true;
      return true;
    },
    frame() {
      if (desired === null && !asserted) return null;
      return { event: 'inference_source', source: desired };
    },
    replayFrame() {
      return desired === null ? null : { event: 'inference_source', source: desired };
    },
    resetConnection() {
      asserted = desired !== null;
    },
  };
}
