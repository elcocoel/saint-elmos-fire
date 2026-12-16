'use client';

export type AudioDevice = {
  deviceId: string;
  label: string;
};

export async function enumerateAudioDevices(): Promise<{
  inputs: AudioDevice[];
  outputs: AudioDevice[];
}> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices) {
    return { inputs: [], outputs: [] };
  }
  const devices = await navigator.mediaDevices.enumerateDevices();
  const inputs: AudioDevice[] = [];
  const outputs: AudioDevice[] = [];
  for (const d of devices) {
    const entry: AudioDevice = {
      deviceId: d.deviceId,
      label: d.label || labelFallback(d),
    };
    if (d.kind === 'audioinput') inputs.push(entry);
    else if (d.kind === 'audiooutput') outputs.push(entry);
  }
  return { inputs, outputs };
}

function labelFallback(d: MediaDeviceInfo): string {
  const kind = d.kind === 'audioinput' ? 'Microphone' : 'Output';
  const id = d.deviceId ? d.deviceId.slice(0, 8) : 'default';
  return `${kind} ${id}`;
}

/**
 * Grants mic permission briefly so device labels become readable. Browsers
 * only expose real labels after audio permission has been granted at least
 * once on the origin.
 */
export async function primeAudioPermissions(): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
  } catch {
    // declined or no device — labels will stay empty.
  }
}
