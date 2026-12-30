// Fire for iPhone's end of its message box (apps/ios/Sources/BoxBridge.swift), played beside a headless page: the same
// words, the same link between the two texts, and a wait of its own in each direction, as between two processes.
import { changeBetween, movePlace } from '../../../../packages/composer-voice/src/native-box/text-change.ts';
import { WordsLink } from '../../../../packages/composer-voice/src/native-box/words-link.ts';

export class App {
  constructor(page, { height = 112, late = () => 10, version = 1, under = true, pad = false, room = null } = {}) {
    // `room`: an app that says how much its window has, { width, height, low }, and follows the layout the page chooses for
    // it (Typing.swift); `layout` is what the page chose last.
    Object.assign(this, { page, height, late, version, under, pad, room, layout: null, pane: null, keys: null, doc: null, text: '', caret: [0, 0], state: null, away: false, open: 0,
      shown: false, foot: null, covered: false, log: [], opened: [], toPage: Promise.resolve(), fromPage: Promise.resolve(), carry: null, sent: false, look: null, crossed: 0 });
  }

  async install() {
    await this.page.exposeFunction('__toApp', (word) => {
      const wait = this.late();
      this.fromPage = this.fromPage.then(() => new Promise((done) => setTimeout(done, wait))).then(() => this.hear(word));
    });
    await this.page.addInitScript((typing) => {
      const handlers = (window.webkit ??= {}).messageHandlers ??= {};
      if (typing) handlers.fireTyping ??= { postMessage: () => {} };
      handlers.fireBox = { postMessage: (word) => { void window.__toApp(JSON.parse(JSON.stringify(word))); } };
    }, !this.pad || !!this.room);
  }

  say(word) {
    const wait = this.late();
    this.toPage = this.toPage.then(() => new Promise((done) => setTimeout(done, wait)))
      .then(() => this.page.evaluate((detail) => dispatchEvent(new CustomEvent('fire:box', { detail })), word)).catch(() => {});
    return this.toPage;
  }

  hear(word) {
    this.log.push(word);
    switch (word.word) {
      case 'hello': // a page that loads starts over; its words are carried
        if (this.doc) this.carry = { chat: this.doc.chat, text: this.text, sent: this.sent };
        Object.assign(this, { doc: null, shown: false, state: null });
        if (this.room) void this.say({ word: 'room', ...this.room });
        if (this.pad && !word.panes) break; // the iPad's app answers only a page that knows panes
        this.say({ word: 'hello', v: this.version, ...(this.pad ? { pad: true } : {}) });
        break;
      case 'layout': this.layout = word.layout; this.pad = word.layout === 'pad'; break;
      case 'show': this.say({ word: 'ready', height: this.height, under: this.under }); break;
      case 'open': {
        this.doc = { id: word.doc, chat: word.chat };
        this.opened.push(word.chat);
        this.away = false;
        this.link = new WordsLink(word.text, false);
        this.text = word.text;
        this.caret = word.caret;
        this.tail = word.tail;
        this.sent = false;
        const carry = this.carry;
        this.carry = null;
        if (!carry || !carry.text) break;
        if (carry.chat !== word.chat) this.say({ word: 'keep', ...carry });
        else if (carry.text !== word.text && !(carry.sent && !word.text)) this.becomes(carry.text, carry.text.length);
        break;
      }
      case 'words': {
        if (word.doc !== this.doc?.id) break;
        this.tail = word.tail;
        const change = this.link.heard(word);
        if (!change) break;
        this.sent = false;
        const own = !this.link.settled;
        if (own) this.crossed++;
        this.text = this.link.text;
        this.caret = own ? this.caret.map((place) => movePlace(place, change, true)) : word.caret;
        break;
      }
      case 'away': this.away = true; break;
      case 'hide': Object.assign(this, { shown: false, doc: null }); break;
      case 'place': this.foot = word.foot; this.pane = word; this.shown = true; break;
      case 'keys': this.keys = word; break;
      case 'state': this.state = word; break;
      case 'covered': this.covered = word.on; break;
      case 'look': this.look = word; break;
      default:
    }
  }

  /** What the field became, as textViewDidChange sees it. */
  becomes(text, caret) {
    const news = this.link.made(changeBetween(this.text, text, caret));
    this.text = text;
    this.caret = [caret, caret];
    this.sent = false;
    return this.say({ word: 'words', doc: this.doc.id, ...news, caret: this.caret });
  }

  /** One key. While the chat in front is changing it is still the last one's, whose words are in the field. */
  type(letters) {
    if (!this.doc) return false;
    const [start, end] = this.caret;
    this.becomes(this.text.slice(0, start) + letters + this.text.slice(end), start + letters.length);
    return true;
  }

  erase() {
    const [start, end] = this.caret;
    const from = start === end ? Math.max(0, start - 1) : start;
    this.becomes(this.text.slice(0, from) + this.text.slice(end), from);
  }

  place(start, end = start) {
    this.caret = [start, end];
    return this.say({ word: 'caret', doc: this.doc.id, ...this.link.seen, caret: this.caret });
  }

  /** The window has another size: a turn, a fold. */
  turns(room) { this.room = room; return this.say({ word: 'room', ...room }); }

  send() { this.sent = true; return this.say({ word: 'send', doc: this.doc.id }); }
  press(word) { return this.say(word); }
  /** A key of a real keyboard that is Fire's. */
  key(code, key, held = {}) { return this.say({ word: 'key', doc: this.doc.id, code, key, meta: false, ctrl: false, alt: false, shift: false, ...held }); }

  /** Until nothing is on its way either way. */
  async quiet() {
    for (let i = 0; i < 4; i++) {
      await this.toPage; await this.fromPage;
      await this.page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 30))));
    }
  }
}
