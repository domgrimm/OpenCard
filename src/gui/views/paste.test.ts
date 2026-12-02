import assert from 'node:assert/strict';
import test from 'node:test';
import { PixelCanvas } from '../canvas.ts';
import { GUI_THEME, type PasteViewState } from '../types.ts';
import {
  buildPasteReceived,
  formatPasteClock,
  formatPasteCodeLines,
  formatPasteVisitor,
  renderPasteView,
  truncateStart,
} from './paste.ts';

const CODE = 'q8ZtRw3KvN7pLx2Mc9FhYa4EjB6sUk1DgT5nHr0WeQi';
const NOW = 1_000_000;

function render(paste: PasteViewState, w = 320, h = 170): PixelCanvas {
  const canvas = new PixelCanvas(w, h);
  renderPasteView(paste, canvas, NOW);
  return canvas;
}

function countColor(canvas: PixelCanvas, color: number, y0 = 0, y1 = canvas.height): number {
  let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < canvas.width; x++) {
      if (canvas.getPixel(x, y) === color) n++;
    }
  }
  return n;
}

test('helpers: clock, code groups with char count line, visitor shortening', () => {
  assert.equal(formatPasteClock(161_000), '2:41');
  assert.equal(formatPasteClock(-5), '0:00');
  assert.deepEqual(formatPasteCodeLines(CODE), [
    'q8Zt Rw3K vN7p Lx2M c9Fh Ya4E jB6s',
    'Uk1D gT5n Hr0W eQi',
  ]);
  const long = formatPasteCodeLines('a'.repeat(200));
  assert.equal(long.length, 3);
  assert.ok(long[2]!.endsWith('…'));
  assert.equal(formatPasteVisitor('192.168.1.23', '192.168.1.42'), '.23');
  assert.equal(formatPasteVisitor('10.0.0.5', '192.168.1.42'), '10.0.0.5');
  const canvas = new PixelCanvas(320, 170);
  const spoof = '100.84.12.7.attacker-controlled-subdomain.evil.example';
  const shown = truncateStart(canvas, spoof, 134);
  assert.ok(shown.startsWith('…') && shown.endsWith('evil.example'), 'server keeps its domain end');
  assert.ok(canvas.measureText(shown).width <= 134);
  assert.equal(truncateStart(canvas, '100.84.12.7:49374', 134), '100.84.12.7:49374');
});

test('loopback links keep the entered server; remote links use the link origin', () => {
  const loop = buildPasteReceived(
    { sender: '192.168.1.23', code: CODE, origin: 'http://127.0.0.1:49374', host: '127.0.0.1', loopback: true },
    ' http://100.84.12.7:49374 ',
    NOW,
  );
  assert.equal(loop.server, 'http://100.84.12.7:49374');
  assert.equal(loop.linkHost, '127.0.0.1');
  const remote = buildPasteReceived(
    { sender: '192.168.1.23', code: CODE, origin: 'https://oc.example.com', host: 'oc.example.com', loopback: false },
    'http://100.84.12.7:49374',
    NOW,
  );
  assert.equal(remote.server, 'https://oc.example.com');
  assert.equal(remote.linkHost, undefined);
  assert.equal(buildPasteReceived({ sender: 'x', code: CODE, loopback: false }, '', NOW).server, '');
});

test('waiting screen shows the URL box and the amber warning only when not encrypted', () => {
  const base: PasteViewState = {
    phase: 'waiting',
    url: 'http://192.168.1.42:8731/k7q2-m9xz',
    expiresAt: NOW + 161_000,
    visitedBy: '.23',
  };
  const plain = render({ ...base, encrypted: false });
  const secure = render({ ...base, encrypted: true });
  assert.ok(countColor(plain, GUI_THEME.accent, 33, 55) > 50, 'URL box border + token in accent');
  assert.ok(countColor(plain, GUI_THEME.yellow, 14, 157) > 20, 'amber warning visible');
  assert.equal(countColor(secure, GUI_THEME.yellow, 14, 157), 0, 'no warning on Tailscale');
});

test('all phases render inside 320x170 without throwing, and a 320x170 frame is fully drawn', () => {
  const states: PasteViewState[] = [
    { phase: 'starting' },
    { phase: 'waiting', url: 'http://100.100.100.100:65535/k7q2-m9xz', expiresAt: NOW + 5_000, encrypted: true },
    { phase: 'error', error: 'Too many wrong requests. The address is closed.' },
    {
      phase: 'confirm',
      received: { sender: '192.168.1.23', server: 'http://100.84.12.7:49374', code: CODE, linkHost: '127.0.0.1', receivedAt: NOW - 19_000 },
    },
    {
      phase: 'confirm',
      received: { sender: '10.0.0.9', server: '', code: 'x'.repeat(300), receivedAt: NOW },
    },
    {
      phase: 'confirm',
      received: { sender: '10.0.0.9', server: `https://${'very-long-host.'.repeat(10)}example.com/prefix`, code: CODE, receivedAt: NOW },
    },
  ];
  for (const state of states) {
    const canvas = render(state);
    assert.equal(canvas.width, 320);
    assert.equal(canvas.height, 170);
    // Status bar and hint bar backgrounds are painted at the edges.
    assert.equal(canvas.getPixel(319, 1), GUI_THEME.bgHeader);
    assert.equal(canvas.getPixel(319, 168), GUI_THEME.bgHeader);
  }
});

test('confirm screen draws the pair keycap in accent and the green received tick', () => {
  const canvas = render({
    phase: 'confirm',
    received: { sender: '192.168.1.23', server: 'http://100.84.12.7:49374', code: CODE, linkHost: '127.0.0.1', receivedAt: NOW - 19_000 },
  });
  assert.ok(countColor(canvas, GUI_THEME.green, 14, 30) > 0);
  assert.ok(countColor(canvas, GUI_THEME.accent, 157, 170) > 20);
});
