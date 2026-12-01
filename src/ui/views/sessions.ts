import {
  ANSI,
  normalizeTerminalSize,
  padRightAnsi,
  sanitizeDisplayText,
  truncateAnsi,
  visibleLength,
} from '../renderer.ts';
import type {
  ConnectionState,
  SessionListItem,
  TerminalSize,
  UiState,
} from '../types.ts';

function formatConnectionBadge(connection: ConnectionState): string {
  switch (connection) {
    case 'connected':
      return `${ANSI.green}●${ANSI.reset}`;
    case 'connecting':
      return `${ANSI.yellow}conn${ANSI.reset}`;
    case 'reconnecting':
      return `${ANSI.yellow}reconn${ANSI.reset}`;
    case 'error':
      return `${ANSI.red}err${ANSI.reset}`;
    case 'disconnected':
      return `${ANSI.gray}off${ANSI.reset}`;
  }
}

/** Format an epoch timestamp (ms or seconds) into <= 5 chars for 40-col rows. */
export function formatCompactTimestamp(
  timestamp: number,
  nowMs: number = Date.now(),
): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return '';
  }
  const tsMs = timestamp < 1e12 ? timestamp * 1000 : timestamp;
  const diffSec = Math.max(0, Math.floor((nowMs - tsMs) / 1000));
  if (diffSec < 60) {
    return 'now';
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return `${diffMin}m`;
  }
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    return `${diffHr}h`;
  }
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) {
    return `${diffDay}d`;
  }
  const date = new Date(tsMs);
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  const mon = months[date.getUTCMonth()] ?? '';
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${mon}${day}`;
}

function formatSessionRow(
  item: SessionListItem,
  index: number,
  selected: boolean,
  cols: number,
  nowMs: number,
): string {
  const pointer = selected ? '>' : ' ';
  const num = index < 9 ? `${index + 1}` : '·';
  const statusFlag =
    (item.pendingPermissions ?? 0) > 0
      ? '!'
      : item.running
        ? '*'
        : item.active
          ? '•'
          : ' ';
  const prefix = `${pointer}${num}${statusFlag}`;
  const ts = formatCompactTimestamp(
    item.session.time.updated || item.session.time.created,
    nowMs,
  );
  const rawTitle = sanitizeDisplayText(
    item.session.title?.trim() ||
      item.session.subpath?.trim() ||
      item.session.id,
  ).replace(/\n+/g, ' ');

  const prefixWidth = visibleLength(prefix);
  const tsSegment = ts.length > 0 && cols >= 18 ? ` ${ts}` : '';
  const tsWidth = visibleLength(tsSegment);
  const titleBudget = Math.max(1, cols - prefixWidth - tsWidth);
  const title = truncateAnsi(rawTitle, titleBudget, '…');
  const titleGap = Math.max(0, titleBudget - visibleLength(title));
  const plainRow = `${prefix}${title}${' '.repeat(titleGap)}${tsSegment}`;

  if (selected) {
    return `${ANSI.inverse}${padRightAnsi(plainRow, cols)}${ANSI.reset}`;
  }
  if ((item.pendingPermissions ?? 0) > 0) {
    return truncateAnsi(
      `${ANSI.yellow}${prefix}${ANSI.reset}${title}${' '.repeat(titleGap)}${ANSI.dim}${tsSegment}${ANSI.reset}`,
      cols,
      '…',
    );
  }
  return truncateAnsi(
    `${ANSI.dim}${prefix}${ANSI.reset}${title}${' '.repeat(titleGap)}${ANSI.dim}${tsSegment}${ANSI.reset}`,
    cols,
    '…',
  );
}

/**
 * Compute a scroll offset keeping `selectedIndex` visible in `bodyRows`.
 */
export function computeListScrollOffset(
  selectedIndex: number,
  currentOffset: number,
  totalItems: number,
  bodyRows: number,
): number {
  if (totalItems <= 0 || bodyRows <= 0) {
    return 0;
  }
  const clampedSelected = Math.max(0, Math.min(selectedIndex, totalItems - 1));
  const maxOffset = Math.max(0, totalItems - bodyRows);
  let offset = Math.max(0, Math.min(currentOffset, maxOffset));
  if (clampedSelected < offset) {
    offset = clampedSelected;
  } else if (clampedSelected >= offset + bodyRows) {
    offset = clampedSelected - bodyRows + 1;
  }
  return Math.max(0, Math.min(offset, maxOffset));
}

/** Render the single-column session list screen for `size` (default 40x13). */
export function renderSessionsView(
  state: UiState,
  size?: Partial<TerminalSize>,
  nowMs: number = Date.now(),
): string[] {
  const { cols, rows } = normalizeTerminalSize(size);
  if (cols <= 0 || rows <= 0) {
    return [];
  }

  const sessions = state.sessions;
  const profile = sanitizeDisplayText(
    sessions.profileName || state.profileName || 'local',
  );
  const badge = formatConnectionBadge(state.connection);
  const badgePlainWidth = visibleLength(badge);
  const headerPrefix = `${ANSI.bold}${ANSI.cyan}OpenCard${ANSI.reset} `;
  const profileBudget = Math.max(0, cols - visibleLength(headerPrefix) - badgePlainWidth - 1);
  const profileLabel =
    profileBudget > 0 ? truncateAnsi(`[${profile}]`, profileBudget, '…') : '';
  const headerUsed =
    visibleLength(headerPrefix) + visibleLength(profileLabel) + badgePlainWidth;
  const headerGap = Math.max(1, cols - headerUsed);
  const headerLine = truncateAnsi(
    `${headerPrefix}${ANSI.dim}${profileLabel}${ANSI.reset}${' '.repeat(Math.max(0, headerGap))}${badge}`,
    cols,
    '…',
  );

  if (rows === 1) {
    return [headerLine];
  }

  const footerText =
    cols >= 28
      ? 'n:new ↵:open j/k:nav q:quit'
      : cols >= 16
        ? 'n:new ↵:open q:quit'
        : 'n:new q:quit';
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

  if (sessions.loading) {
    lines.push(
      truncateAnsi(`${ANSI.dim}Loading sessions...${ANSI.reset}`, cols, '…'),
    );
  } else if (sessions.error) {
    lines.push(
      truncateAnsi(
        `${ANSI.red}Err: ${sanitizeDisplayText(sessions.error)}${ANSI.reset}`,
        cols,
        '…',
      ),
    );
    if (bodyRows >= 2) {
      lines.push(
        truncateAnsi(
          `${ANSI.dim}Press n for new session${ANSI.reset}`,
          cols,
          '…',
        ),
      );
    }
  } else if (sessions.items.length === 0) {
    lines.push(
      `${ANSI.inverse}${padRightAnsi('> + New session (press n)', cols)}${ANSI.reset}`,
    );
    if (bodyRows >= 2 && state.connectionError) {
      lines.push(
        truncateAnsi(
          `${ANSI.red}${sanitizeDisplayText(state.connectionError)}${ANSI.reset}`,
          cols,
          '…',
        ),
      );
    }
  } else {
    const selected = Math.max(
      0,
      Math.min(sessions.selectedIndex, sessions.items.length - 1),
    );
    const offset = computeListScrollOffset(
      selected,
      sessions.scrollOffset,
      sessions.items.length,
      bodyRows,
    );
    const end = Math.min(sessions.items.length, offset + bodyRows);
    for (let i = offset; i < end; i++) {
      const item = sessions.items[i];
      if (!item) {
        continue;
      }
      lines.push(formatSessionRow(item, i, i === selected, cols, nowMs));
    }
  }

  while (lines.length < rows - 1) {
    lines.push('');
  }
  lines.push(footerLine);
  return lines;
}
