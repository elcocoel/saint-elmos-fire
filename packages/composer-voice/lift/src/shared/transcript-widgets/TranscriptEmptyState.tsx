/**
 * What a transcript looks like before anything has been said in it.
 *
 * The SHAPE is the transcript's; the WORDS are the caller's. A 1:1
 * conversation, a Project Room and a legacy Council each say something
 * different here and each was, until this existed, writing the same markup to
 * say it — three copies of one row (Doctrine 14). Copy stays app-owned
 * (Doctrine 11), which is why this takes strings and renders nothing else.
 */
export function TranscriptEmptyState({ title, body }: { title: string; body: string }) {
  return (
    <div className="se-transcript-empty">
      <div className="se-transcript-empty__title">{title}</div>
      <p className="se-transcript-empty__body">{body}</p>
    </div>
  );
}
