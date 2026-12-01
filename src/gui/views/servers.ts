import { sanitizeDisplayText } from '../../ui/renderer.ts';
import type { PixelCanvas } from '../canvas.ts';
import { drawHintBar, drawSelectedRow, drawStatusBarFrame, STATUS_TEXT_Y } from '../chrome.ts';
import { GUI_THEME, type GuiState } from '../types.ts';

// shortcut: placeholder list so routing works; replaced by the Connect-flow session.
/** Render the 320x170 saved-servers list (boot screen). */
export function renderServersView(state: GuiState, canvas: PixelCanvas): void {
  canvas.clear(GUI_THEME.bg);
  const top = drawStatusBarFrame(canvas);
  canvas.drawText('OpenCard', 4, STATUS_TEXT_Y, GUI_THEME.accent);
  const profiles = state.connect.profiles;
  const selected = state.connect.selectedProfileIndex;
  const maxRows = Math.floor((canvas.height - 13 - top - 4) / 14);
  profiles.slice(0, maxRows).forEach((p, i) => {
    const y = top + 4 + i * 14;
    if (i === selected) {
      drawSelectedRow(canvas, 0, y - 2, canvas.width, 12);
    }
    canvas.drawText(sanitizeDisplayText(p.name), 6, y, GUI_THEME.text);
  });
  drawHintBar(
    canvas,
    [
      { key: '⏎', label: 'connect' },
      { key: '+', label: 'add' },
    ],
    { key: '?', label: 'keys' },
  );
}
