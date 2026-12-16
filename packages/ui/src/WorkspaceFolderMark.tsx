import { FileText, Folder } from '@phosphor-icons/react';

export function workspaceFolderName(path: string) {
  const normalized = path.replaceAll('\\', '/');
  return normalized.split('/').filter(Boolean).at(-1) ?? (normalized.startsWith('/') ? 'Root' : undefined);
}

export function WorkspaceFolderMark({ path, name = path && workspaceFolderName(path), kind, onCopy, copied, icon = 'folder' }: {
  path?: string | null;
  name?: string | null;
  kind?: string | null;
  onCopy?: () => void;
  copied?: boolean;
  icon?: 'folder' | 'file';
}) {
  if (!name) return null;

  const title = copied ? 'Copied' : path ?? name;
  const Icon = icon === 'file' ? FileText : Folder;
  const content = <>
    <Icon aria-hidden="true" />
    <span className="fm-where-text">{name}</span>
    {kind ? <span className="fm-where-kind">· {kind}</span> : null}
  </>;

  return onCopy
    ? <button type="button" className="fm-where-part" title={title} aria-label={`Copy ${name}`} onClick={onCopy}>{content}</button>
    : <span className="fm-where-part" title={title}>{content}</span>;
}
