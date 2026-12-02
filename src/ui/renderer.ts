import type { KeyContext } from '../keymap.ts';
import {
  DEFAULT_TERMINAL_SIZE,
  type CursorPosition,
  type TerminalSize,
  type UiState,
} from './types.ts';
import { getChatCursorPosition, renderChatView } from './views/chat.ts';
import { formFieldAcceptsText } from './views/form.ts';
import { renderSessionsView } from './views/sessions.ts';

export const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  inverse: '\x1b[7m',
  black: '\x1b[30m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  white: '\x1b[37m',
  gray: '\x1b[90m',
  bgBlue: '\x1b[44m',
  bgGray: '\x1b[100m',
} as const;

export interface TerminalStreamLike {
  readonly columns?: number;
  readonly rows?: number;
  write(chunk: string): unknown;
}

export interface TerminalSizeSource {
  readonly columns?: number;
  readonly rows?: number;
}

export interface FormattedInputLine {
  readonly line: string;
  readonly cursorCol: number;
  readonly lineCount: number;
}

export interface SingleLineInputOptions {
  readonly prefix?: string;
  readonly multilinePrefix?: string;
  readonly placeholder?: string;
}

/**
 * Return the length of an ANSI escape sequence starting at `index` (where
 * text[index] === '\x1b'), or 1 if bare/truncated.
 */
function scanEscapeLength(text: string, index: number): number {
  const len = text.length;
  if (index + 1 >= len) {
    return 1;
  }
  const next = text.charCodeAt(index + 1);

  // CSI: \x1b[ ... <0x40..0x7e>
  if (next === 0x5b) {
    for (let i = index + 2; i < len; i++) {
      const code = text.charCodeAt(i);
      if (code >= 0x40 && code <= 0x7e) {
        return i + 1 - index;
      }
    }
    return len - index;
  }

  // OSC / DCS / SOS / PM / APC: terminated by BEL or ST (\x1b\\)
  if (
    next === 0x5d ||
    next === 0x50 ||
    next === 0x58 ||
    next === 0x5e ||
    next === 0x5f
  ) {
    for (let i = index + 2; i < len; i++) {
      const code = text.charCodeAt(i);
      if (code === 0x07) {
        return i + 1 - index;
      }
      if (code === 0x1b && i + 1 < len && text.charCodeAt(i + 1) === 0x5c) {
        return i + 2 - index;
      }
    }
    return len - index;
  }

  // SS3: \x1bO <char>
  if (next === 0x4f) {
    return index + 2 < len ? 3 : len - index;
  }

  return 2;
}

function isSgrReset(seq: string): boolean {
  return seq === '\x1b[0m' || seq === '\x1b[m';
}

function isSgrSequence(seq: string): boolean {
  return seq.startsWith('\x1b[') && seq.endsWith('m');
}

/** Strip all ANSI escape sequences from a string. */
export function stripAnsi(text: string): string {
  if (!text.includes('\x1b')) {
    return text;
  }
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text.charCodeAt(i) === 0x1b) {
      i += scanEscapeLength(text, i);
      continue;
    }
    out += text[i]!;
    i++;
  }
  return out;
}

/**
 * Strip untrusted ANSI/control bytes from server/tool text while normalizing
 * newlines and tabs for safe single-column terminal rendering.
 */
export function sanitizeDisplayText(text: string): string {
  const plain = stripAnsi(text).replace(/\r\n?/g, '\n').replace(/\t/g, '  ');
  let out = '';
  for (let i = 0; i < plain.length; i++) {
    const code = plain.charCodeAt(i);
    if (code === 0x0a || (code >= 0x20 && code !== 0x7f)) {
      out += plain[i]!;
    }
  }
  return out;
}

/** Count visible character cells (ignoring ANSI escape codes). */
export function visibleLength(text: string): number {
  let count = 0;
  let i = 0;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (code === 0x1b) {
      i += scanEscapeLength(text, i);
      continue;
    }
    const cp = text.codePointAt(i);
    if (cp === undefined) {
      break;
    }
    const step = cp > 0xffff ? 2 : 1;
    if (cp >= 0x20 && cp !== 0x7f) {
      count += 1;
    }
    i += step;
  }
  return count;
}

/**
 * Truncate text to at most `maxCols` visible characters without splitting
 * ANSI escape codes, appending an ellipsis when truncated.
 */
export function truncateAnsi(
  text: string,
  maxCols: number,
  ellipsis = '…',
): string {
  if (maxCols <= 0) {
    return '';
  }

  const totalVisible = visibleLength(text);
  if (totalVisible <= maxCols) {
    return text;
  }

  const ellipsisWidth = ellipsis.length > 0 ? visibleLength(ellipsis) : 0;
  const useEllipsis = ellipsisWidth > 0 && maxCols > ellipsisWidth;
  const keepCols = useEllipsis ? maxCols - ellipsisWidth : maxCols;

  let out = '';
  let kept = 0;
  let hasOpenStyle = false;
  let i = 0;

  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (code === 0x1b) {
      const seqLen = scanEscapeLength(text, i);
      const seq = text.slice(i, i + seqLen);
      if (isSgrSequence(seq)) {
        out += seq;
        hasOpenStyle = !isSgrReset(seq);
      }
      i += seqLen;
      continue;
    }

    const cp = text.codePointAt(i);
    if (cp === undefined) {
      break;
    }
    const step = cp > 0xffff ? 2 : 1;
    if (cp < 0x20 || cp === 0x7f) {
      i += step;
      continue;
    }

    if (kept >= keepCols) {
      break;
    }
    out += text.slice(i, i + step);
    kept += 1;
    i += step;
  }

  if (useEllipsis) {
    out += ellipsis;
  }
  if (hasOpenStyle) {
    out += ANSI.reset;
  }
  return out;
}

/** Truncate to `cols` and pad trailing spaces to fill exactly `cols` cells. */
export function padRightAnsi(text: string, cols: number): string {
  if (cols <= 0) {
    return '';
  }
  const clipped = truncateAnsi(text, cols);
  const width = visibleLength(clipped);
  if (width >= cols) {
    return clipped;
  }
  return clipped + ' '.repeat(cols - width);
}

interface StyledToken {
  readonly char: string;
  readonly sgr: string;
}

function tokenizeAnsiLine(line: string): StyledToken[] {
  const tokens: StyledToken[] = [];
  let activeSgr = '';
  let i = 0;

  while (i < line.length) {
    const code = line.charCodeAt(i);
    if (code === 0x1b) {
      const seqLen = scanEscapeLength(line, i);
      const seq = line.slice(i, i + seqLen);
      if (isSgrSequence(seq)) {
        activeSgr = isSgrReset(seq) ? '' : activeSgr + seq;
      }
      i += seqLen;
      continue;
    }

    const cp = line.codePointAt(i);
    if (cp === undefined) {
      break;
    }
    const step = cp > 0xffff ? 2 : 1;
    if (cp >= 0x20 && cp !== 0x7f) {
      tokens.push({ char: line.slice(i, i + step), sgr: activeSgr });
    }
    i += step;
  }
  return tokens;
}

function renderStyledSlice(tokens: readonly StyledToken[], start: number, end: number): string {
  let out = '';
  let currentSgr = '';
  for (let i = start; i < end; i++) {
    const tok = tokens[i]!;
    if (tok.sgr !== currentSgr) {
      if (currentSgr !== '') {
        out += ANSI.reset;
      }
      if (tok.sgr !== '') {
        out += tok.sgr;
      }
      currentSgr = tok.sgr;
    }
    out += tok.char;
  }
  if (currentSgr !== '') {
    out += ANSI.reset;
  }
  return out;
}

/**
 * Word-wrap with hard-wrap fallback to `maxCols` visible chars without ever
 * splitting ANSI escape sequences or leaking SGR styles across line breaks.
 */
export function wrapAnsiText(text: string, maxCols: number): string[] {
  if (maxCols <= 0) {
    return [];
  }

  const rawLines = text.replace(/\r\n?/g, '\n').split('\n');
  const wrapped: string[] = [];

  for (const rawLine of rawLines) {
    const tokens = tokenizeAnsiLine(rawLine);
    if (tokens.length === 0) {
      wrapped.push('');
      continue;
    }

    let start = 0;
    while (start < tokens.length) {
      const remaining = tokens.length - start;
      if (remaining <= maxCols) {
        wrapped.push(renderStyledSlice(tokens, start, tokens.length));
        break;
      }

      // Prefer breaking on the last whitespace inside [start, start + maxCols].
      let breakAt = -1;
      for (let idx = start + maxCols; idx > start; idx--) {
        if (tokens[idx]?.char === ' ') {
          breakAt = idx;
          break;
        }
      }

      if (breakAt > start) {
        wrapped.push(renderStyledSlice(tokens, start, breakAt));
        start = breakAt + 1;
      } else {
        const hardEnd = start + maxCols;
        wrapped.push(renderStyledSlice(tokens, start, hardEnd));
        start = hardEnd;
      }
    }
  }

  return wrapped;
}

/** Convert a UTF-16 string offset to a Unicode codepoint array index. */
function utf16OffsetToCodepointIndex(text: string, offset: number): number {
  const clamped = Math.max(0, Math.min(offset, text.length));
  let count = 0;
  let i = 0;
  while (i < clamped) {
    const cp = text.codePointAt(i);
    if (cp === undefined) {
      break;
    }
    i += cp > 0xffff ? 2 : 1;
    count += 1;
  }
  return count;
}

/**
 * Format a prompt buffer onto a single terminal row with horizontal viewport
 * scrolling around the cursor and explicit `↵` markers for embedded newlines.
 */
export function formatSingleLineInput(
  text: string,
  cursor: number,
  maxCols: number,
  options?: SingleLineInputOptions,
): FormattedInputLine {
  const lineCount = text.length === 0 ? 1 : text.split('\n').length;
  if (maxCols <= 0) {
    return { line: '', cursorCol: 0, lineCount };
  }

  const basePrefix = options?.prefix ?? '> ';
  const multiPrefix = options?.multilinePrefix ?? `${Math.min(lineCount, 9)}↵ `;
  const chosenPrefix = lineCount > 1 ? multiPrefix : basePrefix;
  const prefix =
    visibleLength(chosenPrefix) < maxCols
      ? chosenPrefix
      : truncateAnsi(chosenPrefix, Math.max(0, maxCols - 1), '');
  const prefixWidth = visibleLength(prefix);
  const bodyCols = Math.max(1, maxCols - prefixWidth);

  if (text.length === 0 && options?.placeholder) {
    const hint = truncateAnsi(
      `${ANSI.dim}${sanitizeDisplayText(options.placeholder)}${ANSI.reset}`,
      bodyCols,
      '…',
    );
    return {
      line: `${prefix}${hint}`,
      cursorCol: Math.min(prefixWidth, maxCols - 1),
      lineCount,
    };
  }

  // Map raw buffer chars onto single-line display codepoints (newlines -> ↵).
  const displayChars: string[] = [];
  for (const ch of text.replace(/\r\n?/g, '\n')) {
    if (ch === '\n') {
      displayChars.push('↵');
    } else if (ch === '\t') {
      displayChars.push(' ');
    } else {
      const cp = ch.codePointAt(0);
      if (cp !== undefined && cp >= 0x20 && cp !== 0x7f) {
        displayChars.push(ch);
      }
    }
  }

  const cursorCp = Math.max(
    0,
    Math.min(utf16OffsetToCodepointIndex(text, cursor), displayChars.length),
  );

  // Reserve 1 cell at the right edge when cursor sits past the last char.
  const maxCursorOffset = Math.max(0, bodyCols - 1);
  let windowStart = 0;
  if (cursorCp > maxCursorOffset) {
    windowStart = cursorCp - maxCursorOffset;
  }

  const hasLeftOverflow = windowStart > 0 && bodyCols >= 3;
  let visibleSlice = displayChars.slice(windowStart, windowStart + bodyCols);
  const hasRightOverflow =
    windowStart + bodyCols < displayChars.length && bodyCols >= 3;

  if (hasLeftOverflow && visibleSlice.length > 0) {
    visibleSlice = ['‹', ...visibleSlice.slice(1)];
  }
  if (hasRightOverflow && visibleSlice.length > 0) {
    visibleSlice = [...visibleSlice.slice(0, bodyCols - 1), '›'];
  }

  // Ensure the cursor never lands on the '›' overflow marker.
  if (hasRightOverflow && cursorCp - windowStart >= bodyCols - 1 && bodyCols >= 3) {
    windowStart += 1;
    const adjustedLeft = windowStart > 0;
    const adjustedRight = windowStart + bodyCols < displayChars.length;
    visibleSlice = displayChars.slice(windowStart, windowStart + bodyCols);
    if (adjustedLeft && visibleSlice.length > 0) {
      visibleSlice = ['‹', ...visibleSlice.slice(1)];
    }
    if (adjustedRight && visibleSlice.length > 0) {
      visibleSlice = [...visibleSlice.slice(0, bodyCols - 1), '›'];
    }
  }

  const line = truncateAnsi(`${prefix}${visibleSlice.join('')}`, maxCols, '');
  const cursorCol = Math.max(
    0,
    Math.min(maxCols - 1, prefixWidth + (cursorCp - windowStart)),
  );
  return { line, cursorCol, lineCount };
}

/** Normalize arbitrary or partial terminal dimensions to safe positive integers. */
export function normalizeTerminalSize(
  size?: Partial<TerminalSize>,
): TerminalSize {
  const rawCols = size?.cols;
  const rawRows = size?.rows;
  const cols =
    typeof rawCols === 'number' && Number.isFinite(rawCols)
      ? Math.max(0, Math.floor(rawCols))
      : DEFAULT_TERMINAL_SIZE.cols;
  const rows =
    typeof rawRows === 'number' && Number.isFinite(rawRows)
      ? Math.max(0, Math.floor(rawRows))
      : DEFAULT_TERMINAL_SIZE.rows;
  return { cols, rows };
}

/** Detect terminal geometry, falling back to 40x13 when unavailable. */
export function detectTerminalSize(
  source?: TerminalSizeSource,
): TerminalSize {
  const cols = source?.columns;
  const rows = source?.rows;
  if (
    typeof cols === 'number' &&
    cols > 0 &&
    typeof rows === 'number' &&
    rows > 0
  ) {
    return { cols: Math.floor(cols), rows: Math.floor(rows) };
  }
  return DEFAULT_TERMINAL_SIZE;
}

/** Enforce hard `rows` and `cols` frame bounds without splitting ANSI codes. */
export function clampFrame(
  lines: readonly string[],
  size: TerminalSize,
): string[] {
  if (size.rows <= 0 || size.cols <= 0) {
    return [];
  }
  const count = Math.min(lines.length, size.rows);
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    out.push(truncateAnsi(lines[i] ?? '', size.cols, '…'));
  }
  return out;
}

/** Map the active UI state / overlay to the corresponding keymap context. */
export function getActiveKeyContext(state: UiState): KeyContext {
  if (state.view === 'sessions') {
    return 'sessions';
  }
  if (state.permission !== null) {
    return 'permission';
  }
  if (state.form !== null) {
    return formFieldAcceptsText(state.form) ? 'form' : 'form_choice';
  }
  if (state.picker !== null) {
    return 'picker';
  }
  return 'chat';
}

/** Compute the hardware cursor position for text-editing views, or null to hide. */
export function getCursorPosition(
  state: UiState,
  size?: Partial<TerminalSize>,
): CursorPosition | null {
  const resolved = normalizeTerminalSize(size);
  if (resolved.cols <= 0 || resolved.rows <= 0) {
    return null;
  }
  if (state.view === 'sessions') {
    return null;
  }
  return getChatCursorPosition(state, resolved);
}

/**
 * Pure frame builder returning at most `rows` lines, each safely bounded to
 * `<= cols` visible characters.
 */
export function renderFrame(
  state: UiState,
  size?: Partial<TerminalSize>,
): string[] {
  const resolved = normalizeTerminalSize(size);
  if (resolved.cols <= 0 || resolved.rows <= 0) {
    return [];
  }
  const raw =
    state.view === 'sessions'
      ? renderSessionsView(state, resolved)
      : renderChatView(state, resolved);
  return clampFrame(raw, resolved);
}

/**
 * Diff-based ANSI frame writer that positions the cursor per changed row and
 * clears to EOL without full-screen clears, avoiding flicker/wrapping on 320x170.
 */
export function writeFrame(
  writer: Pick<TerminalStreamLike, 'write'>,
  lines: readonly string[],
  size: TerminalSize,
  previousLines?: readonly string[],
  cursorPos?: CursorPosition | null,
  previousCursor?: CursorPosition | null,
): string[] {
  const bounded = clampFrame(lines, size);
  let bodyOut = '';
  let rowsChanged = false;

  for (let row = 0; row < bounded.length; row++) {
    const line = bounded[row]!;
    if (previousLines && previousLines[row] === line) {
      continue;
    }
    bodyOut += `\x1b[${row + 1};1H${line}${ANSI.reset}\x1b[K`;
    rowsChanged = true;
  }

  const prevCount = previousLines?.length ?? 0;
  for (let row = bounded.length; row < Math.min(prevCount, size.rows); row++) {
    bodyOut += `\x1b[${row + 1};1H\x1b[K`;
    rowsChanged = true;
  }

  const sameCursor =
    previousCursor !== undefined &&
    ((previousCursor === null && (cursorPos === null || cursorPos === undefined)) ||
      (previousCursor !== null &&
        cursorPos !== null &&
        cursorPos !== undefined &&
        previousCursor.row === cursorPos.row &&
        previousCursor.col === cursorPos.col));

  if (!rowsChanged && sameCursor) {
    return bounded;
  }

  let out = rowsChanged ? `\x1b[?25l${bodyOut}` : '';
  if (cursorPos && cursorPos.row >= 0 && cursorPos.row < size.rows) {
    const col = Math.max(0, Math.min(size.cols - 1, cursorPos.col));
    out += `\x1b[${cursorPos.row + 1};${col + 1}H\x1b[?25h`;
  } else if (!rowsChanged && previousCursor) {
    out += '\x1b[?25l';
  }

  if (out.length > 0) {
    writer.write(out);
  }
  return bounded;
}

/**
 * Stateful terminal screen renderer wrapping `renderFrame` + `writeFrame` with
 * resize handling and clean terminal enter/exit sequences.
 */
export class ScreenRenderer {
  private readonly stream: TerminalStreamLike;
  private previousLines: string[] | undefined = undefined;
  private previousCursor: CursorPosition | null | undefined = undefined;
  private lastSize: TerminalSize | undefined = undefined;
  private entered = false;

  constructor(stream: TerminalStreamLike) {
    this.stream = stream;
  }

  getSize(override?: Partial<TerminalSize>): TerminalSize {
    if (override) {
      return normalizeTerminalSize({
        cols: override.cols ?? this.stream.columns,
        rows: override.rows ?? this.stream.rows,
      });
    }
    return detectTerminalSize(this.stream);
  }

  enter(): void {
    if (this.entered) {
      return;
    }
    this.entered = true;
    this.previousLines = undefined;
    this.previousCursor = undefined;
    // Alt screen (ignored on Linux VT) + disable auto-wrap + clear once.
    this.stream.write('\x1b[?1049h\x1b[?7l\x1b[2J\x1b[H\x1b[?25l');
  }

  invalidate(): void {
    this.previousLines = undefined;
    this.previousCursor = undefined;
  }

  render(state: UiState, overrideSize?: Partial<TerminalSize>): string[] {
    const size = this.getSize(overrideSize);
    if (
      this.lastSize &&
      (this.lastSize.cols !== size.cols || this.lastSize.rows !== size.rows)
    ) {
      this.previousLines = undefined;
      this.previousCursor = undefined;
      this.stream.write('\x1b[2J\x1b[H');
    }
    this.lastSize = size;

    const lines = renderFrame(state, size);
    const cursorPos = getCursorPosition(state, size);
    this.previousLines = writeFrame(
      this.stream,
      lines,
      size,
      this.previousLines,
      cursorPos,
      this.previousCursor,
    );
    this.previousCursor = cursorPos;
    return this.previousLines;
  }

  exit(): void {
    if (!this.entered) {
      return;
    }
    this.entered = false;
    this.previousLines = undefined;
    this.previousCursor = undefined;
    this.stream.write(`${ANSI.reset}\x1b[?7h\x1b[?25h\x1b[?1049l`);
  }
}
