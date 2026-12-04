import { sanitizeDisplayText } from '../../ui/renderer.ts';
import type { ConnectionState, SessionListItem } from '../../ui/types.ts';
import { compactModelLabel } from '../../ui/views/chat.ts';
import {
  computeListScrollOffset,
  formatCompactTimestamp,
} from '../../ui/views/sessions.ts';
import type { PixelCanvas } from '../canvas.ts';
import {
  drawBottomSheet,
  drawHintBar,
  drawSelectedRow,
  drawStatusBarFrame,
  STATUS_TEXT_Y,
  type KeyHint,
} from '../chrome.ts';
import { getSpinnerIconName } from '../font.ts';
import { GUI_LAYOUT, GUI_THEME, type GuiState } from '../types.ts';
import { keycapFor } from './help.ts';

const HEADER_H = 15;
export const SESSION_ROW_H = 22;
/** Rows that fit between the header line and the hint bar (5 at 320x170). */
export const SESSIONS_VISIBLE_ROWS = Math.floor(
  (170 - GUI_LAYOUT.statusBarH - HEADER_H - GUI_LAYOUT.hintBarH) / SESSION_ROW_H,
);

function oneLine(text: string): string {
  return sanitizeDisplayText(text).replace(/\s*\n+\s*/g, ' ');
}

export function sessionTitle(item: SessionListItem): string {
  const s = item.session;
  return oneLine(s.title?.trim() || s.subpath?.trim() || s.id);
}

function isWaiting(item: SessionListItem): boolean {
  return (item.pendingPermissions ?? 0) > 0 || item.pendingKind !== undefined;
}

/**
 * Sessions waiting on you first (stable otherwise), then a case-insensitive
 * title filter; returns the list the view and key handlers index into.
 */
export function orderSessionItems(
  items: readonly SessionListItem[],
  filter = '',
): SessionListItem[] {
  const query = filter.trim().toLowerCase();
  const waiting: SessionListItem[] = [];
  const rest: SessionListItem[] = [];
  for (const item of items) {
    if (query && !sessionTitle(item).toLowerCase().includes(query)) continue;
    (isWaiting(item) ? waiting : rest).push(item);
  }
  return [...waiting, ...rest];
}

/** State line under the title: amber waiting, green running, dim idle. */
export function sessionStateLine(item: SessionListItem): { text: string; color: number } {
  if (isWaiting(item)) {
    const label = item.pendingLabel ? oneLine(item.pendingLabel) : '';
    const what =
      item.pendingKind === 'form'
        ? `answer ${label || 'question'}`
        : `approve ${label || 'tool'}`;
    return { text: `▲ waiting on you · ${what}`, color: GUI_THEME.yellow };
  }
  if (item.running) {
    const detail = item.runningDetail ? ` · ${oneLine(item.runningDetail)}` : '';
    return { text: `● running${detail}`, color: GUI_THEME.green };
  }
  const count = item.messageCount;
  const suffix =
    count !== undefined ? ` · ${count} message${count === 1 ? '' : 's'}` : '';
  return { text: `idle${suffix}`, color: GUI_THEME.textDim };
}

export function connectionDotColor(connection: ConnectionState): number {
  switch (connection) {
    case 'connected':
      return GUI_THEME.green;
    case 'connecting':
    case 'reconnecting':
      return GUI_THEME.yellow;
    case 'error':
      return GUI_THEME.red;
    case 'disconnected':
      return GUI_THEME.textDim;
  }
}

/** Shorten an absolute path under $HOME to `~/...` and keep the tail if long. */
export function compactDirectory(dir: string, homeDir?: string): string {
  let out = oneLine(dir);
  if (homeDir && (out === homeDir || out.startsWith(`${homeDir}/`))) {
    out = `~${out.slice(homeDir.length)}`;
  }
  return out;
}

function drawSessionRow(
  canvas: PixelCanvas,
  item: SessionListItem,
  index: number,
  selected: boolean,
  y: number,
  rightX: number,
  nowMs: number,
): void {
  if (selected) {
    drawSelectedRow(canvas, 0, y, rightX + 6, SESSION_ROW_H);
  }
  const titleY = y + 2;
  const stateY = titleY + 10;
  const num = index < 9 ? String(index + 1) : ' ';
  canvas.drawText(num, 6, titleY, selected ? GUI_THEME.accent : GUI_THEME.textDim);

  const textX = 17;
  const ts = formatCompactTimestamp(
    item.session.time.updated || item.session.time.created,
    nowMs,
  );
  const tsW = ts ? canvas.measureText(ts).width : 0;
  if (ts) {
    canvas.drawText(
      ts,
      rightX - tsW,
      titleY,
      selected ? GUI_THEME.textMuted : GUI_THEME.textDim,
    );
  }
  canvas.drawText(sessionTitle(item), textX, titleY, GUI_THEME.text, {
    maxWidth: Math.max(12, rightX - tsW - 6 - textX),
  });

  const state = sessionStateLine(item);
  canvas.drawText(state.text, textX, stateY, state.color, {
    maxWidth: rightX - textX,
  });
}

function drawHeaderLine(state: GuiState, canvas: PixelCanvas, y: number, shown: number): void {
  const sessions = state.sessions;
  const w = canvas.width;
  const textY = y + 4;
  const total = sessions.totalCount ?? sessions.items.length;
  const filter = sessions.filter ?? '';

  if (sessions.rename !== undefined) {
    canvas.drawText('Name', 6, textY, GUI_THEME.accent);
    const shownText = canvas.truncateTextToWidth(oneLine(sessions.rename), w - 6 - 36 - 8);
    canvas.drawText(shownText, 36, textY, GUI_THEME.text);
    canvas.fillRect(36 + canvas.measureText(shownText).advanceWidth, textY - 1, 6, 9, GUI_THEME.accent);
    return;
  }
  if (sessions.notice) {
    canvas.drawText(oneLine(sessions.notice), 6, textY, GUI_THEME.green, { maxWidth: w - 12 });
    return;
  }

  if (sessions.filtering || filter.length > 0) {
    const count = `${shown} of ${total}`;
    const countW = canvas.measureText(count).width;
    canvas.drawText(count, w - 6 - countW, textY, GUI_THEME.textDim);
    canvas.drawText('/', 6, textY, GUI_THEME.accent);
    const maxW = w - 6 - countW - 8 - 16;
    const shownText = canvas.truncateTextToWidth(oneLine(filter), maxW);
    canvas.drawText(
      shownText,
      16,
      textY,
      sessions.filtering ? GUI_THEME.text : GUI_THEME.textMuted,
    );
    if (sessions.filtering) {
      const cx = 16 + canvas.measureText(shownText).advanceWidth;
      canvas.fillRect(cx, textY - 1, 6, 9, GUI_THEME.accent);
    }
    return;
  }

  const count = `${total} session${total === 1 ? '' : 's'}`;
  const countW = canvas.measureText(count).width;
  canvas.drawText(count, w - 6 - countW, textY, GUI_THEME.textDim);
  if (sessions.directory) {
    canvas.drawText(oneLine(sessions.directory), 6, textY, GUI_THEME.textMuted, {
      maxWidth: w - 6 - countW - 8 - 6,
    });
  }
}

function switchServerKey(): string {
  // Bare `g` wins if a future keymap binds it in sessions; else the Alt chord.
  return keycapFor('switch_server', 'sessions', ['g', 'Alt+g'], 'Alt g');
}

/** Render the Sessions screen: status bar, header line, two-line rows, hint bar. */
export function renderSessionsView(
  state: GuiState,
  canvas: PixelCanvas,
  nowMs: number = Date.now(),
): void {
  const w = canvas.width;
  const h = canvas.height;
  const sessions = state.sessions;

  canvas.clear(GUI_THEME.bg);

  // Status bar: dot · profile ............ model · agent
  const bodyTop = drawStatusBarFrame(canvas);
  canvas.drawIcon('dot', 4, 4, connectionDotColor(state.connection));
  const profile = oneLine(sessions.profileName || state.profileName || 'local');
  const right = [
    sessions.modelLabel ? compactModelLabel(sessions.modelLabel) : '',
    sessions.agentLabel ? oneLine(sessions.agentLabel) : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const rightW = right ? canvas.measureText(right).width : 0;
  const profileW = canvas.drawText(profile, 14, STATUS_TEXT_Y, GUI_THEME.text, {
    maxWidth: Math.max(30, w - 14 - 4 - (rightW ? rightW + 10 : 0)),
  });
  if (right) {
    const fitted = canvas.truncateTextToWidth(right, Math.max(0, w - 4 - (14 + profileW + 10)));
    const fittedW = canvas.measureText(fitted).width;
    canvas.drawText(fitted, w - 4 - fittedW, STATUS_TEXT_Y, GUI_THEME.textMuted);
  }

  const listTop = bodyTop + HEADER_H;
  const hintTop = h - GUI_LAYOUT.hintBarH;
  const visibleRows = Math.max(
    1,
    Math.floor((hintTop - listTop) / SESSION_ROW_H),
  );
  drawHeaderLine(state, canvas, bodyTop, sessions.items.length);

  if (sessions.loading) {
    canvas.drawIcon(
      getSpinnerIconName(state.spinnerTick ?? 0),
      6,
      listTop + 3,
      GUI_THEME.accent,
    );
    canvas.drawText('loading sessions…', 17, listTop + 2, GUI_THEME.textMuted);
  } else if (sessions.error) {
    const lines = canvas.wrapTextToWidth(oneLine(sessions.error), w - 12).slice(0, 3);
    lines.forEach((line, i) => {
      canvas.drawText(line, 6, listTop + 2 + i * GUI_LAYOUT.lineStep, GUI_THEME.red);
    });
  } else if (sessions.items.length === 0) {
    const msg = (sessions.filter ?? '').length > 0
      ? 'no session title matches'
      : 'no sessions yet · n starts one';
    canvas.drawText(msg, 6, listTop + 2, GUI_THEME.textDim);
    if (state.connectionError) {
      canvas.drawText(oneLine(state.connectionError), 6, listTop + 12, GUI_THEME.red, {
        maxWidth: w - 12,
      });
    }
  } else {
    const count = sessions.items.length;
    const selected = Math.max(0, Math.min(sessions.selectedIndex, count - 1));
    const offset = computeListScrollOffset(
      selected,
      sessions.scrollOffset,
      count,
      visibleRows,
    );
    const overflow = count > visibleRows;
    const rightX = w - (overflow ? 9 : 6);
    const end = Math.min(count, offset + visibleRows);
    for (let i = offset; i < end; i++) {
      const item = sessions.items[i];
      if (!item) continue;
      const y = listTop + (i - offset) * SESSION_ROW_H;
      drawSessionRow(canvas, item, i, i === selected, y, rightX, nowMs);
    }
    if (overflow) {
      const trackH = visibleRows * SESSION_ROW_H;
      canvas.fillRect(w - 3, listTop, 2, trackH, GUI_THEME.scrollbarTrack);
      const thumbH = Math.max(6, Math.round((visibleRows / count) * trackH));
      const maxOff = Math.max(1, count - visibleRows);
      const thumbY = listTop + Math.round((offset / maxOff) * (trackH - thumbH));
      canvas.fillRect(w - 3, thumbY, 2, thumbH, GUI_THEME.scrollbarThumb);
    }
  }

  if (sessions.confirmDelete !== undefined) {
    const sheetTop = drawBottomSheet(canvas, GUI_LAYOUT.hintBarH + 30, GUI_THEME.red);
    canvas.drawText(`Delete "${oneLine(sessions.confirmDelete)}"?`, 6, sheetTop + 5, GUI_THEME.text, {
      maxWidth: w - 12,
    });
    canvas.drawText('Its messages are removed from the server.', 6, sheetTop + 16, GUI_THEME.textMuted, {
      maxWidth: w - 12,
    });
    drawHintBar(canvas, [{ key: 'y', label: 'delete' }], { key: 'Esc', label: 'keep' });
    return;
  }
  if (sessions.rename !== undefined) {
    drawHintBar(canvas, [{ key: '⏎', label: 'save' }], { key: 'Esc', label: 'cancel' });
    return;
  }
  if (sessions.filtering) {
    drawHintBar(
      canvas,
      [
        { key: '⏎', label: 'open' },
        { key: '↑↓', label: 'move' },
      ],
      { key: 'Esc', label: 'done' },
    );
    return;
  }
  const hints: KeyHint[] = [
    { key: '⏎', label: 'open' },
    { key: 'n', label: 'new' },
    { key: '/', label: 'filter' },
    { key: switchServerKey(), label: 'server' },
  ];
  drawHintBar(canvas, hints, { key: '?', label: 'keys' });
}
