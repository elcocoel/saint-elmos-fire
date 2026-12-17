// fire: one message's words, held at both ends of the bridge between the page and Fire for iPhone's own message box.
//
// Both ends change the words at once: the user types in the app while a dictated sentence is written by the page. Each
// end shows its own change at once and tells the other; the other makes it follow what it has changed since
// (text-change.ts). Each word says how many the sender had seen, so both ends end with the same text whatever crossed,
// as long as words arrive once and in order, which both directions of a web view's bridge do.
// The app has the same in Swift (apps/ios/Sources/WordsLink.swift).
import { applyChange, cross, movePlace, type TextChange } from './text-change';

/** `n`: which of the sender's changes this is. `seen`: how many of the reader's it had. `change` is null for "seen" alone. */
export interface WordsNews { n: number; seen: number; change: TextChange | null }

export class WordsLink {
  text: string;
  private mine = 0;
  private theirs = 0;
  private unseen: { n: number; change: TextChange }[] = [];

  /** `first`: this end's words come first where both put words in one place (the page's). */
  constructor(text: string, private readonly first: boolean) { this.text = text; }

  /** A change made here. Returns what to tell the other end. */
  made(change: TextChange): WordsNews {
    this.text = applyChange(this.text, change);
    this.unseen.push({ n: this.mine, change });
    return { n: this.mine++, seen: this.theirs, change };
  }

  /** News from the other end. Returns the change it makes to the text here, or null. */
  heard({ n, seen, change }: WordsNews): TextChange | null {
    this.unseen = this.unseen.filter((own) => own.n >= seen);
    if (!change) return null;
    if (n !== this.theirs) throw new Error('news out of order');
    let theirs = change;
    for (const own of this.unseen) {
      if (this.first) [own.change, theirs] = cross(own.change, theirs);
      else [theirs, own.change] = cross(theirs, own.change);
    }
    this.text = applyChange(this.text, theirs);
    this.theirs++;
    return theirs;
  }

  /** Where a place the other end named is now, given how many of the changes made here it had seen. */
  placed(place: number, seen: number): number {
    return this.unseen.reduce((at, own) => (own.n >= seen ? movePlace(at, own.change, !this.first) : at), place);
  }

  /** "I have all of yours", with nothing to add. */
  get seen(): WordsNews { return { n: this.mine, seen: this.theirs, change: null }; }
  /** Nothing said here is still on its way. */
  get settled(): boolean { return this.unseen.length === 0; }
}
