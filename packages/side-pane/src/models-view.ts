// The models meter's data and arithmetic (ModelsMeter.tsx draws it). The engine's GET /api/models
// (engine/fire_engine/models_on_machine.py): every local model loaded on this machine, Fire's own, the model servers'
// (oMLX, Ollama, LM Studio) and any other big program that loads one, with its real memory, its idle time, and how
// to unload it; the machine's memory; Fire's idle policy. Its one job: find what's loaded and doesn't need to be, fast.

export type ModelRow = Readonly<{
  id: string;
  source: 'fire' | 'omlx' | 'ollama' | 'lmstudio' | 'process' | string;
  name: string;
  detail: string;
  bytes: number | null;
  bytesKind: 'footprint' | 'rss' | 'reported' | string;
  pid: number | null;
  idleSeconds: number | null;
  chosen: boolean;
  pinned: boolean;
  state: 'loaded' | 'loading' | 'warming' | string;
  action: 'unload' | 'quit' | null;
  actionLabel: string;
  confirm: boolean;
  catalogGb: number | null;
  peakBytes: number | null;
  /** Its share of the GPU, the system's own estimate (only while the panel is open). */
  gpuPercent?: number | null;
  /** GPU memory it holds, off the Mac, where its RSS leaves that out (only while the panel is open). */
  gpuBytes?: number | null;
  /** Unload was pressed while it loads (oMLX takes an unload only after the load): it unloads when the load is done. */
  unloadPending?: boolean;
  /** Why its last unload didn't happen, in plain words; kept by the engine until the next press. */
  unloadError?: string | null;
}>;

/** The GPU while the panel is open, as this system reads it (engine/fire_engine/machine_readings.py gpu): mactop on
 *  the Mac, Windows' own counters, NVML or the Linux kernel's. A figure the system doesn't give is null; with no
 *  reading at all, ``reason`` says so in one line. */
export type GpuView = Readonly<{
  available: boolean;
  reason?: string;
  pending?: boolean;
  busyPercent?: number | null;
  memoryUsedBytes?: number | null;
  memoryTotalBytes?: number | null;
  freqMhz?: number | null;
  powerW?: number | null;
  memoryTrafficGBs?: number | null;
  tempC?: number | null;
  thermal?: string | null;
  top?: Readonly<{ pid: number; name: string; percent: number }>[];
}>;

/** Swap in use and in all (Windows: the page file), or why it can't be read. */
export type SwapView = Readonly<{ usedBytes: number; totalBytes: number } | { reason: string }>;

export type SourceRow = Readonly<{ id: string; label: string; reachable: boolean; heldBytes: number | null; models: number; gpuPercent?: number | null; gpuBytes?: number | null }>;

export type ModelsView = Readonly<{
  machine: Readonly<{ totalBytes: number | null; usedBytes: number | null; freePercent: number | null; pressure: 'low' | 'medium' | 'high' | null; swap?: SwapView }>;
  policy: Readonly<{ idleMinutes: number; choices: number[]; scope: string }>;
  sources: SourceRow[];
  models: ModelRow[];
  unloaded: Readonly<{ id: string; name: string; reason: string; bytes: number | null; at: number }>[];
  gpu?: GpuView;
  readAt: number;
}>;

type Fetch = typeof fetch;

export class ModelsUnavailable extends Error {}

async function answer(response: Response): Promise<ModelsView> {
  const body = await response.json().catch(() => null);
  if (!response.ok || !body || body.ok === false) {
    throw new ModelsUnavailable((body && typeof body.error === 'string' && body.error) || "Fire's engine isn't answering.");
  }
  return body as ModelsView;
}

/** ``gpu``: also read the GPU (the open panel); the engine reads it only while that is asked. */
export async function readModels(fetcher: Fetch = fetch, gpu = false): Promise<ModelsView> {
  return answer(await fetcher(gpu ? '/api/models?gpu=1' : '/api/models'));
}

/** "GPU 99% busy · 1611 MHz · 34 W · memory traffic 272 GB/s", "GPU 40% busy · memory 7.8 GB of 24 GB": only the
 *  figures this system gives. */
export function gpuLine(gpu: GpuView): string {
  const parts = [gpu.busyPercent != null ? `GPU ${Math.round(gpu.busyPercent)}% busy` : 'GPU'];
  if (gpu.memoryUsedBytes != null) {
    parts.push(`memory ${formatBytes(gpu.memoryUsedBytes)}${gpu.memoryTotalBytes ? ` of ${formatBytes(gpu.memoryTotalBytes)}` : ''}`);
  }
  if (gpu.freqMhz) parts.push(`${Math.round(gpu.freqMhz)} MHz`);
  if (gpu.powerW != null) parts.push(`${Math.round(gpu.powerW)} W`);
  if (gpu.memoryTrafficGBs != null) parts.push(`memory traffic ${Math.round(gpu.memoryTrafficGBs)} GB/s`);
  return parts.join(' · ');
}

export function gpuTone(gpu: GpuView): Tone {
  const busy = gpu.busyPercent ?? 0;
  return busy >= 90 ? 'urgent' : busy >= 70 ? 'warning' : 'calm';
}

/** A row's or a server's GPU: "GPU 95% · 7.8 GB", "GPU 7.8 GB"; null when it isn't on the GPU to speak of. */
export function gpuShare(held: { gpuPercent?: number | null; gpuBytes?: number | null }): string | null {
  const parts: string[] = [];
  if (held.gpuPercent != null && held.gpuPercent >= 1) parts.push(`${Math.round(held.gpuPercent)}%`);
  if (held.gpuBytes != null && held.gpuBytes >= 1024 ** 2) parts.push(formatBytes(held.gpuBytes));
  return parts.length ? `GPU ${parts.join(' · ')}` : null;
}

/** Swap in use, worth saying when it's over half full: heavy swapping slows every model. Nothing when no swap is set
 *  up; the reason, plainly, when it can't be read. */
export function swapLine(swap: SwapView | undefined): { text: string; tone: Tone } | null {
  if (!swap) return null;
  if ('reason' in swap) return { text: swap.reason, tone: 'calm' };
  if (!swap.totalBytes) return null;
  const share = swap.usedBytes / swap.totalBytes;
  return { text: `swap ${formatBytes(swap.usedBytes)} of ${formatBytes(swap.totalBytes)}`, tone: share >= 0.9 ? 'urgent' : share >= 0.5 ? 'warning' : 'calm' };
}

/** The badge beside a row's name: its state, or that it unloads once its load is done; null when loaded. */
export function rowBadge(row: ModelRow): string | null {
  if (row.unloadPending) return 'unloading after it loads';
  return row.state !== 'loaded' ? row.state : null;
}

export async function unloadModel(id: string, fetcher: Fetch = fetch): Promise<ModelsView> {
  return answer(await fetcher('/api/models/unload', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) }));
}

export async function setModelsPolicy(change: { idleMinutes?: number; pin?: string; unpin?: string }, fetcher: Fetch = fetch): Promise<ModelsView> {
  return answer(await fetcher('/api/models/policy', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change) }));
}

const GB = 1024 ** 3;

/** "29 GB", "4.6 GB", "850 MB"; "—" for unknown. */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return '—';
  if (bytes < GB) return `${Math.round(bytes / 1024 ** 2)} MB`;
  const gb = bytes / GB;
  return `${gb >= 10 ? Math.round(gb) : Math.round(gb * 10) / 10} GB`;
}

export function formatGb(gb: number | null | undefined): string {
  return gb == null ? '—' : formatBytes(gb * GB);
}

/** "idle 12 min", "idle 2 h"; null when unknown or under a minute (too soon to say; its GPU share says if it's busy). */
export function formatIdle(seconds: number | null | undefined): string | null {
  if (seconds == null || seconds < 60) return null;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 120) return `idle ${minutes} min`;
  return `idle ${Math.floor(minutes / 60)} h`;
}

export function formatAgo(at: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  return minutes < 1 ? 'just now' : minutes < 120 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`;
}

/** What a model holds for the sums: its measured or reported bytes. */
export function heldBytes(row: ModelRow): number {
  return row.bytes ?? 0;
}

/** The chip: how many models are loaded (the engine itself isn't one) and what they hold together. */
export function summary(view: ModelsView): { count: number; bytes: number } {
  const models = view.models.filter((m) => m.id !== 'fire:engine');
  return { count: models.length, bytes: view.models.reduce((sum, m) => sum + heldBytes(m), 0) };
}

export type Tone = 'calm' | 'warning' | 'urgent';

export function pressureTone(view: ModelsView): Tone {
  return view.machine.pressure === 'high' ? 'urgent' : view.machine.pressure === 'medium' ? 'warning' : 'calm';
}

/** The machine bar: one segment per source holding memory, then the rest of what's in use, then free. */
export function machineSegments(view: ModelsView): { id: string; label: string; bytes: number }[] {
  const total = view.machine.totalBytes ?? 0;
  if (!total) return [];
  const bySource = new Map<string, number>();
  for (const row of view.models) bySource.set(row.source, (bySource.get(row.source) ?? 0) + heldBytes(row));
  const labels = new Map(view.sources.map((s) => [s.id, s.label]));
  const out = [...bySource.entries()].filter(([, b]) => b > 0).map(([id, bytes]) => ({ id, label: labels.get(id) ?? id, bytes }));
  const models = out.reduce((sum, s) => sum + s.bytes, 0);
  const used = Math.max(view.machine.usedBytes ?? models, models);
  if (used - models > 0) out.push({ id: 'other', label: 'Everything else', bytes: used - models });
  out.push({ id: 'free', label: 'Free', bytes: Math.max(0, total - used) });
  return out;
}

/** A loaded model's figure beside the catalog's and its peak here, when they say something more than its size. */
export function sizeNotes(row: ModelRow): string[] {
  const notes: string[] = [];
  if (row.peakBytes && row.bytes && row.peakBytes > row.bytes * 1.1) notes.push(`peak ${formatBytes(row.peakBytes)}`);
  if (row.bytesKind === 'reported') notes.push('as reported');
  return notes;
}

export const SOURCE_ORDER = ['fire', 'omlx', 'ollama', 'lmstudio', 'process'];

/** Longest idle first, then the biggest: what most likely doesn't need to be loaded sits at the top of its group. */
export function byIdle(a: ModelRow, b: ModelRow): number {
  return (b.idleSeconds ?? -1) - (a.idleSeconds ?? -1) || (b.bytes ?? 0) - (a.bytes ?? 0);
}

export function grouped(view: ModelsView): { source: SourceRow; rows: ModelRow[] }[] {
  const sources = [...view.sources].sort((a, b) => SOURCE_ORDER.indexOf(a.id) - SOURCE_ORDER.indexOf(b.id));
  return sources
    .map((source) => ({ source, rows: view.models.filter((m) => m.source === source.id).sort(byIdle) }))
    .filter((g) => g.rows.length > 0);
}

/** Idle longer than Fire's unload time (or 10 minutes when it never unloads): the rows to look at first. */
export function idleRows(view: ModelsView): ModelRow[] {
  const limit = (view.policy.idleMinutes || 10) * 60;
  return view.models.filter((m) => m.action && (m.idleSeconds ?? 0) >= limit).sort(byIdle);
}

export function isLongIdle(view: ModelsView, row: ModelRow): boolean {
  return (row.idleSeconds ?? 0) >= (view.policy.idleMinutes || 10) * 60;
}
