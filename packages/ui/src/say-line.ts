// One plain line in the window from code that draws nothing itself (a setting that couldn't be saved). The window's own
// notice shows it (packages/chat-lifecycle/src/ChatLifecycle.tsx), the one a closed chat or a failed rename uses.
const EVENT = 'fire:say-line';

export function sayLine(text: string): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(EVENT, { detail: text }));
}

export function onSayLine(say: (text: string) => void): () => void {
  const listen = (event: Event) => { const text = (event as CustomEvent<unknown>).detail; if (typeof text === 'string' && text) say(text); };
  if (typeof window === 'undefined' || !window.addEventListener) return () => {};
  window.addEventListener(EVENT, listen);
  return () => window.removeEventListener(EVENT, listen);
}
