/** Hermes desktop's setup ordering, using its native operations and outcomes. */
export type NativeMcpOperation = (operation: string, args: Record<string, unknown>) => Promise<Record<string, any>>;
export interface McpSetupRequest { server: string; action: string; reason?: string }
export interface McpSetupOutcome { server: string; status: string; detail?: string }

export async function runMcpSetup(request: McpSetupRequest, operation: NativeMcpOperation, options: {
  env?: Record<string, string>;
  config?: Record<string, unknown>;
  onAuthorization?: (url: string) => void;
  onFlow?: (id: string) => void;
  cancelled?: () => boolean;
  pause?: () => Promise<void>;
} = {}): Promise<McpSetupOutcome> {
  const name = request.server;
  const pause = options.pause ?? (() => new Promise<void>(resolve => setTimeout(resolve, 1000)));
  if (request.action === 'enable') {
    await operation('enable', { name, enabled: true });
    return { server: name, status: 'enabled' };
  }
  if (request.action === 'authorize') {
    let flow = await operation('authorize', { name });
    options.onFlow?.(flow.flow_id);
    let shown = '';
    while (flow.status !== 'approved') {
      if (options.cancelled?.()) return { server: name, status: 'declined' };
      if (flow.status === 'error') throw new Error(String(flow.error));
      if (flow.authorization_url && flow.authorization_url !== shown) {
        shown = flow.authorization_url;
        options.onAuthorization?.(shown);
      }
      await pause();
      flow = await operation('status', { flow_id: flow.flow_id });
    }
    return { server: name, status: 'authorized' };
  }
  const installed = options.config
    ? await operation('add_raw', { name, config: options.config })
    : await operation('install', { name, env: options.env ?? {} });
  if (installed.background && installed.action) {
    for (;;) {
      if (options.cancelled?.()) return { server: name, status: 'declined' };
      const status = await operation('action_status', { name: installed.action });
      if (!status.running) {
        if (status.exit_code !== 0) throw new Error(String(status.output ?? status.log ?? `Native install exited ${status.exit_code}`));
        break;
      }
      await pause();
    }
  }
  return { server: name, status: 'installed' };
}
