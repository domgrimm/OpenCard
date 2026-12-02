import { sanitizeDisplayText } from '../../ui/renderer.ts';
import type {
  ChatMessage,
  ChatToolCall,
  ChatViewState,
  PickerState,
} from '../../ui/types.ts';
import { compactModelLabel, formatTokenCount } from '../../ui/views/chat.ts';
import { computeListScrollOffset } from '../../ui/views/sessions.ts';
import { rgb, type PixelCanvas } from '../canvas.ts';
import {
  drawHintBar,
  drawKeyHint,
  drawSelectedRow,
  drawStateChip,
  drawStatusBarFrame,
  measureKeyHint,
  STATUS_TEXT_Y,
  type KeyHint,
} from '../chrome.ts';
import { CELL_WIDTH } from '../font.ts';
import { GUI_LAYOUT, GUI_THEME, type GuiState } from '../types.ts';
import { keycapFor } from './help.ts';

const LINE = GUI_LAYOUT.lineStep;
const BLOCK_GAP = 3;
const TEXT_X = 7;
const INPUT_ROW_H = 15;
const COMPOSER_MAX_LINES = 3;
const BANNER_H = 29;
/** Light amber for secondary banner text (only used on the amber banner). */
const AMBER_SOFT = rgb(245, 197, 107);
const TOOL_NAME_W = 7;

function oneLine(text: string): string {
  return sanitizeDisplayText(text).replace(/\s*\n+\s*/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// Status chip

export interface ChipSpec {
  readonly text: string;
  readonly fg: number;
  readonly bg: number;
}

/** `m:ss` (or `h:mm:ss`) elapsed for the RUN chip. */
export function formatRunElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Seconds until the next reconnect attempt, or undefined if none is scheduled. */
export function secondsUntilRetry(chat: ChatViewState, nowMs: number): number | undefined {
  if (chat.nextRetryAt === undefined) return undefined;
  return Math.max(0, Math.ceil((chat.nextRetryAt - nowMs) / 1000));
}

function isLostConnection(state: GuiState): boolean {
  return state.connection === 'reconnecting' && (state.chat.reconnectAttempt ?? 0) > 0;
}

/** Status chip: RUN m:ss / IDLE / ASK / RECONN Ns / ERR (amber only when it's on you). */
export function chatStateChip(state: GuiState, nowMs: number): ChipSpec {
  const chat = state.chat;
  const muted = { fg: GUI_THEME.textMuted, bg: GUI_THEME.borderMuted };
  if (state.connection === 'error') {
    return { text: 'ERR', fg: GUI_THEME.red, bg: GUI_THEME.redBg };
  }
  if (state.connection === 'reconnecting') {
    if (!isLostConnection(state)) return { text: 'SYNC', ...muted };
    const secs = secondsUntilRetry(chat, nowMs);
    return {
      text: secs === undefined ? 'RECONN' : `RECONN ${secs}s`,
      fg: GUI_THEME.yellow,
      bg: GUI_THEME.yellowBg,
    };
  }
  if (state.connection === 'connecting') return { text: 'CONN', ...muted };
  if (state.connection === 'disconnected') return { text: 'OFF', ...muted };
  if (state.permission !== null || state.form !== null) {
    return { text: 'ASK', fg: GUI_THEME.yellow, bg: GUI_THEME.yellowBg };
  }
  if (chat.status.type === 'busy') {
    const elapsed =
      chat.runStartedAt !== undefined ? ` ${formatRunElapsed(nowMs - chat.runStartedAt)}` : '';
    return { text: `RUN${elapsed}`, fg: GUI_THEME.green, bg: GUI_THEME.greenBg };
  }
  if (chat.status.type === 'retry') {
    return { text: `RETRY ${chat.status.attempt}`, ...muted };
  }
  return { text: 'IDLE', ...muted };
}

// ---------------------------------------------------------------------------
// Transcript layout

export interface Span {
  readonly text: string;
  readonly color: number;
}

export interface TranscriptLine {
  readonly spans: readonly Span[];
  /** Draw a streaming cursor block after the last span. */
  readonly cursor?: boolean;
}

export type BlockKind = 'user' | 'meta' | 'text' | 'note';

export interface TranscriptBlock {
  readonly kind: BlockKind;
  readonly lines: readonly TranscriptLine[];
}

function blockHeight(block: TranscriptBlock): number {
  return block.lines.length * LINE + (block.kind === 'user' ? 2 : 0);
}

function plain(text: string, color: number): TranscriptLine {
  return { spans: [{ text, color }] };
}

function wrap(canvas: PixelCanvas, text: string, cols: number): string[] {
  return canvas.wrapTextToWidth(text, cols * CELL_WIDTH - 1);
}

function toolIcon(status: ChatToolCall['status']): Span {
  switch (status) {
    case 'completed':
      return { text: '✓', color: GUI_THEME.green };
    case 'error':
      return { text: '✗', color: GUI_THEME.red };
    default:
      return { text: '◐', color: GUI_THEME.accent };
  }
}

/** One tool call per line: `✓ name    detail`. */
export function formatToolLine(tool: ChatToolCall): TranscriptLine {
  const name = oneLine(tool.name);
  const padded = name.length < TOOL_NAME_W ? name.padEnd(TOOL_NAME_W) : name;
  const spans: Span[] = [toolIcon(tool.status), { text: ` ${padded} `, color: GUI_THEME.textMuted }];
  if (tool.error) {
    spans.push({ text: oneLine(tool.error), color: GUI_THEME.red });
  } else if (tool.detail) {
    spans.push({ text: oneLine(tool.detail), color: GUI_THEME.textMuted });
  }
  return { spans };
}

function userBlock(canvas: PixelCanvas, text: string, cols: number): TranscriptBlock {
  const wrapped = wrap(canvas, sanitizeDisplayText(text), cols - 2);
  const lines = (wrapped.length > 0 ? wrapped : ['']).map((line, i) => ({
    spans:
      i === 0
        ? [
            { text: '› ', color: GUI_THEME.accent },
            { text: line, color: GUI_THEME.text },
          ]
        : [{ text: `  ${line}`, color: GUI_THEME.text }],
  }));
  return { kind: 'user', lines };
}

function textBlock(canvas: PixelCanvas, text: string, cols: number, color: number): TranscriptBlock | null {
  const clean = sanitizeDisplayText(text).replace(/\n+$/, '');
  if (clean.trim().length === 0) return null;
  return { kind: 'text', lines: wrap(canvas, clean, cols).map((l) => plain(l, color)) };
}

function withCursor(block: TranscriptBlock): TranscriptBlock {
  const last = block.lines[block.lines.length - 1];
  if (!last) return block;
  return { ...block, lines: [...block.lines.slice(0, -1), { ...last, cursor: true }] };
}

function assistantBlocks(
  canvas: PixelCanvas,
  message: ChatMessage,
  cols: number,
  showThinking: boolean,
): TranscriptBlock[] {
  const blocks: TranscriptBlock[] = [];
  let meta: TranscriptLine[] = [];
  const flushMeta = () => {
    if (meta.length > 0) blocks.push({ kind: 'meta', lines: meta });
    meta = [];
  };
  const parts = message.parts && message.parts.length > 0
    ? message.parts
    : [{ type: 'text' as const, text: message.text }];

  for (const part of parts) {
    if (part.type === 'tool') {
      meta.push(formatToolLine(part.tool));
    } else if (part.type === 'reasoning') {
      const clean = sanitizeDisplayText(part.text).trim();
      if (!clean) continue;
      const lines = wrap(canvas, clean, cols - 2);
      if (showThinking) {
        meta.push(plain('◆ thinking', GUI_THEME.magenta));
        for (const line of lines) meta.push(plain(`  ${line}`, GUI_THEME.textMuted));
      } else {
        const n = lines.length;
        meta.push(plain(`◆ thinking · ${n} line${n === 1 ? '' : 's'}`, GUI_THEME.magenta));
      }
    } else {
      const block = textBlock(canvas, part.text, cols, GUI_THEME.text);
      if (block) {
        flushMeta();
        blocks.push(block);
      }
    }
  }
  flushMeta();

  if (message.streaming) {
    const last = blocks[blocks.length - 1];
    if (last && last.kind === 'text') {
      blocks[blocks.length - 1] = withCursor(last);
    }
  }
  return blocks;
}

/**
 * Flatten chat messages into borderless transcript blocks: user turns as a
 * tinted band, tool calls one line each, reasoning folded unless expanded.
 */
export function buildTranscript(
  canvas: PixelCanvas,
  chat: ChatViewState,
  cols: number,
  trailer?: string,
): TranscriptBlock[] {
  const blocks: TranscriptBlock[] = [];
  const showThinking = chat.showThinking === true;
  for (const message of chat.messages) {
    switch (message.role) {
      case 'user':
        blocks.push(userBlock(canvas, message.text, cols));
        break;
      case 'system': {
        const block = textBlock(canvas, message.text, cols, GUI_THEME.textDim);
        if (block) blocks.push({ ...block, kind: 'note' });
        break;
      }
      case 'error': {
        const lines = wrap(canvas, sanitizeDisplayText(message.text), cols - 2).map((l, i) =>
          plain(i === 0 ? `! ${l}` : `  ${l}`, GUI_THEME.red),
        );
        if (lines.length > 0) blocks.push({ kind: 'note', lines });
        break;
      }
      default:
        blocks.push(...assistantBlocks(canvas, message, cols, showThinking));
    }
  }
  if (chat.streamingText.length > 0) {
    const block = textBlock(canvas, chat.streamingText, cols, GUI_THEME.text);
    if (block) blocks.push(chat.status.type === 'busy' ? withCursor(block) : block);
  }
  if (chat.notice) {
    blocks.push({
      kind: 'note',
      lines: wrap(canvas, oneLine(chat.notice), cols).map((l) => plain(l, GUI_THEME.red)),
    });
  }
  if (trailer) {
    blocks.push({ kind: 'note', lines: [plain(trailer, GUI_THEME.textDim)] });
  }
  return blocks;
}

function drawLine(canvas: PixelCanvas, line: TranscriptLine, x: number, y: number, maxX: number): void {
  let cx = x;
  for (const span of line.spans) {
    if (cx >= maxX) break;
    const text = canvas.truncateTextToWidth(span.text, maxX - cx);
    canvas.drawText(text, cx, y + 1, span.color);
    cx += canvas.measureText(text).advanceWidth;
  }
  if (line.cursor) {
    canvas.fillRect(cx, y, CELL_WIDTH, 9, GUI_THEME.text);
  }
}

function drawTranscript(
  canvas: PixelCanvas,
  chat: ChatViewState,
  top: number,
  bottom: number,
  trailer?: string,
): void {
  const w = canvas.width;
  const textRight = w - 8;
  const cols = Math.floor((textRight - TEXT_X + 1) / CELL_WIDTH);
  const blocks = buildTranscript(canvas, chat, cols, trailer);
  const viewTop = top + 3;
  const viewH = Math.max(LINE, bottom - 3 - viewTop);

  if (blocks.length === 0) {
    const msg = chat.status.type === 'busy' ? 'waiting for the model…' : 'no messages yet · type below';
    canvas.drawText(msg, TEXT_X, viewTop + 1, GUI_THEME.textDim);
    return;
  }

  let totalH = 0;
  blocks.forEach((b, i) => {
    totalH += blockHeight(b) + (i > 0 ? BLOCK_GAP : 0);
  });
  const maxScroll = Math.max(0, totalH - viewH);
  const scrollPx = Math.min(maxScroll, Math.max(0, chat.scrollOffset) * LINE);
  const startY = totalH <= viewH ? viewTop : viewTop + viewH - totalH + scrollPx;

  canvas.setClip(0, viewTop, w - 5, viewH);
  let y = startY;
  for (const block of blocks) {
    const bh = blockHeight(block);
    if (y + bh >= viewTop && y < viewTop + viewH) {
      if (block.kind === 'user') {
        canvas.fillRect(4, y, textRight - 4, bh, GUI_THEME.bgCardUser);
      }
      let ly = y + (block.kind === 'user' ? 1 : 0);
      for (const line of block.lines) {
        // Only whole lines: a half-clipped glyph row reads as noise at this size.
        if (ly >= viewTop - 1 && ly + LINE <= viewTop + viewH + 1) {
          drawLine(canvas, line, TEXT_X, ly, textRight);
        }
        ly += LINE;
      }
    }
    y += bh + BLOCK_GAP;
  }
  canvas.clearClip();

  if (totalH > viewH) {
    const x = w - 4;
    canvas.fillRect(x, viewTop, 2, viewH, GUI_THEME.scrollbarTrack);
    const thumbH = Math.max(6, Math.round((viewH / totalH) * viewH));
    const fromTop = maxScroll - scrollPx;
    const thumbY = viewTop + Math.round((fromTop / Math.max(1, maxScroll)) * (viewH - thumbH));
    canvas.fillRect(x, thumbY, 2, thumbH, GUI_THEME.scrollbarThumb);
  }
}

// ---------------------------------------------------------------------------
// Composer

export interface ComposerLayout {
  readonly lines: readonly string[];
  readonly cursorLine: number;
  readonly cursorCol: number;
}

/**
 * Word-wrap `text` to `cols` while tracking where `cursor` lands, so the
 * composer can draw the cursor on the right visual line.
 */
export function layoutComposer(text: string, cursor: number, cols: number): ComposerLayout {
  const chars = Array.from(text);
  const width = Math.max(1, cols);
  const starts: number[] = [];
  const lines: string[] = [];
  let lineStart = 0;
  while (lineStart <= chars.length) {
    let nl = chars.indexOf('\n', lineStart);
    if (nl < 0) nl = chars.length;
    let start = lineStart;
    do {
      const remaining = nl - start;
      if (remaining <= width) {
        starts.push(start);
        lines.push(chars.slice(start, nl).join(''));
        start = nl;
        break;
      }
      let breakAt = -1;
      for (let i = start + width; i > start; i--) {
        if (chars[i] === ' ') {
          breakAt = i;
          break;
        }
      }
      const end = breakAt > start ? breakAt : start + width;
      starts.push(start);
      lines.push(chars.slice(start, end).join(''));
      start = breakAt > start ? breakAt + 1 : end;
    } while (start < nl);
    lineStart = nl + 1;
  }
  const c = Math.max(0, Math.min(cursor, chars.length));
  let cursorLine = 0;
  for (let i = 0; i < starts.length; i++) {
    if ((starts[i] ?? 0) <= c) cursorLine = i;
  }
  let cursorCol = Math.min(
    c - (starts[cursorLine] ?? 0),
    Array.from(lines[cursorLine] ?? '').length,
  );
  if (cursorCol >= width) {
    // A full line leaves no cell for the cursor: open a new line at the end, else sit on the last cell.
    if (cursorLine === lines.length - 1) {
      lines.push('');
      cursorLine += 1;
      cursorCol = 0;
    } else {
      cursorCol = width - 1;
    }
  }
  return { lines, cursorLine, cursorCol };
}

function drawChip(canvas: PixelCanvas, x: number, y: number, text: string, fg: number, bg: number): number {
  const w = canvas.measureText(text).width + 6;
  canvas.fillRect(x, y, w, GUI_LAYOUT.keycapH, bg);
  canvas.drawText(text, x + 3, y + 1, fg);
  return w;
}

function composerHeight(lineCount: number): number {
  return 29 + Math.min(COMPOSER_MAX_LINES, Math.max(1, lineCount)) * LINE;
}

function composerCols(canvas: PixelCanvas): number {
  return Math.floor((canvas.width - 4 - 16 + 1) / CELL_WIDTH);
}

/** Draw the multi-line composer; returns its top y. */
function drawComposer(state: GuiState, canvas: PixelCanvas): number {
  const w = canvas.width;
  const chat = state.chat;
  const layout = layoutComposer(chat.input.text, chat.input.cursor, composerCols(canvas));
  const shown = Math.min(COMPOSER_MAX_LINES, layout.lines.length);
  const top = canvas.height - composerHeight(layout.lines.length);
  canvas.fillRect(0, top, w, canvas.height - top, GUI_THEME.bgInput);
  canvas.drawLine(0, top, w - 1, top, GUI_THEME.accent);

  const chipY = top + 3;
  let x = 4;
  if (chat.agentLabel) {
    x += drawChip(canvas, x, chipY, oneLine(chat.agentLabel), GUI_THEME.magenta, GUI_THEME.magentaBg) + 4;
  }
  if (chat.modelLabel) {
    drawChip(canvas, x, chipY, compactModelLabel(chat.modelLabel), GUI_THEME.accent, GUI_THEME.bgSelected);
  }
  const count = `${layout.lines.length} line${layout.lines.length === 1 ? '' : 's'}`;
  canvas.drawText(count, w - 4 - canvas.measureText(count).width, chipY + 1, GUI_THEME.textDim);

  const textTop = chipY + LINE + 2;
  const first = Math.max(0, Math.min(layout.cursorLine - (COMPOSER_MAX_LINES - 1), layout.lines.length - shown));
  for (let i = 0; i < shown; i++) {
    const idx = first + i;
    const y = textTop + i * LINE;
    if (idx === 0) canvas.drawText('›', 4, y + 1, GUI_THEME.accent);
    canvas.drawText(layout.lines[idx] ?? '', 16, y + 1, GUI_THEME.text);
    if (idx === layout.cursorLine) {
      canvas.fillRect(16 + layout.cursorCol * CELL_WIDTH, y, CELL_WIDTH, 9, GUI_THEME.accent);
    }
  }

  const keysY = textTop + shown * LINE + 2;
  const busy = chat.status.type === 'busy';
  const hints: KeyHint[] = [
    { key: keycapFor('submit', 'chat', ['Enter'], '⏎'), label: busy ? 'queue' : 'send' },
    { key: keycapFor('newline', 'chat', ['Alt+Enter'], 'Alt⏎'), label: 'line' },
    { key: keycapFor('cycle_agent', 'chat', ['Tab'], 'Tab'), label: 'agent' },
    { key: keycapFor('pick_model', 'chat', ['Alt+m'], 'Alt m'), label: 'model' },
  ];
  let kx = 4;
  for (const hint of hints) {
    const hw = measureKeyHint(canvas, hint);
    if (kx + hw > w - 4) break;
    drawKeyHint(canvas, kx, keysY, hint);
    kx += hw + 7;
  }
  return top;
}

/** Single 15px input row (empty input, or a kept draft while reconnecting); returns top y. */
function drawInputRow(state: GuiState, canvas: PixelCanvas, lost: boolean): number {
  const w = canvas.width;
  const chat = state.chat;
  const top = canvas.height - INPUT_ROW_H;
  canvas.fillRect(0, top, w, INPUT_ROW_H, GUI_THEME.bgInput);
  canvas.drawLine(0, top, w - 1, top, GUI_THEME.border);
  const textY = top + 4;
  canvas.drawText('›', 4, textY, lost ? GUI_THEME.textDim : GUI_THEME.accent);

  let right: KeyHint | undefined;
  let rightText: string | undefined;
  let body: string;
  let bodyColor: number;
  let draftCursorCol: number | undefined;
  if (lost) {
    bodyColor = GUI_THEME.textMuted;
    if (chat.input.text.trim().length > 0) rightText = 'draft kept';
    const reserve = rightText ? canvas.measureText(rightText).width + 6 : 0;
    const cols = Math.floor((w - 14 - 4 - reserve + 1) / CELL_WIDTH);
    const layout = layoutComposer(chat.input.text, chat.input.cursor, cols);
    body = layout.lines[layout.cursorLine] ?? '';
    draftCursorCol = layout.cursorCol;
  } else if (chat.status.type === 'busy') {
    body = 'type to queue a follow-up';
    bodyColor = GUI_THEME.textDim;
    right = { key: keycapFor('interrupt', 'chat', ['Esc'], 'Esc'), label: 'stop' };
  } else {
    body = 'type a message';
    bodyColor = GUI_THEME.textDim;
    right = { key: keycapFor('help', 'chat', ['Alt+?'], 'Alt ?'), label: 'keys' };
  }

  let rightW = 0;
  if (right) {
    rightW = measureKeyHint(canvas, right);
    drawKeyHint(canvas, w - 4 - rightW, top + 3, right);
  } else if (rightText) {
    rightW = canvas.measureText(rightText).width;
    canvas.drawText(rightText, w - 4 - rightW, textY, GUI_THEME.textDim);
  }
  canvas.drawText(body, 14, textY, bodyColor, { maxWidth: w - 14 - 4 - (rightW ? rightW + 6 : 0) });
  if (draftCursorCol !== undefined) {
    canvas.fillRect(14 + draftCursorCol * CELL_WIDTH, textY - 1, 2, 9, GUI_THEME.textDim);
  }
  return top;
}

/** Amber "Lost <profile>" banner under the status bar; returns its bottom y. */
function drawReconnectBanner(state: GuiState, canvas: PixelCanvas, top: number, nowMs: number): number {
  const w = canvas.width;
  const chat = state.chat;
  canvas.fillRect(0, top, w, BANNER_H - 1, GUI_THEME.yellowBg);
  canvas.drawLine(0, top + BANNER_H - 1, w - 1, top + BANNER_H - 1, GUI_THEME.yellow);

  const y1 = top + 3;
  canvas.drawText('◐', 5, y1 + 1, GUI_THEME.yellow);
  const tries = `try ${chat.reconnectAttempt ?? 1}`;
  const triesW = canvas.measureText(tries).width;
  canvas.drawText(tries, w - 5 - triesW, y1 + 1, AMBER_SOFT);
  const secs = secondsUntilRetry(chat, nowMs);
  const profile = oneLine(state.profileName || 'server');
  const msg = secs === undefined
    ? `Lost ${profile} · reconnecting…`
    : `Lost ${profile} · retrying in ${secs}s`;
  canvas.drawText(msg, 16, y1 + 1, GUI_THEME.text, { maxWidth: w - 16 - triesW - 10 });

  const y2 = y1 + LINE + 2;
  let x = 5;
  x += drawKeyHint(canvas, x, y2, { key: keycapFor('retry', 'chat', ['Alt+r'], 'Alt r'), label: 'retry now', tone: 'warn' }, AMBER_SOFT) + 8;
  drawKeyHint(canvas, x, y2, { key: keycapFor('switch_server', 'chat', ['Alt+g'], 'Alt g'), label: 'servers', tone: 'warn' }, AMBER_SOFT);
  return top + BANNER_H;
}

/** Render the 320x170 Chat screen (and the full-screen picker if open). */
export function renderChatView(
  state: GuiState,
  canvas: PixelCanvas,
  nowMs: number = Date.now(),
): void {
  const w = canvas.width;
  const chat = state.chat;
  canvas.clear(GUI_THEME.bg);

  // Status bar: ‹ title .......... [chip] tokens
  let bodyTop = drawStatusBarFrame(canvas);
  canvas.drawText('‹', 4, STATUS_TEXT_Y, GUI_THEME.textMuted);
  const tok = formatTokenCount(chat.tokens);
  const tokW = canvas.measureText(tok).width;
  canvas.drawText(tok, w - 4 - tokW, STATUS_TEXT_Y, GUI_THEME.textMuted);
  const chip = chatStateChip(state, nowMs);
  const chipX = drawStateChip(canvas, w - 4 - tokW - 5, 2, chip.text, chip.fg, chip.bg);
  const title = oneLine(chat.sessionTitle || chat.sessionId || 'new session');
  canvas.drawText(title, 14, STATUS_TEXT_Y, GUI_THEME.text, { maxWidth: Math.max(0, chipX - 5 - 14) });

  const lost = isLostConnection(state);
  if (lost) {
    bodyTop = drawReconnectBanner(state, canvas, bodyTop, nowMs);
  }

  const inputTop =
    !lost && chat.input.text.length > 0
      ? drawComposer(state, canvas)
      : drawInputRow(state, canvas, lost);

  drawTranscript(
    canvas,
    chat,
    bodyTop,
    inputTop,
    lost ? '-- stream paused · resyncs on return --' : undefined,
  );

  if (state.picker !== null) {
    renderPickerModal(state.picker, state, canvas);
  }
}

// ---------------------------------------------------------------------------
// Picker

const PICKER_ROW_H = 15;
const PICKER_LIST_TOP = GUI_LAYOUT.statusBarH + 4 + 14 + 3;
/** Rows the full-screen picker shows at 320x170 (keep main's scroll math in step). */
export const PICKER_VISIBLE_ROWS = Math.floor(
  (170 - GUI_LAYOUT.hintBarH - 13 - PICKER_LIST_TOP) / PICKER_ROW_H,
);

/** Render the full-screen Model / Agent picker with its type-to-filter input. */
export function renderPickerModal(
  picker: PickerState,
  state: GuiState,
  canvas: PixelCanvas,
): void {
  const w = canvas.width;
  const h = canvas.height;
  canvas.clearClip();
  canvas.clear(GUI_THEME.bg);

  drawStatusBarFrame(canvas);
  canvas.drawText('‹', 4, STATUS_TEXT_Y, GUI_THEME.textMuted);
  canvas.drawText(picker.kind === 'model' ? 'Model' : 'Agent', 14, STATUS_TEXT_Y, GUI_THEME.text);
  const scope = 'for this session';
  canvas.drawText(scope, w - 4 - canvas.measureText(scope).width, STATUS_TEXT_Y, GUI_THEME.textMuted);

  // Filter input
  const boxY = GUI_LAYOUT.statusBarH + 4;
  canvas.fillRoundedRect(5, boxY, w - 10, 14, 2, GUI_THEME.bgInput);
  canvas.strokeRoundedRect(5, boxY, w - 10, 14, 2, GUI_THEME.borderFocus);
  const total = picker.totalCount ?? picker.items.length;
  const count = `${picker.items.length} of ${total}`;
  const countW = canvas.measureText(count).width;
  canvas.drawText(count, w - 10 - countW, boxY + 4, GUI_THEME.textDim);
  canvas.drawText('/', 10, boxY + 4, GUI_THEME.accent);
  const filter = canvas.truncateTextToWidth(oneLine(picker.filter ?? ''), w - 10 - countW - 8 - 20);
  canvas.drawText(filter, 20, boxY + 4, GUI_THEME.text);
  canvas.fillRect(20 + canvas.measureText(filter).advanceWidth, boxY + 2, CELL_WIDTH, 10, GUI_THEME.accent);

  const hintTop = h - GUI_LAYOUT.hintBarH;
  const noteTop = hintTop - 13;
  const rows = Math.max(1, Math.floor((noteTop - PICKER_LIST_TOP) / PICKER_ROW_H));

  if (picker.items.length === 0) {
    const empty = picker.filter
      ? 'no match'
      : state.connectionError
        ? oneLine(state.connectionError)
        : picker.kind === 'model'
          ? 'no models available'
          : 'no agents available';
    canvas.drawText(empty, 6, PICKER_LIST_TOP + 4, state.connectionError && !picker.filter ? GUI_THEME.red : GUI_THEME.textDim, {
      maxWidth: w - 12,
    });
  } else {
    const count = picker.items.length;
    const selected = Math.max(0, Math.min(picker.selectedIndex, count - 1));
    const offset = computeListScrollOffset(selected, picker.scrollOffset, count, rows);
    const overflow = count > rows;
    const rightX = w - (overflow ? 9 : 6);
    for (let i = offset; i < Math.min(count, offset + rows); i++) {
      const item = picker.items[i];
      if (!item) continue;
      const y = PICKER_LIST_TOP + (i - offset) * PICKER_ROW_H;
      const isSel = i === selected;
      if (isSel) drawSelectedRow(canvas, 0, y, rightX + 6, PICKER_ROW_H);
      const ty = y + 4;
      canvas.drawText(i < 9 ? String(i + 1) : ' ', 6, ty, isSel ? GUI_THEME.accent : GUI_THEME.textDim);
      if (item.active) canvas.drawText('✓', 17, ty, GUI_THEME.green);
      const detail = item.active ? 'current' : item.detail ? oneLine(item.detail) : '';
      const detailMax = Math.floor((rightX - 28) / 2);
      const detailText = canvas.truncateTextToWidth(detail, detailMax);
      const detailW = canvas.measureText(detailText).width;
      if (detailText) {
        canvas.drawText(detailText, rightX - detailW, ty, isSel && !item.active ? GUI_THEME.textMuted : GUI_THEME.textDim);
      }
      canvas.drawText(oneLine(item.label), 28, ty, GUI_THEME.text, {
        maxWidth: Math.max(12, rightX - 28 - (detailW ? detailW + 6 : 0)),
      });
    }
    if (overflow) {
      const trackH = rows * PICKER_ROW_H;
      canvas.fillRect(w - 3, PICKER_LIST_TOP, 2, trackH, GUI_THEME.scrollbarTrack);
      const thumbH = Math.max(6, Math.round((rows / count) * trackH));
      const thumbY = PICKER_LIST_TOP + Math.round((offset / Math.max(1, count - rows)) * (trackH - thumbH));
      canvas.fillRect(w - 3, thumbY, 2, thumbH, GUI_THEME.scrollbarThumb);
    }
  }

  canvas.drawText('Applies from your next message.', 6, noteTop + 2, GUI_THEME.textDim);
  drawHintBar(
    canvas,
    [
      { key: '↑↓', label: 'move' },
      { key: keycapFor('submit', 'picker', ['Enter'], '⏎'), label: 'use' },
      { key: 'Alt 1-9', label: 'pick' },
    ],
    { key: keycapFor('back', 'picker', ['Esc'], 'Esc'), label: 'back' },
  );
}
