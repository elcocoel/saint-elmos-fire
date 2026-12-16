export function fakeViewFeed(scope: Record<string, unknown>) {
  const sockets = new Set<Socket>();
  scope.location ??= { href: 'http://127.0.0.1/' };

  class Socket {
    onmessage?: (event: { data: string }) => void;
    onclose?: () => void;

    constructor(address: URL) {
      if (address.pathname !== '/ws/view-changes') return;
      sockets.add(this);
      queueMicrotask(() => this.onmessage?.({ data: '{"reset":true}' }));
    }

    close() {
      sockets.delete(this);
      this.onclose?.();
    }
  }

  scope.WebSocket = Socket;
  return {
    emit(topic: string, value?: unknown) {
      for (const socket of sockets) socket.onmessage?.({ data: JSON.stringify({ topic, value }) });
    },
    disconnect() {
      for (const socket of sockets) socket.close();
    },
    count() { return sockets.size; },
  };
}
