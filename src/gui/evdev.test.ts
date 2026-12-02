import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveKeySequence } from '../keymap.ts';
import { EventEmitter } from 'node:events';
import { createOpenCardApp, shouldUseEvdevKeyboard } from '../main.ts';
import { createDefaultProfilesConfig } from '../profiles.ts';
import { createMemoryBackend, findPanelFramebuffer } from './backend.ts';
import {
  createKeyDecoder,
  findKeyboardEventNodes,
  INPUT_EVENT_SIZE,
  keySequenceFor,
  parseKeymap,
  type KeyboardSource,
  resolveKeyboardDevice,
} from './evdev.ts';

function events(...list: [code: number, value: number][]): Uint8Array {
  const buf = new Uint8Array(list.length * INPUT_EVENT_SIZE);
  const view = new DataView(buf.buffer);
  list.forEach(([code, value], i) => {
    const o = i * INPUT_EVENT_SIZE;
    view.setUint16(o + 16, 1, true); // EV_KEY
    view.setUint16(o + 18, code, true);
    view.setInt32(o + 20, value, true);
  });
  return buf;
}

const NONE = { shift: false, ctrl: false, alt: false, capsLock: false };
const KEY_F = 33;
const KEY_A = 30;
const KEY_SLASH = 53;
const KEY_ESC = 1;
const KEY_ENTER = 28;
const KEY_LEFTSHIFT = 42;
const KEY_LEFTALT = 56;
const KEY_LEFTCTRL = 29;
const KEY_CAPSLOCK = 58;
const KEY_UP = 103;

test('key presses become the sequences a terminal sends, so keymap.ts resolves them', () => {
  assert.equal(keySequenceFor(KEY_F, NONE), 'f');
  assert.equal(keySequenceFor(KEY_F, { ...NONE, shift: true }), 'F');
  assert.equal(keySequenceFor(KEY_SLASH, { ...NONE, shift: true, alt: true }), '\x1b?');
  assert.equal(keySequenceFor(KEY_ENTER, { ...NONE, alt: true }), '\x1b\r');
  assert.equal(keySequenceFor(49, { ...NONE, ctrl: true }), '\x0e'); // Ctrl+N
  assert.equal(keySequenceFor(KEY_UP, NONE), '\x1b[A');
  assert.equal(keySequenceFor(KEY_UP, { ...NONE, shift: true }), '\x1b[1;2A');
  assert.equal(keySequenceFor(15, { ...NONE, shift: true }), '\x1b[Z');
  assert.equal(keySequenceFor(KEY_LEFTSHIFT, NONE), undefined);
  // End to end with the keymap: f is ↑ on a list, Alt+? opens the keys overlay.
  assert.deepEqual(resolveKeySequence(keySequenceFor(KEY_F, NONE)!, 'servers'), { type: 'nav_up' });
  assert.deepEqual(resolveKeySequence(keySequenceFor(KEY_ESC, NONE)!, 'sessions'), { type: 'back' });
});

test('decoder tracks modifiers and caps lock, repeats held keys except Esc, and joins split reads', () => {
  const decode = createKeyDecoder();
  assert.deepEqual(decode(events([KEY_LEFTSHIFT, 1], [KEY_A, 1], [KEY_A, 0], [KEY_LEFTSHIFT, 0], [KEY_A, 1])), ['A', 'a']);
  assert.deepEqual(decode(events([KEY_CAPSLOCK, 1], [KEY_CAPSLOCK, 0], [KEY_A, 1], [KEY_CAPSLOCK, 1])), ['A']);
  assert.deepEqual(decode(events([KEY_LEFTALT, 1], [KEY_ENTER, 1], [KEY_LEFTALT, 0])), ['\x1b\r']);
  assert.deepEqual(decode(events([KEY_LEFTCTRL, 1], [KEY_A, 1], [KEY_LEFTCTRL, 0])), ['\x01']);
  assert.deepEqual(decode(events([KEY_UP, 1], [KEY_UP, 2], [KEY_UP, 2], [KEY_UP, 0])), ['\x1b[A', '\x1b[A', '\x1b[A']);
  assert.deepEqual(decode(events([KEY_ESC, 1], [KEY_ESC, 2], [KEY_ESC, 2], [KEY_ESC, 0])), ['\x1b']);
  const whole = events([KEY_F, 1]);
  assert.deepEqual(decode(whole.slice(0, 10)), []);
  assert.deepEqual(decode(whole.slice(10)), ['f']);
});

const PROC_DEVICES = `I: Bus=0019 Vendor=0001 Product=0001 Version=0100
N: Name="gpio-keys"
H: Handlers=kbd event1
B: KEY=8000 0 0

I: Bus=0018 Vendor=0000 Product=0000 Version=0000
N: Name="tca8418"
H: Handlers=kbd event0
B: KEY=1680 0 0 ffffffffffffffff fffffffffffffffe
`;

test('keyboard lookup follows the launcher: env, the i2c by-path node, then a capability scan', () => {
  assert.deepEqual(findKeyboardEventNodes(PROC_DEVICES), ['/dev/input/event0']);
  assert.equal(resolveKeyboardDevice({ env: { APPLAUNCH_LINUX_KEYBOARD_DEVICE: '/dev/input/event7' } }), '/dev/input/event7');
  assert.equal(
    resolveKeyboardDevice({ env: { OPENCARD_KEYDEV: '/dev/k', APPLAUNCH_LINUX_KEYBOARD_DEVICE: '/dev/input/event7' } }),
    '/dev/k',
  );
  assert.equal(
    resolveKeyboardDevice({ env: {}, exists: (p) => p.endsWith('i2c-event'), readProcDevices: () => PROC_DEVICES }),
    '/dev/input/by-path/platform-3f804000.i2c-event',
  );
  assert.equal(
    resolveKeyboardDevice({ env: {}, exists: () => false, readProcDevices: () => PROC_DEVICES }),
    '/dev/input/event0',
  );
  assert.equal(resolveKeyboardDevice({ env: {}, exists: () => false, readProcDevices: () => undefined }), undefined);
});

test('panel framebuffer comes from /proc/fb; device keyboard only without a terminal', () => {
  assert.equal(findPanelFramebuffer('0 BCM2708 FB\n1 fb_st7789v\n'), '/dev/fb1');
  assert.equal(findPanelFramebuffer('0 BCM2708 FB\n'), undefined);
  assert.equal(shouldUseEvdevKeyboard({}, 'fb', false), true);
  assert.equal(shouldUseEvdevKeyboard({}, 'fb', true), false, 'over SSH keep the terminal');
  assert.equal(shouldUseEvdevKeyboard({}, 'sdl', false), false);
  assert.equal(shouldUseEvdevKeyboard({ OPENCARD_INPUT: 'tty' }, 'fb', false), false);
  assert.equal(shouldUseEvdevKeyboard({ OPENCARD_INPUT: 'evdev' }, 'sdl', true), true);
});

test('a launcher-started app takes keys from the device keyboard and ignores a closed stdin', async () => {
  class Stream extends EventEmitter {
    readonly isTTY = false;
    write(): boolean {
      return true;
    }
  }
  let emit: ((seq: string) => void) | undefined;
  let closed = false;
  const keyboard: KeyboardSource = {
    start: (onSequence) => {
      emit = onSequence;
    },
    close: () => {
      closed = true;
    },
  };
  const stdin = new Stream();
  const app = createOpenCardApp({
    initialView: 'servers',
    profilesConfig: createDefaultProfilesConfig(),
    profilesPath: '/nonexistent/profiles.json',
    env: {},
    stdin,
    stdout: new Stream(),
    displayBackend: createMemoryBackend(),
    attachProcessSignals: false,
    keyboard,
  });
  await app.start();
  stdin.emit('end');
  const before = app.getState().connect.selectedProfileIndex;
  emit!('x'); // x is ↓ on a list
  await app.dispatchKeyAction({ type: 'redraw' });
  assert.equal(app.getState().connect.selectedProfileIndex, before + 1);
  await app.stop();
  assert.equal(closed, true);
});

test('the launcher keymap gives symbols their own keycodes, overriding the US table', () => {
  const keymap = parseKeymap(`# -- Row 3 --
keycode 90 = comma             # 0xe7 -> ,
keycode 92 = slash             # 0xc5 -> /
keycode 93 = question          # 0xd5 -> ?
keycode 51 = ampersand
keycode 26 = exclam
`);
  assert.equal(keymap.get(92), '/');
  assert.equal(keymap.get(51), '&');
  const decode = createKeyDecoder(keymap);
  assert.deepEqual(decode(events([92, 1], [93, 1], [51, 1], [KEY_F, 1])), ['/', '?', '&', 'f']);
  assert.deepEqual(decode(events([KEY_LEFTALT, 1], [93, 1], [KEY_LEFTALT, 0])), ['\x1b?'], 'Alt+? still opens the keys overlay');
  assert.deepEqual(resolveKeySequence(decode(events([92, 1]))[0]!, 'sessions'), { type: 'filter' });
});
