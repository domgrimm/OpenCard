import type { PixelCanvas } from '../canvas.ts';
import { drawHintBar, drawStatusBarFrame, STATUS_TEXT_Y } from '../chrome.ts';
import { GUI_THEME, type GuiState } from '../types.ts';

// shortcut: placeholder overlay so routing works; replaced by the Work-screens session.
/** Render the full-screen keys overlay opened with `?` / Alt+?. */
export function renderHelpOverlay(_state: GuiState, canvas: PixelCanvas): void {
  canvas.clear(GUI_THEME.bg);
  drawStatusBarFrame(canvas);
  canvas.drawText('Keys', 4, STATUS_TEXT_Y, GUI_THEME.text);
  drawHintBar(canvas, [], { key: 'Esc', label: 'close' });
}
