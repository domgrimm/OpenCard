import type { PixelCanvas } from '../canvas.ts';
import { drawHintBar, drawStatusBarFrame, STATUS_TEXT_Y } from '../chrome.ts';
import { GUI_THEME, type PasteViewState } from '../types.ts';

// shortcut: placeholder screen so routing works; replaced by the paste-bridge session.
/** Render the "Paste from other device" waiting / confirm screens. */
export function renderPasteView(paste: PasteViewState, canvas: PixelCanvas): void {
  canvas.clear(GUI_THEME.bg);
  drawStatusBarFrame(canvas);
  canvas.drawText('Paste from other device', 4, STATUS_TEXT_Y, GUI_THEME.text);
  if (paste.url) {
    canvas.drawText(paste.url, 6, 24, GUI_THEME.text, { maxWidth: canvas.width - 12 });
  }
  drawHintBar(canvas, [], { key: 'Esc', label: 'back' });
}
