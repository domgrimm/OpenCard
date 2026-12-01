import type { SessionStatus, TokenUsageInfo } from '@opencode/client';
import {
  ANSI,
  formatSingleLineInput,
  normalizeTerminalSize,
  padRightAnsi,
  sanitizeDisplayText,
  truncateAnsi,
  visibleLength,
  wrapAnsiText,
} from '../renderer.ts';
import type {
  ChatMessage,
  ChatToolCall,
  ChatViewState,
  ConnectionState,
  CursorPosition,
  PickerItem,
  PickerState,
  TerminalSize,
  UiState,
} from '../types.ts';
import { getFormCursorPosition, renderFormPanel } from './form.ts';
import { renderPermissionPanel } from './permission.ts';
import { computeListScrollOffset } from './sessions.ts';

/** Format token usage into a compact string (e.g. `420t`, `1.4k`, `25k`). */
export function formatTokenCount(tokens?: TokenUsageInfo): string {
  if (!tokens) {
    return '0t';
  }
  const total = Math.max(
    0,
    (tokens.input || 0) + (tokens.output || 0) + (tokens.reasoning || 0),
  );
  if (total < 1000) {
    return `${total}t`;
  }
  if (total < 10_000) {
    return `${(total / 1000).toFixed(1)}k`;
  }
  if (total < 1_000_000) {
    return `${Math.round(total / 1000)}k`;
  }
  return `${(total / 1_000_000).toFixed(1)}M`;
}

/** Shorten model labels (e.g. `anthropic/claude-sonnet-4` -> `claude-sonnet-4`). */
export function compactModelLabel(modelLabel?: string): string {
  if (!modelLabel) {
    return 'model?';
  }
  const clean = sanitizeDisplayText(modelLabel).replace(/\n+/g, ' ').trim();
  if (!clean) {
    return 'model?';
  }
  const slash = clean.lastIndexOf('/');
  return slash >= 0 && slash < clean.length - 1 ? clean.slice(slash + 1) : clean;
}

/** Format compact run/connection status text for the footer line. */
export function formatChatStatusText(
  status: SessionStatus,
  connection: ConnectionState,
): { text: string; color: string } {
  if (connection === 'reconnecting') {
    return { text: 'reconn', color: ANSI.yellow };
  }
  if (connection === 'connecting') {
    return { text: 'conn', color: ANSI.yellow };
  }
  if (connection === 'error') {
    return { text: 'err', color: ANSI.red };
  }
  if (connection === 'disconnected') {
    return { text: 'off', color: ANSI.gray };
  }
  if (status.type === 'busy') {
    return { text: 'run', color: ANSI.green };
  }
  if (status.type === 'retry') {
    return { text: `retry#${status.attempt}`, color: ANSI.yellow };
  }
  return { text: 'idle', color: ANSI.dim };
}

function toolGlyph(status: ChatToolCall['status']): { glyph: string; color: string } {
  switch (status) {
    case 'streaming':
      return { glyph: '…', color: ANSI.yellow };
    case 'running':
      return { glyph: '⚙', color: ANSI.yellow };
    case 'completed':
      return { glyph: '✓', color: ANSI.green };
    case 'error':
      return { glyph: '✗', color: ANSI.red };
  }
}

/** Render active tool calls onto a single compact status line (`<= cols`). */
export function formatToolStatusLine(
  tools: readonly ChatToolCall[],
  cols: number,
): string {
  if (tools.length === 0 || cols <= 0) {
    return '';
  }
  const segments = tools.map((tool) => {
    const { glyph, color } = toolGlyph(tool.status);
    const name = sanitizeDisplayText(tool.name).replace(/\n+/g, ' ');
    const detail = tool.error
      ? `: ${sanitizeDisplayText(tool.error).replace(/\n+/g, ' ')}`
      : tool.detail
        ? ` ${sanitizeDisplayText(tool.detail).replace(/\n+/g, ' ')}`
        : '';
    return `${color}${glyph}${ANSI.reset} ${ANSI.bold}${name}${ANSI.reset}${detail}`;
  });
  return truncateAnsi(segments.join(' · '), cols, '…');
}

function renderMessageLines(message: ChatMessage, cols: number): string[] {
  if (cols <= 0) {
    return [];
  }

  if (message.role === 'user') {
    const body = sanitizeDisplayText(message.text);
    const wrapped = wrapAnsiText(body, Math.max(1, cols - 2));
    if (wrapped.length === 0) {
      return [`${ANSI.cyan}>${ANSI.reset}`];
    }
    return wrapped.map((line, idx) =>
      idx === 0
        ? `${ANSI.bold}${ANSI.cyan}>${ANSI.reset} ${line}`
        : `  ${line}`,
    );
  }

  if (message.role === 'error') {
    const body = sanitizeDisplayText(message.text);
    const wrapped = wrapAnsiText(body, Math.max(1, cols - 2));
    return wrapped.map((line, idx) =>
      idx === 0
        ? `${ANSI.red}! ${line}${ANSI.reset}`
        : `${ANSI.red}  ${line}${ANSI.reset}`,
    );
  }

  if (message.role === 'system') {
    const body = sanitizeDisplayText(message.text);
    const wrapped = wrapAnsiText(body, Math.max(1, cols - 2));
    return wrapped.map((line) => `${ANSI.dim}· ${line}${ANSI.reset}`);
  }

  // Assistant message: render structured parts when present, else plain text.
  const out: string[] = [];
  if (message.parts && message.parts.length > 0) {
    for (const part of message.parts) {
      if (part.type === 'text') {
        const clean = sanitizeDisplayText(part.text);
        if (clean.length > 0) {
          out.push(...wrapAnsiText(clean, cols));
        }
      } else if (part.type === 'reasoning') {
        const clean = sanitizeDisplayText(part.text).replace(/\n+/g, ' ').trim();
        if (clean.length > 0) {
          out.push(truncateAnsi(`${ANSI.dim}~ ${clean}${ANSI.reset}`, cols, '…'));
        }
      } else if (part.type === 'tool') {
        out.push(formatToolStatusLine([part.tool], cols));
      }
    }
  }

  if (out.length === 0 && message.text.length > 0) {
    out.push(...wrapAnsiText(sanitizeDisplayText(message.text), cols));
  }

  if (message.streaming && out.length > 0) {
    const lastIdx = out.length - 1;
    const last = out[lastIdx]!;
    if (visibleLength(last) < cols) {
      out[lastIdx] = `${last}${ANSI.cyan}▌${ANSI.reset}`;
    }
  }
  return out;
}

/**
 * Tail-wrap chat messages and active streaming text from newest to oldest so
 * per-keystroke rendering stays O(viewport + scrollOffset) regardless of history size.
 */
function buildChatHistoryWindow(
  chat: ChatViewState,
  cols: number,
  bodyRows: number,
): { lines: string[]; effectiveOffset: number } {
  if (bodyRows <= 0 || cols <= 0) {
    return { lines: [], effectiveOffset: 0 };
  }

  const targetOffset = Math.max(0, Math.floor(chat.scrollOffset));
  const needed = bodyRows + targetOffset;
  const collectedReversedChunks: string[][] = [];
  let totalCollected = 0;

  if (chat.streamingText.length > 0) {
    const streamMsg: ChatMessage = {
      id: '__streaming__',
      role: 'assistant',
      text: chat.streamingText,
      streaming: chat.status.type === 'busy',
    };
    const streamLines = renderMessageLines(streamMsg, cols);
    if (streamLines.length > 0) {
      collectedReversedChunks.push(streamLines);
      totalCollected += streamLines.length;
    }
  }

  for (let i = chat.messages.length - 1; i >= 0 && totalCollected < needed; i--) {
    const msg = chat.messages[i];
    if (!msg) {
      continue;
    }
    const msgLines = renderMessageLines(msg, cols);
    if (msgLines.length > 0) {
      collectedReversedChunks.push(msgLines);
      totalCollected += msgLines.length;
    }
  }

  if (totalCollected === 0) {
    const emptyHint =
      chat.status.type === 'busy'
        ? `${ANSI.dim}Waiting for response...${ANSI.reset}`
        : `${ANSI.dim}No messages yet. Type a prompt below.${ANSI.reset}`;
    return {
      lines: [truncateAnsi(emptyHint, cols, '…')],
      effectiveOffset: 0,
    };
  }

  const allTailLines: string[] = [];
  for (let i = collectedReversedChunks.length - 1; i >= 0; i--) {
    allTailLines.push(...collectedReversedChunks[i]!);
  }

  const maxOffset = Math.max(0, allTailLines.length - bodyRows);
  const effectiveOffset = Math.min(targetOffset, maxOffset);
  const end = allTailLines.length - effectiveOffset;
  const start = Math.max(0, end - bodyRows);
  return {
    lines: allTailLines.slice(start, end),
    effectiveOffset,
  };
}

function renderChatHeader(
  state: UiState,
  cols: number,
  effectiveScrollOffset: number,
): string {
  const chat = state.chat;
  const rawTitle = sanitizeDisplayText(
    chat.sessionTitle?.trim() || chat.sessionId || 'OpenCard',
  ).replace(/\n+/g, ' ');
  const scrollBadge = effectiveScrollOffset > 0 ? ` ↑${effectiveScrollOffset}` : '';
  const agentBadge = chat.agentLabel
    ? ` @${sanitizeDisplayText(chat.agentLabel).replace(/\n+/g, ' ')}`
    : '';
  const rightPlain = `${agentBadge}${scrollBadge}`;
  const rightBudget = Math.min(rightPlain.length, Math.floor(cols / 2));
  const right = rightBudget > 0 ? rightPlain.slice(0, rightBudget) : '';
  const titleBudget = Math.max(1, cols - right.length - 2);
  const title = truncateAnsi(rawTitle, titleBudget, '…');
  const gap = Math.max(0, cols - 2 - visibleLength(title) - right.length);
  return truncateAnsi(
    `${ANSI.bold}${ANSI.cyan}#${ANSI.reset} ${ANSI.bold}${title}${ANSI.reset}${' '.repeat(gap)}${ANSI.dim}${right}${ANSI.reset}`,
    cols,
    '…',
  );
}

function renderChatFooter(
  state: UiState,
  cols: number,
  lineCount: number,
  effectiveScrollOffset: number,
): string {
  const chat = state.chat;
  if (chat.notice) {
    return truncateAnsi(
      `${ANSI.yellow}${sanitizeDisplayText(chat.notice).replace(/\n+/g, ' ')}${ANSI.reset}`,
      cols,
      '…',
    );
  }

  const statusInfo = formatChatStatusText(chat.status, state.connection);
  const tok = formatTokenCount(chat.tokens);
  const nlBadge = lineCount > 1 ? ` ${lineCount}L` : '';
  const scrollBadge = effectiveScrollOffset > 0 ? ` ↑${effectiveScrollOffset}` : '';
  const rightPlain = `· ${statusInfo.text} · ${tok}${nlBadge}${scrollBadge}`;
  const rightColored = `${ANSI.dim}·${ANSI.reset} ${statusInfo.color}${statusInfo.text}${ANSI.reset} ${ANSI.dim}· ${tok}${nlBadge}${scrollBadge}${ANSI.reset}`;

  const modelBudget = cols - visibleLength(rightPlain) - 1;
  if (modelBudget >= 4) {
    const model = truncateAnsi(compactModelLabel(chat.modelLabel), modelBudget, '…');
    return truncateAnsi(`${ANSI.dim}${model}${ANSI.reset} ${rightColored}`, cols, '…');
  }
  return truncateAnsi(`${statusInfo.color}${statusInfo.text}${ANSI.reset} ${ANSI.dim}${tok}${ANSI.reset}`, cols, '…');
}

function formatPickerRow(
  item: PickerItem,
  index: number,
  selected: boolean,
  cols: number,
): string {
  const pointer = selected ? '>' : ' ';
  const num = index < 9 ? `${index + 1}` : '·';
  const activeMark = item.active ? '*' : ' ';
  const prefix = `${pointer}${num}${activeMark}`;
  const label = sanitizeDisplayText(item.label).replace(/\n+/g, ' ');
  const detail = item.detail
    ? ` ${sanitizeDisplayText(item.detail).replace(/\n+/g, ' ')}`
    : '';
  const plain = `${prefix}${label}${detail}`;
  if (selected) {
    return `${ANSI.inverse}${padRightAnsi(plain, cols)}${ANSI.reset}`;
  }
  return truncateAnsi(
    `${ANSI.dim}${prefix}${ANSI.reset}${label}${ANSI.dim}${detail}${ANSI.reset}`,
    cols,
    '…',
  );
}

/** Render the lightweight single-column model or agent picker overlay. */
export function renderPickerOverlay(
  picker: PickerState,
  state: UiState,
  size?: Partial<TerminalSize>,
): string[] {
  const { cols, rows } = normalizeTerminalSize(size);
  if (cols <= 0 || rows <= 0) {
    return [];
  }

  const title = picker.kind === 'model' ? 'Select Model' : 'Select Agent';
  const countText = ` (${picker.items.length})`;
  const headerLine = truncateAnsi(
    `${ANSI.bold}${ANSI.cyan}${title}${ANSI.reset}${ANSI.dim}${countText}${ANSI.reset}`,
    cols,
    '…',
  );
  if (rows === 1) {
    return [headerLine];
  }

  const footerText =
    cols >= 32 ? 'Alt+1-9/↵:pick ↑↓:nav Esc:back' : '↵:pick Esc:back';
  const footerLine = truncateAnsi(
    `${ANSI.dim}${footerText}${ANSI.reset}`,
    cols,
    '…',
  );
  if (rows === 2) {
    return [headerLine, footerLine];
  }

  const bodyRows = rows - 2;
  const lines: string[] = [headerLine];

  if (picker.items.length === 0) {
    const emptyMsg =
      picker.kind === 'model' ? 'No models available' : 'No agents available';
    lines.push(truncateAnsi(`${ANSI.dim}${emptyMsg}${ANSI.reset}`, cols, '…'));
  } else {
    const selected = Math.max(
      0,
      Math.min(picker.selectedIndex, picker.items.length - 1),
    );
    const offset = computeListScrollOffset(
      selected,
      picker.scrollOffset,
      picker.items.length,
      bodyRows,
    );
    for (let i = offset; i < Math.min(picker.items.length, offset + bodyRows); i++) {
      const item = picker.items[i];
      if (!item) {
        continue;
      }
      lines.push(formatPickerRow(item, i, i === selected, cols));
    }
  }

  while (lines.length < rows - 1) {
    lines.push('');
  }
  if (state.connectionError && lines.length > 2 && picker.items.length === 0) {
    lines[2] = truncateAnsi(
      `${ANSI.red}${sanitizeDisplayText(state.connectionError)}${ANSI.reset}`,
      cols,
      '…',
    );
  }
  lines.push(footerLine);
  return lines;
}

/**
 * Render the chat screen (plus active picker, permission, or form overlay)
 * within `cols x rows` (default 40x13).
 */
export function renderChatView(
  state: UiState,
  size?: Partial<TerminalSize>,
): string[] {
  const resolved = normalizeTerminalSize(size);
  const { cols, rows } = resolved;
  if (cols <= 0 || rows <= 0) {
    return [];
  }

  if (state.picker !== null) {
    return renderPickerOverlay(state.picker, state, resolved);
  }

  const chat = state.chat;
  const inputFmt = formatSingleLineInput(
    chat.input.text,
    chat.input.cursor,
    cols,
    {
      prefix: '> ',
      placeholder: cols >= 26 ? 'Ask... (Alt+Enter:nl)' : 'Ask...',
    },
  );

  // Build bottom panel depending on active inline prompt.
  let bottomLines: string[];
  if (state.permission !== null) {
    const maxPermRows = rows >= 7 ? 3 : Math.min(2, rows);
    bottomLines = renderPermissionPanel(state.permission, resolved, maxPermRows);
  } else if (state.form !== null) {
    const maxFormRows = rows >= 10 ? 6 : rows >= 6 ? 4 : rows;
    bottomLines = renderFormPanel(state.form, resolved, maxFormRows);
  } else {
    const footer = renderChatFooter(
      state,
      cols,
      inputFmt.lineCount,
      chat.scrollOffset,
    );
    if (rows === 1) {
      bottomLines = [inputFmt.line];
    } else {
      const toolRow =
        chat.activeTools.length > 0 && rows >= 4
          ? [formatToolStatusLine(chat.activeTools, cols)]
          : [];
      bottomLines = [...toolRow, inputFmt.line, footer];
    }
  }

  if (bottomLines.length >= rows) {
    return bottomLines.slice(bottomLines.length - rows);
  }

  const showHeader = rows >= 6;
  const headerRows = showHeader ? 1 : 0;
  const bodyRows = Math.max(0, rows - headerRows - bottomLines.length);
  const history = buildChatHistoryWindow(chat, cols, bodyRows);

  const frame: string[] = [];
  if (showHeader) {
    frame.push(renderChatHeader(state, cols, history.effectiveOffset));
  }
  for (const line of history.lines) {
    frame.push(line);
  }
  while (frame.length < rows - bottomLines.length) {
    frame.push('');
  }
  frame.push(...bottomLines);
  return frame.slice(0, rows);
}

/** Return the hardware cursor coordinates in chat/form input mode, or null. */
export function getChatCursorPosition(
  state: UiState,
  size?: Partial<TerminalSize>,
): CursorPosition | null {
  const resolved = normalizeTerminalSize(size);
  const { cols, rows } = resolved;
  if (cols <= 0 || rows <= 0 || state.picker !== null || state.permission !== null) {
    return null;
  }

  if (state.form !== null) {
    const maxFormRows = rows >= 10 ? 6 : rows >= 6 ? 4 : rows;
    const panel = renderFormPanel(state.form, resolved, maxFormRows);
    const localCursor = getFormCursorPosition(state.form, resolved, maxFormRows);
    if (!localCursor) {
      return null;
    }
    const startRow = Math.max(0, rows - panel.length);
    return {
      row: Math.min(rows - 1, startRow + localCursor.row),
      col: localCursor.col,
    };
  }

  const inputFmt = formatSingleLineInput(
    state.chat.input.text,
    state.chat.input.cursor,
    cols,
    { prefix: '> ' },
  );
  const inputRow = rows === 1 ? 0 : rows - 2;
  return { row: inputRow, col: inputFmt.cursorCol };
}
