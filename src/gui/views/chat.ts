import type { SessionStatus } from '@opencode/client';
import { sanitizeDisplayText } from '../../ui/renderer.ts';
import type {
  ChatMessage,
  ChatToolCall,
  ConnectionState,
  PickerState,
} from '../../ui/types.ts';
import { compactModelLabel, formatTokenCount } from '../../ui/views/chat.ts';
import { computeListScrollOffset } from '../../ui/views/sessions.ts';
import {
  drawModalShell,
  drawPixelScrollbar,
  drawTextInputBox,
  type PixelCanvas,
} from '../canvas.ts';
import {
  getSpinnerIconName,
  type PixelIconName,
} from '../font.ts';
import { GUI_THEME, type GuiState } from '../types.ts';

function statusBadgeInfo(
  status: SessionStatus,
  connection: ConnectionState,
): { text: string; color: number; bg: number; dot: number } {
  if (connection === 'reconnecting') {
    return {
      text: 'reconn',
      color: GUI_THEME.yellow,
      bg: GUI_THEME.yellowBg,
      dot: GUI_THEME.yellow,
    };
  }
  if (connection === 'connecting') {
    return {
      text: 'conn',
      color: GUI_THEME.yellow,
      bg: GUI_THEME.yellowBg,
      dot: GUI_THEME.yellow,
    };
  }
  if (connection === 'error') {
    return {
      text: 'err',
      color: GUI_THEME.red,
      bg: GUI_THEME.redBg,
      dot: GUI_THEME.red,
    };
  }
  if (connection === 'disconnected') {
    return {
      text: 'off',
      color: GUI_THEME.textDim,
      bg: GUI_THEME.bgElevated,
      dot: GUI_THEME.textDim,
    };
  }
  if (status.type === 'busy') {
    return {
      text: 'run',
      color: GUI_THEME.green,
      bg: GUI_THEME.greenBg,
      dot: GUI_THEME.green,
    };
  }
  if (status.type === 'retry') {
    return {
      text: `r#${status.attempt}`,
      color: GUI_THEME.yellow,
      bg: GUI_THEME.yellowBg,
      dot: GUI_THEME.yellow,
    };
  }
  return {
    text: 'idle',
    color: GUI_THEME.textMuted,
    bg: GUI_THEME.bgElevated,
    dot: GUI_THEME.green,
  };
}

function toolIconInfo(
  status: ChatToolCall['status'],
  tick: number,
): { icon: PixelIconName; color: number } {
  switch (status) {
    case 'streaming':
    case 'running':
      return { icon: getSpinnerIconName(tick), color: GUI_THEME.yellow };
    case 'completed':
      return { icon: 'check', color: GUI_THEME.green };
    case 'error':
      return { icon: 'cross', color: GUI_THEME.red };
  }
}

type CardSegment =
  | { readonly kind: 'text'; readonly line: string; readonly color: number }
  | { readonly kind: 'reasoning'; readonly line: string }
  | { readonly kind: 'tool'; readonly tool: ChatToolCall };

interface BuiltMessageCard {
  readonly role: ChatMessage['role'];
  readonly segments: readonly CardSegment[];
  readonly heightPx: number;
}

const LINE_STEP_PX = 9;
const TOOL_ROW_PX = 12;
const CARD_PAD_Y = 3;

function buildMessageCard(
  message: ChatMessage,
  canvas: PixelCanvas,
  cardW: number,
): BuiltMessageCard | null {
  const innerW = Math.max(24, cardW - 12);
  const segments: CardSegment[] = [];

  if (message.role === 'user') {
    const clean = sanitizeDisplayText(message.text);
    const wrapped = canvas.wrapTextToWidth(clean, Math.max(18, innerW - 12));
    if (wrapped.length === 0) {
      segments.push({ kind: 'text', line: '>', color: GUI_THEME.accent });
    } else {
      for (let i = 0; i < wrapped.length; i++) {
        segments.push({
          kind: 'text',
          line: i === 0 ? `> ${wrapped[i]}` : `  ${wrapped[i]}`,
          color: GUI_THEME.text,
        });
      }
    }
  } else if (message.role === 'error') {
    const wrapped = canvas.wrapTextToWidth(
      sanitizeDisplayText(message.text),
      Math.max(18, innerW - 12),
    );
    for (let i = 0; i < wrapped.length; i++) {
      segments.push({
        kind: 'text',
        line: i === 0 ? `! ${wrapped[i]}` : `  ${wrapped[i]}`,
        color: GUI_THEME.red,
      });
    }
  } else if (message.role === 'system') {
    const wrapped = canvas.wrapTextToWidth(
      sanitizeDisplayText(message.text),
      innerW,
    );
    for (const line of wrapped) {
      segments.push({ kind: 'text', line, color: GUI_THEME.textMuted });
    }
  } else {
    if (message.parts && message.parts.length > 0) {
      for (const part of message.parts) {
        if (part.type === 'text') {
          const clean = sanitizeDisplayText(part.text);
          if (clean.length > 0) {
            for (const line of canvas.wrapTextToWidth(clean, innerW)) {
              segments.push({ kind: 'text', line, color: GUI_THEME.text });
            }
          }
        } else if (part.type === 'reasoning') {
          const clean = sanitizeDisplayText(part.text).replace(/\n+/g, ' ').trim();
          if (clean.length > 0) {
            const wrapped = canvas.wrapTextToWidth(`~ ${clean}`, innerW);
            for (const line of wrapped.slice(0, 3)) {
              segments.push({ kind: 'reasoning', line });
            }
          }
        } else if (part.type === 'tool') {
          segments.push({ kind: 'tool', tool: part.tool });
        }
      }
    }

    if (segments.length === 0 && message.text.length > 0) {
      for (const line of canvas.wrapTextToWidth(
        sanitizeDisplayText(message.text),
        innerW,
      )) {
        segments.push({ kind: 'text', line, color: GUI_THEME.text });
      }
    }

    if (message.streaming && segments.length > 0) {
      const lastIdx = segments.length - 1;
      const last = segments[lastIdx];
      if (last && last.kind === 'text') {
        segments[lastIdx] = {
          ...last,
          line: `${last.line}▌`,
        };
      }
    }
  }

  if (segments.length === 0) {
    return null;
  }

  let bodyH = 0;
  for (const seg of segments) {
    bodyH += seg.kind === 'tool' ? TOOL_ROW_PX : LINE_STEP_PX;
  }
  return {
    role: message.role,
    segments,
    heightPx: CARD_PAD_Y * 2 + bodyH,
  };
}

function drawMessageCard(
  canvas: PixelCanvas,
  card: BuiltMessageCard,
  x: number,
  y: number,
  w: number,
  tick: number,
): void {
  const fill =
    card.role === 'user'
      ? GUI_THEME.bgCardUser
      : card.role === 'error'
        ? GUI_THEME.redBg
        : card.role === 'system'
          ? GUI_THEME.bgElevated
          : GUI_THEME.bgCardAssistant;
  const border =
    card.role === 'user'
      ? GUI_THEME.accentDark
      : card.role === 'error'
        ? GUI_THEME.red
        : GUI_THEME.borderMuted;

  canvas.fillRoundedRect(x, y, w, card.heightPx, 2, fill);
  canvas.strokeRoundedRect(x, y, w, card.heightPx, 2, border);

  if (card.role === 'user') {
    canvas.fillRect(x + 1, y + 2, 2, card.heightPx - 4, GUI_THEME.accent);
  }

  let curY = y + CARD_PAD_Y;
  const textX = x + 6;
  const innerW = Math.max(18, w - 12);

  for (const seg of card.segments) {
    if (seg.kind === 'tool') {
      const iconInfo = toolIconInfo(seg.tool.status, tick);
      canvas.fillRoundedRect(
        textX,
        curY,
        innerW,
        TOOL_ROW_PX - 2,
        2,
        GUI_THEME.bgCardTool,
      );
      canvas.drawIcon(iconInfo.icon, textX + 2, curY + 2, iconInfo.color);
      const name = sanitizeDisplayText(seg.tool.name).replace(/\n+/g, ' ');
      const detail = seg.tool.error
        ? `: ${sanitizeDisplayText(seg.tool.error).replace(/\n+/g, ' ')}`
        : seg.tool.detail
          ? ` ${sanitizeDisplayText(seg.tool.detail).replace(/\n+/g, ' ')}`
          : '';
      canvas.drawText(`${name}${detail}`, textX + 12, curY + 2, GUI_THEME.textMuted, {
        maxWidth: Math.max(10, innerW - 14),
      });
      curY += TOOL_ROW_PX;
    } else if (seg.kind === 'reasoning') {
      canvas.drawText(seg.line, textX, curY + 1, GUI_THEME.magenta, {
        maxWidth: innerW,
      });
      curY += LINE_STEP_PX;
    } else {
      canvas.drawText(seg.line, textX, curY + 1, seg.color, {
        maxWidth: innerW,
      });
      curY += LINE_STEP_PX;
    }
  }
}

/** Render the centered modal overlay for Model or Agent selection. */
export function renderPickerModal(
  picker: PickerState,
  state: GuiState,
  canvas: PixelCanvas,
): void {
  const modalW = Math.min(284, canvas.width - 20);
  const modalH = Math.min(134, canvas.height - 20);
  const modalX = Math.floor((canvas.width - modalW) / 2);
  const modalY = Math.floor((canvas.height - modalH) / 2);

  const title = picker.kind === 'model' ? 'Select Model' : 'Select Agent';
  const contentTop = drawModalShell(
    canvas,
    { x: modalX, y: modalY, w: modalW, h: modalH },
    {
      title,
      overlayColor: GUI_THEME.bgOverlay,
      bgColor: GUI_THEME.bgElevated,
      headerColor: GUI_THEME.bgHeader,
      borderColor: GUI_THEME.borderFocus,
      titleColor: GUI_THEME.accent,
      rightLabel: `(${picker.items.length})`,
      rightLabelColor: GUI_THEME.textMuted,
      headerHeight: 16,
    },
  );

  const innerX = modalX + 6;
  const innerW = modalW - 12;
  const footerY = modalY + modalH - 13;
  const listH = Math.max(16, footerY - contentTop - 6);
  const rowH = 16;
  const maxRows = Math.max(1, Math.floor(listH / rowH));

  if (picker.items.length === 0) {
    const emptyMsg =
      state.connectionError ||
      (picker.kind === 'model' ? 'No models available' : 'No agents available');
    canvas.drawText(
      sanitizeDisplayText(emptyMsg),
      innerX + 4,
      contentTop + 10,
      state.connectionError ? GUI_THEME.red : GUI_THEME.textMuted,
      { maxWidth: innerW - 8 },
    );
  } else {
    const selected = Math.max(
      0,
      Math.min(picker.selectedIndex, picker.items.length - 1),
    );
    const offset = computeListScrollOffset(
      selected,
      picker.scrollOffset,
      picker.items.length,
      maxRows,
    );
    const needsScroll = picker.items.length > maxRows;
    const rowW = needsScroll ? innerW - 6 : innerW;

    for (
      let i = offset;
      i < Math.min(picker.items.length, offset + maxRows);
      i++
    ) {
      const item = picker.items[i];
      if (!item) continue;
      const ry = contentTop + 4 + (i - offset) * rowH;
      const isSel = i === selected;

      canvas.fillRoundedRect(
        innerX,
        ry,
        rowW,
        rowH - 2,
        2,
        isSel ? GUI_THEME.bgSelected : GUI_THEME.bgInput,
      );
      canvas.strokeRoundedRect(
        innerX,
        ry,
        rowW,
        rowH - 2,
        2,
        isSel ? GUI_THEME.borderFocus : GUI_THEME.borderMuted,
      );

      let cx = innerX + 4;
      const ty = ry + 4;
      if (item.active) {
        canvas.drawIcon('check', cx, ty, GUI_THEME.green);
        cx += 10;
      }
      const numStr = i < 9 ? `${i + 1}.` : '· ';
      canvas.drawText(numStr, cx, ty, isSel ? GUI_THEME.accent : GUI_THEME.textDim);
      cx += 12;

      const label = sanitizeDisplayText(item.label).replace(/\n+/g, ' ');
      const detail = item.detail
        ? ` ${sanitizeDisplayText(item.detail).replace(/\n+/g, ' ')}`
        : '';
      canvas.drawText(
        `${label}${detail}`,
        cx,
        ty,
        isSel ? GUI_THEME.text : GUI_THEME.textMuted,
        { maxWidth: Math.max(12, innerX + rowW - 4 - cx) },
      );
    }

    drawPixelScrollbar(
      canvas,
      innerX + innerW - 4,
      contentTop + 4,
      maxRows * rowH - 2,
      picker.items.length,
      maxRows,
      offset,
      GUI_THEME.scrollbarTrack,
      GUI_THEME.accent,
    );
  }

  canvas.drawText(
    '1-9/Enter:pick  UpDn:nav  Esc:back',
    innerX + 2,
    footerY,
    GUI_THEME.textDim,
    { maxWidth: innerW - 4 },
  );
}

/** Render the 320x170 pixel Chat screen (plus picker overlay if open). */
export function renderChatView(state: GuiState, canvas: PixelCanvas): void {
  const w = canvas.width;
  const h = canvas.height;
  const chat = state.chat;
  const tick = state.spinnerTick ?? 0;

  canvas.clear(GUI_THEME.bg);

  // Top bar (y = 0..17)
  canvas.fillRect(0, 0, w, 18, GUI_THEME.bgHeader);
  canvas.drawLine(0, 18, w - 1, 18, GUI_THEME.border);

  const badge = statusBadgeInfo(chat.status, state.connection);
  const tokStr = formatTokenCount(chat.tokens);

  // Right side: status pill + token count pill
  const tokW = Math.max(24, tokStr.length * 6 + 8);
  const tokX = w - tokW - 4;
  canvas.fillRoundedRect(tokX, 3, tokW, 12, 2, GUI_THEME.bgElevated);
  canvas.strokeRoundedRect(tokX, 3, tokW, 12, 2, GUI_THEME.border);
  canvas.drawText(tokStr, tokX + 4, 6, GUI_THEME.textMuted);

  const statusW = Math.max(34, badge.text.length * 6 + 16);
  const statusX = tokX - statusW - 4;
  canvas.fillRoundedRect(statusX, 3, statusW, 12, 2, badge.bg);
  canvas.strokeRoundedRect(statusX, 3, statusW, 12, 2, badge.dot);
  canvas.drawIcon('dot', statusX + 4, 7, badge.dot);
  canvas.drawText(badge.text, statusX + 12, 6, badge.color);

  // Left side: model pill + optional scroll/agent badge
  const modelText = compactModelLabel(chat.modelLabel);
  const maxModelPillW = Math.max(48, statusX - 10);
  const modelPillW = Math.min(
    maxModelPillW,
    Math.max(40, modelText.length * 6 + 10),
  );
  canvas.fillRoundedRect(4, 3, modelPillW, 12, 2, GUI_THEME.bgSelected);
  canvas.strokeRoundedRect(4, 3, modelPillW, 12, 2, GUI_THEME.borderFocus);
  canvas.drawText(modelText, 9, 6, GUI_THEME.accent, {
    maxWidth: Math.max(12, modelPillW - 10),
  });

  const extraX = 4 + modelPillW + 4;
  const extraW = statusX - extraX - 3;
  if (extraW >= 24) {
    const extraText =
      chat.scrollOffset > 0
        ? `↑${chat.scrollOffset}`
        : chat.agentLabel
          ? `@${sanitizeDisplayText(chat.agentLabel)}`
          : '';
    if (extraText) {
      canvas.drawText(
        extraText,
        extraX,
        6,
        chat.scrollOffset > 0 ? GUI_THEME.yellow : GUI_THEME.textDim,
        { maxWidth: extraW },
      );
    }
  }

  // Bottom input box (y = h - 21 .. h - 3)
  const inputH = 19;
  const inputY = h - inputH - 2;
  const lineCount =
    chat.input.text.length === 0 ? 1 : chat.input.text.split('\n').length;
  const nlBadge = lineCount > 1;
  const inputFocused =
    state.picker === null && state.permission === null && state.form === null;

  drawTextInputBox(
    canvas,
    { x: 4, y: inputY, w: w - 8, h: inputH },
    {
      text: chat.input.text,
      cursor: chat.input.cursor,
      focused: inputFocused,
      fillColor: GUI_THEME.bgInput,
      borderColor: GUI_THEME.border,
      focusBorderColor: GUI_THEME.borderFocus,
      textColor: GUI_THEME.text,
      placeholderColor: GUI_THEME.textDim,
      cursorColor: GUI_THEME.accent,
      prefix: nlBadge ? `${Math.min(lineCount, 9)}↵ ` : '> ',
      prefixColor: nlBadge ? GUI_THEME.yellow : GUI_THEME.accent,
      placeholder: 'Ask OpenCode... (Alt+Enter:nl)',
    },
  );

  // Optional active tool status strip or notice banner above input
  let bodyBottom = inputY - 3;
  if (chat.activeTools.length > 0) {
    const stripH = 13;
    const stripY = bodyBottom - stripH;
    canvas.fillRoundedRect(4, stripY, w - 8, stripH, 2, GUI_THEME.bgCardTool);
    canvas.strokeRoundedRect(4, stripY, w - 8, stripH, 2, GUI_THEME.border);
    const first = chat.activeTools[0]!;
    const iconInfo = toolIconInfo(first.status, tick);
    canvas.drawIcon(iconInfo.icon, 8, stripY + 3, iconInfo.color);
    const summary = chat.activeTools
      .map((t) => {
        const d = t.error
          ? `: ${sanitizeDisplayText(t.error)}`
          : t.detail
            ? ` ${sanitizeDisplayText(t.detail)}`
            : '';
        return `${sanitizeDisplayText(t.name)}${d}`;
      })
      .join(' · ');
    canvas.drawText(summary, 18, stripY + 3, GUI_THEME.text, {
      maxWidth: w - 28,
    });
    bodyBottom = stripY - 2;
  } else if (chat.notice) {
    const stripH = 13;
    const stripY = bodyBottom - stripH;
    canvas.fillRoundedRect(4, stripY, w - 8, stripH, 2, GUI_THEME.yellowBg);
    canvas.strokeRoundedRect(4, stripY, w - 8, stripH, 2, GUI_THEME.yellow);
    canvas.drawText(
      sanitizeDisplayText(chat.notice).replace(/\n+/g, ' '),
      8,
      stripY + 3,
      GUI_THEME.yellow,
      { maxWidth: w - 16 },
    );
    bodyBottom = stripY - 2;
  }

  // Scrollable pixel message cards
  const bodyTop = 21;
  const bodyH = Math.max(12, bodyBottom - bodyTop);
  const cardGap = 3;
  const msgCardW = w - 14; // reserve space for pixel scrollbar

  const cards: BuiltMessageCard[] = [];
  for (const msg of chat.messages) {
    const built = buildMessageCard(msg, canvas, msgCardW);
    if (built) cards.push(built);
  }
  if (chat.streamingText.length > 0) {
    const streamCard = buildMessageCard(
      {
        id: '__streaming__',
        role: 'assistant',
        text: chat.streamingText,
        streaming: chat.status.type === 'busy',
      },
      canvas,
      msgCardW,
    );
    if (streamCard) cards.push(streamCard);
  }

  if (cards.length === 0) {
    const emptyText =
      chat.status.type === 'busy'
        ? 'Waiting for model response...'
        : 'No messages yet. Type a prompt below.';
    canvas.fillRoundedRect(6, bodyTop + 4, w - 12, 24, 2, GUI_THEME.bgElevated);
    canvas.strokeRoundedRect(
      6,
      bodyTop + 4,
      w - 12,
      24,
      2,
      GUI_THEME.borderMuted,
    );
    canvas.drawText(emptyText, 12, bodyTop + 13, GUI_THEME.textDim, {
      maxWidth: w - 24,
    });
  } else {
    let totalHeight = 0;
    for (let i = 0; i < cards.length; i++) {
      totalHeight += cards[i]!.heightPx;
      if (i > 0) totalHeight += cardGap;
    }

    const scrollPx = Math.max(0, chat.scrollOffset) * LINE_STEP_PX;
    const maxScrollPx = Math.max(0, totalHeight - bodyH);
    const effectiveScrollPx = Math.min(scrollPx, maxScrollPx);
    const startY =
      totalHeight <= bodyH
        ? bodyTop
        : bodyTop + bodyH - totalHeight + effectiveScrollPx;

    canvas.setClip(4, bodyTop, msgCardW + 1, bodyH);
    let curY = startY;
    for (const card of cards) {
      if (curY + card.heightPx >= bodyTop && curY < bodyTop + bodyH) {
        drawMessageCard(canvas, card, 4, curY, msgCardW, tick);
      }
      curY += card.heightPx + cardGap;
    }
    canvas.clearClip();

    if (totalHeight > bodyH) {
      // Convert pixel scroll offset into thumb position (0 = top, maxScrollPx = bottom).
      const topOffset = maxScrollPx - effectiveScrollPx;
      drawPixelScrollbar(
        canvas,
        w - 6,
        bodyTop,
        bodyH,
        totalHeight,
        bodyH,
        topOffset,
        GUI_THEME.scrollbarTrack,
        GUI_THEME.accent,
      );
    }
  }

  if (state.picker !== null) {
    renderPickerModal(state.picker, state, canvas);
  }
}
