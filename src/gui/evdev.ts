/**
 * Built-in keyboard input for launcher-started runs (no tty): reads Linux
 * evdev events and turns each key press into the byte sequence a terminal
 * would send, so `keymap.ts` stays the only place keys become actions.
 * Zero deps: `node:fs` only.
 */
import fs from 'node:fs';

/** One `struct input_event` on 64-bit Linux: timeval (16) + type (2) + code (2) + value (4). */
export const INPUT_EVENT_SIZE = 24;
const EV_KEY = 1;

// linux/input-event-codes.h
const KEY = {
  ESC: 1,
  BACKSPACE: 14,
  TAB: 15,
  ENTER: 28,
  LEFTCTRL: 29,
  LEFTSHIFT: 42,
  RIGHTSHIFT: 54,
  LEFTALT: 56,
  CAPSLOCK: 58,
  KPENTER: 96,
  RIGHTCTRL: 97,
  RIGHTALT: 100,
  HOME: 102,
  UP: 103,
  PAGEUP: 104,
  LEFT: 105,
  RIGHT: 106,
  END: 107,
  DOWN: 108,
  PAGEDOWN: 109,
  DELETE: 111,
  LEFTMETA: 125,
  RIGHTMETA: 126,
  FN: 464,
} as const;

/** US layout: keycode -> [unshifted, shifted]. */
const PRINTABLE: Readonly<Record<number, readonly [string, string]>> = {
  2: ['1', '!'], 3: ['2', '@'], 4: ['3', '#'], 5: ['4', '$'], 6: ['5', '%'],
  7: ['6', '^'], 8: ['7', '&'], 9: ['8', '*'], 10: ['9', '('], 11: ['0', ')'],
  12: ['-', '_'], 13: ['=', '+'],
  16: ['q', 'Q'], 17: ['w', 'W'], 18: ['e', 'E'], 19: ['r', 'R'], 20: ['t', 'T'],
  21: ['y', 'Y'], 22: ['u', 'U'], 23: ['i', 'I'], 24: ['o', 'O'], 25: ['p', 'P'],
  26: ['[', '{'], 27: [']', '}'],
  30: ['a', 'A'], 31: ['s', 'S'], 32: ['d', 'D'], 33: ['f', 'F'], 34: ['g', 'G'],
  35: ['h', 'H'], 36: ['j', 'J'], 37: ['k', 'K'], 38: ['l', 'L'],
  39: [';', ':'], 40: ["'", '"'], 41: ['`', '~'], 43: ['\\', '|'],
  44: ['z', 'Z'], 45: ['x', 'X'], 46: ['c', 'C'], 47: ['v', 'V'], 48: ['b', 'B'],
  49: ['n', 'N'], 50: ['m', 'M'], 51: [',', '<'], 52: ['.', '>'], 53: ['/', '?'],
  57: [' ', ' '],
};

const ARROWS: Readonly<Record<number, string>> = {
  [KEY.UP]: 'A',
  [KEY.DOWN]: 'B',
  [KEY.RIGHT]: 'C',
  [KEY.LEFT]: 'D',
};

const MODIFIER_CODES = new Set<number>([
  KEY.LEFTCTRL, KEY.RIGHTCTRL, KEY.LEFTSHIFT, KEY.RIGHTSHIFT, KEY.LEFTALT,
  KEY.RIGHTALT, KEY.LEFTMETA, KEY.RIGHTMETA, KEY.CAPSLOCK, KEY.FN,
]);

export interface KeyModifiers {
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly capsLock: boolean;
}

/** xterm modifier parameter: 1 + shift(1) + alt(2) + ctrl(4). */
function xtermMod(mods: KeyModifiers): number {
  return 1 + (mods.shift ? 1 : 0) + (mods.alt ? 2 : 0) + (mods.ctrl ? 4 : 0);
}

/** Characters for the keysym names used in kbd keymaps (`keycode 92 = slash`). */
const KEYSYM_CHARS: Readonly<Record<string, string>> = {
  exclam: '!', at: '@', numbersign: '#', dollar: '$', percent: '%', asciicircum: '^',
  ampersand: '&', asterisk: '*', parenleft: '(', parenright: ')', asciitilde: '~',
  grave: '`', underscore: '_', minus: '-', plus: '+', equal: '=', bracketleft: '[',
  bracketright: ']', braceleft: '{', braceright: '}', semicolon: ';', colon: ':',
  apostrophe: "'", quotedbl: '"', less: '<', greater: '>', backslash: '\\', bar: '|',
  comma: ',', period: '.', slash: '/', question: '?', space: ' ',
};

/** Keycode -> character overrides from a kbd keymap file. */
export type Keymap = ReadonlyMap<number, string>;

/** Parse `keycode N = keysym` lines (the CardputerZero gives each symbol its own keycode). */
export function parseKeymap(text: string): Keymap {
  const map = new Map<number, string>();
  for (const line of text.split('\n')) {
    const m = /^\s*keycode\s+(\d+)\s*=\s*(\S+)/.exec(line);
    if (!m) continue;
    const name = m[2]!;
    const ch = KEYSYM_CHARS[name] ?? (Array.from(name).length === 1 ? name : undefined);
    if (ch !== undefined) map.set(Number(m[1]), ch);
  }
  return map;
}

/** The keymap the launcher names in `APPLAUNCH_LINUX_KEYBOARD_MAP`, if it can be read. */
export function loadLauncherKeymap(env: Record<string, string | undefined> = process.env): Keymap | undefined {
  const file = env.OPENCARD_KEYMAP?.trim() || env.APPLAUNCH_LINUX_KEYBOARD_MAP?.trim();
  if (!file) return undefined;
  try {
    return parseKeymap(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** Terminal byte sequence for a key press, or undefined for keys OpenCard ignores. */
export function keySequenceFor(code: number, mods: KeyModifiers, keymap?: Keymap): string | undefined {
  const arrow = ARROWS[code];
  if (arrow) {
    const m = xtermMod(mods);
    return m === 1 ? `\x1b[${arrow}` : `\x1b[1;${m}${arrow}`;
  }
  switch (code) {
    case KEY.ESC:
      return '\x1b';
    case KEY.ENTER:
    case KEY.KPENTER:
      if (mods.alt) return '\x1b\r';
      if (mods.ctrl) return '\x1b[13;5u';
      if (mods.shift) return '\x1b[13;2u';
      return '\r';
    case KEY.BACKSPACE:
      return mods.alt || mods.ctrl ? '\x1b\x7f' : '\x7f';
    case KEY.TAB:
      return mods.shift ? '\x1b[Z' : '\t';
    case KEY.DELETE:
      return '\x1b[3~';
    case KEY.HOME:
      return '\x1b[H';
    case KEY.END:
      return '\x1b[F';
    case KEY.PAGEUP:
      return '\x1b[5~';
    case KEY.PAGEDOWN:
      return '\x1b[6~';
  }
  const mapped = keymap?.get(code);
  if (mapped !== undefined) return mods.alt ? `\x1b${mapped}` : mapped;
  const pair = PRINTABLE[code];
  if (!pair) return undefined;
  const isLetter = /[a-z]/.test(pair[0]);
  const shifted = isLetter ? mods.shift !== mods.capsLock : mods.shift;
  let ch = shifted ? pair[1] : pair[0];
  if (mods.ctrl && isLetter) {
    ch = String.fromCharCode(pair[0].charCodeAt(0) & 0x1f);
  }
  return mods.alt ? `\x1b${ch}` : ch;
}

/** Stateful decoder: feed raw evdev bytes, get terminal sequences for key presses. */
export function createKeyDecoder(keymap?: Keymap): (chunk: Uint8Array) => string[] {
  const held = new Set<number>();
  let capsLock = false;
  let pending = new Uint8Array(0);
  return (chunk) => {
    const data = new Uint8Array(pending.length + chunk.length);
    data.set(pending);
    data.set(chunk, pending.length);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const out: string[] = [];
    let offset = 0;
    for (; offset + INPUT_EVENT_SIZE <= data.length; offset += INPUT_EVENT_SIZE) {
      const type = view.getUint16(offset + 16, true);
      const code = view.getUint16(offset + 18, true);
      const value = view.getInt32(offset + 20, true);
      if (type !== EV_KEY) continue;
      if (MODIFIER_CODES.has(code)) {
        if (value === 0) held.delete(code);
        else held.add(code);
        if (code === KEY.CAPSLOCK && value === 1) capsLock = !capsLock;
        continue;
      }
      // 1 = press, 2 = kernel autorepeat; Esc never repeats so a held Esc can't back out of several screens.
      if (value !== 1 && !(value === 2 && code !== KEY.ESC)) continue;
      const seq = keySequenceFor(code, {
        shift: held.has(KEY.LEFTSHIFT) || held.has(KEY.RIGHTSHIFT),
        ctrl: held.has(KEY.LEFTCTRL) || held.has(KEY.RIGHTCTRL),
        alt: held.has(KEY.LEFTALT) || held.has(KEY.RIGHTALT),
        capsLock,
      }, keymap);
      if (seq !== undefined) out.push(seq);
    }
    pending = data.slice(offset);
    return out;
  };
}

/** Parse `/proc/bus/input/devices`: event nodes whose keyboard has arrows, Enter and Esc. */
export function findKeyboardEventNodes(procDevices: string): string[] {
  const required = [KEY.ESC, KEY.ENTER, KEY.UP, KEY.DOWN];
  const matches: { node: string; preferred: boolean }[] = [];
  for (const block of procDevices.split(/\n\s*\n/)) {
    const name = /^N: Name="(.*)"$/m.exec(block)?.[1] ?? '';
    const handlers = /^H: Handlers=(.*)$/m.exec(block)?.[1] ?? '';
    const keyBits = /^B: KEY=(.*)$/m.exec(block)?.[1]?.trim();
    const event = /\b(event\d+)\b/.exec(handlers)?.[1];
    if (!event || !keyBits) continue;
    // Words are kernel longs (64-bit on aarch64), most significant first.
    const words = keyBits.split(/\s+/).reverse().map((w) => BigInt(`0x${w}`));
    const has = (bit: number) => ((words[Math.floor(bit / 64)] ?? 0n) >> BigInt(bit % 64)) & 1n;
    if (!required.every((bit) => has(bit) === 1n)) continue;
    matches.push({ node: `/dev/input/${event}`, preferred: /tca8418|keyboard|keypad|cardputer/i.test(name) });
  }
  return [...matches.filter((m) => m.preferred), ...matches.filter((m) => !m.preferred)].map((m) => m.node);
}

export interface KeyboardDeviceLookup {
  readonly env?: Record<string, string | undefined>;
  readonly exists?: (path: string) => boolean;
  readonly readProcDevices?: () => string | undefined;
}

/** The launcher's lookup order: explicit env, the CardputerZero i2c keyboard path, then a scan. */
export function resolveKeyboardDevice(lookup: KeyboardDeviceLookup = {}): string | undefined {
  const env = lookup.env ?? process.env;
  const exists = lookup.exists ?? fs.existsSync;
  for (const key of ['OPENCARD_KEYDEV', 'APPLAUNCH_LINUX_KEYBOARD_DEVICE']) {
    const value = env[key]?.trim();
    if (value) return value;
  }
  for (const candidate of [
    '/dev/input/by-path/platform-3f804000.i2c-event',
    '/dev/input/by-path/platform-3f804000.i2c-event-kbd',
  ]) {
    if (exists(candidate)) return candidate;
  }
  const read =
    lookup.readProcDevices ??
    (() => {
      try {
        return fs.readFileSync('/proc/bus/input/devices', 'utf8');
      } catch {
        return undefined;
      }
    });
  const proc = read();
  return proc ? findKeyboardEventNodes(proc)[0] : undefined;
}

/** A source of terminal key sequences that replaces stdin (see `OpenCardAppOptions.keyboard`). */
export interface KeyboardSource {
  start(onSequence: (sequence: string) => void, onError: (err: unknown) => void): void;
  close(): void;
}

/** Read key presses from an evdev node, e.g. `/dev/input/event0`. */
export function createEvdevKeyboard(devicePath: string, keymap?: Keymap): KeyboardSource {
  let stream: fs.ReadStream | undefined;
  return {
    start(onSequence, onError) {
      const decode = createKeyDecoder(keymap);
      stream = fs.createReadStream(devicePath, { highWaterMark: INPUT_EVENT_SIZE * 32 });
      stream.on('data', (chunk) => {
        const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
        for (const seq of decode(bytes)) onSequence(seq);
      });
      stream.on('error', onError);
    },
    close() {
      stream?.destroy();
      stream = undefined;
    },
  };
}
