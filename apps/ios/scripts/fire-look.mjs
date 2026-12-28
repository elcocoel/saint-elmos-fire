// What Fire's own icons, wheel, Send and Stop look like, for the iPhone's message box: read from Fire's source and
// written as Swift (Sources/FireLook.generated.swift), so there is one place to change them.
//
//   node apps/ios/scripts/fire-look.mjs           write it
//   node apps/ios/scripts/fire-look.mjs --check   fail when it and Fire's source no longer agree
//                                                 (packages/composer-voice/test/ios-look.test.mts runs this)
//
// A part of Fire's source that no longer reads as it did is an error here, never a guess.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import postcss from 'postcss';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const OUT = 'apps/ios/Sources/FireLook.generated.swift';
const DOCK = 'packages/composer-voice/lift/src/shared/control-dock-widgets';
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const fail = (why) => { throw new Error(`fire-look: ${why}`); };
const n = (value) => String(Math.round(value * 1000) / 1000);

// ── the styles ──
const tokens = {};
postcss.parse(read('packages/tokens/src/tokens.generated.css')).walkDecls(/^--/, (decl) => { tokens[decl.prop] ??= decl.value; });
const rules = new Map();
for (const file of [`${DOCK}/control-dock.css`, 'packages/transcript/src/orca/native-chat.css', 'packages/composer-voice/src/chat-voice.css', 'packages/composer-voice/src/voice-wave.css', 'packages/composer-voice/src/composer-fit.css']) {
  postcss.parse(read(file)).walkRules((rule) => {
    if (rule.parent.type === 'atrule') return;
    for (const selector of rule.selectors) {
      const held = rules.get(selector) ?? {};
      rule.each((node) => { if (node.type === 'decl') held[node.prop] = node.value; });
      rules.set(selector, held);
    }
  });
}
const rule = (selector) => rules.get(selector) ?? fail(`no rule for ${selector}`);
const of = (selector, prop) => rule(selector)[prop] ?? fail(`${selector} has no ${prop}`);
const own = Object.fromEntries([...rules.values()].flatMap((held) => Object.entries(held).filter(([prop]) => prop.startsWith('--control-dock-orb-size') || prop.startsWith('--control-dock-orb-face-size'))));
/** A length in points: CSS pixels are the phone's points. */
function px(value) {
  const open = value.replace(/var\((--[\w-]+)\)/g, (_, name) => `(${open_(own[name] ?? tokens[name] ?? fail(`no token ${name}`))})`);
  const plain = open.replace(/calc/g, '').replace(/([\d.]+)rem/g, (_, rem) => String(rem * 16)).replace(/px/g, '');
  if (!/^[\d.\s()+*/-]+$/.test(plain)) fail(`not a length: ${value}`);
  return Function(`return ${plain}`)();
}
function open_(value) { return value.replace(/var\((--[\w-]+)\)/g, (_, name) => `(${open_(own[name] ?? tokens[name] ?? fail(`no token ${name}`))})`); }
/** One of Fire's colours by its token's name, and how much of it. */
function ink(value) {
  const whole = /^var\(--([\w-]+)\)$/.exec(value);
  if (whole) return `.init("${whole[1]}")`;
  const part = /^color-mix\(in srgb, var\(--([\w-]+)\) (\d+)%, transparent\)$/.exec(value);
  if (part) return `.init("${part[1]}", ${part[2] / 100})`;
  return fail(`not a colour of Fire's: ${value}`);
}
const border = (value) => ink(/^1px solid (.+)$/.exec(value)?.[1] ?? fail(`not a line of one pixel: ${value}`));

// ── the wheel ──
const ORB = '.se-voice-orb', FACE = '.se-voice-orb-face', TICKS = '.se-voice-orb-ticks';
const size = px(of(ORB, 'width')), face = px(of(FACE, 'width'));
const mask = of(TICKS, 'mask').replace(/\s+/g, ' ');
const marks = /repeating-conic-gradient\(from -90deg, var\(--text-primary\) 0deg (\d+)deg, transparent \1deg (\d+)deg\)/.exec(mask) ?? fail('the wheel’s ticks are drawn another way');
const hole = /radial-gradient\(circle, transparent 0 calc\(50% - (var\(--s\d+\))\)/.exec(mask) ?? fail('the wheel’s ring is drawn another way');
if (of(TICKS, 'background').replace(/\s+/g, ' ') !== 'conic-gradient(from -90deg, var(--control-dock-orb-state-color) 0 var(--control-dock-orb-state-stop), transparent var(--control-dock-orb-state-stop) 100%)') fail('the ring is coloured another way');
const shadow = /^0 (var\(--s\d+\)) (var\(--s\d+\)) var\(--([\w-]+)\), inset 0 1px 0 var\(--([\w-]+)\)$/.exec(of(FACE, 'box-shadow')) ?? fail('the disc is raised another way');
if (of('.se-voice-orb-mute-slash', 'transform') !== 'rotate(-45deg)') fail('the slash stands another way');
const beat = parseFloat(tokens['--duration-normal']) / 1000;
const turn = (value) => (value === 'none' || value === undefined ? 0
  : beat * (/^se-orb-listening calc\(var\(--duration-normal\) \* (\d+)\) linear infinite$/.exec(value)?.[1] ?? fail(`the ring turns another way: ${value}`)));
const states = [...new Set([...rules.keys()].flatMap((selector) => /^\.se-voice-orb\[data-state="(\w+)"\]$/.exec(selector)?.[1] ?? []))].sort();
const state = (name) => {
  const at = name && `${ORB}[data-state="${name}"]`;
  const of_ = (under, prop) => (at ? rules.get(`${at}${under}`)?.[prop] : undefined);
  const lit = of_('', '--control-dock-orb-state-stop') ?? of(ORB, '--control-dock-orb-state-stop');
  if (lit !== '0%' && lit !== '100%') fail(`the ring is partly lit in ${name}`);
  return `.init(ring: ${lit === '0%' ? 'nil' : ink(of_('', '--control-dock-orb-state-color') ?? of(ORB, '--control-dock-orb-state-color'))}, `
    + `edge: ${of_(` ${FACE}`, 'border-color') ? ink(of_(` ${FACE}`, 'border-color')) : border(of(FACE, 'border'))}, `
    + `ink: ${ink(of_(` ${FACE}`, 'color') ?? of(FACE, 'color'))}, turn: ${n(turn(of_(` ${TICKS}`, 'animation')))})`;
};

// ── Send ──
const SEND = '.se-composer-send';
const sends = [...new Set([...rules.keys()].flatMap((selector) => /^\.se-composer-send\[data-state="(\w+)"\]$/.exec(selector)?.[1] ?? []))].sort();
const send = (...names) => {
  const held = Object.assign({}, rule(SEND), ...names.map((name) => rule(`${SEND}${name}`)));
  return `.init(edge: ${held['border-color'] ? ink(held['border-color']) : border(held.border)}, fill: ${held.background ? ink(held.background) : 'nil'}, ink: ${ink(held.color)})`;
};

// ── Stop ──
/** A corner named by a token Fire doesn't have is square, as the browser draws it. */
const corner = (value) => { const name = /^var\((--[\w-]+)\)$/.exec(value)?.[1]; return name && !(name in tokens) ? 0 : px(value); };
const STOP = '.se-composer-turn-stop', stop = rule(STOP);
const fill = /^color-mix\(in srgb, var\(--([\w-]+)\) (\d+)%, var\(--([\w-]+)\)\)$/.exec(stop.background) ?? fail('Stop is filled another way');
if (stop['text-transform'] !== 'uppercase') fail('Stop is written another way');
const em = (value) => parseFloat(/^([\d.]+)em$/.exec(open_(value).replace(/[()]/g, ''))?.[1] ?? fail(`not in em: ${value}`));

// ── the folded box's context meter ──
const TAB = ".fm-main [data-fm-folded='true'] .fm-composer-tab", FULL = ".se-text-composer-widget:has(.fm-context-wheel[data-critical='true']) .fm-composer-tab::before";
if (of('.fm-composer-tab::before', 'width') !== 'calc((1 - var(--fm-context-offset, 1)) * 100%)') fail('the meter fills another way');

// ── the names of the model and the voice ──
const LABEL = { size: px('var(--tracked-font-size)'), track: em('var(--letter-spacing-label)') };
const caption = /^var\(--font-weight-normal\) (var\(--[\w-]+\))\/[^ ]+ /.exec(tokens['--type-caption'] ?? '') ?? fail('--type-caption is another kind');

// ── the wave ──
const signal = read(`${DOCK}/VoiceSignalIndicator.tsx`);
const flow = /viewBox="0 0 (\d+) (\d+)"[^>]*>\s*<defs>/.exec(signal) ?? fail('the wave is drawn another way');
const spread = /4 \+ progress \* (\d+)/.exec(signal)?.[1] ?? fail('the wave is spread another way');
const flat = /scaleY\(([\d.]+)\)/.exec(of('.se-status-bar-zone--announcement [data-status-presence="listening"] .se-voice-signal-flow', 'transform'))?.[1] ?? fail('the wave is as high as it was lifted');
const eases = /^opacity calc\(var\(--duration-fast\) \* (\d+)\)/.exec(of('.se-voice-signal-flow__path', 'transition'))?.[1] ?? fail('the wave comes and goes another way');

// ── the icons ──
const names = Object.fromEntries([...(/PHOSPHOR_SEMANTIC_ICON_NAMES = \{([^}]+)\}/.exec(read(`${DOCK}/phosphor-semantic-icons.ts`))?.[1] ?? fail('no icon names'))
  .matchAll(/"?([\w-]+)"?: "(\w+)"/g)].map(([, role, name]) => [role, name]));
if (!/weight="regular"/.test(read(`${DOCK}/SemanticIcon.tsx`))) fail('the icons have another weight');
/** What the box uses, by Fire's name for the job, and how large Fire draws it there. */
const icons = { microphone: 'mic', 'push-to-talk': 'hold', dictation: 'dictate', add: 'plus', send: 'send', disclosure: 'down', close: 'cross', 'a voice': 'voice',
  settings: 'gear', speaker: 'speaker', 'speaker off': 'speakerOff',
  'permission ask': 'ask', 'permission accept-edits': 'edits', 'permission auto': 'auto', 'permission full-access': 'full', 'permission other': 'settings' };

/** In the iPhone's box each stands alone in a circle of a finger's size, where the page has a row of small buttons: there
 *  they are this large, in points. Only the size is the phone's; the wheel and the marks beside a name are as Fire's. */
const phone = { mode: 17, plus: 24, send: 22, sign: 17 };

/** An SVG path as moves, lines and curves only, from its beginning: what a phone's path takes. */
function plain(d) {
  const parts = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/g);
  const out = [];
  let i = 0, command = '', x = 0, y = 0, sx = 0, sy = 0, hx = null, hy = null, quad = false;
  // The two flags of an arc may be written without a space between them and what follows.
  const number = () => parseFloat(parts[i++]);
  const flag = () => { const said = parts[i]; if (said.length === 1) { i++; return Number(said); } parts[i] = said.slice(1); return Number(said[0]); };
  const put = (letter, ...at) => out.push(letter, ...at.map((value) => n(value)));
  const curve = (x1, y1, x2, y2, x3, y3) => { put('C', x1, y1, x2, y2, x3, y3); [hx, hy, x, y] = [x2, y2, x3, y3]; };
  while (i < parts.length) {
    if (/[a-zA-Z]/.test(parts[i])) command = parts[i++];
    const up = command.toUpperCase(), relative = command !== up, [ox, oy] = relative ? [x, y] : [0, 0];
    const was = [hx, hy, quad];
    [hx, hy, quad] = [null, null, false];
    if (up === 'Z') { put('Z'); [x, y] = [sx, sy]; command = ''; }
    else if (up === 'M') { [x, y] = [ox + number(), oy + number()]; [sx, sy] = [x, y]; put('M', x, y); command = relative ? 'l' : 'L'; }
    else if (up === 'L') { [x, y] = [ox + number(), oy + number()]; put('L', x, y); }
    else if (up === 'H') { x = ox + number(); put('L', x, y); }
    else if (up === 'V') { y = oy + number(); put('L', x, y); }
    else if (up === 'C') curve(ox + number(), oy + number(), ox + number(), oy + number(), ox + number(), oy + number());
    else if (up === 'S') { const [a, b] = was[0] === null || was[2] ? [x, y] : [2 * x - was[0], 2 * y - was[1]]; curve(a, b, ox + number(), oy + number(), ox + number(), oy + number()); }
    else if (up === 'Q' || up === 'T') { // a quadratic, as the cubic that draws the same
      const [qx, qy] = up === 'Q' ? [ox + number(), oy + number()] : was[2] ? [2 * x - was[0], 2 * y - was[1]] : [x, y];
      const ex = ox + number(), ey = oy + number();
      curve(x + 2 / 3 * (qx - x), y + 2 / 3 * (qy - y), ex + 2 / 3 * (qx - ex), ey + 2 / 3 * (qy - ey), ex, ey);
      [hx, hy, quad] = [qx, qy, true];
    } else if (up === 'A') {
      const rx0 = Math.abs(number()), ry0 = Math.abs(number()), tilt = number() * Math.PI / 180, large = flag(), sweep = flag(), ex = ox + number(), ey = oy + number();
      for (const at of arc(x, y, rx0, ry0, tilt, large, sweep, ex, ey)) curve(...at);
      [x, y, hx, hy] = [ex, ey, null, null];
    } else fail(`an icon’s path has ${command}`);
  }
  return out.join(' ');
}
/** SVG's arc (its specification, F.6.5) as curves of at most a quarter turn. */
function arc(x1, y1, rx, ry, tilt, large, sweep, x2, y2) {
  if (!rx || !ry || (x1 === x2 && y1 === y2)) return [];
  const cos = Math.cos(tilt), sin = Math.sin(tilt);
  const px_ = (cos * (x1 - x2) + sin * (y1 - y2)) / 2, py = (-sin * (x1 - x2) + cos * (y1 - y2)) / 2;
  const grow = Math.max(1, Math.sqrt((px_ / rx) ** 2 + (py / ry) ** 2));
  rx *= grow; ry *= grow;
  const under = (rx * py) ** 2 + (ry * px_) ** 2;
  const part = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, ((rx * ry) ** 2 - under) / under));
  const cx_ = part * rx * py / ry, cy_ = -part * ry * px_ / rx;
  const cx = cos * cx_ - sin * cy_ + (x1 + x2) / 2, cy = sin * cx_ + cos * cy_ + (y1 + y2) / 2;
  const from = Math.atan2((py - cy_) / ry, (px_ - cx_) / rx);
  let far = Math.atan2((-py - cy_) / ry, (-px_ - cx_) / rx) - from;
  if (sweep && far < 0) far += 2 * Math.PI;
  if (!sweep && far > 0) far -= 2 * Math.PI;
  const count = Math.max(1, Math.ceil(Math.abs(far) / (Math.PI / 2) - 1e-9)), step = far / count, pull = 4 / 3 * Math.tan(step / 4);
  const at = (c, s) => [cx + rx * c * cos - ry * s * sin, cy + rx * c * sin + ry * s * cos];
  return Array.from({ length: count }, (_, k) => {
    const a = from + k * step, b = a + step;
    return [...at(Math.cos(a) - pull * Math.sin(a), Math.sin(a) + pull * Math.cos(a)), ...at(Math.cos(b) + pull * Math.sin(b), Math.sin(b) - pull * Math.cos(b)),
      ...(k === count - 1 ? [x2, y2] : at(Math.cos(b), Math.sin(b)))];
  });
}
async function shape(role) {
  const name = names[role] ?? fail(`Fire has no icon for ${role}`);
  const weights = (await import(pathToFileURL(path.join(ROOT, 'node_modules/@phosphor-icons/react/dist/defs', `${name}.es.js`)).href)).default;
  const paths = [].concat(weights.get('regular').props.children);
  if (!paths.length || paths.some((one) => one.type !== 'path' || Object.keys(one.props).join() !== 'd')) fail(`${name} is more than shapes`);
  return { name, path: paths.map((one) => plain(one.props.d)).join(' ') };
}

names['a voice'] = /<(\w+) className="fm-voice-chip-icon"/.exec(read('packages/composer-voice/src/ChatVoicePicker.tsx'))?.[1] ?? fail('a voice has another sign');
// The voice bay's left column: the reply's speaker (VoiceOutputMute.tsx), heard and muted, above the gear.
const mute = /\{muted \? <(\w+) aria-hidden="true" \/> : <(\w+) aria-hidden="true" \/>\}/.exec(read('packages/composer-voice/src/VoiceOutputMute.tsx')) ?? fail('the speaker has another sign');
[names['speaker off'], names.speaker] = [mute[1], mute[2]];
// The permissions' own icons, and the one for a mode that is none of Orca's four (ChatSettingsPicker.tsx).
const labels = read('packages/transcript/src/orca/shared/native-chat-permission-mode-labels.ts');
for (const [, mode, name] of (/NATIVE_CHAT_PERMISSION_MODE_ICONS[^=]+= \{([^}]+)\}/.exec(labels)?.[1] ?? fail('no permission icons')).matchAll(/'?([\w-]+)'?: (\w+)/g)) names[`permission ${mode}`] = name;
names['permission other'] = /const Icon = known \? NATIVE_CHAT_PERMISSION_MODE_ICONS\[known\] : (\w+);/.exec(read('packages/transcript/src/orca/components/native-chat/ChatSettingsPicker.tsx'))?.[1] ?? fail('another permission has another sign');
const shapes = [];
for (const [role, name] of Object.entries(icons)) shapes.push({ role, ...(await shape(role)), name });

// ── the ground of the chat in front ──
const floor = /rgb\(var\(--text-primary-rgb\) \/ var\((--[\w-]+)\)\)\s*\)\s*var\(--background\);/.exec(read('packages/transcript/src/orca/orca-theme.css')) ?? fail('the chat stands on another ground');

const swift = `// Written by apps/ios/scripts/fire-look.mjs from Fire's own source. Don't edit it: change Fire, then run the script.
import CoreGraphics

/// Fire's own icons, wheel, Send, Stop and lettering, as the page draws them.
enum FireLook {
    /// One of Fire's colours, by its token's name, and how much of it.
    struct Ink: Equatable {
        let token: String, part: CGFloat
        init(_ token: String, _ part: CGFloat = 1) { (self.token, self.part) = (token, part) }
    }

    /// Fire's icons (Phosphor, regular), in a square of ${256}.
    enum Icon: String, CaseIterable {
        case ${shapes.map(({ name }) => name).join(', ')}
        var path: String {
            switch self {
${shapes.map(({ name, path: d }) => `            case .${name}: "${d}"`).join('\n')}
            }
        }
    }

    enum Size {
        static let modeIcon: CGFloat = ${n(phone.mode)}
        static let sendIcon: CGFloat = ${n(phone.send)}
        static let plusIcon: CGFloat = ${n(phone.plus)}
        static let menuIcon: CGFloat = ${n(px(of(`${SEND} svg`, 'width')))}
        static let voiceDown: CGFloat = ${n(px(of('.fm-picker-trigger .fm-picker-chevron', 'width')))}
        static let modelDown: CGFloat = ${n(LABEL.size)}
        static let signIcon: CGFloat = ${n(phone.sign)}
    }

    enum Wheel {
        static let size: CGFloat = ${n(size)}, face: CGFloat = ${n(face)}, icon: CGFloat = ${n(px(of(`${FACE} svg`, 'width')))}
        /// The ring's ticks: this many degrees of each step are drawn, from nine o'clock on, from this radius out.
        static let tick: CGFloat = ${marks[1]}, step: CGFloat = ${marks[2]}, inner: CGFloat = ${n(size * Math.SQRT2 / 4 - px(hole[1]))}
        static let shadowDown: CGFloat = ${n(px(shadow[1]))}, shadowBlur: CGFloat = ${n(px(shadow[2]))}
        static let shadow = Ink("${shadow[3]}"), light = Ink("${shadow[4]}"), ground = ${ink(of(FACE, 'background')).replace('.init', 'Ink')}
        static let slash: CGFloat = ${n(px(of('.se-voice-orb-mute-slash', 'width')))}
        /// \`turn\`: the seconds the ring takes to go round; 0 stands still.
        struct State: Equatable { let ring: Ink?, edge: Ink, ink: Ink, turn: Double }
        static func state(_ name: String) -> State {
            switch name {
${states.map((name) => `            case "${name}": ${state(name)}`).join('\n')}
            default: ${state('')}
            }
        }
        /// While dictated words are on their way.
        static let transcribing: Double = ${n(beat * (/^calc\(var\(--duration-normal\) \* (\d+)\)$/.exec(of(`${ORB}[data-mode="dictation"][data-transcribing="true"] ${TICKS}`, 'animation-duration'))?.[1] ?? fail('dictation turns another way')))}
    }

    enum Send {
        static let size: CGFloat = ${n(px(of(SEND, 'width')))}
        struct State: Equatable { let edge: Ink, fill: Ink?, ink: Ink }
        static func state(_ name: String, on: Bool) -> State {
            switch name {
${sends.map((name) => `            case "${name}": ${send(`[data-state="${name}"]`)}`).join('\n')}
            default: on ? ${send()} : ${send(':disabled')}
            }
        }
    }

    enum Stop {
        static let height: CGFloat = ${n(px(stop['min-height']))}, mark: CGFloat = ${n(px(of(`${STOP}-mark`, 'width')))}, markCorner: CGFloat = ${n(corner(of(`${STOP}-mark`, 'border-radius')))}
        static let side: CGFloat = ${n(px(stop['padding-inline']) + 1)}, gap: CGFloat = ${n(px(stop.gap))}
        static let edge = ${border(stop.border).replace('.init', 'Ink')}, fill = Ink("${fill[1]}", ${fill[2] / 100}), under = Ink("${fill[3]}"), ink = ${ink(stop.color).replace('.init', 'Ink')}
        static let off: CGFloat = ${of(`${STOP}:disabled`, 'opacity')}
    }

    /// The context's meter, as Fire's message box shows it folded (composer-fit.css): a track, and as much of it as is used.
    enum Meter {
        static let width: CGFloat = ${n(px(of(TAB, 'width')))}, height: CGFloat = ${n(px(of(TAB, 'height')))}
        static let track = ${ink(of(TAB, 'background')).replace('.init', 'Ink')}, fill = ${ink(of('.fm-composer-tab::before', 'background')).replace('.init', 'Ink')}, critical = ${ink(of(FULL, 'background')).replace('.init', 'Ink')}
    }

    /// What the words' row has over a finger's height, and what is under the meter in it: a step of Fire's own spacing.
    enum Row { static let more: CGFloat = ${n(px('var(--space-2)'))} }

    /// A permission's colour: Full access has its own (native-chat.css), on its icon as on its name.
    enum Permission { static let ink = ${ink(of('.fm-picker-trigger', 'color')).replace('.init', 'Ink')}, full = ${ink(of(".fm-permission-trigger[data-mode='full-access']", 'color')).replace('.init', 'Ink')} }

    /// Fire's lettering: the small capitals of the model and Stop, and the voice's name.
    enum Letter {
        static let label: CGFloat = ${n(LABEL.size)}, track: CGFloat = ${n(LABEL.size * LABEL.track)}, labelGap: CGFloat = 8
        static let caption: CGFloat = ${n(px(caption[1]))}, captionGap: CGFloat = ${n(px(of('.fm-picker-trigger', 'gap')))}
        static let field: CGFloat = 16, fieldLine: CGFloat = 22, item: CGFloat = 14
        /// Body text: its size and line height (\`--type-body\`).
        static let body: CGFloat = ${n(px('var(--body-medium-size)'))}, bodyLine: CGFloat = ${n(px('var(--body-medium-size)') * Number(tokens['--line-height-normal']))}
    }

    /// The ground of the chat in front: the background, with this much of the text's colour in it.
    enum Ground { static let tint: CGFloat = ${n(Number(tokens[floor[1]]))} }

    /// The listening wave: its box, and where its line runs in it.
    enum Wave {
        static let width: CGFloat = ${flow[1]}, height: CGFloat = ${flow[2]}, start: CGFloat = 4, run: CGFloat = ${spread}, flat: CGFloat = ${flat}
        static let eases: Double = ${n(parseFloat(tokens['--duration-fast']) / 1000 * eases)}
        static let line = ${ink(of('.se-voice-signal-flow__datum', 'stroke')).replace('.init', 'Ink')}, ink = ${ink(of('.se-voice-signal-indicator[data-voice-signal="flow"]', 'color')).replace('.init', 'Ink')}
    }
}
`;

const at = path.join(ROOT, OUT);
if (process.argv.includes('--check')) {
  if (!fs.existsSync(at) || fs.readFileSync(at, 'utf8') !== swift) {
    console.error(`fire-look: ${OUT} is not what Fire's source says. Run: node apps/ios/scripts/fire-look.mjs`);
    process.exit(1);
  }
  console.log('fire-look: the iPhone’s icons and wheel are Fire’s');
} else {
  fs.writeFileSync(at, swift);
  console.log(`wrote ${OUT}`);
}
