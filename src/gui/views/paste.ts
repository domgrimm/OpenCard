import { sanitizeDisplayText } from '../../ui/renderer.ts';
import { TEXT_CELL_WIDTH, type PixelCanvas } from '../canvas.ts';
import { drawHintBar, drawStatusBarFrame, STATUS_TEXT_Y } from '../chrome.ts';
import { GUI_THEME, type PasteReceived, type PasteViewState } from '../types.ts';

const X = 6;
const LABEL_W = 36;
const CODE_GROUPS_PER_LINE = 7;
const CODE_MAX_LINES = 3;

/** `m:ss` for countdowns and "ago" labels. */
export function formatPasteClock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Split a pairing code into groups of 4, `CODE_GROUPS_PER_LINE` per line (max 3 lines). */
export function formatPasteCodeLines(code: string): string[] {
  const groups = code.match(/.{1,4}/g) ?? [];
  const lines: string[] = [];
  for (let i = 0; i < groups.length; i += CODE_GROUPS_PER_LINE) {
    lines.push(groups.slice(i, i + CODE_GROUPS_PER_LINE).join(' '));
  }
  if (lines.length > CODE_MAX_LINES) {
    const kept = lines.slice(0, CODE_MAX_LINES);
    kept[CODE_MAX_LINES - 1] = `${kept[CODE_MAX_LINES - 1]!.slice(0, -1)}…`;
    return kept;
  }
  return lines;
}

/** Short visitor label: `.23` when on the bridge's /24, else the full IP. */
export function formatPasteVisitor(ip: string, bridgeHost: string): string {
  const a = ip.split('.');
  const b = bridgeHost.split('.');
  if (a.length === 4 && b.length === 4 && a.slice(0, 3).join('.') === b.slice(0, 3).join('.')) {
    return `.${a[3]}`;
  }
  return ip;
}

/**
 * Resolve what the confirm screen will pair with: a loopback link keeps the
 * server the user already entered (the link was only valid on the host itself).
 */
export function buildPasteReceived(
  payload: { sender: string; code: string; origin?: string; host?: string; loopback: boolean },
  enteredBaseUrl: string,
  receivedAt: number,
): PasteReceived {
  const keepEntered = payload.loopback || !payload.origin;
  return {
    sender: payload.sender,
    server: keepEntered ? enteredBaseUrl.trim() : payload.origin!,
    code: payload.code,
    ...(payload.loopback && payload.host ? { linkHost: payload.host } : {}),
    receivedAt,
  };
}

/** Keep the end of `text` (the domain that matters) and elide the start. */
export function truncateStart(canvas: PixelCanvas, text: string, maxWidth: number): string {
  if (canvas.measureText(text).width <= maxWidth) return text;
  const chars = Array.from(text);
  const keep = Math.max(1, Math.floor((maxWidth + 1) / TEXT_CELL_WIDTH) - 1);
  return `…${chars.slice(-keep).join('')}`;
}

function drawStatus(canvas: PixelCanvas, right: string, rightColor: number): void {
  drawStatusBarFrame(canvas);
  canvas.drawText('‹', 4, STATUS_TEXT_Y, GUI_THEME.textMuted);
  canvas.drawText('Paste from other device', 14, STATUS_TEXT_Y, GUI_THEME.text);
  const w = canvas.measureText(right).width;
  canvas.drawText(right, canvas.width - 4 - w, STATUS_TEXT_Y, rightColor);
}

/** Icon + text row (icon in the 11px left gutter). */
function drawIconRow(
  canvas: PixelCanvas,
  y: number,
  icon: string,
  iconColor: number,
  text: string,
  textColor: number,
  maxWidth?: number,
): void {
  canvas.drawText(icon, X, y, iconColor);
  canvas.drawText(text, X + 11, y, textColor, maxWidth !== undefined ? { maxWidth } : undefined);
}

function drawUrlBox(canvas: PixelCanvas, y: number, url: string): void {
  const w = canvas.width - X * 2;
  canvas.fillRoundedRect(X, y, w, 22, 2, GUI_THEME.bgInput);
  canvas.strokeRoundedRect(X, y, w, 22, 2, GUI_THEME.accent);
  const m = /^(https?:\/\/)(.*\/)([^/]*)$/.exec(url);
  const [scheme, middle, token] = m ? [m[1]!, m[2]!, m[3]!] : ['', url, ''];
  const ty = y + 8;
  let x = X + 7;
  const limit = X + w - 7;
  x += canvas.drawText(scheme, x, ty, GUI_THEME.textDim) + (scheme ? 1 : 0);
  const tokenW = canvas.measureText(token).width;
  x += canvas.drawText(middle, x, ty, GUI_THEME.text, { maxWidth: limit - x - tokenW - 1 }) + 1;
  canvas.drawText(token, x, ty, GUI_THEME.accent, { maxWidth: limit - x });
}

function renderWaiting(paste: PasteViewState, canvas: PixelCanvas, nowMs: number): void {
  const remaining = (paste.expiresAt ?? nowMs) - nowMs;
  drawStatus(canvas, paste.url ? `closes ${formatPasteClock(remaining)}` : 'starting', GUI_THEME.textMuted);
  const maxW = canvas.width - X * 2;
  canvas.drawText('On a phone or laptop on this network, open:', X, 20, GUI_THEME.textMuted, { maxWidth: maxW });
  drawUrlBox(canvas, 33, paste.url ?? '');
  canvas.drawText('Paste the link from `opencode pair` there.', X, 60, GUI_THEME.textDim, { maxWidth: maxW });
  canvas.drawLine(X, 75, canvas.width - X - 1, 75, GUI_THEME.borderMuted);

  const spin = Math.floor(nowMs / 1000) % 2 === 0 ? '◐' : '○';
  drawIconRow(canvas, 83, spin, GUI_THEME.accent, 'Waiting for a paste', GUI_THEME.text);
  if (paste.visitedBy) {
    const label = sanitizeDisplayText(`opened by ${paste.visitedBy}`);
    const lw = Math.min(canvas.measureText(label).width, 150);
    canvas.drawText(label, canvas.width - X - lw, 83, GUI_THEME.textMuted, { maxWidth: 150 });
  }
  let y = 97;
  if (!paste.encrypted) {
    drawIconRow(canvas, y, '▲', GUI_THEME.yellow, 'Plain HTTP on Wi-Fi. Trusted networks only.', GUI_THEME.yellow, maxW - 11);
    y += 14;
  }
  drawIconRow(canvas, y, '·', GUI_THEME.textDim, 'Works once. You confirm here before pairing.', GUI_THEME.textDim, maxW - 11);
  drawHintBar(canvas, [{ key: 'Alt n', label: 'new address' }], { key: 'Esc', label: 'stop & type instead' });
}

function renderError(paste: PasteViewState, canvas: PixelCanvas): void {
  drawStatus(canvas, 'closed', GUI_THEME.textDim);
  const maxW = canvas.width - X * 2 - 11;
  const lines = canvas.wrapTextToWidth(sanitizeDisplayText(paste.error ?? 'Bridge closed.'), maxW).slice(0, 4);
  lines.forEach((line, i) => {
    if (i === 0) canvas.drawText('✗', X, 20, GUI_THEME.red);
    canvas.drawText(line, X + 11, 20 + i * 10, GUI_THEME.red);
  });
  canvas.drawText('Press Alt n for a new address, or Esc to type it.', X, 30 + lines.length * 10, GUI_THEME.textDim, {
    maxWidth: canvas.width - X * 2,
  });
  drawHintBar(canvas, [{ key: 'Alt n', label: 'new address' }], { key: 'Esc', label: 'back' });
}

function renderConfirm(received: PasteReceived, canvas: PixelCanvas, nowMs: number): void {
  drawStatus(canvas, 'closed', GUI_THEME.textDim);
  const right = X + (canvas.width - X * 2);
  const ago = `${formatPasteClock(nowMs - received.receivedAt)} ago`;
  const agoW = canvas.measureText(ago).width;
  canvas.drawText('✓', X, 20, GUI_THEME.green);
  canvas.drawText(sanitizeDisplayText(`Received from ${received.sender}`), X + 11, 20, GUI_THEME.text, {
    maxWidth: right - agoW - 6 - (X + 11),
  });
  canvas.drawText(ago, right - agoW, 20, GUI_THEME.textMuted);

  const vx = X + LABEL_W + 6;
  canvas.drawText('Server', X, 36, GUI_THEME.textMuted);
  const server = sanitizeDisplayText(received.server.replace(/^http:\/\//, ''));
  if (server) {
    const note = received.linkHost ? sanitizeDisplayText(`· link said ${received.linkHost}`) : '';
    const noteW = note ? Math.min(canvas.measureText(note).width, 130) : 0;
    const sw = canvas.drawText(
      truncateStart(canvas, server, right - vx - (note ? noteW + 6 : 0)),
      vx,
      36,
      GUI_THEME.text,
    );
    if (note) canvas.drawText(note, vx + sw + 6, 36, GUI_THEME.textDim, { maxWidth: 130 });
  } else {
    canvas.drawText('none yet. Press e to enter it.', vx, 36, GUI_THEME.yellow, { maxWidth: right - vx });
  }

  canvas.drawText('Code', X, 50, GUI_THEME.textMuted);
  const lines = formatPasteCodeLines(received.code);
  lines.forEach((line, i) => {
    const y = 50 + i * 12;
    const w = canvas.drawText(line, vx, y, GUI_THEME.text);
    if (i === lines.length - 1) {
      canvas.drawText(`${received.code.length} chars`, vx + w + 12, y, GUI_THEME.textDim, {
        maxWidth: Math.max(0, right - (vx + w + 12)),
      });
    }
  });

  const divY = 50 + lines.length * 12 + 5;
  canvas.drawLine(X, divY, canvas.width - X - 1, divY, GUI_THEME.borderMuted);
  canvas.drawText('Pair with this server?', X, divY + 8, GUI_THEME.text);
  canvas.drawText('Not what you sent? Press n and nothing is used.', X, divY + 22, GUI_THEME.textDim, {
    maxWidth: canvas.width - X * 2,
  });
  drawHintBar(
    canvas,
    [
      { key: '⏎', label: 'pair', tone: 'accent' },
      { key: 'e', label: 'edit' },
      { key: 'n', label: 'discard' },
    ],
    { key: 'Esc', label: 'back' },
  );
}

/** Render the "Paste from other device" waiting / confirm / error screens. */
export function renderPasteView(
  paste: PasteViewState,
  canvas: PixelCanvas,
  nowMs: number = Date.now(),
): void {
  canvas.clear(GUI_THEME.bg);
  if (paste.phase === 'confirm' && paste.received) {
    renderConfirm(paste.received, canvas, nowMs);
  } else if (paste.phase === 'error') {
    renderError(paste, canvas);
  } else {
    renderWaiting(paste, canvas, nowMs);
  }
}
