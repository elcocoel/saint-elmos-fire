// render.ts — the ONE generic interpreter of a declared view tree.
// It has NO knowledge of any specific section. Give it a page declaration
// (sections → blocks → rows → controls) + a context (the manifest data catalogs,
// the copy templates, and named projection functions) and it emits the UI.
//
// This is the only hand-written render code in the door, and it is universal:
// growing the app = growing the DECLARATION, never this file. Native will host the
// same interpreter in SwiftUI so both doors render one declaration.

import { selectState } from "./stateSwitch";
import { mergeComboOptions } from "./comboValue";
import { resolveActionLabel } from "./labelSwitch";

export type Ctx = {
  manifest: any;
  runtime?: any;
  item?: any;
  proj?: Record<string, string>;
  projections: Record<string, (item: any, manifest: any) => Record<string, string>>;
};

// null/undefined ⇒ "" — the web twin of the native DeclaredJSON.displayString,
// where an absent binding (e.g. a `runtime:` path with no live host) is honest
// empty, never the literal "undefined"/"null" (Doctrine 1; keeps the pill/text
// render in parity with the SwiftUI interpreter).
const esc = (s: any) => (s == null ? "" : String(s)).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!));
// Attribute-value escaper: additionally guards the quote chars so a JSON blob can
// ride a single-quoted data-attribute (the `data-act` dispatch descriptor).
const escAttr = (s: any) => (s == null ? "" : String(s)).replace(/[&<>'"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[c]!));
const dot = (o: any, p: string) => p.split(".").reduce((a, k) => (a == null ? a : a[k]), o);

// A VALUE reference. Plain string = literal. Prefixes bind to the declaration:
//   item:field        → the current repeater item's field
//   proj:field        → a field from the named projection computed for this item
//   copy:key          → manifest.copy.template[key] (a declared string)
//   man:dotted.path   → any value in the manifest (declared data)
export function val(ref: any, ctx: Ctx): any {
  if (typeof ref !== "string") return ref;
  const i = ref.indexOf(":");
  if (i < 0) return ref;
  const kind = ref.slice(0, i), rest = ref.slice(i + 1);
  switch (kind) {
    case "item": return dot(ctx.item, rest);
    case "proj": return ctx.proj?.[rest] ?? "";
    case "copy": return dot(ctx.manifest.copy.template, rest) ?? "";
    case "man": return dot(ctx.manifest, rest);
    case "runtime": return dot(ctx.runtime ?? {}, rest);
    default: return ref;
  }
}

// v1.1 ACT — a control carrying an `action` becomes interactive. The interpreter
// emits the RESOLVED dispatch descriptor as data-attributes; the door's click driver
// (app.ts) reads them, runs its own adapter (the IO), and hands the result to the
// shared dispatch twin (src/action.ts). We resolve the write's params HERE — the
// `settingsKey`, and the `next` value (an explicit per-option id for a segment, else
// `params.value`) — so the driver receives a concrete (op, policy, next). The
// interpreter renders; the twin decides the frames. Never re-derives a rule.
function actAttrs(action: any, ctx: Ctx, explicitNext?: any): string {
  // Resolve EVERY param binding here (settingsKey, a connector `key`, a `value`, …)
  // so the door's driver receives concrete params — it never re-resolves a binding.
  const params: Record<string, any> = {};
  for (const [k, v] of Object.entries(action.params ?? {})) params[k] = val(v, ctx);
  const next = explicitNext !== undefined ? explicitNext : params.value;
  const desc = {
    op: action.op,
    navigate: action.navigate,
    policy: action.policy ?? "confirmed",
    params,
    paramRefs: action.params ?? {},
    feedback: action.feedback ?? null,
    busyLabel: action.busyLabel != null ? val(action.busyLabel, ctx) : null,
    confirm: action.confirm != null ? val(action.confirm, ctx) : null,
  };
  return ` data-act='${escAttr(JSON.stringify(desc))}' data-act-next='${escAttr(next == null ? "" : String(next))}'`;
}

function actionLabel(action: any, ctx: Ctx, fallback: string): string {
  return resolveActionLabel({
    label: val(action.label, ctx),
    labelSwitch: action.labelSwitch ? {
      when: val(action.labelSwitch.when, ctx),
      onTrue: val(action.labelSwitch.onTrue, ctx),
      onFalse: val(action.labelSwitch.onFalse, ctx),
    } : undefined,
  }, fallback);
}

// An actionable text input dispatches on Return, not on every keystroke or blur.
// Keep the same resolved descriptor, under a distinct attribute consumed by the
// live-region key driver.
function submitAttrs(action: any, ctx: Ctx): string {
  return actAttrs(action, ctx).replace(" data-act=", " data-submit-act=");
}

type FormRender = { values: Record<string, any> };

function formFieldValue(c: any, ctx: Ctx, form?: FormRender): any {
  if (form && typeof c.field === "string" && c.field in form.values) return form.values[c.field];
  return val(c.value, ctx) ?? c.default ?? c.defaultValue ?? "";
}

function fieldAttrs(c: any): string {
  if (typeof c.field !== "string" || c.field === "") return "";
  const required = c.rules?.required === true ? " required" : "";
  const optional = c.optional === true ? " data-optional=\"true\"" : "";
  return ` name="${escAttr(c.field)}" data-field="${escAttr(c.field)}"${required}${optional}`;
}

function liveBindingAttr(c: any): string {
  return typeof c.value === "string" && c.value.includes(":")
    ? ` data-bind-ref="${escAttr(c.value)}"`
    : "";
}

function control(c: any, ctx: Ctx, form?: FormRender): string {
  if (!gated(c, ctx)) return "";
  // v1.1 ACT — async-state alternates: if the control's `stateSwitch.on` resolves
  // to a declared alternate state, render that node instead of the base control.
  // The SELECTION is the shared twin (src/stateSwitch.ts); this only swaps the node.
  if (c.stateSwitch) {
    const present = Object.keys(c.stateSwitch).filter((k) => k !== "on");
    const chosen = selectState(present, String(val(c.stateSwitch.on, ctx) ?? ""));
    if (chosen) return control(c.stateSwitch[chosen], ctx, form);
  }
  switch (c.type) {
    case "text": return `<span>${esc(val(c.value, ctx))}</span>`;
    case "monogram": return `<span class="mono-chip">${esc(val(c.value, ctx))}</span>`;
    case "pill": return `<span class="pill t-${esc(val(c.tone, ctx) || "unknown")}"><span class="dot"></span>${esc(val(c.label, ctx))}</span>`;
    case "button": {
      const emptyRef = c.disabledWhenEmpty;
      const disabled = !!val(c.disabled, ctx)
        || (emptyRef != null && String(val(emptyRef, ctx) ?? "").trim() === "");
      const emptyAttr = emptyRef != null ? ` data-disabled-when-empty="${escAttr(emptyRef)}"` : "";
      return `<button class="btn${c.action ? " act" : ""}"${c.action ? actAttrs(c.action, ctx) : ""}${emptyAttr}${disabled ? " disabled" : ""}>${esc(val(c.label, ctx))}</button>`;
    }
    case "link": { const href = val(c.href, ctx); return href ? `<a class="btn" href="${esc(href)}" target="_blank" rel="noreferrer">${esc(val(c.label, ctx))} ↗</a>` : ""; }
    case "secret": return `<input class="secret" type="password"${fieldAttrs(c)}${liveBindingAttr(c)} placeholder="${escAttr(val(c.placeholder, ctx) || "•••")}" value="${escAttr(formFieldValue(c, ctx, form))}" />`;
    case "segment": {
      const opts = (val(c.options, ctx) as any[]) ?? [];
      const sel = formFieldValue(c, ctx, form) || val(c.selected, ctx);
      return `<div class="seg">${opts.map((o) => {
        const oid = o.id ?? o.value;
        const a = c.action ? actAttrs(c.action, ctx, oid) : "";
        return `<span class="${oid === sel ? "on" : ""}${c.action ? " act" : ""}"${a} data-option-value="${escAttr(oid)}">${esc(o.label)}</span>`;
      }).join("")}</div>`;
    }
    case "swatch": {
      const colors = (val(c.colors, ctx) as string[]) ?? [];
      return `<div class="swatches">${colors.map((s) => `<span style="background:${esc(s)}"></span>`).join("")}</div>`;
    }
    case "select": {
      // A single-select. A declared action upgrades the tracer chip into a native
      // dropdown; the door's delegated `change` driver supplies the chosen option
      // as `next` and the shared dispatch twin owns the write state.
      const opts = (val(c.options, ctx) as any[]) ?? [];
      const cur = formFieldValue(c, ctx, form);
      const disabled = !!val(c.disabled, ctx);
      // v1.3.1 freeEntry — a combobox: pick from the catalog OR type ANY value. The
      // provider is the authority on its own models, so the picker must never REFUSE a
      // model it would serve (a just-shipped id, or a stale/foreign current). The OPTION
      // LIST is the shared comboValue twin (catalog ∪ current); free entry itself is this
      // `<input list>` accepting any typed value. The `change`/`input` driver reads
      // `el.value` as `next` exactly like the plain select, so the write path is identical.
      if (c.freeEntry) {
        const optValue = (o: any) => (o != null && typeof o === "object" ? (o.value ?? o.id ?? "") : String(o ?? ""));
        const listed = mergeComboOptions(opts.map(optValue), cur == null ? "" : String(cur));
        const disc = ctx.item ? String(ctx.item.id ?? ctx.item.key ?? ctx.item.provider ?? ctx.item.name ?? "") : "";
        const listId = `cmb-${c.field ?? c.settingsKey ?? "opt"}${disc ? "-" + disc : ""}`;
        const labelFor = (v: string) => { const o = opts.find((x) => optValue(x) === v); return (o && typeof o === "object" && o.label) ? String(o.label) : v; };
        return `<input class="select combo${c.action ? " act" : ""}" list="${escAttr(listId)}"${fieldAttrs(c)}${c.action ? actAttrs(c.action, ctx, cur) : ""} value="${escAttr(cur == null ? "" : String(cur))}" placeholder="${escAttr(val(c.placeholder, ctx) || "")}" autocomplete="off" spellcheck="false"${disabled ? " disabled" : ""} />`
          + `<datalist id="${escAttr(listId)}">` + listed.map((v) => `<option value="${escAttr(v)}"${labelFor(v) !== v ? ` label="${escAttr(labelFor(v))}"` : ""}></option>`).join("") + `</datalist>`;
      }
      const sel = opts.find((o) => o.value === cur) ?? opts[0];
      if (c.action || c.field) {
        return `<select class="select${c.action ? " act" : ""}"${fieldAttrs(c)}${c.action ? actAttrs(c.action, ctx, cur) : ""}${disabled ? " disabled" : ""}>` + opts.map((o) => {
          const value = o.value ?? o.id ?? "";
          return `<option value="${escAttr(value)}"${value === cur ? " selected" : ""}>${esc(o.label ?? value)}</option>`;
        }).join("") + `</select>`;
      }
      return `<span class="select">${esc(sel?.label ?? "")}<span class="chev">▾</span></span>`;
    }
    case "toggle": {
      const on = !!formFieldValue(c, ctx, form);
      // v1.1 ACT — an actionable toggle dispatches the boolean flip (`!on`) and shows
      // the per-item $busy state while the optimistic write is in flight.
      const busy = c.action ? !!val("item:$busy", ctx) : false;
      const a = c.action ? actAttrs(c.action, ctx, !on) : "";
      return `<span class="toggle ${on ? "on" : ""}${c.action ? " act" : ""}${busy ? " busy" : ""}"${a}><span class="knob"></span></span>`;
    }
    case "liveness": {
      const s = String(val(c.value, ctx) || "unknown");
      return `<span class="dot live-${esc(s)}" title="${esc(s)}"></span>`;
    }
    case "textInput": {
      const value = formFieldValue(c, ctx, form);
      const disabled = !!val(c.disabled, ctx);
      const attrs = `${fieldAttrs(c)}${liveBindingAttr(c)}${c.action ? submitAttrs(c.action, ctx) : ""} placeholder="${escAttr(val(c.placeholder, ctx) || "")}"${disabled ? " disabled" : ""}`;
      return c.multiline
        ? `<textarea class="secret" rows="${Number(c.multiline) || 1}"${attrs}>${esc(value)}</textarea>`
        : `<input class="secret"${attrs} value="${escAttr(value)}" />`;
    }
    case "checkbox": {
      const checked = !!formFieldValue(c, ctx, form);
      const action = c.action ? actAttrs(c.action, ctx, !checked) : "";
      return `<input type="checkbox" class="${c.action ? "act" : ""}"${fieldAttrs(c)}${action}${checked ? " checked" : ""} />`;
    }
    // v1.4 codeBlock — the ceremony's device code: selectable mono text, the web
    // twin of DeclaredControls' codeBlock (a bound value, never an input).
    case "codeBlock": return `<code class="code-block">${esc(val(c.value, ctx))}</code>`;
    case "progress": return `<span class="spinner"></span>`;
    case "banner": return `<div class="banner t-${esc(val(c.tone, ctx) || "unknown")}"><span class="dot"></span>${esc(val(c.label, ctx))}</div>`;
    case "profile": {
      const name = esc(val(c.name, ctx)), email = esc(val(c.email, ctx) || ""), role = esc(val(c.role, ctx) || ""), mono = esc(val(c.monogram, ctx) || "");
      return `<div class="profile"><span class="mono-chip">${mono}</span><div><div class="label">${name}</div>${email ? `<div class="desc">${email}</div>` : ""}</div>${role ? `<span class="pill t-ok">${role}</span>` : ""}</div>`;
    }
    case "optionCardButton": {
      const state = String(val(c.state, ctx) || "unknown");
      const stateLabel = String(val(c.stateLabel, ctx) || state);
      const disabled = !!val(c.disabled, ctx);
      const action = c.action ? actAttrs(c.action, ctx) : "";
      return `<button type="button" class="option-card t-${escAttr(state)}${c.action ? " act" : ""}"${action}${disabled ? " disabled" : ""}><span class="option-card-head"><span class="label">${esc(val(c.label, ctx))}</span><span class="pill t-${escAttr(state)}"><span class="dot"></span>${esc(stateLabel)}</span></span><span class="desc">${esc(val(c.desc, ctx))}</span></button>`;
    }
    case "artifactStatusStrip": {
      const raw = val(c.artifacts, ctx) ?? [];
      const artifacts = Array.isArray(raw)
        ? raw
        : Object.entries(raw).map(([name, status]) => ({ name, status }));
      return `<div class="artifact-strip">${artifacts.map((a: any) => `<span class="artifact t-${escAttr(a.status || "missing")}"><span class="dot"></span>${esc(a.name || a.artifact || "")}</span>`).join("")}</div>`;
    }
    case "presenceStrip": {
      const seats = (val(c.seats, ctx) as any[]) ?? [];
      const selected = val(c.selected, ctx);
      const selectedId = selected && typeof selected === "object"
        ? (selected.id ?? selected.instance ?? selected.agent ?? "")
        : selected;
      return `<div class="presence-strip">${seats.map((seat: any) => {
        const id = seat?.id ?? seat?.instance ?? seat?.agent ?? "";
        const label = seat?.monogram ?? seat?.name ?? seat?.label ?? id;
        const state = seat?.state ?? "unknown";
        return `<span class="presence-seat${id === selectedId ? " selected" : ""}" data-state="${escAttr(state)}"><span class="presence-ring"><span class="mono-chip">${esc(label)}</span></span></span>`;
      }).join("")}</div>`;
    }
    default: return "";
  }
}

const ctrls = (list: any[] | undefined, ctx: Ctx, form?: FormRender) => (list ?? []).map((c) => control(c, ctx, form)).join("");

// `when` gate: a block/row renders only if its binding resolves truthy (a present
// runtime value, a non-empty list). Missing/empty ⇒ skipped — honest, never faked.
function gated(node: any, ctx: Ctx): boolean {
  if (node.when === undefined) return true;
  const w = val(node.when, ctx);
  return !!w && !(Array.isArray(w) && w.length === 0);
}

function rowHTML(r: any, ctx: Ctx, form?: FormRender): string {
  if (!gated(r, ctx)) return "";
  const leading = r.leading ? `<div class="leading">${ctrls(r.leading, ctx, form)}</div>` : "";
  const labelText = val(r.label, ctx);
  // GRACEFUL-ERROR LAW: when a row's label resolves to the same text as one of
  // its banners, the label is redundant noise — the banner (the one toast) is
  // the single place the message shows. A declaration that binds the same
  // runtime string to both slots cannot shout it twice.
  const resolved = (c: any): any => {
    if (c?.stateSwitch) {
      const present = Object.keys(c.stateSwitch).filter((k) => k !== "on");
      const chosen = selectState(present, String(val(c.stateSwitch.on, ctx) ?? ""));
      if (chosen) return resolved(c.stateSwitch[chosen]);
    }
    return c;
  };
  const dupBanner = (r.controls ?? []).some((c: any) => {
    const node = resolved(c);
    return node?.type === "banner" && val(node.label, ctx) === labelText;
  });
  const label = dupBanner ? "" : `<div class="label">${esc(labelText)}</div>`;
  const layout = r.layout ? ` row-${r.layout}` : "";
  const statusControls = r.layout === "stacked"
    ? (r.controls ?? []).filter((c: any) => c.type === "liveness" || c.type === "pill")
    : [];
  const actionControls = r.layout === "stacked"
    ? (r.controls ?? []).filter((c: any) => c.type !== "liveness" && c.type !== "pill")
    : (r.controls ?? []);
  const rowAction = r.action ? ` role="button" tabindex="0"${actAttrs(r.action, ctx)}` : "";
  return `<div class="row${layout}"${rowAction}>${leading}<div class="main">${label}` +
    `${r.desc != null ? `<div class="desc">${esc(val(r.desc, ctx))}</div>` : ""}</div>` +
    `${statusControls.length ? `<div class="stacked-status">${ctrls(statusControls, ctx, form)}</div>` : ""}` +
    `<div class="controls">${ctrls(actionControls, ctx, form)}</div></div>`;
}

function cardHTML(title: string, icon: string | undefined, monogram: string | undefined, inner: string, iconSvg: (k: string) => string): string {
  const lead = monogram ? `<span class="mono-chip">${esc(monogram)}</span>` : icon ? iconSvg(icon) : "";
  const head = title ? `<div class="card-head">${lead}<span class="card-title">${esc(title)}</span></div>` : "";
  return `<div class="card">${head}${inner}</div>`;
}
const kids = (b: any, ctx: Ctx, iconSvg: (k: string) => string) => (b.blocks ?? []).map((x: any) => block(x, ctx, iconSvg)).join("");

function block(b: any, ctx: Ctx, iconSvg: (k: string) => string): string {
  if (!gated(b, ctx)) return "";
  if (b.type === "group") return kids(b, ctx, iconSvg);
  if (b.type === "appBar") {
    const leading = b.leading
      ? `<button type="button" class="app-bar-leading btn act"${actAttrs(b.leading, ctx)}>‹</button>`
      : "";
    const trailing = ctrls(b.trailing, ctx);
    return `<div class="app-bar">${leading}<div class="app-bar-brand">${esc(val(b.brand, ctx))}</div><div class="app-bar-breadcrumb">${esc(val(b.breadcrumb, ctx))}</div><div class="app-bar-trailing">${trailing}</div></div>`;
  }
  if (b.type === "card") {
    const inner = (b.rows ?? []).map((r: any) => rowHTML(r, ctx)).join("") + kids(b, ctx, iconSvg);
    return cardHTML(val(b.title, ctx), b.icon, undefined, inner, iconSvg);
  }
  if (b.type === "cardRepeater") {
    const items = (val(b.each, ctx) as any[]) ?? [];
    if (!items.length && b.emptyText) return cardHTML(val(b.title, ctx), b.icon, undefined, `<div class="row"><div class="main"><div class="desc">${esc(b.emptyText)}</div></div></div>`, iconSvg);
    return items.map((item) => {
      const sub: Ctx = { ...ctx, item, proj: b.projection ? ctx.projections[b.projection]?.(item, ctx.manifest) : undefined };
      const inner = (b.rows ?? []).map((r: any) => rowHTML(r, sub)).join("") + kids(b, sub, iconSvg);
      return cardHTML(val(b.title, sub), b.icon, b.monogram ? val(b.monogram, sub) : undefined, inner, iconSvg);
    }).join("");
  }
  if (b.type === "rowRepeater") {
    const items = (val(b.each, ctx) as any[]) ?? [];
    const rows = items.length
      ? items.map((item) => rowHTML(b.row, {
          ...ctx,
          item,
          proj: b.projection ? ctx.projections[b.projection]?.(item, ctx.manifest) : undefined,
        })).join("")
      : b.emptyText ? `<div class="row"><div class="main"><div class="desc">${esc(b.emptyText)}</div></div></div>` : "";
    return cardHTML(val(b.card.title, ctx), b.card.icon, undefined, rows, iconSvg);
  }
  if (b.type === "readiness") {
    // Bare, cardless status rows (native `ConstellationSettingsReadinessRow`).
    return `<div class="readiness">` + (b.rows ?? []).map((r: any) => {
      const tone = val(r.health, ctx) || "unknown";
      return `<div class="row"><span class="dot t-${esc(tone)}"></span><div class="main"><div class="label">${esc(val(r.title, ctx))}</div>` +
        `${r.description != null ? `<div class="desc">${esc(val(r.description, ctx))}</div>` : ""}</div>` +
        `<div class="controls"><span class="pill t-${esc(tone)}"><span class="dot"></span>${esc(val(r.pill ?? r.title, ctx))}</span>${ctrls(r.controls, ctx)}</div></div>`;
    }).join("") + `</div>`;
  }
  if (b.type === "ceremony") {
    const pending = b.pending ?? {};
    const panel = (pending.panel ?? []).map((r: any) => rowHTML(r, ctx)).join("");
    const complete = pending.complete;
    const submit = complete
      ? `<button type="button" class="btn act"${actAttrs(complete, ctx)}>${esc(actionLabel(complete, ctx, "Continue"))}</button>`
      : "";
    return `<div class="ceremony" data-ceremony="${escAttr(b.id)}">${panel}${submit}</div>`;
  }
  if (b.type === "form") {
    const values: Record<string, any> = {};
    for (const row of b.rows ?? []) for (const c of row.controls ?? []) {
      if (typeof c.field !== "string") continue;
      values[c.field] = Object.prototype.hasOwnProperty.call(b.prefill ?? {}, c.field)
        ? val(b.prefill[c.field], ctx)
        : formFieldValue(c, ctx);
    }
    const form: FormRender = { values };
    const error = b.error != null ? String(val(b.error, ctx) || "") : "";
    const submit = b.submit ?? {};
    const inner = (b.rows ?? []).map((r: any) => rowHTML(r, ctx, form)).join("")
      + (error ? `<div class="banner t-error"><span class="dot"></span>${esc(error)}</div>` : "")
      + `<button type="submit" class="btn act"${actAttrs(submit, ctx)}>${esc(val(submit.label, ctx) || "Submit")}</button>`;
    const optionalFields = Array.from(new Set([
      ...(b.optionalFields ?? []),
      ...(b.rows ?? []).flatMap((row: any) => (row.controls ?? []).filter((c: any) => c.optional === true).map((c: any) => c.field)),
    ])).filter(Boolean);
    return `<form class="declared-form" data-declared-form="true" data-optional-fields="${escAttr(JSON.stringify(optionalFields))}">${inner}</form>`;
  }
  return "";
}

export function renderSection(
  section: any,
  ctx: Ctx,
  iconSvg: (k: string) => string,
  options: { showsHeader?: boolean } = {},
): string {
  const showsHeader = options.showsHeader !== false;
  const head = showsHeader
    ? `<div class="page-title">${esc(section.label)}</div>` +
      (section.subtitle ? `<p class="page-sub">${esc(section.subtitle)}</p>` : "")
    : "";
  const blocks = (section.blocks ?? []).map((b: any) => block(b, ctx, iconSvg)).join("");
  const gap = section.coverage === "gap" && (section.blocks ?? []).length === 0
    ? `<div class="gapnote big"><span class="cover t-error"></span><span>DECLARATION GAP — this section has no declared blocks yet. Add them to constellation-settings.page.json to bring it online.</span></div>`
    : "";
  return head + blocks + gap;
}

export type CompositionPresentation = "regular" | "compact";
export type CompositionBoundaryRenderer = (slotID: string, boundary: string) => string | undefined;
export const passesCompositionGate = (node: any, ctx: Ctx): boolean => gated(node, ctx);

/** ADR-0035 composition interpreter. It renders the complete declared viewport tree;
 * region leaves delegate to the existing block interpreter and live-boundary leaves
 * resolve through a required host registry. No surface geometry is invented here. */
export function renderComposition(
  page: any,
  compositionID: string,
  presentation: CompositionPresentation,
  ctx: Ctx,
  iconSvg: (k: string) => string,
  renderBoundary: CompositionBoundaryRenderer,
): string {
  const composition = page.compositions?.[compositionID];
  if (!composition) throw new Error(`Missing declared composition: ${compositionID}`);
  const root = composition.presentations?.[presentation]?.root;
  if (!root) throw new Error(`Missing declared composition presentation: ${compositionID}.${presentation}`);

  const nodeHTML = (node: any): string => {
    if (!gated(node, ctx)) return "";
    const classes = [
      "declared-composition-node",
      `declared-node-${node.type}`,
      node.axis ? `declared-axis-${node.axis}` : "",
      `declared-role-${node.role}`,
      `declared-width-${node.size?.width}`,
      `declared-height-${node.size?.height}`,
      `declared-scroll-${node.scroll}`,
      `declared-anchor-${node.anchor}`,
    ].filter(Boolean).join(" ");
    const resize = node.resize
      ? ` data-resize-axis="${escAttr(node.resize.axis)}" data-resize-min="${escAttr(node.resize.min)}" data-resize-ideal="${escAttr(node.resize.ideal)}" data-resize-max="${escAttr(node.resize.max)}" data-resize-storage="${escAttr(node.resize.storageKey)}"`
      : "";
    const open = `<div class="${classes}" data-composition-node="${escAttr(node.id)}"${resize}>`;

    if (node.type === "stack" || node.type === "split") {
      return `${open}${(node.children ?? []).map(nodeHTML).join("")}</div>`;
    }
    if (node.type === "region") {
      const section = (page.sections ?? []).find((candidate: any) => candidate.id === node.section);
      if (!section) throw new Error(`Missing declared composition section: ${node.section}`);
      const regional = {
        ...section,
        blocks: (section.blocks ?? []).filter((candidate: any) => candidate.region === node.region),
      };
      return `${open}${renderSection(regional, ctx, iconSvg, { showsHeader: node.chrome === "section" })}</div>`;
    }
    if (node.type === "boundary") {
      const boundary = renderBoundary(node.id, node.boundary);
      if (boundary === undefined && node.required !== false) throw new Error(`Missing required declared boundary: ${node.id} (${node.boundary})`);
      if (boundary === undefined) return `${open}</div>`;
      return `${open}${boundary}</div>`;
    }
    throw new Error(`Unknown declared composition node: ${node.type}`);
  };

  return `<div class="declared-composition declared-viewport-${escAttr(composition.viewport)}" data-composition="${escAttr(compositionID)}" data-presentation="${presentation}">${nodeHTML(root)}</div>`;
}
