import { sanitizeDisplayText } from '../../ui/renderer.ts';
import type { PermissionPromptState } from '../../ui/types.ts';
import { getPermissionDecisionForAction } from '../../ui/views/permission.ts';
import {
  drawButtonChip,
  drawModalShell,
  type PixelCanvas,
} from '../canvas.ts';
import { GUI_THEME } from '../types.ts';

export { getPermissionDecisionForAction };

/** Render a crisp 320x170 modal dialog overlay for `PermissionRequest`. */
export function renderPermissionOverlay(
  permission: PermissionPromptState,
  canvas: PixelCanvas,
): void {
  const modalW = Math.min(292, canvas.width - 16);
  const modalH = Math.min(124, canvas.height - 22);
  const modalX = Math.floor((canvas.width - modalW) / 2);
  const modalY = Math.floor((canvas.height - modalH) / 2);

  const countLabel =
    permission.pendingCount && permission.pendingCount > 1
      ? `${permission.pendingCount} pending`
      : undefined;

  const contentTop = drawModalShell(
    canvas,
    { x: modalX, y: modalY, w: modalW, h: modalH },
    {
      title: 'PERMISSION REQUIRED',
      overlayColor: GUI_THEME.bgOverlay,
      bgColor: GUI_THEME.bgElevated,
      headerColor: GUI_THEME.yellowBg,
      borderColor: GUI_THEME.yellow,
      titleColor: GUI_THEME.yellow,
      rightLabel: countLabel,
      rightLabelColor: GUI_THEME.text,
      headerHeight: 17,
    },
  );

  const req = permission.request;
  const innerX = modalX + 8;
  const innerW = modalW - 16;

  // Action pill
  const actionText = sanitizeDisplayText(req.action || 'allow').replace(
    /\n+/g,
    ' ',
  );
  const pillW = Math.min(
    innerW,
    Math.max(36, canvas.measureText(actionText).width + 12),
  );
  canvas.fillRoundedRect(innerX, contentTop + 4, pillW, 13, 2, GUI_THEME.bgSelected);
  canvas.strokeRoundedRect(
    innerX,
    contentTop + 4,
    pillW,
    13,
    2,
    GUI_THEME.borderFocus,
  );
  canvas.drawIcon('lock', innerX + 4, contentTop + 7, GUI_THEME.accent);
  canvas.drawText(actionText, innerX + 14, contentTop + 7, GUI_THEME.text, {
    maxWidth: Math.max(8, pillW - 18),
  });

  // Resources + message wrapped cleanly
  const resourceText = sanitizeDisplayText(req.resources.join(', ')).replace(
    /\n+/g,
    ' ',
  );
  const messageText = req.message
    ? sanitizeDisplayText(req.message).replace(/\n+/g, ' ')
    : '';
  const bodyLines: string[] = [];
  if (resourceText.length > 0) {
    bodyLines.push(...canvas.wrapTextToWidth(resourceText, innerW));
  }
  if (messageText.length > 0 && messageText !== resourceText) {
    bodyLines.push(...canvas.wrapTextToWidth(messageText, innerW));
  }

  let lineY = contentTop + 21;
  const maxBodyY = modalY + modalH - 34;
  canvas.setClip(innerX, lineY, innerW, Math.max(0, maxBodyY - lineY));
  for (let i = 0; i < bodyLines.length && lineY + 7 <= maxBodyY; i++) {
    const color = i === 0 && resourceText ? GUI_THEME.text : GUI_THEME.textMuted;
    canvas.drawText(bodyLines[i] ?? '', innerX, lineY, color, {
      maxWidth: innerW,
    });
    lineY += 9;
  }
  canvas.clearClip();

  const footerY = modalY + modalH - 24;
  if (permission.submitting) {
    canvas.drawText(
      'Submitting permission reply...',
      innerX,
      footerY + 4,
      GUI_THEME.accent,
      { maxWidth: innerW },
    );
    return;
  }

  if (permission.error) {
    canvas.drawText(
      `Err: ${sanitizeDisplayText(permission.error)}`,
      innerX,
      footerY - 10,
      GUI_THEME.red,
      { maxWidth: innerW },
    );
  }

  const sel = permission.selectedOption ?? 0;
  const gap = 6;
  const btnW = Math.floor((innerW - gap * 2) / 3);
  const btnH = 17;

  drawButtonChip(
    canvas,
    { x: innerX, y: footerY, w: btnW, h: btnH },
    '[y]Allow Once',
    {
      fillColor: sel === 0 ? GUI_THEME.green : GUI_THEME.greenBg,
      borderColor: sel === 0 ? GUI_THEME.text : GUI_THEME.green,
      textColor: sel === 0 ? GUI_THEME.accentText : GUI_THEME.green,
    },
  );
  drawButtonChip(
    canvas,
    { x: innerX + btnW + gap, y: footerY, w: btnW, h: btnH },
    '[a]Always',
    {
      fillColor: sel === 1 ? GUI_THEME.accent : GUI_THEME.bgInput,
      borderColor: sel === 1 ? GUI_THEME.text : GUI_THEME.accent,
      textColor: sel === 1 ? GUI_THEME.accentText : GUI_THEME.accent,
    },
  );
  drawButtonChip(
    canvas,
    { x: innerX + (btnW + gap) * 2, y: footerY, w: btnW, h: btnH },
    '[n]Reject',
    {
      fillColor: sel === 2 ? GUI_THEME.red : GUI_THEME.redBg,
      borderColor: sel === 2 ? GUI_THEME.text : GUI_THEME.red,
      textColor: sel === 2 ? GUI_THEME.accentText : GUI_THEME.red,
    },
  );
}
