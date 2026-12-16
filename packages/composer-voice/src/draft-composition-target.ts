/** A composer destination that accepts a draft without opening an agent chat. */
export type DraftCompositionTarget = Readonly<{
  id: string;
  draftKey: string;
  label: string;
  send: (text: string) => Promise<boolean>;
}>;
