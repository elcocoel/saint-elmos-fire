// Lifted from: Saint Elmo Systems
// Mode: adapted
// Modifications:
//   1. Types come from ./actions (Fire: ./actions and ../workspace/execute).
//   2. The descriptions say "this window" (Fire: "this Fire window"): every door mounts the same walk.
//   3. Human-only controls (each effect goes to its owner): a control inside
//      [data-surface-human-only] (the busy chat's "Stop and close" confirm) is listed with humanOnly: true and is never
//      clicked, checked or edited from here: those actions are the user's own. The composer's Send is one too (its
//      widget is lifted, so it is named here): a typed "yes" answers a waiting approval, and speaking into a chat is
//      the user's (world/agency-rules.json R2). An agent may still write the draft.
//   4. One action added, controls.dismiss: Escape on the focused element, as a person closes a menu or popover.
//   5. What these actions press is the agent's press (commands.ts asAgent): a button that runs a user-only
//      command refuses it here as the relay would.
import { flushSync } from 'react-dom';
import type { CapabilityAnswer, SurfaceAction } from './actions';
import { asAgent } from './commands';

const CONTROLS = 'button, input, textarea, select, a[href], summary, [contenteditable="true"], [role], [tabindex], [onclick]';
const normalize = (text: string | null) => (text ?? '').replace(/\s+/g, ' ').trim();
const ok = (result: unknown): CapabilityAnswer => ({ ok: true, code: 'ok', message: '', result });
const fail = (code: string, message: string): CapabilityAnswer => ({ ok: false, code, message });

function label(element: HTMLElement) {
  const labelledBy = element.getAttribute('aria-labelledby');
  const referenced = labelledBy?.split(/\s+/).map(id => element.ownerDocument.getElementById(id)?.textContent ?? '').join(' ');
  const field = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement;
  const labels = field ? [...(element.labels ?? [])].map(item => {
    const copy = item.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('input, textarea, select').forEach(control => control.remove());
    return copy.textContent;
  }).join(' ') : '';
  return normalize(referenced || element.getAttribute('aria-label') || labels
    || (element instanceof HTMLInputElement && ['button', 'submit', 'reset'].includes(element.type) ? element.value : '')
    || (field ? element.getAttribute('placeholder') : element.textContent) || element.getAttribute('title'));
}

function visible(element: HTMLElement) {
  if (!element.isConnected || !element.getClientRects().length) return false;
  for (let current: HTMLElement | null = element; current; current = current.parentElement) {
    const style = getComputedStyle(current);
    if (current.hidden || current.inert || current.getAttribute('aria-hidden') === 'true'
      || style.display === 'none' || style.visibility === 'hidden') return false;
  }
  return true;
}

function disabled(element: HTMLElement) {
  return element.matches(':disabled') || !!element.closest('[aria-disabled="true"]');
}

/** Fire: an action that is the user's alone (modification 3). */
function humanOnly(element: HTMLElement) {
  return !!element.closest('[data-surface-human-only], .se-composer-send');
}
const HUMAN_ONLY = 'This action is the user’s own; ask the user to choose it.';

function state(element: HTMLElement) {
  if (element instanceof HTMLInputElement) return {
    value: element.type === 'password' ? undefined : element.value,
    checked: ['checkbox', 'radio'].includes(element.type) ? element.checked : undefined,
    readOnly: element.readOnly,
  };
  if (element instanceof HTMLTextAreaElement) return { value: element.value, readOnly: element.readOnly };
  if (element instanceof HTMLSelectElement) return {
    value: element.multiple ? [...element.selectedOptions].map(option => option.value) : element.value,
    options: [...element.options].map(option => ({ value: option.value, label: option.label, disabled: option.disabled })),
  };
  if (element.isContentEditable) return { value: element.textContent ?? '' };
  return { pressed: element.getAttribute('aria-pressed'), expanded: element.getAttribute('aria-expanded') };
}

function locator(element: HTMLElement, root: HTMLElement) {
  const within: Array<{ widget: string; label: string }> = [];
  for (let parent = element.parentElement; parent && root.contains(parent); parent = parent.parentElement) {
    const widget = parent.getAttribute('data-widget') || parent.getAttribute('data-widget-meta') || '';
    const name = parent.getAttribute('aria-label') || '';
    if (widget || name) within.unshift({ widget, label: normalize(name) });
    if (parent === root) break;
  }
  return {
    tag: element.tagName.toLowerCase(),
    role: element.getAttribute('role') || element.tagName.toLowerCase(),
    id: element.id,
    name: element.getAttribute('name') || '',
    type: element.getAttribute('type') || '',
    label: label(element),
    action: element.getAttribute('data-action') || element.getAttribute('data-control') || '',
    within,
  };
}
type Locator = ReturnType<typeof locator>;
type Binding = { name: string; locator: Locator };
type Target = { element: HTMLElement; locator: Locator };

/** Local locator recipes only: no executable code, permissions, or queued actions.
 * Called by the existing admitted-conversation capability lane for every runtime.
 */
export function createControlActions(
  currentRoot: () => HTMLElement | null,
  storageKey: string,
  storage: Pick<Storage, 'getItem' | 'setItem'>,
): SurfaceAction[] {
  const handles = new Map<string, Target>();
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const elements = (root: HTMLElement, selector = CONTROLS) => [...root.querySelectorAll<HTMLElement>(selector)].filter(visible);
  function readBindings(): Binding[] {
    const value: unknown = JSON.parse(storage.getItem(storageKey) ?? '[]');
    if (!Array.isArray(value) || !value.every(binding => binding && typeof binding.name === 'string'
      && binding.locator && typeof binding.locator.label === 'string' && Array.isArray(binding.locator.within))) {
      throw new Error('Saved bindings are unreadable.');
    }
    return value;
  }
  function inspect(root: HTMLElement, selector = CONTROLS) {
    handles.clear();
    return elements(root, selector).map(element => {
      const handle = crypto.randomUUID();
      const target = { element, locator: locator(element, root) };
      handles.set(handle, target);
      return { handle, ...target.locator, disabled: disabled(element), ...(humanOnly(element) ? { humanOnly: true } : {}), ...state(element) };
    });
  }
  function targetFor(root: HTMLElement, handle: unknown) {
    const target = typeof handle === 'string' ? handles.get(handle) : undefined;
    return target && root.contains(target.element) && visible(target.element)
      && same(target.locator, locator(target.element, root)) ? target : undefined;
  }
  function activate(root: HTMLElement, target: Target): CapabilityAnswer {
    if (disabled(target.element)) return fail('control_disabled', 'This control is disabled.');
    if (humanOnly(target.element)) return fail('control_human_only', HUMAN_ONLY);
    // This enters the mounted button's real handler. It does not attest that an
    // asynchronous operation (creation, navigation, etc.) has finished.
    asAgent(() => flushSync(() => {
      if (typeof target.element.click === 'function') target.element.click();
      else target.element.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, cancelable: true }));
    }));
    const current = currentRoot();
    return ok({ activated: true, control: target.locator, controls: current === root ? inspect(root) : [],
      surfaceChanged: current !== root, outcome: 'Click dispatched; observe the resulting UI or operation before claiming completion.' });
  }
  const string = { type: 'string', minLength: 1 };
  function action(name: string, description: string, properties: Record<string, { type: string | string[]; minLength?: number; items?: { type: string } }>,
    run: (root: HTMLElement, args: Record<string, unknown>) => CapabilityAnswer): SurfaceAction {
    return {
      name, description,
      inputSchema: { type: 'object', additionalProperties: false, properties, required: Object.keys(properties) },
      run(args) {
        const root = currentRoot();
        if (!root?.isConnected) return fail('surface_unavailable', 'This conversation surface is no longer mounted.');
        if (Object.keys(args).some(key => !Object.hasOwn(properties, key))
          || Object.entries(properties).some(([key, schema]) => {
            const types = Array.isArray(schema.type) ? schema.type : [schema.type];
            const value = args[key];
            if (types.includes('string') && typeof value === 'string') return schema.minLength ? !value.trim() : false;
            if (types.includes('boolean') && typeof value === 'boolean') return false;
            return !(types.includes('array') && Array.isArray(value) && value.every(item => typeof item === 'string'));
          })) {
          return fail('invalid_arguments', 'Supply arguments matching the action schema.');
        }
        try { return run(root, args); }
        catch (error) { return fail('control_operation_failed', String(error)); }
      },
    };
  }
  return [
    action('controls.inspect', 'Inspect visible controls throughout this window, including dialogs and overlays. Handles expire after another inspection, action, or navigation. Use controls.find to inspect any other element. Includes locally saved bindings. For targets outside this document, use your available browser/computer-use tools; this list is not a limit on your capabilities.', {}, root => {
      const controls = inspect(root);
      try { return ok({ controls, bindings: readBindings() }); }
      catch { return ok({ controls, bindings: [], storageError: 'Saved bindings could not be read; current controls remain usable.' }); }
    }),
    action('controls.find', 'Find any visible element in this window using a CSS selector, including custom controls without standard roles. Returns exact handles, not executable code.', { selector: string }, (root, args) => ok({ controls: inspect(root, args.selector as string) })),
    action('controls.setValue', 'Set an inspected field through its native input/change events and return the observed value. Accepts text or an array of option values for a multiple select.', { handle: string, value: { type: ['string', 'array'], items: { type: 'string' } } }, (root, args) => {
      const target = targetFor(root, args.handle);
      if (!target) return fail('control_stale', 'Inspect again to identify the current field.');
      const element = target.element;
      if (disabled(element)) return fail('control_disabled', 'This control is disabled.');
      if (humanOnly(element)) return fail('control_human_only', HUMAN_ONLY);
      if ((element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) && element.readOnly) return fail('control_readonly', 'This field is read-only.');
      const value = args.value as string | string[];
      if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement || element.isContentEditable)) return fail('control_not_editable', 'This element has no native editable value.');
      if (Array.isArray(value) && !(element instanceof HTMLSelectElement && element.multiple)) return fail('invalid_arguments', 'An array requires a multiple select.');
      if (element instanceof HTMLSelectElement) {
        const values = Array.isArray(value) ? value : [value];
        if (values.some(item => ![...element.options].some(option => option.value === item && !option.disabled && !(option.parentElement instanceof HTMLOptGroupElement && option.parentElement.disabled)))) return fail('option_unavailable', 'A requested option is absent or disabled.');
      }
      flushSync(() => {
        element.focus();
        if (element instanceof HTMLSelectElement && element.multiple) {
          const values = Array.isArray(value) ? value : [value];
          for (const option of element.options) option.selected = values.includes(option.value);
        } else if (element.isContentEditable) {
          element.textContent = value as string;
        } else {
          // React tracks the instance setter. The native setter plus real DOM
          // events takes the same controlled-input path as browser editing.
          const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype
            : element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLSelectElement.prototype;
          Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value);
        }
        asAgent(() => {
          element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
          element.dispatchEvent(new Event('change', { bubbles: true }));
        });
      });
      handles.clear();
      return ok({ control: target.locator, observed: state(element), surfaceChanged: currentRoot() !== root,
        outcome: 'Input events dispatched; observed value returned. Form submission is a separate action.' });
    }),
    action('controls.setChecked', 'Set an inspected checkbox or radio by clicking it only if needed, then report its observed state.', { handle: string, checked: { type: 'boolean' } }, (root, args) => {
      const target = targetFor(root, args.handle);
      if (!target) return fail('control_stale', 'Inspect again to identify the current control.');
      const element = target.element;
      if (!(element instanceof HTMLInputElement) || !['checkbox', 'radio'].includes(element.type)) return fail('control_not_checkable', 'This is not a native checkbox or radio; custom controls can be activated with controls.activate.');
      if (disabled(element)) return fail('control_disabled', 'This control is disabled.');
      if (humanOnly(element)) return fail('control_human_only', HUMAN_ONLY);
      if (element.checked !== args.checked) asAgent(() => flushSync(() => element.click()));
      handles.clear();
      return element.checked === args.checked ? ok({ checked: element.checked }) : fail('control_not_applied', 'The control did not accept the requested checked state.');
    }),
    action('controls.activate', 'Click one inspected control using its handle. Follow the user’s conversational instruction; a successful click is not proof the operation completed.', { handle: string }, (root, args) => {
      const target = targetFor(root, args.handle);
      return target ? activate(root, target) : fail('control_stale', 'Inspect again to identify the current control.');
    }),
    action('controls.dismiss', 'Press Escape on the focused element, as a person closes an open menu, popover or dialog. Returns the controls now visible.', {}, root => {
      if (elements(root, '[role="dialog"][aria-modal="true"][data-surface-human-only]').length) return fail('control_human_only', HUMAN_ONLY);
      const target = (root.ownerDocument.activeElement as HTMLElement | null) ?? root;
      asAgent(() => flushSync(() => {
        target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true, composed: true }));
      }));
      const current = currentRoot();
      return ok({ dismissed: true, controls: current === root ? inspect(root) : [], surfaceChanged: current !== root });
    }),
    action('controls.bind', 'Save a name for an inspected control, without clicking it. Use the user’s conversational grant to create UI bindings; no separate approval per control. Saved locators grant no permission to perform their actions. Bindings stay in this browser and conversation.', { handle: string, name: string }, (root, args) => {
      const target = targetFor(root, args.handle);
      if (!target) return fail('control_stale', 'Inspect again before saving the binding.');
      if (elements(root, '*').filter(element => same(locator(element, root), target.locator)).length !== 1) {
        return fail('control_ambiguous', 'The current handle is exact, but this locator matches several elements and cannot be saved yet.');
      }
      const binding = { name: (args.name as string).trim(), locator: target.locator };
      try {
        const bindings = readBindings().filter(item => item.name !== binding.name);
        storage.setItem(storageKey, JSON.stringify([...bindings, binding]));
        return ok({ binding, saved: true });
      } catch { return fail('binding_storage_unavailable', 'The binding could not be saved in this browser.'); }
    }),
    action('controls.resolveBinding', 'Resolve a saved locator to a current handle without activating it. Use the handle to edit, select, check or activate the control.', { name: string }, (root, args) => {
      const binding = readBindings().find(item => item.name === (args.name as string).trim());
      if (!binding) return fail('binding_unavailable', 'No saved binding has this name.');
      const matches = elements(root, '*').filter(element => same(locator(element, root), binding.locator));
      if (matches.length !== 1) return fail(matches.length ? 'control_ambiguous' : 'control_unavailable', 'Inspect the current window and repair the binding.');
      const element = matches[0];
      const handle = crypto.randomUUID();
      handles.set(handle, { element, locator: binding.locator });
      return ok({ handle, ...binding.locator, disabled: disabled(element), ...state(element) });
    }),
    action('controls.runBinding', 'Resolve a saved binding against the currently mounted elements and click it. Use only for the user’s authorized task. Missing or ambiguous controls require a new inspection.', { name: string }, (root, args) => {
      let binding: Binding | undefined;
      try { binding = readBindings().find(item => item.name === (args.name as string).trim()); }
      catch { return fail('binding_storage_unavailable', 'Saved bindings could not be read.'); }
      if (!binding) return fail('binding_unavailable', 'No saved binding has this name.');
      const matches = elements(root, '*').filter(element => same(locator(element, root), binding.locator));
      if (matches.length !== 1) return fail(matches.length ? 'control_ambiguous' : 'control_unavailable', 'Inspect the current surface and repair the binding. No element was activated.');
      return activate(root, { element: matches[0], locator: binding.locator });
    }),
    action('controls.forgetBinding', 'Remove a locally saved binding by name. Does not click a button.', { name: string }, (_root, args) => {
      try {
        storage.setItem(storageKey, JSON.stringify(readBindings().filter(item => item.name !== (args.name as string).trim())));
        return ok({ removed: true });
      } catch { return fail('binding_storage_unavailable', 'The binding could not be removed.'); }
    }),
  ];
}
