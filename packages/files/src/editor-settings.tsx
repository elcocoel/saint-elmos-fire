// Read-only settings from Orca's EditorTypographySettings, GeneralPane and Markdown view switch.
import { useRef, useSyncExternalStore } from 'react';
import { useDismiss } from '@elmo/ui/dismiss';
import { CornerClose } from '@elmo/ui/SurfaceHead';

const key = 'fire.editor-settings.v1';
const defaults = {
  reusePreview: true, wordWrap: false, minimap: false, fontFamily: '', fontSize: 0, fontWeight: 0, lineHeight: 0,
  ligatures: false, smoothing: 'native', markdown: 'preview', lightTheme: 'fire', darkTheme: 'fire',
};
export type EditorSettings = typeof defaults;
const subscribers = new Set<() => void>();
let memory = '';
function read() { try { return localStorage.getItem(key) ?? ''; } catch { return memory; } }
function subscribe(fn: () => void) {
  subscribers.add(fn); window.addEventListener('storage', fn);
  return () => { subscribers.delete(fn); window.removeEventListener('storage', fn); };
}
function decode(raw: string): EditorSettings {
  try {
    const saved = JSON.parse(raw);
    return Object.fromEntries(Object.entries(defaults).map(([key, fallback]) =>
      [key, typeof saved?.[key] === typeof fallback ? saved[key] : fallback])) as EditorSettings;
  } catch { return defaults; }
}
export function useEditorSettings() { return decode(useSyncExternalStore(subscribe, read, () => '')); }
export function saveEditorSettings(change: Partial<EditorSettings>) {
  memory = JSON.stringify({...decode(read()), ...change});
  try { localStorage.setItem(key, memory); } catch { /* memory in a private window */ }
  subscribers.forEach(fn => fn());
}

export function EditorPreferences({onClose}: {onClose: () => void}) {
  const panel = useRef<HTMLDivElement>(null);
  const settings = useEditorSettings();
  useDismiss(true, onClose, [panel]);
  const check = (field: 'reusePreview'|'wordWrap'|'minimap'|'ligatures', label: string) =>
    <label>{label}<input type="checkbox" checked={settings[field]} onChange={e => saveEditorSettings({[field]:e.target.checked})}/></label>;
  const select = (field: 'markdown'|'smoothing'|'lightTheme'|'darkTheme', label: string, options: Record<string,string>) =>
    <label>{label}<select value={settings[field]} onChange={e => saveEditorSettings({[field]:e.target.value})}>
      {Object.entries(options).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>;
  return <div className="fm-overlay fm-file-preferences fm-has-corner-close" ref={panel} role="dialog" aria-label="Editor settings">
    <CornerClose onClose={onClose}/><h2 className="fm-section-band">Editor</h2>
    {check('reusePreview','Reuse preview tab')}
    {select('markdown','Default Markdown view',{preview:'Preview',source:'Source'})}
    {select('lightTheme','Light editor theme',{fire:'Fire',vs:'Visual Studio Light','hc-light':'High Contrast Light'})}
    {select('darkTheme','Dark editor theme',{fire:'Fire','vs-dark':'Visual Studio Dark','hc-black':'High Contrast Dark'})}
    <label>Font family<input placeholder="Default" value={settings.fontFamily} onChange={e => saveEditorSettings({fontFamily:e.target.value})}/></label>
    {([['fontSize','Font size',6,72],['fontWeight','Font weight',100,900],['lineHeight','Line height',1,120]] as const)
      .map(([field,label,min,max]) => <label key={field}>{label}<input type="number" min={min} max={max}
        step={field === 'lineHeight' ? 0.1 : 1} placeholder="Default" value={settings[field] || ''} onChange={e =>
          saveEditorSettings({[field]: Math.max(0, Math.min(max, e.target.valueAsNumber || 0))})}/></label>)}
    {select('smoothing','Font smoothing',{native:'Native',grayscale:'Grayscale'})}
    {check('ligatures','Font ligatures')}{check('wordWrap','Word wrap')}{check('minimap','Minimap')}
  </div>;
}
