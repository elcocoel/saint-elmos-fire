import { Check, Copy } from '@phosphor-icons/react';
import { useState } from 'react';
import { Tooltip } from '@elmo/ui/Tooltip';
import { WorkspaceFolderMark } from '@elmo/ui/WorkspaceFolderMark';
import './copyable-text-mark.css';

export function CopyableTextMark({ mark, label, file, showFull }: {
  mark: { text: string; value: string }; label: string; file?: boolean; showFull?: boolean;
}) {
  const [status, setStatus] = useState<'Copied' | 'Copy failed'>();
  const name = `${label} ${mark.text}`;
  async function copy() {
    try {
      await navigator.clipboard.writeText(mark.value);
      setStatus('Copied');
    } catch {
      setStatus('Copy failed');
    }
  }
  const feedback = <span className="sr-only" role="status">{status}</span>;
  if (file) return <>
    <WorkspaceFolderMark path={mark.value} name={mark.text} icon="file" onCopy={copy} />
    {feedback}
  </>;
  return <span className="fm-history-revision">
    <code title={showFull ? mark.value : undefined}>{mark.text}</code>
    <Tooltip label={status ?? name}><button type="button" className="fm-ws-action" aria-label={name} onClick={copy}>
      {status === 'Copied' ? <Check aria-hidden /> : <Copy aria-hidden />}
    </button></Tooltip>
    {feedback}
  </span>;
}
