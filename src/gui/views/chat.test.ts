import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PixelCanvas } from '../canvas.ts';
import { createDefaultGuiState, renderGuiFrame } from '../renderer.ts';
import { GUI_THEME, type GuiState } from '../types.ts';
import {
  buildTranscript,
  chatStateChip,
  formatRunElapsed,
  formatToolLine,
  layoutComposer,
} from './chat.ts';

const NOW = 1_750_000_000_000;

function chatState(patch: Partial<GuiState['chat']> = {}, extra: Partial<GuiState> = {}): GuiState {
  const base = createDefaultGuiState({ activeView: 'chat', connection: 'connected', profileName: 'devbox' });
  return { ...base, ...extra, chat: { ...base.chat, sessionTitle: 'Fix dedupe', ...patch } };
}

const lineText = (spans: readonly { text: string }[]) => spans.map((s) => s.text).join('');

test('layoutComposer word-wraps and tracks the cursor line/col', () => {
  const text = 'also add a test that drops\nthe stream';
  const layout = layoutComposer(text, text.length, 12);
  assert.deepEqual(layout.lines, ['also add a', 'test that', 'drops', 'the stream']);
  assert.equal(layout.cursorLine, 3);
  assert.equal(layout.cursorCol, 10);
  assert.deepEqual(layoutComposer('', 0, 10), { lines: [''], cursorLine: 0, cursorCol: 0 });
  // A full line with the cursor at its end opens a fresh line instead of overflowing.
  assert.deepEqual(layoutComposer('abcd', 4, 4), { lines: ['abcd', ''], cursorLine: 1, cursorCol: 0 });
  // Cursor right after a soft-wrap space lands at the start of the next line.
  assert.deepEqual(
    { line: layoutComposer(text, 11, 12).cursorLine, col: layoutComposer(text, 11, 12).cursorCol },
    { line: 1, col: 0 },
  );
});

test('transcript folds thinking to one line, expands with showThinking, tools are one line', () => {
  const canvas = new PixelCanvas();
  const messages = [
    { id: 'u', role: 'user' as const, text: 'hi there' },
    {
      id: 'a',
      role: 'assistant' as const,
      text: '',
      streaming: true,
      parts: [
        { type: 'tool' as const, tool: { id: 't', name: 'grep', status: 'completed' as const, detail: 'dedupe' } },
        { type: 'reasoning' as const, text: 'one\ntwo\nthree' },
        { type: 'text' as const, text: 'Answer.' },
      ],
    },
  ];
  const folded = buildTranscript(canvas, { ...chatState().chat, messages }, 50);
  assert.deepEqual(folded.map((b) => b.kind), ['user', 'meta', 'text']);
  assert.equal(lineText(folded[0]!.lines[0]!.spans), '› hi there');
  assert.equal(lineText(folded[1]!.lines[0]!.spans), '✓ grep    dedupe');
  assert.equal(lineText(folded[1]!.lines[1]!.spans), '◆ thinking · 3 lines');
  assert.equal(folded[2]!.lines[0]!.cursor, true);

  const expanded = buildTranscript(canvas, { ...chatState().chat, messages, showThinking: true }, 50);
  assert.equal(expanded[1]!.lines.length, 1 + 1 + 3);
  assert.equal(lineText(formatToolLine({ id: 'x', name: 'bash', status: 'error', error: 'exit 1' }).spans), '✗ bash    exit 1');
});

test('state chip covers RUN, ASK, RECONN, ERR and IDLE', () => {
  assert.equal(formatRunElapsed(42_000), '0:42');
  assert.equal(formatRunElapsed(3_725_000), '1:02:05');
  assert.equal(chatStateChip(chatState({ status: { type: 'busy' }, runStartedAt: NOW - 61_000 }), NOW).text, 'RUN 1:01');
  assert.equal(chatStateChip(chatState(), NOW).text, 'IDLE');
  assert.equal(chatStateChip(chatState({}, { connection: 'error' }), NOW).text, 'ERR');
  const lost = chatState({ reconnectAttempt: 2, nextRetryAt: NOW + 2_100 }, { connection: 'reconnecting' });
  assert.deepEqual(chatStateChip(lost, NOW), { text: 'RECONN 3s', fg: GUI_THEME.yellow, bg: GUI_THEME.yellowBg });
  // Initial resync is not "lost": no amber.
  assert.equal(chatStateChip(chatState({}, { connection: 'reconnecting' }), NOW).text, 'SYNC');
  const ask = chatState({}, {
    form: { form: { id: 'f', sessionID: 's', title: 'q', fields: [] }, fieldIndex: 0, values: {}, editingText: '', editingCursor: 0, optionIndex: 0, optionScrollOffset: 0 },
  } as unknown as Partial<GuiState>);
  assert.equal(chatStateChip(ask, NOW).text, 'ASK');
});

test('reconnect banner is amber under the status bar; composer grows with lines', () => {
  const lost = chatState(
    { reconnectAttempt: 1, nextRetryAt: NOW + 3_000, input: { text: 'kept draft', cursor: 10 } },
    { connection: 'reconnecting' },
  );
  const canvas = renderGuiFrame(lost, undefined, NOW);
  assert.equal(canvas.getPixel(150, 16), GUI_THEME.yellowBg);
  assert.equal(canvas.getPixel(150, 14 + 28), GUI_THEME.yellow);

  const oneLine = renderGuiFrame(chatState({ input: { text: 'hi', cursor: 2 } }), undefined, NOW);
  const threeLines = renderGuiFrame(chatState({ input: { text: 'a\nb\nc\nd', cursor: 7 } }), undefined, NOW);
  // Composer top border is accent; 1 line → 39px tall, 3 lines (capped) → 59px.
  assert.equal(oneLine.getPixel(160, 170 - 39), GUI_THEME.accent);
  assert.equal(threeLines.getPixel(160, 170 - 59), GUI_THEME.accent);

  const idle = renderGuiFrame(chatState(), undefined, NOW);
  assert.equal(idle.getPixel(160, 170 - 15), GUI_THEME.border);
});

test('picker renders full screen with the filter box', () => {
  const state = chatState({}, {
    picker: {
      kind: 'model',
      filter: 'cl',
      totalCount: 3,
      selectedIndex: 0,
      scrollOffset: 0,
      items: [{ id: 'a', label: 'claude', active: true }],
    },
  });
  const canvas = renderGuiFrame(state, undefined, NOW);
  // Filter box border at y=18 and a selected row bar at x=0 on the first row.
  assert.equal(canvas.getPixel(100, 18), GUI_THEME.borderFocus);
  assert.equal(canvas.getPixel(0, 40), GUI_THEME.accent);
});
