import { sanitizeDisplayText } from '../../ui/renderer.ts';
import type { ConnectionState, SessionListItem } from '../../ui/types.ts';
import {
  computeListScrollOffset,
  formatCompactTimestamp,
} from '../../ui/views/sessions.ts';
import {
  drawButtonChip,
  drawPixelScrollbar,
  type PixelCanvas,
} from '../canvas.ts';
import { getSpinnerIconName } from '../font.ts';
import { GUI_THEME, type GuiState } from '../types.ts';

function connectionDotColor(connection: ConnectionState): number {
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

function drawSessionCard(
  canvas: PixelCanvas,
  item: SessionListItem,
  index: number,
  selected: boolean,
  x: number,
  y: number,
  w: number,
  h: number,
  nowMs: number,
): void {
  const fill = selected ? GUI_THEME.bgSelected : GUI_THEME.bgElevated;
  const border =
    (item.pendingPermissions ?? 0) > 0
      ? GUI_THEME.yellow
      : selected
        ? GUI_THEME.borderFocus
        : GUI_THEME.border;

  canvas.fillRoundedRect(x, y, w, h, 3, fill);
  canvas.strokeRoundedRect(x, y, w, h, 3, border);

  if (selected) {
    canvas.fillRect(x + 1, y + 3, 2, h - 6, GUI_THEME.accent);
  }

  let curX = x + 6;
  const topY = y + 5;

  const numText = index < 9 ? `${index + 1}.` : '· ';
  canvas.drawText(
    numText,
    curX,
    topY,
    selected ? GUI_THEME.accent : GUI_THEME.textMuted,
  );
  curX += canvas.measureText(numText).advanceWidth;

  // Status/active badge pill
  if ((item.pendingPermissions ?? 0) > 0) {
    const badgeW = 30;
    canvas.fillRoundedRect(curX, topY - 1, badgeW, 9, 2, GUI_THEME.yellowBg);
    canvas.strokeRoundedRect(curX, topY - 1, badgeW, 9, 2, GUI_THEME.yellow);
    canvas.drawText('PERM', curX + 3, topY, GUI_THEME.yellow);
    curX += badgeW + 4;
  } else if (item.running) {
    const badgeW = 24;
    canvas.fillRoundedRect(curX, topY - 1, badgeW, 9, 2, GUI_THEME.greenBg);
    canvas.strokeRoundedRect(curX, topY - 1, badgeW, 9, 2, GUI_THEME.green);
    canvas.drawText('RUN', curX + 3, topY, GUI_THEME.green);
    curX += badgeW + 4;
  } else if (item.active) {
    const badgeW = 24;
    canvas.fillRoundedRect(curX, topY - 1, badgeW, 9, 2, GUI_THEME.accentDark);
    canvas.drawText('ACT', curX + 3, topY, GUI_THEME.text);
    curX += badgeW + 4;
  }

  const ts = formatCompactTimestamp(
    item.session.time.updated || item.session.time.created,
    nowMs,
  );
  const tsW = ts ? canvas.measureText(ts).width + 6 : 0;
  if (ts) {
    canvas.drawText(ts, x + w - tsW + 1, topY, GUI_THEME.textMuted);
  }

  const titleMaxW = Math.max(24, x + w - tsW - curX - 3);
  const title = sanitizeDisplayText(
    item.session.title?.trim() ||
      item.session.subpath?.trim() ||
      item.session.id,
  ).replace(/\n+/g, ' ');
  canvas.drawText(title, curX, topY, GUI_THEME.text, { maxWidth: titleMaxW });

  // Second row: directory / subpath + pending perm count
  const bottomY = y + 17;
  const dirText = sanitizeDisplayText(
    item.session.location?.directory || item.session.subpath || item.session.id,
  ).replace(/\n+/g, ' ');
  const permNote =
    (item.pendingPermissions ?? 0) > 0
      ? `!${item.pendingPermissions} req`
      : '';
  const permW = permNote ? canvas.measureText(permNote).width + 6 : 0;
  if (permNote) {
    canvas.drawText(permNote, x + w - permW + 1, bottomY, GUI_THEME.yellow);
  }
  canvas.drawText(dirText, x + 6, bottomY, GUI_THEME.textDim, {
    maxWidth: Math.max(24, w - 12 - permW),
  });
}

/** Render the 320x170 scrollable Sessions view with header buttons and scrollbar. */
export function renderSessionsView(
  state: GuiState,
  canvas: PixelCanvas,
  nowMs: number = Date.now(),
): void {
  const w = canvas.width;
  const h = canvas.height;
  const sessions = state.sessions;

  canvas.clear(GUI_THEME.bg);

  // Header bar (y = 0..19)
  canvas.fillRect(0, 0, w, 19, GUI_THEME.bgHeader);
  canvas.drawLine(0, 19, w - 1, 19, GUI_THEME.border);

  canvas.drawIcon('dot', 6, 7, connectionDotColor(state.connection));
  const profileLabel = sanitizeDisplayText(
    sessions.profileName || state.profileName || 'local',
  );
  canvas.drawText(profileLabel, 15, 6, GUI_THEME.text, {
    maxWidth: Math.max(30, w - 126),
  });

  drawButtonChip(
    canvas,
    { x: w - 104, y: 2, w: 50, h: 15 },
    'Server',
    {
      fillColor: GUI_THEME.bgElevated,
      borderColor: GUI_THEME.border,
      textColor: GUI_THEME.textMuted,
    },
  );
  drawButtonChip(
    canvas,
    { x: w - 50, y: 2, w: 46, h: 15 },
    '+ New',
    {
      fillColor: GUI_THEME.accentDark,
      borderColor: GUI_THEME.accent,
      textColor: GUI_THEME.text,
    },
  );

  // Body (y = 22..155)
  const bodyTop = 22;
  const bodyBottom = h - 14;
  const bodyH = Math.max(16, bodyBottom - bodyTop);
  const cardH = 30;
  const cardGap = 3;
  const visibleCards = Math.max(1, Math.floor((bodyH + cardGap) / (cardH + cardGap)));

  if (sessions.loading) {
    canvas.drawIcon(
      getSpinnerIconName(state.spinnerTick ?? 0),
      18,
      bodyTop + 14,
      GUI_THEME.accent,
    );
    canvas.drawText('Loading sessions...', 30, bodyTop + 14, GUI_THEME.textMuted);
  } else if (sessions.error) {
    canvas.fillRoundedRect(6, bodyTop + 4, w - 12, 42, 3, GUI_THEME.redBg);
    canvas.strokeRoundedRect(6, bodyTop + 4, w - 12, 42, 3, GUI_THEME.red);
    canvas.drawIcon('cross', 12, bodyTop + 11, GUI_THEME.red);
    const wrapped = canvas.wrapTextToWidth(
      sanitizeDisplayText(sessions.error),
      w - 34,
    );
    canvas.drawText(wrapped[0] ?? 'Error', 24, bodyTop + 10, GUI_THEME.text, {
      maxWidth: w - 34,
    });
    if (wrapped[1]) {
      canvas.drawText(wrapped[1], 24, bodyTop + 20, GUI_THEME.textMuted, {
        maxWidth: w - 34,
      });
    }
    canvas.drawText(
      'Press n for new session or s for Server',
      12,
      bodyTop + 33,
      GUI_THEME.textDim,
    );
  } else if (sessions.items.length === 0) {
    canvas.fillRoundedRect(6, bodyTop + 4, w - 12, 36, 3, GUI_THEME.bgSelected);
    canvas.strokeRoundedRect(6, bodyTop + 4, w - 12, 36, 3, GUI_THEME.borderFocus);
    canvas.drawIcon('plus', 14, bodyTop + 13, GUI_THEME.accent);
    canvas.drawText(
      'Create New Session (press n)',
      26,
      bodyTop + 13,
      GUI_THEME.text,
    );
    if (state.connectionError) {
      canvas.drawText(
        sanitizeDisplayText(state.connectionError),
        10,
        bodyTop + 46,
        GUI_THEME.red,
        { maxWidth: w - 20 },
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
      visibleCards,
    );
    const needsScrollbar = sessions.items.length > visibleCards;
    const cardW = needsScrollbar ? w - 14 : w - 8;

    const end = Math.min(sessions.items.length, offset + visibleCards);
    for (let i = offset; i < end; i++) {
      const item = sessions.items[i];
      if (!item) continue;
      const slot = i - offset;
      const cardY = bodyTop + slot * (cardH + cardGap);
      drawSessionCard(
        canvas,
        item,
        i,
        i === selected,
        4,
        cardY,
        cardW,
        cardH,
        nowMs,
      );
    }

    drawPixelScrollbar(
      canvas,
      w - 6,
      bodyTop,
      visibleCards * (cardH + cardGap) - cardGap,
      sessions.items.length,
      visibleCards,
      offset,
      GUI_THEME.scrollbarTrack,
      GUI_THEME.accent,
    );
  }

  // Footer bar (y = h - 13 .. h - 1)
  canvas.fillRect(0, h - 13, w, 13, GUI_THEME.bgHeader);
  canvas.drawLine(0, h - 13, w - 1, h - 13, GUI_THEME.borderMuted);
  canvas.drawText(
    'jk/UpDn:nav  Enter:open  n:new  s:server  q:quit',
    5,
    h - 10,
    GUI_THEME.textMuted,
    { maxWidth: w - 10 },
  );
}
