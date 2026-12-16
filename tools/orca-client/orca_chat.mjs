// Orca chat adapter probe: send / watch / cancel / approve over the local runtime socket.
import { call } from "./orca_rpc.mjs"; import { createHash, randomUUID } from "node:crypto";
const canon = (v) => v === null || typeof v !== "object" ? JSON.stringify(v ?? null)
  : Array.isArray(v) ? `[${v.map(canon).join(",")}]`
  : `{${Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, x]) => `${JSON.stringify(k)}:${canon(x)}`).join(",")}}`;
const fp = (method, sessionId, fields) => createHash("sha256").update(canon({ method, sessionId, fields })).digest("hex");
export async function history(sessionId, limit = 12) { const r = await call("agentSession.history", { sessionId, direction: "tail", limit }); return r.result?.page ?? r; }
export async function mutate(method, sessionId, fields, fingerprintMethod = method) {
  const page = await history(sessionId, 1);
  const envelope = { sessionId, clientOperationId: `${Date.now()}-${randomUUID().replace(/-/g, "")}`, expectedRuntimeFence: page.fence ?? null, payloadFingerprint: fp(fingerprintMethod, sessionId, fields) };
  return call(method, { envelope, ...fields }, { ms: 20000 });
}
export const send = (sessionId, text) => mutate("agentSession.send", sessionId, { body: { kind: "message", role: "user", blocks: [{ type: "text", text }] } });
export const cancel = (sessionId) => mutate("agentSession.cancel", sessionId, {});
export const textOf = (it) => (it.body?.blocks || []).filter((b) => b.type === "text").map((b) => b.text).join("");
// Watch: log every item change; resolve after `quietMs` with no change once the reply has started.
export async function watch(sessionId, { everyMs = 100, maxMs = 90000, quietMs = 5000, onChange, stopWhen } = {}) {
  const t0 = Date.now(); const seen = new Map(); let lastChange = Date.now(), started = false, log = [];
  const base = new Set((await history(sessionId, 30)).items?.map((i) => i.itemId) || []);
  while (Date.now() - t0 < maxMs) {
    const page = await history(sessionId, 12);
    for (const it of page.items || []) {
      if (base.has(it.itemId) && !seen.has(it.itemId)) continue;
      const len = textOf(it).length, prev = seen.get(it.itemId);
      if (!prev || prev.rev !== it.revision || prev.len !== len) {
        seen.set(it.itemId, { rev: it.revision, len }); lastChange = Date.now(); started = true;
        const row = { t: +((Date.now() - t0) / 1000).toFixed(2), kind: it.body?.kind, role: it.body?.role, status: it.body?.status ?? it.status, rev: it.revision, len, delta: len - (prev?.len ?? 0), tail: textOf(it).slice(-50) };
        log.push(row); onChange?.(row, it);
        if (stopWhen?.(row, it)) return log;
      }
    }
    if (started && Date.now() - lastChange > quietMs) break;
    await new Promise((r) => setTimeout(r, everyMs));
  }
  return log;
}
const isMain = import.meta.url === `file://${process.argv[1]}`;
const [cmd, sessionId, ...rest] = process.argv.slice(2);
if (isMain && cmd === "send") {
  const t0 = Date.now(); const r = await send(sessionId, rest.join(" "));
  console.log(`send -> ok=${r.ok} in ${Date.now() - t0}ms`, r.ok ? JSON.stringify(r.result).slice(0, 160) : JSON.stringify(r.error).slice(0, 400));
  if (r.ok) for (const row of await watch(sessionId)) console.log(JSON.stringify(row));
}
if (isMain) process.exit(0);

export const respondApproval = (sessionId, itemId, expectedRevision, optionId) => mutate("agentSession.respondToApproval", sessionId, { itemId, expectedRevision, optionId }, "agentSession.respondTo:approval");
