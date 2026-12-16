'use client';

/**
 * Low-overhead observability for the Push-to-Talk pointer→transport lifecycle.
 * Every checkpoint from the raw gesture (down/up/cancel) through the
 * pointer-hold reducer's outcome (start/commit/abort) to the wire
 * (socket_replay/flush/discard/dispatch_receipt) — never audio or
 * transcript content, just the event name and minimal identifying detail.
 * Exists so a physical-device acceptance pass can observe "release sends
 * once, cancel sends zero" instead of taking it on faith.
 */

export type PushToTalkTelemetryEvent =
  | 'down'
  | 'capture'
  | 'start'
  | 'up'
  | 'cancel'
  | 'commit'
  | 'abort'
  | 'socket_replay'
  | 'flush'
  | 'discard'
  | 'dispatch_receipt';

export type PushToTalkTelemetryDetail = {
  source?: 'pointer' | 'keyboard';
  sourceId?: number;
  mode?: string;
};

export type PushToTalkTelemetrySink = (
  event: PushToTalkTelemetryEvent,
  detail: PushToTalkTelemetryDetail,
) => void;

const defaultSink: PushToTalkTelemetrySink = (event, detail) => {
  if (typeof console === 'undefined') return;
  console.debug(`[push-to-talk] ${event}`, detail);
};

let sink: PushToTalkTelemetrySink = defaultSink;

/** Tests (and any future real sink) override this; never used to inject
 *  audio or transcript content, only to observe the lifecycle. */
export function setPushToTalkTelemetrySink(next: PushToTalkTelemetrySink | null): void {
  sink = next ?? defaultSink;
}

export function recordPushToTalkEvent(
  event: PushToTalkTelemetryEvent,
  detail: PushToTalkTelemetryDetail = {},
): void {
  sink(event, detail);
}
