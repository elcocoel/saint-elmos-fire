/** Bounded connection observations. Keys stay local; no media or text is retained. */
type Event = {
    event: string;
    event_id: string;
    connection_id: string;
    t: number;
    [key: string]: string | number | boolean;
};
type Recovery = {
    at: number;
    connection: string;
    capture: boolean;
    delivery: boolean;
    playback: boolean;
};
const BOUNDARY_EVENTS: ReadonlySet<string> = new Set(['socket_closed', 'socket_open_failed', 'credential_rejected', 'credential_refresh_failed', 'delivery_resumed']);
const id = () => crypto.randomUUID().replaceAll('-', '');
const reason = (code?: number) => (({ 1000: 'normal', 1001: 'going_away', 1006: 'abnormal', 1008: 'auth', 1011: 'internal' } as Record<number, string>)[code ?? 0] ?? 'other');
export class ConnectionMeasurements {
    pending: Event[] = [];
    dropped = 0;
    send: ((batch: Event[]) => Promise<void>) | null = null;
    /**
     * Called after a connection BOUNDARY is recorded (a close, a failed open, a refused
     * or failed credential, a resumed delivery). The door flushes there instead of on a
     * clock (DEC-034); an idle tab queues nothing and sends nothing.
     */
    onBoundary: (() => void) | null = null;
    private busy = false;
    private inFlight: { events: Event[]; pendingCount: number } | null = null;
    private epoch = 0;
    private recoveries = new Map<string, Recovery>();
    private active = new Map<string, {
        connection: string;
        opened: boolean;
    }>();
    private mono: () => number;
    private wall: () => number;
    private hidden: () => boolean;
    constructor(mono = () => performance.now(), wall = () => Date.now() / 1000, hidden = () => typeof document !== 'undefined' && document.hidden) { this.mono = mono; this.wall = wall; this.hidden = hidden; }
    private emit(event: string, connection: string, fields: Record<string, string | number | boolean> = {}) {
        this.pending.push({ event, event_id: id(), connection_id: connection, t: this.wall(), hidden: this.hidden(), ...fields });
        if (this.pending.length > 128) {
            // The unacknowledged prefix may already be at the receiver. Only
            // overwrite observations that have never entered an HTTP batch.
            this.pending.splice(this.inFlight?.pendingCount ?? 0, 1);
            this.dropped++;
        }
        if (BOUNDARY_EVENTS.has(event))
            this.onBoundary?.();
    }
    private recovery(key: string, phase: 'capture' | 'delivery' | 'playback'): Record<string, string | number | boolean> | null {
        const r = this.recoveries.get(key);
        if (!r || this.mono() - r.at > 1800000) {
            this.recoveries.delete(key);
            return {};
        }
        if (r[phase])
            return null;
        r[phase] = true;
        return { recovery_ms: Math.max(0, this.mono() - r.at), previous_connection_id: r.connection };
    }
    probe(key: () => string) {
        const epoch = this.epoch;
        let connection = id(), attempted: number | null = null, opened: number | null = null, last: number | null = null, closed = false, captured = false, delivered = false, failed = false;
        let localKey = key();
        // A canonical identity can arrive after opening. It remains local.
        const currentKey = () => {
            const next = key();
            if (next !== localKey) {
                if (this.active.get(localKey)?.connection === connection) this.active.delete(localKey);
                const recovery = this.recoveries.get(localKey);
                if (recovery && !this.recoveries.has(next)) this.recoveries.set(next, recovery);
                this.recoveries.delete(localKey);
                localKey = next;
            }
            return localKey;
        };
        const valid = () => epoch === this.epoch;
        const emit = (event: string, fields: Record<string, string | number | boolean> = {}) => { if (valid())
            this.emit(event, connection, fields); };
        return {
            attempt: () => { if (!valid())
                return; connection = id(); attempted = this.mono(); opened = null; last = null; closed = false; captured = false; delivered = false; failed = false; emit('socket_attempt'); },
            open: () => { if (!valid() || closed)
                return; opened = this.mono(); this.active.set(currentKey(), { connection, opened: true }); while (this.active.size > 64)
                this.active.delete(this.active.keys().next().value!); emit('socket_open', { duration_ms: opened - (attempted ?? opened) }); },
            failed: () => { if (!failed && opened === null) {
                failed = true;
                emit('socket_open_failed', { duration_ms: this.mono() - (attempted ?? this.mono()) });
            } },
            received: (decoded = true) => { if (!valid() || closed)
                return; last = this.mono(); if (opened !== null) {
                this.active.set(currentKey(), { connection, opened: true });
                while (this.active.size > 64)
                    this.active.delete(this.active.keys().next().value!);
            } if (decoded && !delivered) {
                delivered = true;
                const r = this.recovery(currentKey(), 'delivery');
                if (r)
                    emit('delivery_resumed', r);
            } },
            captureReady: () => { if (!valid() || closed || captured)
                return; captured = true; const r = this.recovery(currentKey(), 'capture'); if (r)
                emit('capture_ready', r); },
            credential: (event: 'credential_accepted' | 'credential_rejected' | 'credential_refresh_failed') => emit(event),
            close: (observation: {
                deliberate: boolean;
                code?: number;
                was_clean?: boolean;
                buffered_bytes?: number;
                reason?: string;
            }) => {
                if (!valid() || closed)
                    return;
                closed = true;
                const now = this.mono();
                if (!observation.deliberate && opened === null && !failed) {
                    failed = true;
                    emit("socket_open_failed", { duration_ms: now - (attempted ?? now) });
                }
                const fields: Record<string, string | number | boolean> = { deliberate: observation.deliberate, reason_kind: observation.deliberate ? 'app_stop' : reason(observation.code), duration_ms: now - (opened ?? attempted ?? now) };
                if (observation.code !== undefined)
                    fields.code = observation.code;
                if (observation.was_clean !== undefined)
                    fields.was_clean = observation.was_clean;
                if (observation.buffered_bytes !== undefined)
                    fields.buffered_bytes = observation.buffered_bytes;
                if (last !== null)
                    fields.last_receive_ms = now - last;
                if (!observation.deliberate && opened !== null) {
                    if (!this.recoveries.has(currentKey()) || this.recoveries.get(currentKey())!.capture)
                        this.recoveries.set(currentKey(), { at: now, connection, capture: false, delivery: false, playback: false });
                    while (this.recoveries.size > 64)
                        this.recoveries.delete(this.recoveries.keys().next().value!);
                }
                else if (observation.deliberate)
                    this.recoveries.delete(currentKey());
                if (this.active.get(currentKey())?.connection === connection)
                    this.active.delete(currentKey());
                emit('socket_closed', fields);
            },
        };
    }
    playbackStarted(key: string) { const a = this.active.get(key); if (!a?.opened)
        return; const r = this.recovery(key, 'playback'); if (r && 'recovery_ms' in r)
        this.emit('playback_started', a.connection, r); }
    async flush() {
        if (this.busy || !this.send || (!this.inFlight && !this.pending.length && !this.dropped))
            return;
        const epoch = this.epoch;
        this.busy = true;
        if (!this.inFlight) {
            // Transfer loss ownership to one immutable retry batch, outside the
            // overwriteable queue. Subsequent drops belong to the next report.
            const events: Event[] = this.droppedMarker();
            const pending = this.pending.slice(0, 32 - events.length);
            this.inFlight = { events: [...events, ...pending], pendingCount: pending.length };
            this.dropped = 0;
        }
        const batch = this.inFlight;
        try {
            await this.send(batch.events);
            if (epoch === this.epoch) {
                this.pending.splice(0, batch.pendingCount);
                this.inFlight = null;
            }
        }
        catch { /* Keep this exact batch for the next independent HTTP attempt. */ }
        finally {
            // A flush from a retired scope must not release the NEXT scope's flight.
            if (epoch === this.epoch)
                this.busy = false;
        }
    }
    private droppedMarker(): Event[] {
        return this.dropped ? [{ event: 'client_buffer_dropped', event_id: id(), connection_id: id(), t: this.wall(), hidden: this.hidden(), count: this.dropped }] : [];
    }
    /**
     * One trigger drains the queue (DEC-034): batch after batch until it is empty, so a
     * trigger never strands a tail. A failed batch stops the drain and stays as the exact
     * in-flight batch (same event ids) for the NEXT trigger; there is no retry loop and no
     * timer here. Events queued while a batch is in flight are picked up by the loop that
     * is already running. A reset ends the drain (scope fencing).
     */
    async drain() {
        const epoch = this.epoch;
        while (epoch === this.epoch) {
            if (this.busy || !this.send)
                return;
            if (!this.inFlight && !this.pending.length && !this.dropped)
                return;
            await this.flush();
            if (this.inFlight)
                return;
        }
    }
    /**
     * Retire this scope: hand everything still owed (an unacknowledged batch, the queue
     * behind it, and the drop count) to a one-shot drain through the CURRENT sender, and
     * reset the live instance at once so the next scope starts clean. A batch that fails
     * here is dropped: there is no later trigger to retry it. Events re-sent from a batch
     * that was in flight keep their ids, so the receiver can de-duplicate them.
     */
    retire(): Promise<void> {
        const send = this.send;
        const events: Event[] = this.inFlight
            ? [...this.inFlight.events, ...this.pending.slice(this.inFlight.pendingCount), ...this.droppedMarker()]
            : [...this.droppedMarker(), ...this.pending];
        this.reset();
        if (!send || !events.length)
            return Promise.resolve();
        return (async () => {
            for (let i = 0; i < events.length; i += 32) {
                try {
                    await send(events.slice(i, i + 32));
                }
                catch {
                    return;
                }
            }
        })();
    }
    reset() { this.epoch++; this.busy = false; this.pending = []; this.inFlight = null; this.dropped = 0; this.recoveries.clear(); this.active.clear(); this.send = null; this.onBoundary = null; }
}
export const connectionMeasurements = new ConnectionMeasurements();
