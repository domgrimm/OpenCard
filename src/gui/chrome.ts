import { FONT_HEIGHT } from './font.ts';
import type { PixelCanvas } from './canvas.ts';
import { GUI_LAYOUT, GUI_THEME } from './types.ts';

/** Keycap colour roles: default (grey), accent (primary action), warn (needs you). */
export type KeycapTone = 'default' | 'accent' | 'warn';

export interface KeyHint {
  readonly key: string;
  readonly label: string;
  readonly tone?: KeycapTone;
}

function keycapColors(tone: KeycapTone): { fill: number; text: number } {
  switch (tone) {
    case 'accent':
      return { fill: GUI_THEME.accent, text: GUI_THEME.accentText };
    case 'warn':
      return { fill: GUI_THEME.yellow, text: GUI_THEME.bg };
    default:
      return { fill: GUI_THEME.textMuted, text: GUI_THEME.bg };
  }
}

/** Width in px of a keycap for `key`. */
export function measureKeycap(canvas: PixelCanvas, key: string): number {
  return canvas.measureText(key).width + 4;
}

/** Draw an inverse keycap (9px tall) at `(x, y)`; returns its width. */
export function drawKeycap(
  canvas: PixelCanvas,
  x: number,
  y: number,
  key: string,
  tone: KeycapTone = 'default',
): number {
  const w = measureKeycap(canvas, key);
  const { fill, text } = keycapColors(tone);
  canvas.fillRect(x, y, w, GUI_LAYOUT.keycapH, fill);
  canvas.drawText(key, x + 2, y + 1, text);
  return w;
}

/** Width in px of a keycap + label pair. */
export function measureKeyHint(canvas: PixelCanvas, hint: KeyHint): number {
  return measureKeycap(canvas, hint.key) + 3 + canvas.measureText(hint.label).width;
}

/** Draw keycap + label at `(x, y)` (y = keycap top); returns total width. */
export function drawKeyHint(
  canvas: PixelCanvas,
  x: number,
  y: number,
  hint: KeyHint,
  labelColor: number = GUI_THEME.textMuted,
): number {
  const kw = drawKeycap(canvas, x, y, hint.key, hint.tone);
  canvas.drawText(hint.label, x + kw + 3, y + 1, labelColor);
  return measureKeyHint(canvas, hint);
}

/**
 * Bottom hint bar: `hints` left to right, `right` pinned to the right edge
 * (Esc by convention). Hints that would overlap are dropped from the end.
 */
export function drawHintBar(
  canvas: PixelCanvas,
  hints: readonly KeyHint[],
  right?: KeyHint,
  y: number = canvas.height - GUI_LAYOUT.hintBarH,
): void {
  const w = canvas.width;
  canvas.fillRect(0, y, w, GUI_LAYOUT.hintBarH, GUI_THEME.bgHeader);
  canvas.drawLine(0, y, w - 1, y, GUI_THEME.borderMuted);
  const capY = y + 2;
  let limit = w - 4;
  if (right) {
    const rw = measureKeyHint(canvas, right);
    limit = w - 4 - rw - 8;
    drawKeyHint(canvas, w - 4 - rw, capY, right);
  }
  let x = 4;
  for (const hint of hints) {
    const hw = measureKeyHint(canvas, hint);
    if (x + hw > limit) {
      break;
    }
    drawKeyHint(canvas, x, capY, hint);
    x += hw + 8;
  }
}

/** Fill the top status bar background + divider; returns the body top y. */
export function drawStatusBarFrame(canvas: PixelCanvas): number {
  const h = GUI_LAYOUT.statusBarH;
  canvas.fillRect(0, 0, canvas.width, h - 1, GUI_THEME.bgHeader);
  canvas.drawLine(0, h - 1, canvas.width - 1, h - 1, GUI_THEME.border);
  return h;
}

/** Baseline y for one line of text inside the status bar. */
export const STATUS_TEXT_Y = Math.floor((GUI_LAYOUT.statusBarH - 1 - FONT_HEIGHT) / 2);

/**
 * Right-aligned state chip (e.g. RUN 0:42) ending at `rightX`; returns the
 * chip's left x so callers can keep laying out leftwards.
 */
export function drawStateChip(
  canvas: PixelCanvas,
  rightX: number,
  y: number,
  text: string,
  fg: number,
  bg: number,
): number {
  const w = canvas.measureText(text).width + 6;
  const x = rightX - w;
  canvas.fillRect(x, y, w, GUI_LAYOUT.keycapH, bg);
  canvas.drawText(text, x + 3, y + 1, fg);
  return x;
}

/** Selected list row: bgSelected fill with a 2px accent bar on the left. */
export function drawSelectedRow(
  canvas: PixelCanvas,
  x: number,
  y: number,
  w: number,
  h: number,
  barColor: number = GUI_THEME.accent,
  fill: number = GUI_THEME.bgSelected,
): void {
  canvas.fillRect(x, y, w, h, fill);
  canvas.fillRect(x, y, 2, h, barColor);
}

/**
 * Dim the frame and draw a bottom sheet `height` px tall with a 1px top
 * border in `accent`; returns the sheet's top y.
 */
export function drawBottomSheet(
  canvas: PixelCanvas,
  height: number,
  accent: number,
): number {
  const w = canvas.width;
  const top = canvas.height - height;
  canvas.fillRect(0, 0, w, canvas.height, GUI_THEME.bgOverlay);
  canvas.fillRoundedRect(0, top, w, height + 3, 3, GUI_THEME.bgElevated);
  canvas.drawLine(2, top, w - 3, top, accent);
  return top;
}
