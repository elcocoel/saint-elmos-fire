// Minimal Orca runtime RPC client (same framing as the orca CLI). Never prints the token.
import { createConnection } from "node:net"; import { readFileSync } from "node:fs"; import { randomUUID } from "node:crypto";
const meta = JSON.parse(readFileSync(process.env.HOME + "/Library/Application Support/orca/orca-runtime.json", "utf8"));
const ep = meta.transports.find((t) => t.kind === "unix").endpoint;
export function call(method, params = {}, { stream = false, ms = 8000, onFrame } = {}) {
  return new Promise((resolve) => {
    const s = createConnection(ep); const id = randomUUID(); let buf = ""; const frames = [];
    const done = (r) => { s.destroy(); resolve(r); };
    const timer = setTimeout(() => done({ timeout: true, frames }), ms);
    s.on("connect", () => s.write(JSON.stringify({ id, authToken: meta.authToken, method, params }) + "\n"));
    s.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (!l.trim()) continue;
      const m = JSON.parse(l); if (m._keepalive) continue; frames.push(m); onFrame?.(m);
      if (!stream) { clearTimeout(timer); done(m); } } });
    s.on("error", (e) => { clearTimeout(timer); done({ socketError: String(e) }); });
  });
}
if (import.meta.url === `file://${process.argv[1]}` && process.argv[2]) { const r = await call(process.argv[2], JSON.parse(process.argv[3] || "{}")); console.log(JSON.stringify(r).slice(0, Number(process.argv[4] || 3000))); }
