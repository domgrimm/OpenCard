import type { FormField, FormOption } from '@opencode/client';
import { sanitizeDisplayText } from '../../ui/renderer.ts';
import type { FormPromptState } from '../../ui/types.ts';
import {
  applyFormKeyAction,
  createFormPromptState,
  getVisibleFormFields,
} from '../../ui/views/form.ts';
import { computeListScrollOffset } from '../../ui/views/sessions.ts';
import {
  drawModalShell,
  drawPixelScrollbar,
  drawTextInputBox,
  type PixelCanvas,
} from '../canvas.ts';
import { GUI_THEME } from '../types.ts';

export { applyFormKeyAction, createFormPromptState, getVisibleFormFields };

function isSelectStringField(
  field: FormField,
): field is FormField & { type: 'string'; options: readonly FormOption[] } {
  return (
    field.type === 'string' &&
    Array.isArray(field.options) &&
    field.options.length > 0
  );
}

function fieldTypeTag(field: FormField): string {
  if (field.type === 'boolean') return 'bool';
  if (field.type === 'multiselect') return 'multi';
  if (field.type === 'number' || field.type === 'integer') return 'num';
  if (field.type === 'external') return 'link';
  if (isSelectStringField(field)) return 'select';
  return 'text';
}

function drawOptionRows(
  canvas: PixelCanvas,
  options: readonly FormOption[],
  optionIndex: number,
  scrollOffset: number,
  selectedValues: ReadonlySet<string>,
  multiselect: boolean,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const rowH = 15;
  const maxRows = Math.max(1, Math.floor(h / rowH));
  const count = options.length;
  const offset = computeListScrollOffset(optionIndex, scrollOffset, count, maxRows);
  const needsScroll = count > maxRows;
  const rowW = needsScroll ? w - 6 : w;

  for (let i = offset; i < Math.min(count, offset + maxRows); i++) {
    const opt = options[i];
    if (!opt) continue;
    const ry = y + (i - offset) * rowH;
    const focused = i === optionIndex;
    const checked = selectedValues.has(opt.value);

    canvas.fillRoundedRect(
      x,
      ry,
      rowW,
      rowH - 2,
      2,
      focused ? GUI_THEME.bgSelected : GUI_THEME.bgInput,
    );
    canvas.strokeRoundedRect(
      x,
      ry,
      rowW,
      rowH - 2,
      2,
      focused ? GUI_THEME.borderFocus : GUI_THEME.borderMuted,
    );

    const boxX = x + 4;
    const boxY = ry + 3;
    if (multiselect) {
      canvas.strokeRect(
        boxX,
        boxY,
        7,
        7,
        checked ? GUI_THEME.green : GUI_THEME.textMuted,
      );
      if (checked) {
        canvas.drawIcon('check', boxX, boxY, GUI_THEME.green);
      }
    } else {
      canvas.drawText(
        checked ? '●' : '○',
        boxX,
        boxY,
        checked ? GUI_THEME.accent : GUI_THEME.textMuted,
      );
    }

    const numPrefix = i < 9 ? `${i + 1}. ` : '';
    const label = sanitizeDisplayText(opt.label).replace(/\n+/g, ' ');
    canvas.drawText(`${numPrefix}${label}`, boxX + 11, boxY, GUI_THEME.text, {
      maxWidth: Math.max(12, rowW - 18),
    });
  }

  drawPixelScrollbar(
    canvas,
    x + w - 4,
    y,
    maxRows * rowH - 2,
    count,
    maxRows,
    offset,
    GUI_THEME.scrollbarTrack,
    GUI_THEME.magenta,
  );
}

/** Render a crisp 320x170 modal dialog overlay for `FormInfo`. */
export function renderFormOverlay(
  formState: FormPromptState,
  canvas: PixelCanvas,
): void {
  const modalW = Math.min(296, canvas.width - 12);
  const modalH = Math.min(144, canvas.height - 14);
  const modalX = Math.floor((canvas.width - modalW) / 2);
  const modalY = Math.floor((canvas.height - modalH) / 2);

  const visible = getVisibleFormFields(formState.form, formState.values);
  const total = visible.length;
  const fieldIndex =
    total > 0 ? Math.max(0, Math.min(formState.fieldIndex, total - 1)) : 0;
  const field = visible[fieldIndex];

  const title = sanitizeDisplayText(formState.form.title || 'Form').replace(
    /\n+/g,
    ' ',
  );
  const stepText = total > 0 ? `[${fieldIndex + 1}/${total}]` : undefined;

  const contentTop = drawModalShell(
    canvas,
    { x: modalX, y: modalY, w: modalW, h: modalH },
    {
      title: `FORM: ${title}`,
      overlayColor: GUI_THEME.bgOverlay,
      bgColor: GUI_THEME.bgElevated,
      headerColor: GUI_THEME.magentaBg,
      borderColor: GUI_THEME.magenta,
      titleColor: GUI_THEME.text,
      rightLabel: stepText,
      rightLabelColor: GUI_THEME.magenta,
      headerHeight: 16,
    },
  );

  const innerX = modalX + 8;
  const innerW = modalW - 16;
  const footerY = modalY + modalH - 14;

  if (!field) {
    canvas.drawText('No visible fields. Press Enter to submit.', innerX, contentTop + 12, GUI_THEME.textMuted, {
      maxWidth: innerW,
    });
    canvas.drawText('Enter:submit  Esc:cancel', innerX, footerY, GUI_THEME.textDim, {
      maxWidth: innerW,
    });
    return;
  }

  // Field label + type pill
  const labelY = contentTop + 5;
  const tag = fieldTypeTag(field);
  const tagW = tag.length * 6 + 6;
  canvas.fillRoundedRect(
    innerX + innerW - tagW,
    labelY - 1,
    tagW,
    9,
    2,
    GUI_THEME.bgHeader,
  );
  canvas.strokeRoundedRect(
    innerX + innerW - tagW,
    labelY - 1,
    tagW,
    9,
    2,
    GUI_THEME.border,
  );
  canvas.drawText(tag, innerX + innerW - tagW + 3, labelY, GUI_THEME.magenta);

  const reqMark = 'required' in field && field.required ? '*' : '';
  const fieldLabel = `${sanitizeDisplayText(field.title || field.key).replace(/\n+/g, ' ')}${reqMark}`;
  canvas.drawText(fieldLabel, innerX, labelY, GUI_THEME.text, {
    maxWidth: Math.max(20, innerW - tagW - 6),
  });

  // Control area
  const ctrlY = labelY + 13;
  const ctrlBottom = formState.error ? footerY - 13 : footerY - 4;
  const ctrlH = Math.max(18, ctrlBottom - ctrlY);

  if (field.type === 'boolean') {
    const val = Boolean(
      formState.values[field.key] ?? field.default ?? false,
    );
    const chipW = Math.floor((innerW - 10) / 2);
    const chipH = 22;

    // Yes checkbox card
    canvas.fillRoundedRect(
      innerX,
      ctrlY + 4,
      chipW,
      chipH,
      3,
      val ? GUI_THEME.greenBg : GUI_THEME.bgInput,
    );
    canvas.strokeRoundedRect(
      innerX,
      ctrlY + 4,
      chipW,
      chipH,
      3,
      val ? GUI_THEME.green : GUI_THEME.border,
    );
    canvas.strokeRect(
      innerX + 8,
      ctrlY + 11,
      9,
      9,
      val ? GUI_THEME.green : GUI_THEME.textMuted,
    );
    if (val) {
      canvas.drawIcon('check', innerX + 9, ctrlY + 12, GUI_THEME.green);
    }
    canvas.drawText(
      'Yes [y]',
      innerX + 22,
      ctrlY + 12,
      val ? GUI_THEME.green : GUI_THEME.textMuted,
    );

    // No checkbox card
    const noX = innerX + chipW + 10;
    canvas.fillRoundedRect(
      noX,
      ctrlY + 4,
      chipW,
      chipH,
      3,
      !val ? GUI_THEME.redBg : GUI_THEME.bgInput,
    );
    canvas.strokeRoundedRect(
      noX,
      ctrlY + 4,
      chipW,
      chipH,
      3,
      !val ? GUI_THEME.red : GUI_THEME.border,
    );
    canvas.strokeRect(
      noX + 8,
      ctrlY + 11,
      9,
      9,
      !val ? GUI_THEME.red : GUI_THEME.textMuted,
    );
    if (!val) {
      canvas.drawIcon('cross', noX + 9, ctrlY + 12, GUI_THEME.red);
    }
    canvas.drawText(
      'No [n]',
      noX + 22,
      ctrlY + 12,
      !val ? GUI_THEME.red : GUI_THEME.textMuted,
    );
  } else if (isSelectStringField(field)) {
    const selected =
      typeof formState.values[field.key] === 'string'
        ? (formState.values[field.key] as string)
        : (field.options[formState.optionIndex]?.value ?? '');
    drawOptionRows(
      canvas,
      field.options,
      formState.optionIndex,
      formState.optionScrollOffset,
      new Set(selected ? [selected] : []),
      false,
      innerX,
      ctrlY,
      innerW,
      ctrlH,
    );
  } else if (field.type === 'multiselect') {
    const raw = formState.values[field.key];
    const selectedSet = new Set(Array.isArray(raw) ? raw : []);
    drawOptionRows(
      canvas,
      field.options,
      formState.optionIndex,
      formState.optionScrollOffset,
      selectedSet,
      true,
      innerX,
      ctrlY,
      innerW,
      ctrlH,
    );
  } else if (field.type === 'external') {
    canvas.fillRoundedRect(innerX, ctrlY + 2, innerW, 20, 2, GUI_THEME.bgInput);
    canvas.strokeRoundedRect(innerX, ctrlY + 2, innerW, 20, 2, GUI_THEME.border);
    canvas.drawText(
      sanitizeDisplayText(field.url),
      innerX + 5,
      ctrlY + 8,
      GUI_THEME.accent,
      { maxWidth: innerW - 10 },
    );
  } else {
    const placeholder =
      field.type === 'string'
        ? field.placeholder
        : field.type === 'integer'
          ? 'Enter integer...'
          : 'Enter number...';
    drawTextInputBox(
      canvas,
      { x: innerX, y: ctrlY + 4, w: innerW, h: 18 },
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
        prefix: '> ',
        prefixColor: GUI_THEME.accent,
        placeholder,
      },
    );

    if (field.type === 'number' || field.type === 'integer') {
      const bounds: string[] = [];
      if (typeof field.minimum === 'number') bounds.push(`min:${field.minimum}`);
      if (typeof field.maximum === 'number') bounds.push(`max:${field.maximum}`);
      if (bounds.length > 0) {
        canvas.drawText(
          bounds.join('  '),
          innerX + 2,
          ctrlY + 27,
          GUI_THEME.textDim,
          { maxWidth: innerW - 4 },
        );
      }
    }
  }

  if (formState.error) {
    canvas.drawText(
      `! ${sanitizeDisplayText(formState.error)}`,
      innerX,
      footerY - 11,
      GUI_THEME.red,
      { maxWidth: innerW },
    );
  }

  const isLast = total === 0 || fieldIndex >= total - 1;
  const footerHint = formState.submitting
    ? 'Submitting form...'
    : field.type === 'boolean'
      ? `y/n/Space:toggle  Enter:${isLast ? 'submit' : 'next'}  Esc:cancel`
      : field.type === 'multiselect'
        ? `Space:toggle  Enter:${isLast ? 'submit' : 'next'}  Esc:cancel`
        : `Enter:${isLast ? 'submit' : 'next'}  Tab:skip  Esc:cancel`;
  canvas.drawText(footerHint, innerX, footerY, GUI_THEME.textMuted, {
    maxWidth: innerW,
  });
}
