import type {
  FormBooleanField,
  FormField,
  FormInfo,
  FormIntegerField,
  FormMultiselectField,
  FormNumberField,
  FormOption,
  FormStringField,
  FormWhen,
} from '@opencode/client';
import type { KeyAction } from '../../keymap.ts';
import {
  ANSI,
  formatSingleLineInput,
  normalizeTerminalSize,
  padRightAnsi,
  sanitizeDisplayText,
  truncateAnsi,
} from '../renderer.ts';
import type {
  CursorPosition,
  FormFieldAnswer,
  FormPromptState,
  TerminalSize,
} from '../types.ts';
import { computeListScrollOffset } from './sessions.ts';

export interface FormActionResult {
  readonly state: FormPromptState;
  readonly submitted?: Record<string, FormFieldAnswer>;
  readonly cancelled?: boolean;
}

function matchesWhenClause(
  clause: FormWhen,
  values: Readonly<Record<string, FormFieldAnswer>>,
): boolean {
  const current = values[clause.key];
  const target = clause.value;
  const isEqual = Array.isArray(current)
    ? current.includes(String(target))
    : current === target;
  return clause.op === 'eq' ? isEqual : !isEqual;
}

/** Return the ordered list of form fields currently visible given `values`. */
export function getVisibleFormFields(
  form: FormInfo,
  values: Readonly<Record<string, FormFieldAnswer>>,
): FormField[] {
  const visible: FormField[] = [];
  for (const field of form.fields) {
    if ('hidden' in field && field.hidden) {
      continue;
    }
    if ('when' in field && field.when && field.when.length > 0) {
      const ok = field.when.every((clause) => matchesWhenClause(clause, values));
      if (!ok) {
        continue;
      }
    }
    visible.push(field);
  }
  return visible;
}

function isSelectStringField(
  field: FormField,
): field is FormStringField & { readonly options: readonly FormOption[] } {
  return (
    field.type === 'string' &&
    Array.isArray(field.options) &&
    field.options.length > 0
  );
}

function getInitialDraftForField(
  field: FormField | undefined,
  values: Readonly<Record<string, FormFieldAnswer>>,
): { editingText: string; editingCursor: number; optionIndex: number } {
  if (!field) {
    return { editingText: '', editingCursor: 0, optionIndex: 0 };
  }
  const existing = values[field.key];
  if (field.type === 'boolean') {
    const val = typeof existing === 'boolean' ? existing : Boolean(field.default);
    return { editingText: '', editingCursor: 0, optionIndex: val ? 0 : 1 };
  }
  if (isSelectStringField(field)) {
    const str = typeof existing === 'string' ? existing : (field.default ?? '');
    const idx = str
      ? Math.max(
          0,
          field.options.findIndex((opt) => opt.value === str),
        )
      : 0;
    return {
      editingText: idx === -1 ? str : '',
      editingCursor: idx === -1 ? str.length : 0,
      optionIndex: Math.max(0, idx),
    };
  }
  if (field.type === 'multiselect') {
    return { editingText: '', editingCursor: 0, optionIndex: 0 };
  }
  if (field.type === 'number' || field.type === 'integer') {
    const text =
      typeof existing === 'number'
        ? String(existing)
        : typeof existing === 'string'
          ? existing
          : typeof field.default === 'number'
            ? String(field.default)
            : '';
    return { editingText: text, editingCursor: text.length, optionIndex: 0 };
  }
  if (field.type === 'string') {
    const text =
      typeof existing === 'string' ? existing : (field.default ?? '');
    return { editingText: text, editingCursor: text.length, optionIndex: 0 };
  }
  return { editingText: '', editingCursor: 0, optionIndex: 0 };
}

/** Create initial UI state for an incoming OpenCode `FormInfo` prompt. */
export function createFormPromptState(form: FormInfo): FormPromptState {
  const values: Record<string, FormFieldAnswer> = {};
  for (const field of form.fields) {
    if (field.type === 'boolean') {
      values[field.key] = field.default ?? false;
    } else if (field.type === 'multiselect') {
      values[field.key] = field.default ? [...field.default] : [];
    } else if (field.type === 'number' || field.type === 'integer') {
      if (typeof field.default === 'number' && Number.isFinite(field.default)) {
        values[field.key] = field.default;
      }
    } else if (field.type === 'string' && field.default !== undefined) {
      values[field.key] = field.default;
    }
  }

  const visible = getVisibleFormFields(form, values);
  const first = visible[0];
  const draft = getInitialDraftForField(first, values);

  return {
    form,
    fieldIndex: 0,
    values,
    editingText: draft.editingText,
    editingCursor: draft.editingCursor,
    optionIndex: draft.optionIndex,
    optionScrollOffset: 0,
  };
}

function moveToField(
  state: FormPromptState,
  values: Readonly<Record<string, FormFieldAnswer>>,
  targetIndex: number,
): FormPromptState {
  const visible = getVisibleFormFields(state.form, values);
  if (visible.length === 0) {
    return { ...state, values, fieldIndex: 0, error: undefined };
  }
  const clamped = Math.max(0, Math.min(targetIndex, visible.length - 1));
  const field = visible[clamped];
  const draft = getInitialDraftForField(field, values);
  return {
    ...state,
    values,
    fieldIndex: clamped,
    editingText: draft.editingText,
    editingCursor: draft.editingCursor,
    optionIndex: draft.optionIndex,
    optionScrollOffset: 0,
    error: undefined,
  };
}

function validateAndCommitField(
  field: FormField,
  state: FormPromptState,
): { ok: true; value: FormFieldAnswer | undefined } | { ok: false; error: string } {
  if (field.type === 'external') {
    return { ok: true, value: undefined };
  }

  if (field.type === 'boolean') {
    const val = state.values[field.key];
    return { ok: true, value: typeof val === 'boolean' ? val : false };
  }

  if (field.type === 'multiselect') {
    const current = state.values[field.key];
    const selected = Array.isArray(current) ? [...current] : [];
    if (field.required && selected.length === 0) {
      return { ok: false, error: 'Select at least 1 item' };
    }
    if (field.minItems !== undefined && selected.length < field.minItems) {
      return { ok: false, error: `Min ${field.minItems} items` };
    }
    if (field.maxItems !== undefined && selected.length > field.maxItems) {
      return { ok: false, error: `Max ${field.maxItems} items` };
    }
    return { ok: true, value: selected };
  }

  if (field.type === 'number' || field.type === 'integer') {
    const raw = state.editingText.trim();
    if (raw.length === 0) {
      if (field.required) {
        return { ok: false, error: 'Number required' };
      }
      return { ok: true, value: undefined };
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      return { ok: false, error: 'Invalid number' };
    }
    if (field.type === 'integer' && !Number.isInteger(parsed)) {
      return { ok: false, error: 'Integer required' };
    }
    if (typeof field.minimum === 'number' && parsed < field.minimum) {
      return { ok: false, error: `Min ${field.minimum}` };
    }
    if (typeof field.maximum === 'number' && parsed > field.maximum) {
      return { ok: false, error: `Max ${field.maximum}` };
    }
    return { ok: true, value: parsed };
  }

  // FormStringField
  if (isSelectStringField(field)) {
    const opt = field.options[state.optionIndex];
    const chosen =
      field.custom && state.editingText.trim().length > 0
        ? state.editingText
        : opt?.value ??
          (typeof state.values[field.key] === 'string'
            ? (state.values[field.key] as string)
            : '');
    if (field.required && chosen.length === 0) {
      return { ok: false, error: 'Selection required' };
    }
    return { ok: true, value: chosen.length > 0 ? chosen : undefined };
  }

  const text = state.editingText;
  if (field.required && text.trim().length === 0) {
    return { ok: false, error: 'Value required' };
  }
  if (field.minLength !== undefined && text.length < field.minLength) {
    return { ok: false, error: `Min ${field.minLength} chars` };
  }
  if (field.maxLength !== undefined && text.length > field.maxLength) {
    return { ok: false, error: `Max ${field.maxLength} chars` };
  }
  if (field.pattern) {
    try {
      const re = new RegExp(field.pattern);
      if (text.length > 0 && !re.test(text)) {
        return { ok: false, error: 'Invalid format' };
      }
    } catch {
      // Ignore malformed server regex patterns rather than crashing the UI.
    }
  }
  return { ok: true, value: text.length > 0 || field.required ? text : undefined };
}

function editTextBuffer(
  text: string,
  cursor: number,
  action: KeyAction,
): { text: string; cursor: number } | null {
  const pos = Math.max(0, Math.min(cursor, text.length));
  switch (action.type) {
    case 'input': {
      const next = text.slice(0, pos) + action.text + text.slice(pos);
      return { text: next, cursor: pos + action.text.length };
    }
    case 'backspace': {
      if (pos === 0) return { text, cursor: 0 };
      const chars = Array.from(text.slice(0, pos));
      const removed = chars.pop() ?? '';
      const nextPos = pos - removed.length;
      return {
        text: text.slice(0, nextPos) + text.slice(pos),
        cursor: nextPos,
      };
    }
    case 'delete': {
      if (pos >= text.length) return { text, cursor: pos };
      const cp = text.codePointAt(pos);
      const step = cp !== undefined && cp > 0xffff ? 2 : 1;
      return {
        text: text.slice(0, pos) + text.slice(pos + step),
        cursor: pos,
      };
    }
    case 'delete_word': {
      if (pos === 0) return { text, cursor: 0 };
      let idx = pos;
      while (idx > 0 && text[idx - 1] === ' ') idx--;
      while (idx > 0 && text[idx - 1] !== ' ') idx--;
      return { text: text.slice(0, idx) + text.slice(pos), cursor: idx };
    }
    case 'clear_line':
      return { text: '', cursor: 0 };
    case 'cursor_left': {
      if (pos === 0) return { text, cursor: 0 };
      const chars = Array.from(text.slice(0, pos));
      const prev = chars.pop() ?? '';
      return { text, cursor: pos - prev.length };
    }
    case 'cursor_right': {
      if (pos >= text.length) return { text, cursor: pos };
      const cp = text.codePointAt(pos);
      const step = cp !== undefined && cp > 0xffff ? 2 : 1;
      return { text, cursor: pos + step };
    }
    case 'cursor_home':
      return { text, cursor: 0 };
    case 'cursor_end':
      return { text, cursor: text.length };
    default:
      return null;
  }
}

/**
 * Pure state reducer for `FormPromptState` handling all `FormField` types in
 * `form` context.
 */
/** True when the current field takes typed text (so bare letters must stay text). */
export function formFieldAcceptsText(state: FormPromptState): boolean {
  const visible = getVisibleFormFields(state.form, state.values);
  const field = visible[Math.max(0, Math.min(state.fieldIndex, visible.length - 1))];
  if (!field) return false;
  return (
    field.type === 'number' ||
    field.type === 'integer' ||
    (field.type === 'string' && (!isSelectStringField(field) || Boolean(field.custom)))
  );
}

export function applyFormKeyAction(
  state: FormPromptState,
  action: KeyAction,
): FormActionResult {
  if (action.type === 'interrupt' || action.type === 'back') {
    return { state, cancelled: true };
  }

  const visible = getVisibleFormFields(state.form, state.values);
  if (visible.length === 0) {
    if (action.type === 'submit') {
      return { state, submitted: {} };
    }
    return { state };
  }

  const fieldIndex = Math.max(0, Math.min(state.fieldIndex, visible.length - 1));
  const field = visible[fieldIndex]!;

  if (action.type === 'cycle_option') {
    const nextIdx =
      (fieldIndex + action.direction + visible.length) % visible.length;
    return { state: moveToField(state, state.values, nextIdx) };
  }

  if (field.type === 'boolean') {
    if (action.type === 'approve' || (action.type === 'select_option' && action.index === 0)) {
      const nextValues = { ...state.values, [field.key]: true };
      return {
        state: { ...state, values: nextValues, optionIndex: 0, error: undefined },
      };
    }
    if (action.type === 'reject' || (action.type === 'select_option' && action.index === 1)) {
      const nextValues = { ...state.values, [field.key]: false };
      return {
        state: { ...state, values: nextValues, optionIndex: 1, error: undefined },
      };
    }
    if (
      action.type === 'nav_up' ||
      action.type === 'nav_down' ||
      action.type === 'cursor_left' ||
      action.type === 'cursor_right' ||
      (action.type === 'input' &&
        (action.text === ' ' || action.text.toLowerCase() === 'y' || action.text.toLowerCase() === 'n'))
    ) {
      const current = Boolean(state.values[field.key]);
      const nextBool =
        action.type === 'input' && action.text.toLowerCase() === 'y'
          ? true
          : action.type === 'input' && action.text.toLowerCase() === 'n'
            ? false
            : !current;
      const nextValues = { ...state.values, [field.key]: nextBool };
      return {
        state: {
          ...state,
          values: nextValues,
          optionIndex: nextBool ? 0 : 1,
          error: undefined,
        },
      };
    }
  }

  if (isSelectStringField(field)) {
    const count = field.options.length;
    if (action.type === 'nav_up' || action.type === 'nav_down') {
      const delta = action.type === 'nav_down' ? 1 : -1;
      const nextOpt = (state.optionIndex + delta + count) % count;
      const chosen = field.options[nextOpt];
      const nextValues = chosen
        ? { ...state.values, [field.key]: chosen.value }
        : state.values;
      return {
        state: {
          ...state,
          values: nextValues,
          optionIndex: nextOpt,
          error: undefined,
        },
      };
    }
    if (action.type === 'select_option') {
      const chosen = field.options[action.index];
      if (chosen) {
        const nextValues = { ...state.values, [field.key]: chosen.value };
        return {
          state: {
            ...state,
            values: nextValues,
            optionIndex: action.index,
            error: undefined,
          },
        };
      }
      return { state };
    }
  }

  if (field.type === 'multiselect') {
    const count = field.options.length;
    if (action.type === 'nav_up' || action.type === 'nav_down') {
      const delta = action.type === 'nav_down' ? 1 : -1;
      const nextOpt = count > 0 ? (state.optionIndex + delta + count) % count : 0;
      return { state: { ...state, optionIndex: nextOpt, error: undefined } };
    }
    if (action.type === 'select_option' || (action.type === 'input' && action.text === ' ')) {
      const targetIdx =
        action.type === 'select_option' ? action.index : state.optionIndex;
      const chosen = field.options[targetIdx];
      if (!chosen) {
        return { state };
      }
      const prev = state.values[field.key];
      const list = Array.isArray(prev) ? [...prev] : [];
      const existingAt = list.indexOf(chosen.value);
      if (existingAt >= 0) {
        list.splice(existingAt, 1);
      } else {
        list.push(chosen.value);
      }
      return {
        state: {
          ...state,
          optionIndex: targetIdx,
          values: { ...state.values, [field.key]: list },
          error: undefined,
        },
      };
    }
  }

  if (
    field.type === 'number' ||
    field.type === 'integer' ||
    (field.type === 'string' && !isSelectStringField(field)) ||
    (isSelectStringField(field) && field.custom)
  ) {
    if (action.type === 'nav_up') {
      return { state: moveToField(state, state.values, fieldIndex - 1) };
    }
    if (action.type === 'nav_down') {
      return { state: moveToField(state, state.values, fieldIndex + 1) };
    }
    const effectiveAction: KeyAction =
      action.type === 'select_option' &&
      !isSelectStringField(field) &&
      action.index >= 0 &&
      action.index <= 8
        ? { type: 'input', text: String(action.index + 1) }
        : action;
    const edited = editTextBuffer(
      state.editingText,
      state.editingCursor,
      effectiveAction,
    );
    if (edited) {
      return {
        state: {
          ...state,
          editingText: edited.text,
          editingCursor: edited.cursor,
          error: undefined,
        },
      };
    }
  }

  if (action.type === 'submit') {
    const check = validateAndCommitField(field, state);
    if (!check.ok) {
      return { state: { ...state, error: check.error } };
    }
    const nextValues: Record<string, FormFieldAnswer> = { ...state.values };
    if (check.value !== undefined) {
      nextValues[field.key] = check.value;
    } else {
      delete nextValues[field.key];
    }

    const nextVisible = getVisibleFormFields(state.form, nextValues);
    const currentPosInNext = nextVisible.findIndex((f) => f.key === field.key);
    const nextIndex =
      currentPosInNext >= 0 ? currentPosInNext + 1 : fieldIndex + 1;

    if (nextIndex < nextVisible.length) {
      return { state: moveToField(state, nextValues, nextIndex) };
    }

    const submitted: Record<string, FormFieldAnswer> = {};
    for (const vf of nextVisible) {
      const val = nextValues[vf.key];
      if (val !== undefined) {
        submitted[vf.key] = val;
      }
    }
    return {
      state: { ...state, values: nextValues, error: undefined },
      submitted,
    };
  }

  return { state };
}

function renderFieldControlRows(
  field: FormField,
  formState: FormPromptState,
  cols: number,
  optionBudget: number,
): { rows: string[]; cursorCol: number | null; cursorRowOffset: number | null } {
  if (field.type === 'boolean') {
    const boolField: FormBooleanField = field;
    const val = Boolean(
      formState.values[boolField.key] ?? boolField.default ?? false,
    );
    const yesChip = val
      ? `${ANSI.inverse}${ANSI.green}[Yes]${ANSI.reset}`
      : `${ANSI.dim} Yes ${ANSI.reset}`;
    const noChip = !val
      ? `${ANSI.inverse}${ANSI.red}[No]${ANSI.reset}`
      : `${ANSI.dim} No ${ANSI.reset}`;
    return {
      rows: [truncateAnsi(`  ${yesChip}  ${noChip}`, cols, '…')],
      cursorCol: null,
      cursorRowOffset: null,
    };
  }

  if (isSelectStringField(field)) {
    const selectedValue =
      typeof formState.values[field.key] === 'string'
        ? (formState.values[field.key] as string)
        : '';
    const count = field.options.length;
    const rowCount = Math.max(1, Math.min(optionBudget, count));
    const offset = computeListScrollOffset(
      formState.optionIndex,
      formState.optionScrollOffset,
      count,
      rowCount,
    );
    const rows: string[] = [];
    for (let i = offset; i < Math.min(count, offset + rowCount); i++) {
      const opt = field.options[i]!;
      const isFocused = i === formState.optionIndex;
      const isChosen = opt.value === selectedValue || (selectedValue === '' && isFocused);
      const marker = isChosen ? '●' : '○';
      const num = i < 9 ? `${i + 1}.` : '· ';
      const text = sanitizeDisplayText(opt.label).replace(/\n+/g, ' ');
      const plain = `${isFocused ? '>' : ' '}${marker} ${num}${text}`;
      rows.push(
        isFocused
          ? `${ANSI.inverse}${padRightAnsi(plain, cols)}${ANSI.reset}`
          : truncateAnsi(plain, cols, '…'),
      );
    }
    return { rows, cursorCol: null, cursorRowOffset: null };
  }

  if (field.type === 'multiselect') {
    const multiField: FormMultiselectField = field;
    const raw = formState.values[multiField.key];
    const selectedSet = new Set(Array.isArray(raw) ? raw : []);
    const count = multiField.options.length;
    const rowCount = Math.max(1, Math.min(optionBudget, count));
    const offset = computeListScrollOffset(
      formState.optionIndex,
      formState.optionScrollOffset,
      count,
      rowCount,
    );
    const rows: string[] = [];
    for (let i = offset; i < Math.min(count, offset + rowCount); i++) {
      const opt = multiField.options[i]!;
      const isFocused = i === formState.optionIndex;
      const checked = selectedSet.has(opt.value) ? '[x]' : '[ ]';
      const num = i < 9 ? `${i + 1}.` : '';
      const text = sanitizeDisplayText(opt.label).replace(/\n+/g, ' ');
      const plain = `${isFocused ? '>' : ' '}${checked} ${num}${text}`;
      rows.push(
        isFocused
          ? `${ANSI.inverse}${padRightAnsi(plain, cols)}${ANSI.reset}`
          : truncateAnsi(plain, cols, '…'),
      );
    }
    return { rows, cursorCol: null, cursorRowOffset: null };
  }

  if (field.type === 'external') {
    const url = sanitizeDisplayText(field.url).replace(/\n+/g, ' ');
    return {
      rows: [truncateAnsi(`${ANSI.cyan}${url}${ANSI.reset}`, cols, '…')],
      cursorCol: null,
      cursorRowOffset: null,
    };
  }

  // String text input or number/integer input
  const typedField: FormStringField | FormNumberField | FormIntegerField = field;
  const placeholder =
    typedField.type === 'string'
      ? typedField.placeholder
      : typedField.type === 'integer'
        ? 'integer'
        : 'number';
  const input = formatSingleLineInput(
    formState.editingText,
    formState.editingCursor,
    cols,
    { prefix: '> ', placeholder },
  );
  return {
    rows: [input.line],
    cursorCol: input.cursorCol,
    cursorRowOffset: 0,
  };
}

/**
 * Render an inline form prompt reusing the bottom rows of the chat view
 * (bounded to `cols` x `maxRows` for 40x13 ergonomics).
 */
export function renderFormPanel(
  formState: FormPromptState,
  size?: Partial<TerminalSize>,
  maxRows = 7,
): string[] {
  const { cols, rows } = normalizeTerminalSize(size);
  const budget = Math.max(0, Math.min(rows, maxRows));
  if (cols <= 0 || budget <= 0) {
    return [];
  }

  const visible = getVisibleFormFields(formState.form, formState.values);
  const total = visible.length;
  const fieldIndex =
    total > 0 ? Math.max(0, Math.min(formState.fieldIndex, total - 1)) : 0;
  const field = visible[fieldIndex];

  const title = sanitizeDisplayText(formState.form.title || 'Form').replace(
    /\n+/g,
    ' ',
  );
  const counter = total > 0 ? ` [${fieldIndex + 1}/${total}]` : '';
  const headerLine = truncateAnsi(
    `${ANSI.bold}${ANSI.magenta}FORM${counter}${ANSI.reset}: ${title}`,
    cols,
    '…',
  );

  const isLast = total === 0 || fieldIndex >= total - 1;
  let footerText = isLast
    ? 'Enter:submit Tab:next Esc:cancel'
    : 'Enter:next Tab:skip Esc:cancel';
  if (field?.type === 'boolean') {
    footerText = isLast
      ? 'y/n/Space Enter:submit Esc:cancel'
      : 'y/n/Space Enter:next Esc:cancel';
  } else if (field?.type === 'multiselect') {
    footerText = isLast
      ? 'Space:toggle Enter:submit Esc:cancel'
      : 'Space:toggle Enter:next Esc:cancel';
  }
  if (cols < 32) {
    footerText = isLast ? '↵:send Esc:cancel' : '↵:next Esc:cancel';
  }
  const footerLine = formState.submitting
    ? truncateAnsi(`${ANSI.dim}Submitting form...${ANSI.reset}`, cols, '…')
    : truncateAnsi(`${ANSI.dim}${footerText}${ANSI.reset}`, cols, '…');

  if (budget === 1) {
    return [footerLine];
  }
  if (!field) {
    return [headerLine, footerLine];
  }
  if (budget === 2) {
    const control = renderFieldControlRows(field, formState, cols, 1);
    return [control.rows[0] ?? headerLine, footerLine];
  }

  const rawLabel = sanitizeDisplayText(field.title || field.key).replace(
    /\n+/g,
    ' ',
  );
  const reqMark = 'required' in field && field.required ? '*' : '';
  const promptLine = truncateAnsi(
    `${ANSI.bold}${rawLabel}${reqMark}${ANSI.reset}`,
    cols,
    '…',
  );

  const hasError = Boolean(formState.error);
  const fixedRows = 3 + (hasError ? 1 : 0); // header + prompt + (error?) + footer
  const controlBudget = Math.max(1, budget - fixedRows);
  const control = renderFieldControlRows(field, formState, cols, controlBudget);

  const lines: string[] = [headerLine, promptLine, ...control.rows];
  if (formState.error) {
    lines.push(
      truncateAnsi(
        `${ANSI.red}! ${sanitizeDisplayText(formState.error)}${ANSI.reset}`,
        cols,
        '…',
      ),
    );
  }
  lines.push(footerLine);

  return lines.slice(0, budget);
}

/**
 * Return the cursor position relative to the top of the rendered form panel,
 * or null when the active form field is not text-editable.
 */
export function getFormCursorPosition(
  formState: FormPromptState,
  size?: Partial<TerminalSize>,
  maxRows = 7,
): CursorPosition | null {
  const { cols, rows } = normalizeTerminalSize(size);
  const budget = Math.max(0, Math.min(rows, maxRows));
  if (cols <= 0 || budget < 2) {
    return null;
  }

  const visible = getVisibleFormFields(formState.form, formState.values);
  if (visible.length === 0) {
    return null;
  }
  const fieldIndex = Math.max(0, Math.min(formState.fieldIndex, visible.length - 1));
  const field = visible[fieldIndex];
  if (!field) {
    return null;
  }
  const control = renderFieldControlRows(field, formState, cols, 1);
  if (control.cursorCol === null || control.cursorRowOffset === null) {
    return null;
  }
  const rowOffset = budget === 2 ? 0 : 2 + control.cursorRowOffset;
  return { row: rowOffset, col: control.cursorCol };
}
