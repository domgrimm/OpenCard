import type { FormField, FormOption } from '@opencode/client';
import { sanitizeDisplayText } from '../../ui/renderer.ts';
import type { FormPromptState } from '../../ui/types.ts';
import {
  applyFormKeyAction,
  formFieldAcceptsText,
  createFormPromptState,
  getVisibleFormFields,
} from '../../ui/views/form.ts';
import { computeListScrollOffset } from '../../ui/views/sessions.ts';
import {
  drawPixelScrollbar,
  drawTextInputBox,
  type PixelCanvas,
} from '../canvas.ts';
import { drawBottomSheet, drawHintBar } from '../chrome.ts';
import { GUI_LAYOUT, GUI_THEME } from '../types.ts';

export { applyFormKeyAction, createFormPromptState, formFieldAcceptsText, getVisibleFormFields };

function isSelectStringField(
  field: FormField,
): field is FormField & { type: 'string'; options: readonly FormOption[] } {
  return (
    field.type === 'string' &&
    Array.isArray(field.options) &&
    field.options.length > 0
  );
}

const SHEET_H = 124;
const ROW_H = 12;

function oneLine(text: string): string {
  return sanitizeDisplayText(text).replace(/\s*\n+\s*/g, ' ').trim();
}

interface OptionRow {
  readonly label: string;
  readonly checked: boolean;
}

function drawOptionRows(
  canvas: PixelCanvas,
  rows: readonly OptionRow[],
  optionIndex: number,
  scrollOffset: number,
  multiselect: boolean,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const maxRows = Math.max(1, Math.floor((h + 1) / (ROW_H + 1)));
  const count = rows.length;
  const offset = computeListScrollOffset(optionIndex, scrollOffset, count, maxRows);
  const rowW = count > maxRows ? w - 5 : w;

  for (let i = offset; i < Math.min(count, offset + maxRows); i++) {
    const row = rows[i];
    if (!row) continue;
    const ry = y + (i - offset) * (ROW_H + 1);
    const focused = i === optionIndex;
    if (focused) {
      canvas.fillRoundedRect(x, ry, rowW, ROW_H, 2, GUI_THEME.magentaBg);
    }
    const textY = ry + 2;
    if (i < 9) {
      canvas.drawText(String(i + 1), x + 3, textY, focused ? GUI_THEME.magenta : GUI_THEME.textDim);
    }
    const markX = x + 13;
    const markColor = row.checked ? GUI_THEME.magenta : GUI_THEME.textDim;
    if (multiselect) {
      canvas.strokeRect(markX, ry + 2, 7, 7, markColor);
      if (row.checked) {
        canvas.fillRect(markX + 2, ry + 4, 3, 3, GUI_THEME.magenta);
      }
    } else {
      canvas.drawText(row.checked ? '●' : '○', markX, textY, markColor);
    }
    canvas.drawText(row.label, markX + 11, textY, GUI_THEME.text, {
      maxWidth: Math.max(12, x + rowW - markX - 14),
    });
  }

  drawPixelScrollbar(
    canvas,
    x + w - 3,
    y,
    maxRows * (ROW_H + 1) - 1,
    count,
    maxRows,
    offset,
    GUI_THEME.scrollbarTrack,
    GUI_THEME.magenta,
    2,
  );
}

/** Render the `FormInfo` question as a magenta bottom sheet over the current screen. */
export function renderFormOverlay(
  formState: FormPromptState,
  canvas: PixelCanvas,
): void {
  const w = canvas.width;
  const top = drawBottomSheet(canvas, SHEET_H, GUI_THEME.magenta);
  const x = 5;
  const innerW = w - 10;
  const footerY = canvas.height - GUI_LAYOUT.hintBarH;

  const visible = getVisibleFormFields(formState.form, formState.values);
  const total = visible.length;
  const fieldIndex =
    total > 0 ? Math.max(0, Math.min(formState.fieldIndex, total - 1)) : 0;
  const field = visible[fieldIndex];
  const isLast = total === 0 || fieldIndex >= total - 1;
  const nextHint = { key: '⏎', label: isLast ? 'submit' : 'next' };
  const dismiss = { key: 'Esc', label: 'dismiss' };

  // Header: ? Question <form title> ........ N of M
  let y = top + 4;
  const heading = '? Question';
  canvas.drawText(heading, x, y, GUI_THEME.magenta);
  const stepText = total > 1 ? `${fieldIndex + 1} of ${total}` : '';
  const stepW = stepText ? canvas.measureText(stepText).width : 0;
  if (stepText) {
    canvas.drawText(stepText, x + innerW - stepW, y, GUI_THEME.textMuted);
  }
  const titleX = x + canvas.measureText(heading).advanceWidth + 6;
  canvas.drawText(oneLine(formState.form.title || ''), titleX, y, GUI_THEME.textMuted, {
    maxWidth: Math.max(12, x + innerW - stepW - 6 - titleX),
  });
  y += GUI_LAYOUT.lineStep + 2;

  if (!field) {
    canvas.drawText('No questions left to answer.', x, y, GUI_THEME.textMuted, { maxWidth: innerW });
    drawHintBar(canvas, [nextHint], dismiss, footerY);
    return;
  }

  // Question text: field title (+ * when required), up to 2 lines.
  const reqMark = 'required' in field && field.required ? ' *' : '';
  const question = `${oneLine(field.title || field.key)}${reqMark}`;
  const qLines = canvas.wrapTextToWidth(question, innerW).slice(0, 2);
  qLines.forEach((line, i) => {
    canvas.drawText(line, x, y + i * GUI_LAYOUT.lineStep, GUI_THEME.text, { maxWidth: innerW });
  });
  y += qLines.length * GUI_LAYOUT.lineStep + 3;

  const ctrlBottom = (formState.error ? footerY - 12 : footerY) - 3;
  const ctrlH = Math.max(ROW_H, ctrlBottom - y);
  let hints: { key: string; label: string }[];

  if (field.type === 'boolean') {
    const val = Boolean(formState.values[field.key] ?? field.default ?? false);
    drawOptionRows(
      canvas,
      [
        { label: 'Yes', checked: val },
        { label: 'No', checked: !val },
      ],
      val ? 0 : 1,
      0,
      false,
      x,
      y,
      innerW,
      ctrlH,
    );
    hints = [{ key: 'y/n', label: 'answer' }, nextHint];
  } else if (isSelectStringField(field)) {
    const selected =
      typeof formState.values[field.key] === 'string'
        ? (formState.values[field.key] as string)
        : (field.options[formState.optionIndex]?.value ?? '');
    drawOptionRows(
      canvas,
      field.options.map((opt) => ({ label: oneLine(opt.label), checked: opt.value === selected })),
      formState.optionIndex,
      formState.optionScrollOffset,
      false,
      x,
      y,
      innerW,
      ctrlH,
    );
    hints = [{ key: `1-${Math.min(9, field.options.length)}`, label: 'pick' }, nextHint];
  } else if (field.type === 'multiselect') {
    const raw = formState.values[field.key];
    const selectedSet = new Set(Array.isArray(raw) ? raw : []);
    drawOptionRows(
      canvas,
      field.options.map((opt) => ({ label: oneLine(opt.label), checked: selectedSet.has(opt.value) })),
      formState.optionIndex,
      formState.optionScrollOffset,
      true,
      x,
      y,
      innerW,
      ctrlH,
    );
    hints = [{ key: 'Spc', label: 'toggle' }, nextHint];
  } else if (field.type === 'external') {
    canvas.drawText(sanitizeDisplayText(field.url), x, y, GUI_THEME.accent, { maxWidth: innerW });
    canvas.drawText('Open this link on another device.', x, y + GUI_LAYOUT.lineStep + 1, GUI_THEME.textMuted, {
      maxWidth: innerW,
    });
    hints = [nextHint];
  } else {
    const placeholder =
      field.type === 'string'
        ? field.placeholder
        : field.type === 'integer'
          ? 'Type a whole number'
          : 'Type a number';
    drawTextInputBox(
      canvas,
      { x, y, w: innerW, h: 14 },
      {
        text: formState.editingText,
        cursor: formState.editingCursor,
        focused: true,
        fillColor: GUI_THEME.bgInput,
        borderColor: GUI_THEME.border,
        focusBorderColor: GUI_THEME.borderFocus,
        textColor: GUI_THEME.text,
        placeholderColor: GUI_THEME.textDim,
        cursorColor: GUI_THEME.accent,
        prefix: '› ',
        prefixColor: GUI_THEME.accent,
        placeholder,
      },
    );
    if (field.type === 'number' || field.type === 'integer') {
      const bounds: string[] = [];
      if (typeof field.minimum === 'number') bounds.push(`min ${field.minimum}`);
      if (typeof field.maximum === 'number') bounds.push(`max ${field.maximum}`);
      if (bounds.length > 0) {
        canvas.drawText(bounds.join(' · '), x + 2, y + 17, GUI_THEME.textDim, { maxWidth: innerW - 4 });
      }
    }
    hints = [nextHint, { key: 'Tab', label: 'skip' }];
  }

  if (formState.submitting) {
    canvas.fillRect(x, footerY - 12, innerW, 11, GUI_THEME.bgElevated);
    canvas.drawText('◐ Sending your answer…', x, footerY - 11, GUI_THEME.accent, { maxWidth: innerW });
  } else if (formState.error) {
    canvas.drawText(`✗ ${oneLine(formState.error)}`, x, footerY - 11, GUI_THEME.red, { maxWidth: innerW });
  }

  drawHintBar(canvas, hints, dismiss, footerY);
}
