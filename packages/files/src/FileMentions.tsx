// Orca's NativeChatMentionMenu and skill picker, anchored to the active Fire composer's field.
import { flushSync } from 'react-dom';
import { useEffect, useMemo, useRef, useState } from 'react';
import { COMPOSER_MENU_WIDTH, ComposerMenu } from '@elmo/ui/ComposerMenu';
import { useDismiss } from '@elmo/ui/dismiss';
import { usePopoverPlace } from '@elmo/ui/orca/components/native-chat/NativeChatPopover';
import { FileTypeIcon } from './orca/components/FileTypeIcon';
import { useFileSearch, type FileMatch } from './file-search';
import './files.css';

export function fileReference(path: string) {
  if (!/[\s@]/.test(path)) return '@' + path;
  if (!path.includes('"')) return '@"' + path + '"';
  if (!path.includes("'")) return "@'" + path + "'";
  return '@"' + path.replaceAll('"', '\\"') + '"';
}

type Trigger = { field: HTMLTextAreaElement; from: number; to: number; query: string; skill: boolean };
function trigger(field: HTMLTextAreaElement, agent: string, skills = true): Trigger | null {
  if (field.selectionStart !== field.selectionEnd) return null;
  const before = field.value.slice(0, field.selectionStart);
  const match = /(?:^|\s)(@|\$|\/skill:)([^\s]*)$/.exec(before);
  if (!match || (!skills && match[1] !== '@') || (match[1] === '$' && (agent !== 'codex' || /^(?:[A-Z_]+|[^a-zA-Z_])/.test(match[2])))) return null;
  return {field, query: match[2], from: before.length - match[1].length - match[2].length, to: before.length, skill: match[1] !== '@'};
}

/** `skills`: whether there is a list of the workspace's skills to pick from (`$`, `/skill:`); files (`@`) always. */
type Props = { chat: string; agent: string; skills?: boolean; value: string; replace: (expected: string, value: string) => void; onOpen: (hit: FileMatch) => void };
export function FileMentions(props: Props) {
  const [current, setCurrent] = useState<Trigger | null>(null);
  useEffect(() => {
    const sync = (e: Event) => {
      const field = e.target instanceof HTMLTextAreaElement ? e.target : document.activeElement;
      if (field instanceof HTMLTextAreaElement && field.matches('.se-text-composer-widget textarea') && (document.activeElement === field || document.documentElement.hasAttribute('data-app-box'))) {
        setCurrent(trigger(field, props.agent, props.skills));
      } else setCurrent(null);
    };
    for (const event of ['input','click','select','focusin','compositionend']) document.addEventListener(event, sync);
    return () => { for (const event of ['input','click','select','focusin','compositionend']) document.removeEventListener(event, sync); };
  }, [props.chat, props.agent, props.skills]);
  return current && current.field.isConnected && current.field.value === props.value
    ? <Suggestions key={current.from + String(current.skill)} {...props} current={current} close={() => setCurrent(null)}/> : null;
}

function Suggestions({chat, agent, current, replace, onOpen, close}: Props & {current: Trigger; close: () => void}) {
  const panel = useRef<HTMLDivElement>(null);
  const results = useFileSearch(chat, current.skill ? 'skills' : 'paths', current.query);
  const [index, setIndex] = useState(0);
  const card = useMemo(() => ({ current: current.field.closest<HTMLElement>('.se-text-composer-widget') }), [current.field]);
  const place = usePopoverPlace(true, card, panel, 'start', COMPOSER_MENU_WIDTH, 4, 'top');
  const rows = results?.items ?? [];
  const selected = Math.min(index, rows.length - 1);
  const complete = (item: FileMatch) => {
    const {field, from, to} = current;
    const now = trigger(field, agent);
    if (!now || now.from !== from || now.to !== to || now.query !== current.query) { close(); return; }
    const token = item.skill ? (agent === 'codex' ? '$' : agent === 'pi' ? '/skill:' : '/') + item.name : fileReference(item.path);
    const prefix = field.value.slice(0,from) + token + ' ';
    flushSync(() => {
      replace(field.value, prefix + field.value.slice(to).replace(/^ /,''));
      close();
    });
    field.focus(); field.setSelectionRange(prefix.length, prefix.length);
  };
  useDismiss(true, close, [panel,{current:current.field}]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        setIndex(Math.max(0, Math.min(selected + (e.key === 'ArrowDown' ? 1 : -1), rows.length - 1)));
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        if (rows[selected]) complete(rows[selected]!); else if (results) return;
      } else return;
      e.stopImmediatePropagation(); e.preventDefault();
    };
    const field = current.field;
    field.addEventListener('keydown',key,true);
    return () => field.removeEventListener('keydown',key,true);
  });
  // Other words, another list: the first row, the best match, is the chosen one.
  useEffect(() => setIndex(0), [current.query]);
  return <ComposerMenu place={place} panel={panel} field={current.field} label={current.skill ? 'Skills' : 'Files'} chosen={selected}
    onChoose={(at) => complete(rows[at]!)}
    empty={results?.error || (!results ? 'Searching…' : current.skill ? 'No matching skills' : 'No matching files')}
    rows={rows.map((item) => ({ key: item.path, name: item.name, icon: <FileTypeIcon filePath={item.path}/>,
      ...(item.skill ? { action: <button type="button" className="fm-file-button" onClick={() => { close(); onOpen(item); }}>Open</button> }
        : { detail: item.path.slice(0, item.path.lastIndexOf('/') + 1) }) }))}/>;
}
