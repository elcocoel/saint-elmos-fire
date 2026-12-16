import { useEffect, useState } from 'react';

export type FileMatch = { name: string; path: string; line?: number; column?: number; snippet?: string; skill?: boolean };
export type SearchMode = 'paths' | 'content' | 'markdown' | 'skills';
export type SearchFilters = { caseSensitive?: boolean; wholeWord?: boolean; useRegex?: boolean; includePattern?: string; excludePattern?: string };
type Results = { items: FileMatch[]; truncated?: boolean; error?: string };

export function useFileSearch(chat: string, mode: SearchMode, query: string, filters: SearchFilters = {}, recent: string[] = []) {
  const params = new URLSearchParams({query});
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, String(value));
  const resource = mode === 'skills' ? 'skills' : mode === 'paths' && !query ? 'list' : 'search';
  if (resource === 'list') for (const path of recent) params.append('recent', path);
  if (resource === 'search') params.set('mode', mode);
  const url = `/api/chats/${encodeURIComponent(chat)}/files/${resource}?${params}`;
  const [response, setResponse] = useState<{url: string; result: Results}>();
  useEffect(() => {
    const abort = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const reply = await fetch(url, {signal: abort.signal});
        if (!reply.ok) throw new Error();
        const result: Results = await reply.json();
        if (!abort.signal.aborted) setResponse({url, result});
      } catch {
        if (!abort.signal.aborted) setResponse({url, result: {items: [], error: 'Workspace search is unavailable.'}});
      }
    }, 100);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [url]);
  return response?.url === url ? response.result : null;
}

export function recentFiles(workspace: string): string[] {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem('fire:recentFiles:' + workspace) || '[]');
    return Array.isArray(rows) ? rows.filter((p): p is string => typeof p === 'string').slice(0, 20) : [];
  } catch { return []; }
}

export function rememberFile(workspace: string, path: string) {
  try {
    const rows = [path, ...recentFiles(workspace).filter(p => p !== path)].slice(0, 20);
    localStorage.setItem('fire:recentFiles:' + workspace, JSON.stringify(rows));
  } catch { /* A private window can still open a file. */ }
}
