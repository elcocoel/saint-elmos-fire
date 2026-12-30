// Orca QuickOpen.tsx @ ccd4592 (MIT). Filename first, muted directory, keyboard selection and footer.
// The same rows carry Markdown documents and workspace search matches into Fire's read-only viewer.
import { useEffect, useId, useRef, useState } from 'react';
import { MagnifyingGlass, DotsThree } from '@phosphor-icons/react';
import { useDismiss } from '@elmo/ui/dismiss';
import { useClearOfSigns } from '@elmo/ui/signs-edge';
import { FileTypeIcon } from './orca/components/FileTypeIcon';
import { recentFiles, useFileSearch, type FileMatch, type SearchMode, type SearchFilters } from './file-search';
import './files.css';

function MatchLabel({item}: {item: FileMatch}) {
  const dir = item.path.slice(0, item.path.lastIndexOf('/') + 1);
  return <>
    <FileTypeIcon filePath={item.path}/>
    <span className="fm-overlay-item-name">{item.name}</span>
    {item.line && <small className="fm-overlay-item-secondary">L{item.line}</small>}
    {!item.skill && <small className="fm-file-directory">{dir}</small>}
  </>;
}

export function FilePicker({chat, workspace, initialMode, onPick, onClose}: {
  chat: string; workspace: string; initialMode: SearchMode; onPick: (item: FileMatch, current: () => boolean) => Promise<void>; onClose: () => void;
}) {
  const [mode, setMode] = useState(initialMode);
  const [query, setQuery] = useState('');
  const [details, setDetails] = useState(false);
  const [filters, setFilters] = useState<SearchFilters>({});
  const [index, setIndex] = useState(0);
  const [error, setError] = useState('');
  const panel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const head = useRef<HTMLDivElement>(null);
  useClearOfSigns(head);
  const id = useId();
  useDismiss(true, onClose, [panel]);
  const epoch = useRef(0);
  useEffect(() => () => { epoch.current++; }, [mode, query, filters]);
  const results = useFileSearch(chat, mode, query, filters, recentFiles(workspace));
  const items = results?.items ?? [];
  const selected = Math.min(index, items.length - 1);
  useEffect(() => { panel.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({block:'nearest'}); }, [selected]);
  useEffect(() => {
    const previous = document.activeElement;
    input.current?.focus();
    return () => { if (previous instanceof HTMLElement && document.activeElement === document.body) previous.focus(); };
  }, []);
  const pick = async (item: FileMatch) => {
    const version = ++epoch.current;
    const current = () => epoch.current === version;
    try { await onPick(item, current); } catch { if (current()) setError('This file didn’t open'); }
  };
  const change = (next: string) => { setQuery(next); setIndex(0); setError(''); };
  return <div ref={panel} role="dialog" aria-label="Go to file" className="fm-overlay fm-file-picker">
    <div ref={head} className="fm-file-search-head">
      <MagnifyingGlass aria-hidden className="fm-search-glyph"/>
      <input ref={input} role="combobox" aria-controls={id} aria-expanded aria-autocomplete="list"
        aria-activedescendant={selected >= 0 ? id + selected : undefined} aria-label="Search workspace"
        placeholder={mode === 'paths' ? 'Go to file...' : mode === 'markdown' ? 'Open Markdown...' : 'Search in files...'}
        value={query} onChange={e => change(e.target.value)} onKeyDown={e => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault(); setIndex(Math.max(0, Math.min(selected + (e.key === 'ArrowDown' ? 1 : -1), items.length - 1)));
          } else if (e.key === 'Enter' && items[selected]) { e.preventDefault(); void pick(items[selected]!); }
        }}/>
      {mode === 'content' && <>
        {([['caseSensitive','Match case','Aa'],['wholeWord','Match whole word','|ab|'],['useRegex','Use regular expression','.*']] as const)
          .map(([key,label,icon]) => <button key={key} type="button" className="fm-overlay-control fm-file-search-option"
            title={label} aria-label={label} aria-pressed={!!filters[key]} onClick={() => setFilters({...filters,[key]:!filters[key]})}>{icon}</button>)}
        <button type="button" className="fm-overlay-control fm-file-search-option" aria-label="Toggle search details" title="Toggle search details"
          aria-expanded={details} onClick={() => setDetails(!details)}><DotsThree aria-hidden/></button>
      </>}
      {mode !== 'markdown' && <button className="fm-file-button" aria-pressed={mode === 'content'} onClick={() => {
        setMode(mode === 'content' ? 'paths' : 'content'); setIndex(0); input.current?.focus();
      }}>Search contents</button>}
    </div>
    {mode === 'content' && details && <div className="fm-file-filters">
      {(['includePattern','excludePattern'] as const).map((key,i) => <label key={key}>{i ? 'Files to exclude' : 'Files to include'}
        <input placeholder={i ? 'e.g. *.min.js, dist/**' : 'e.g. *.ts, src/**'} value={filters[key] || ''}
          onChange={e => setFilters({...filters,[key]:e.target.value})}/></label>)}
    </div>}
    <div role="listbox" id={id} aria-label="Files" className="fm-file-results">
      {items.map((item,i) => <button type="button" role="option" tabIndex={-1} id={id + i} aria-selected={i === selected}
        key={item.path + ':' + i} className="fm-overlay-item fm-file-hit" onMouseMove={() => setIndex(i)} onClick={() => void pick(item)}>
        <span className="fm-file-hit-path"><MatchLabel item={item}/></span>
        {item.snippet !== undefined && <code>{item.snippet}</code>}
      </button>)}
    </div>
    {(!items.length || error || results?.truncated) && <div role="status" className="fm-overlay-label">
      {error || results?.error || (!results ? 'Searching…' : results.truncated ? 'Keep typing to find more' : !query && mode === 'content' ? 'Type to search' : 'No matching files')}
    </div>}
    <div className="fm-file-picker-footer" data-key-hint=""><kbd>Enter</kbd> Open <kbd>Esc</kbd> Close <kbd>↑↓</kbd> Move</div>
  </div>;
}
