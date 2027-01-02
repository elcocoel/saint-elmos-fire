export function fakeViewFeed(scope: Record<string, unknown>) {
  const sockets = new Set<Socket>();
  scope.location ??= { href: 'http://127.0.0.1/' };

  class Socket {
    onmessage?: (event: { data: string }) => void;
    onclose?: (event?: { code: number; reason: string }) => void;

    constructor(address: URL) {
      if (address.pathname !== '/ws/view-changes') return;
      sockets.add(this);
      queueMicrotask(() => this.onmessage?.({ data: '{"reset":true}' }));
    }

    close(event?: { code: number; reason: string }) {
      sockets.delete(this);
      this.onclose?.(event);
    }
  }

  scope.WebSocket = Socket;
  return {
    emit(topic: string, value?: unknown) {
      for (const socket of sockets) socket.onmessage?.({ data: JSON.stringify({ topic, value }) });
    },
    disconnect(event?: { code: number; reason: string }) {
      for (const socket of sockets) socket.close(event);
    },
    count() { return sockets.size; },
  };
}
