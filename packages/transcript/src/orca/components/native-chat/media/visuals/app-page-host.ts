// The host half of the MCP Apps standard (SEP-1865) for a page an app's tool sent: JSON-RPC with the page in its frame.
// Ported from Orca v1.4.328, src/renderer/src/components/native-chat/mcp-apps/ (mcp-app-host.ts, mcp-app-style-variables.ts;
// MIT, Lovecast Inc.), without what Fire has no place for: model context, downloads and full screen.

const PROTOCOL = '2026-01-26';
const MAX_MESSAGE = 256 * 1024;
const MAX_PENDING = 16;

type Params = Record<string, unknown>;
type Id = string | number;

export type AppPageContext = Readonly<{ theme: 'light' | 'dark'; styles: { variables: Record<string, string> } }>;

export type AppPageOptions = Readonly<{
  post: (message: unknown) => void;
  context: () => AppPageContext;
  csp?: unknown;
  call: Readonly<{ input: unknown; result: unknown }>;
  callTool: (name: string, args: Params, signal: AbortSignal) => Promise<unknown>;
  readResource: (uri: string) => Promise<unknown>;
  openLink: (url: string) => void;
  sendMessage: (text: string) => Promise<void>;
  onHeight: (height: number) => void;
}>;

const isRecord = (value: unknown): value is Params => typeof value === 'object' && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is Id => typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));

/** The standard's style variables, from the values Fire's own visuals get (visual-document.ts `themeValues`). */
export function appPageVariables(values: Readonly<Record<string, string>>): Record<string, string> {
  const pairs: [string, string | undefined][] = [
    ['--color-background-primary', values.background], ['--color-background-secondary', values.card],
    ['--color-background-tertiary', values.muted], ['--color-background-inverse', values.foreground],
    ['--color-text-primary', values.foreground], ['--color-text-secondary', values['muted-foreground']],
    ['--color-text-tertiary', values['muted-foreground']], ['--color-text-inverse', values.background],
    ['--color-text-danger', values.destructive], ['--color-border-primary', values.border],
    ['--color-border-secondary', values.border], ['--color-border-danger', values.destructive],
    ['--color-ring-primary', values.primary], ['--font-sans', values['font-sans']], ['--font-mono', values['font-mono']],
  ];
  return Object.fromEntries(pairs.filter((pair): pair is [string, string] => Boolean(pair[1])));
}

/** The words of a `ui/message`; null when it holds anything else. */
function wordsOf(params: Params): string | null {
  const blocks = Array.isArray(params.content) ? params.content : [params.content];
  if (params.role !== 'user' || !blocks.every((block) => isRecord(block) && block.type === 'text' && typeof block.text === 'string')) return null;
  return (blocks as { text: string }[]).map((block) => block.text).join('\n').trim() || null;
}

export function createAppPageHost(options: AppPageOptions) {
  let initialized = false;
  let disposed = false;
  let sent = '';
  const pending = new Map<Id, AbortController>();
  const post = (message: Params) => { if (!disposed) options.post({ jsonrpc: '2.0', ...message }); };
  const fail = (id: Id, code: number, message: string) => post({ id, error: { code, message } });

  function answer(id: Id, run: (signal: AbortSignal) => unknown) {
    if (pending.size >= MAX_PENDING) return fail(id, -32000, 'Too many requests in flight.');
    const controller = new AbortController();
    pending.set(id, controller);
    void (async () => run(controller.signal))().then(
      (result) => { if (!controller.signal.aborted) post({ id, result: result ?? {} }); },
      (error: unknown) => { if (!controller.signal.aborted) fail(id, -32000, error instanceof Error && error.message ? error.message : 'Request failed.'); },
    ).finally(() => { if (pending.get(id) === controller) pending.delete(id); });
  }

  function request(id: Id, method: string, params: Params) {
    if (method === 'ui/initialize') {
      const context = options.context();
      sent = JSON.stringify(context);
      return post({ id, result: {
        protocolVersion: PROTOCOL,
        hostInfo: { name: 'fire', version: '1' },
        hostCapabilities: { openLinks: {}, serverTools: {}, serverResources: {}, message: { text: {} }, sandbox: options.csp ? { csp: options.csp } : {} },
        hostContext: { ...context, displayMode: 'inline', availableDisplayModes: ['inline'], locale: navigator.language,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      } });
    }
    if (method === 'ping') return post({ id, result: {} });
    if (method === 'tools/call') {
      const { name, arguments: args = {} } = params;
      if (typeof name !== 'string' || !name.trim() || !isRecord(args)) return fail(id, -32602, 'tools/call needs a tool name and object arguments.');
      return answer(id, (signal) => options.callTool(name, args, signal));
    }
    if (method === 'resources/read') {
      const { uri } = params;
      if (typeof uri !== 'string' || !uri.trim()) return fail(id, -32602, 'resources/read needs a uri.');
      return answer(id, () => options.readResource(uri));
    }
    if (method === 'ui/open-link') {
      const { url } = params;
      if (typeof url !== 'string') return fail(id, -32602, 'Only http(s) links can be opened.');
      return answer(id, () => options.openLink(url));
    }
    if (method === 'ui/message') {
      const text = wordsOf(params);
      if (text === null) return fail(id, -32602, 'Only text can be sent.');
      return answer(id, () => options.sendMessage(text));
    }
    if (method === 'ui/request-display-mode') return post({ id, result: { mode: 'inline' } });
    return fail(id, -32601, `Method not found: ${method}`);
  }

  function notified(method: string, params: Params) {
    if (method === 'notifications/cancelled' && isId(params.requestId)) pending.get(params.requestId)?.abort();
    else if (method === 'ui/notifications/size-changed' && typeof params.height === 'number') options.onHeight(params.height);
    else if (method === 'ui/notifications/initialized' && !initialized) {
      initialized = true;
      const { input, result } = options.call;
      post({ method: 'ui/notifications/tool-input', params: { arguments: isRecord(input) ? input : {} } });
      if (result) post({ method: 'ui/notifications/tool-result', params: result });
      refresh();
    }
  }

  /** The theme changed: the page hears it once it is listening. */
  function refresh() {
    const context = options.context();
    if (!initialized || sent === (sent = JSON.stringify(context))) return;
    post({ method: 'ui/notifications/host-context-changed', params: context });
  }

  return {
    refresh,
    /** One message of the page, from the document this host was made for. */
    receive(data: unknown) {
      if (disposed || !isRecord(data) || data.jsonrpc !== '2.0' || typeof data.method !== 'string') return;
      const id = isId(data.id) ? data.id : undefined;
      let json = '';
      try { json = JSON.stringify(data); } catch { /* not JSON: refused below */ }
      if (!json || json.length > MAX_MESSAGE) {
        if (id !== undefined) fail(id, -32600, 'Message too large.');
        return;
      }
      const { params } = JSON.parse(json) as Params;
      if (id === undefined) notified(data.method, isRecord(params) ? params : {});
      else request(id, data.method, isRecord(params) ? params : {});
    },
    dispose() {
      disposed = true;
      for (const controller of pending.values()) controller.abort();
      pending.clear();
    },
  };
}
