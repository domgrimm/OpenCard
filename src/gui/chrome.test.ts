import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveKeySequence } from '../keymap.ts';
import { mapSdlKeyDownToAction } from './backend.ts';
import { PixelCanvas } from './canvas.ts';
import { drawHintBar, drawKeycap, drawStateChip, measureKeyHint } from './chrome.ts';
import { createDefaultGuiState, getGuiKeyContext, renderGuiFrame } from './renderer.ts';
import { GUI_LAYOUT, GUI_THEME } from './types.ts';

test('keycaps and hint bar draw inside the bottom 13px and drop hints that do not fit', () => {
  const canvas = new PixelCanvas(320, 170);
  canvas.clear(GUI_THEME.bg);
  assert.equal(drawKeycap(canvas, 0, 0, 'Esc'), canvas.measureText('Esc').width + 4);
  canvas.clear(GUI_THEME.bg);
  const many = Array.from({ length: 20 }, (_, i) => ({ key: String(i), label: 'action' }));
  drawHintBar(canvas, many, { key: 'Esc', label: 'back' });
  for (let y = 0; y < 170 - GUI_LAYOUT.hintBarH; y++) {
    for (let x = 0; x < 320; x++) {
      assert.equal(canvas.getPixel(x, y), GUI_THEME.bg, `pixel ${x},${y} outside hint bar`);
    }
  }
  assert.ok(measureKeyHint(canvas, { key: 'Esc', label: 'back' }) > 20);
  const chipX = drawStateChip(canvas, 316, 2, 'RUN 0:42', GUI_THEME.green, GUI_THEME.greenBg);
  assert.equal(chipX, 316 - (canvas.measureText('RUN 0:42').width + 6));
});

test('new bindings resolve per context and printable keys still type where text is entered', () => {
  assert.deepEqual(resolveKeySequence('?', 'servers'), { type: 'help' });
  assert.deepEqual(resolveKeySequence('?', 'chat'), { type: 'input', text: '?' });
  assert.deepEqual(resolveKeySequence('\x1b?', 'chat'), { type: 'help' });
  assert.deepEqual(resolveKeySequence('\t', 'chat'), { type: 'cycle_agent' });
  assert.deepEqual(resolveKeySequence('\x1br', 'chat'), { type: 'retry' });
  assert.deepEqual(resolveKeySequence('\x1br', 'connect'), { type: 'request_pair_code' });
  assert.deepEqual(resolveKeySequence('\x1bp', 'connect'), { type: 'paste_remote' });
  assert.deepEqual(resolveKeySequence('\x1bn', 'paste'), { type: 'regenerate' });
  assert.deepEqual(resolveKeySequence('\x1bn', 'permission'), { type: 'reject' });
  assert.deepEqual(resolveKeySequence('j', 'picker'), { type: 'input', text: 'j' });
  assert.deepEqual(resolveKeySequence('2', 'picker'), { type: 'input', text: '2' });
  assert.deepEqual(resolveKeySequence('\x1b2', 'picker'), { type: 'select_option', index: 1 });
  assert.deepEqual(resolveKeySequence('e', 'servers'), { type: 'edit_item' });
  assert.deepEqual(resolveKeySequence('\x1b', 'servers'), { type: 'back' });
});

test('SDL chords route through keymap.ts', () => {
  const KMOD_ALT = 0x0100;
  const KMOD_CTRL = 0x0040;
  assert.deepEqual(mapSdlKeyDownToAction(0x74, KMOD_ALT, 'chat'), { type: 'toggle_thinking' });
  assert.deepEqual(mapSdlKeyDownToAction(0x6d, KMOD_ALT, 'chat'), { type: 'pick_model' });
  assert.deepEqual(mapSdlKeyDownToAction(0x65, KMOD_CTRL, 'chat'), { type: 'cursor_end' });
  assert.deepEqual(mapSdlKeyDownToAction(0x09, 0, 'chat'), { type: 'cycle_agent' });
  assert.equal(mapSdlKeyDownToAction(0x7a, KMOD_ALT, 'chat'), null);
});

test('context and frame routing for servers, help and paste states', () => {
  const base = createDefaultGuiState();
  assert.equal(getGuiKeyContext({ ...base, activeView: 'servers' }), 'servers');
  assert.equal(getGuiKeyContext({ ...base, helpOpen: true }), 'help');
  const paste = { phase: 'waiting', url: 'http://192.168.1.42:8731/k7q2-m9xz' } as const;
  assert.equal(getGuiKeyContext({ ...base, paste }), 'paste');
  for (const state of [{ ...base, activeView: 'servers' as const }, { ...base, helpOpen: true }, { ...base, paste }]) {
    const canvas = renderGuiFrame(state);
    assert.equal(canvas.width, 320);
  }
});
