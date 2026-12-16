// Fire host file. Hiding the chat the voice is on moves the voice to the chat in view
// (the focused pane's), or to none. The floor already moves the voice to the focused pane's chat whenever there is
// one; this says when it must let go instead: the voice is on a chat this door now hides, and no chat is in view.

export function voiceAfterHide({ inView, voiceOn, hidden }: {
  /** The focused pane's chat, if any. */
  inView: string | null;
  /** The chat the voice is on (the engine lane's selection). */
  voiceOn: string | null;
  /** The chats this door hides. */
  hidden: ReadonlySet<string>;
}): 'none' | null {
  return !inView && voiceOn !== null && hidden.has(voiceOn) ? 'none' : null;
}
