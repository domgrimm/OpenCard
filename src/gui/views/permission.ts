import { sanitizeDisplayText } from '../../ui/renderer.ts';
import type { PermissionPromptState } from '../../ui/types.ts';
import { getPermissionDecisionForAction } from '../../ui/views/permission.ts';
import type { PixelCanvas } from '../canvas.ts';
import { drawBottomSheet, drawHintBar, drawKeycap } from '../chrome.ts';
import { GUI_LAYOUT, GUI_THEME } from '../types.ts';

export { getPermissionDecisionForAction };

/** Height of the permission bottom sheet; the transcript stays visible above it. */
export const PERMISSION_SHEET_H = 114;

function oneLine(text: string): string {
  return sanitizeDisplayText(text).replace(/\s*\n+\s*/g, ' ').trim();
}

/** Render the `PermissionRequest` as an amber bottom sheet over the current screen. */
export function renderPermissionOverlay(
  permission: PermissionPromptState,
  canvas: PixelCanvas,
): void {
  const w = canvas.width;
  const top = drawBottomSheet(canvas, PERMISSION_SHEET_H, GUI_THEME.yellow);
  const x = 5;
  const innerW = w - 10;
  const req = permission.request;

  // Header: ▲ Permission <action> ........ 1 of N
  let y = top + 4;
  const heading = '▲ Permission';
  canvas.drawText(heading, x, y, GUI_THEME.yellow);
  const pending = permission.pendingCount ?? 1;
  const countText = pending > 1 ? `1 of ${pending}` : '';
  const countW = countText ? canvas.measureText(countText).width : 0;
  if (countText) {
    canvas.drawText(countText, x + innerW - countW, y, GUI_THEME.textMuted);
  }
  const actionX = x + canvas.measureText(heading).advanceWidth + 6;
  canvas.drawText(oneLine(req.action || 'allow'), actionX, y, GUI_THEME.text, {
    maxWidth: Math.max(12, x + innerW - countW - 6 - actionX),
  });

  // Optional message line, then the resource box (up to 2 lines).
  y += GUI_LAYOUT.lineStep + 1;
  const resources = oneLine(req.resources.join(', '));
  const rawMessage = req.message ? oneLine(req.message) : '';
  const message = rawMessage === resources ? '' : rawMessage;
  if (message) {
    canvas.drawText(message, x, y, GUI_THEME.textMuted, { maxWidth: innerW });
    y += GUI_LAYOUT.lineStep + 1;
  }
  if (resources) {
    // Never hide part of what is being approved without saying so.
    const optionsH = 3 * 13;
    const room = canvas.height - GUI_LAYOUT.hintBarH - 12 - optionsH - 3 - y;
    const maxLines = Math.max(1, Math.floor((room - 4) / GUI_LAYOUT.lineStep));
    const all = canvas.wrapTextToWidth(resources, innerW - 8);
    const hidden = Math.max(0, all.length - maxLines);
    const lines = all.slice(0, maxLines);
    const boxH = lines.length * GUI_LAYOUT.lineStep + 4;
    canvas.fillRoundedRect(x, y, innerW, boxH, 2, GUI_THEME.bg);
    canvas.strokeRoundedRect(x, y, innerW, boxH, 2, hidden > 0 ? GUI_THEME.yellow : GUI_THEME.border);
    const marker = hidden > 0 ? `\u2026+${hidden} more` : '';
    const markerW = marker ? canvas.measureText(marker).advanceWidth : 0;
    lines.forEach((line, i) => {
      const isLastShown = i === lines.length - 1 && hidden > 0;
      const ly = y + 3 + i * GUI_LAYOUT.lineStep;
      canvas.drawText(line, x + 4, ly, GUI_THEME.text, {
        maxWidth: innerW - 8 - (isLastShown ? markerW + 2 : 0),
      });
      if (isLastShown) {
        canvas.drawText(marker, x + innerW - 4 - markerW, ly, GUI_THEME.yellow);
      }
    });
    y += boxH + 3;
  }

  const footerY = canvas.height - GUI_LAYOUT.hintBarH;
  if (permission.submitting) {
    canvas.drawText('◐ Sending your reply…', x, y + 2, GUI_THEME.accent, {
      maxWidth: innerW,
    });
  } else {
    const sel = permission.selectedOption ?? 0;
    const save = req.save && req.save.length > 0 ? oneLine(req.save.join(', ')) : '';
    const options: readonly { key: string; label: string; detail?: string }[] = [
      { key: 'y', label: 'Allow once' },
      { key: 'a', label: 'Always allow', detail: save || undefined },
      { key: 'n', label: 'Reject' },
    ];
    const rowH = 12;
    options.forEach((opt, i) => {
      const ry = y + i * (rowH + 1);
      const selected = i === sel;
      if (selected) {
        const fill = i === 2 ? GUI_THEME.redBg : GUI_THEME.yellowBg;
        canvas.fillRoundedRect(x, ry, innerW, rowH, 2, fill);
      }
      const capW = drawKeycap(canvas, x + 3, ry + 1, opt.key, selected ? 'warn' : 'default');
      const labelX = x + 3 + capW + 6;
      canvas.drawText(opt.label, labelX, ry + 2, GUI_THEME.text);
      if (opt.detail) {
        const detailX = labelX + canvas.measureText(opt.label).advanceWidth + 6;
        canvas.drawText(opt.detail, detailX, ry + 2, GUI_THEME.textMuted, {
          maxWidth: Math.max(6, x + innerW - 3 - detailX),
        });
      }
    });
  }

  if (permission.error) {
    canvas.drawText(`✗ ${oneLine(permission.error)}`, x, footerY - 10, GUI_THEME.red, {
      maxWidth: innerW,
    });
  }

  drawHintBar(
    canvas,
    [
      { key: '↑↓', label: 'choose' },
      { key: '⏎', label: 'confirm' },
    ],
    { key: 'Esc', label: 'stop run' },
    footerY,
  );
}
