import { useEffect, useSyncExternalStore } from 'react';
import type { ChatSettingsOptions } from './chat-settings';
import { fetchChatOptions, type Fetch } from './orca-tree';

export type LiveOptionFields = Partial<Pick<ChatSettingsOptions,
  'model' | 'effort' | 'permissionMode' | 'interactionMode' | 'serviceTier' | 'fastMode'>>;

type Reading = { catalog: boolean; version: number; done: Promise<void> };
type Entry = {
  view?: ChatSettingsOptions;
  catalog: boolean;
  catalogAt: number;
  dirty: boolean;
  version: number;
  reading?: Reading;
  listeners: Set<() => void>;
};

const LIMIT = 256;
const CONCURRENCY = 4;
const CATALOG_MAX_AGE_MS = 300_000;
const waiting: (() => void)[] = [];
let running = 0;

async function limited<T>(read: () => Promise<T>): Promise<T> {
  if (running >= CONCURRENCY) await new Promise<void>((resolve) => waiting.push(resolve));
  else running++;
  try {
    return await read();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

export class ChatOptionStore {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly load: (chat: string, catalog: boolean) => Promise<ChatSettingsOptions>) {}

  private entry(chat: string): Entry {
    const kept = this.entries.get(chat);
    if (kept) return kept;
    if (this.entries.size >= LIMIT) {
      const unused = [...this.entries].find(([, entry]) => !entry.listeners.size && !entry.reading);
      if (unused) this.entries.delete(unused[0]);
    }
    const entry: Entry = { catalog: false, catalogAt: 0, dirty: true, version: 0, listeners: new Set() };
    this.entries.set(chat, entry);
    return entry;
  }

  get(chat: string) { return this.entries.get(chat)?.view; }

  subscribe(chat: string, listener: () => void) {
    const entry = this.entry(chat);
    entry.listeners.add(listener);
    return () => { entry.listeners.delete(listener); };
  }

  private notify(entry: Entry) {
    for (const listener of entry.listeners) listener();
  }

  apply(chat: string, view: ChatSettingsOptions, catalog = true): void {
    if (view.sessionId !== chat) return;
    const entry = this.entry(chat);
    entry.version++;
    entry.view = view;
    entry.dirty = false;
    entry.catalog = catalog;
    if (catalog) entry.catalogAt = Date.now();
    this.notify(entry);
  }

  patchExisting(chat: string, fields: LiveOptionFields): void {
    const entry = this.entries.get(chat);
    if (!entry?.view) return;
    const view = entry.view;
    const keys = Object.keys(fields) as (keyof LiveOptionFields)[];
    if (keys.some(key => view[key] !== fields[key])) {
      entry.view = { ...view, ...fields };
      this.notify(entry);
      this.invalidate(chat); // what goes with it (another model's efforts, its speed), as Orca reads them again too
    }
  }

  invalidate(chat?: string): void {
    const entries = chat ? [[chat, this.entries.get(chat)]] as const : this.entries;
    for (const [id, entry] of entries) {
      if (!entry) continue;
      entry.dirty = true;
      entry.version++;
      if (entry.listeners.size) void this.read(id).catch(() => undefined);
    }
  }

  invalidateNative(): void {
    for (const chat of this.entries.keys()) {
      if (!chat.includes('~')) this.invalidate(chat);
    }
  }

  read(chat: string, catalog = false): Promise<void> {
    const entry = this.entry(chat);
    if (!entry.dirty && (!catalog || (entry.catalog && Date.now() - entry.catalogAt < CATALOG_MAX_AGE_MS))) {
      return Promise.resolve();
    }
    const { reading, version } = entry;
    if (reading) {
      if (reading.version === version && (!catalog || reading.catalog)) return reading.done;
      return reading.done.catch(() => undefined).then(() => this.read(chat, catalog));
    }
    const done = limited(() => this.load(chat, catalog)).then((view) => {
      if (entry.version === version) this.apply(chat, view, catalog);
    }).finally(() => { entry.reading = undefined; });
    entry.reading = { catalog, version, done };
    return done;
  }
}

const stores = new WeakMap<Fetch, ChatOptionStore>();

export function chatOptionStore(fetcher: Fetch = fetch): ChatOptionStore {
  let store = stores.get(fetcher);
  if (!store) {
    store = new ChatOptionStore(async (chat, catalog) => await fetchChatOptions(chat, fetcher, catalog) as ChatSettingsOptions);
    stores.set(fetcher, store);
  }
  return store;
}

export function useSharedChatOptions(chat: string | null | undefined, enabled = true, fetcher: Fetch = fetch) {
  const store = chatOptionStore(fetcher);
  const view = useSyncExternalStore(
    (listener) => chat && enabled ? store.subscribe(chat, listener) : () => undefined,
    () => chat && enabled ? store.get(chat) : undefined,
    () => undefined,
  );
  useEffect(() => {
    if (chat && enabled) void store.read(chat).catch(() => undefined);
  }, [chat, enabled, store]);
  return view;
}
