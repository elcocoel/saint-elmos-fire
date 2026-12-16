'use client';

import { useEffect, useId, useRef } from 'react';
import { webLink } from './list-with-details';

export type ActionReview = {
  title: string;
  summary: string;
  fields: { label: string; value: string }[];
  warnings: string[];
  files: { name: string; text: string; truncated: boolean }[];
  sourceUrl?: string;
  blocked: boolean;
  receipt?: string;
};

export function ListActionReview({ review, onClose, onContinue }: {
  review: ActionReview;
  onClose: () => void;
  onContinue: (receipt: string) => void;
}) {
  const root = useRef<HTMLDialogElement>(null);
  const title = useId();
  const summary = useId();
  const source = webLink(review.sourceUrl);

  useEffect(() => {
    const dialog = root.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return <dialog ref={root} className="fm-list-form fm-list-action-review" aria-labelledby={title} aria-describedby={summary}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <form onSubmit={event => {
      event.preventDefault();
      if (!review.blocked && review.receipt) onContinue(review.receipt);
    }}>
      <header>
        <h3 id={title}>{review.title}</h3>
        <p id={summary}>{review.summary}</p>
      </header>
      <dl>{review.fields.map(({ label, value }, index) => <div key={index}>
        <dt>{label}</dt><dd>{value}</dd>
      </div>)}</dl>
      {source && <a href={source} target="_blank" rel="noreferrer">View source files</a>}
      {review.warnings.length > 0 && <ul>{review.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
      {review.files.length > 0 && <details>
        <summary>Review files ({review.files.length})</summary>
        {review.files.map(file => <details key={file.name}>
          <summary>{file.name}</summary>
          {file.text && <pre>{file.text}</pre>}
          {file.truncated && <p>Preview shortened. View the full file at the source.</p>}
        </details>)}
      </details>}
      <div className="fm-list-action-buttons">
        <button type="button" autoFocus onClick={onClose}>{review.blocked ? 'Close' : 'Cancel'}</button>
        {!review.blocked && review.receipt && <button type="submit" data-surface-human-only="">Review and continue</button>}
      </div>
    </form>
  </dialog>;
}
