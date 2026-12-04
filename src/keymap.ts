/**
 * Centralized keyboard mapping and ANSI stdin byte-stream parser for OpenCard.
 *
 * Tuned for the M5Stack CardputerZero 46-key compact keyboard (no dedicated
 * arrows; Fn/Opt/Ctrl chords) while remaining usable in a standard 40x13
 * terminal. All sequence-to-action bindings live in KEY_BINDINGS so hardware
 * tuning is a single-table edit.
 */

export type KeyContext =
  | 'connect'
  /** Add-server wizard's method list: like `connect`, but no text field. */
  | 'connect_menu'
  | 'servers'
  | 'projects'
  | 'chat'
  | 'permission'
  | 'form'
  /** A question whose current field is a choice, not typed text. */
  | 'form_choice'
  | 'sessions'
  | 'picker'
  | 'paste'
  | 'help';

export type KeyAction =
  | { type: 'input'; text: string }
  | { type: 'backspace' }
  | { type: 'delete' }
  | { type: 'delete_word' }
  | { type: 'clear_line' }
  | { type: 'cursor_left' }
  | { type: 'cursor_right' }
  | { type: 'cursor_home' }
  | { type: 'cursor_end' }
  | { type: 'submit' }
  | { type: 'newline' }
  | { type: 'scroll_up' }
  | { type: 'scroll_down' }
  | { type: 'nav_up' }
  | { type: 'nav_down' }
  | { type: 'approve' }
  | { type: 'approve_always' }
  | { type: 'reject' }
  | { type: 'cycle_option'; direction: 1 | -1 }
  | { type: 'select_option'; index: number }
  | { type: 'interrupt' }
  | { type: 'back' }
  | { type: 'switch_server' }
  | { type: 'session_list' }
  | { type: 'new_session' }
  | { type: 'pick_model' }
  | { type: 'pick_agent' }
  | { type: 'redraw' }
  | { type: 'help' }
  | { type: 'filter' }
  | { type: 'add_item' }
  | { type: 'edit_item' }
  | { type: 'delete_item' }
  | { type: 'archive_item' }
  | { type: 'retry' }
  | { type: 'cycle_agent' }
  | { type: 'toggle_thinking' }
  | { type: 'paste_remote' }
  | { type: 'request_pair_code' }
  | { type: 'regenerate' }
  | { type: 'quit' }
  | { type: 'unknown'; sequence: string };

export interface KeyBinding {
  /** Raw stdin byte/character sequence (e.g. '\x1b[A', '\r', '\x1by'). */
  readonly sequence: string;
  /** Short human-readable label for footer/help hints. */
  readonly label: string;
  /** Semantic UI action produced when matched. */
  readonly action: KeyAction;
  /** Optional view contexts; omitted means active in all contexts. */
  readonly contexts?: readonly KeyContext[];
}

/** Recommended wait before treating a bare trailing ESC (0x1b) as the Esc key. */
export const DEFAULT_ESC_TIMEOUT_MS = 50;

const NAV_CONTEXTS: readonly KeyContext[] = [
  'connect',
  'connect_menu',
  'servers',
  'projects',
  'permission',
  'form',
  'form_choice',
  'sessions',
  'picker',
];

// Picker is excluded so bare letters/digits type into its filter.
const LIST_AND_PROMPT_CONTEXTS: readonly KeyContext[] = [
  'permission',
  'form',
  'form_choice',
  'sessions',
  'servers',
  'projects',
];

const LIST_ONLY_CONTEXTS: readonly KeyContext[] = ['sessions', 'servers', 'projects'];

const INTERRUPT_ON_ESC_CONTEXTS: readonly KeyContext[] = [
  'chat',
  'permission',
  'form',
  'form_choice',
];

const BACK_ON_ESC_CONTEXTS: readonly KeyContext[] = [
  'connect',
  'connect_menu',
  'servers',
  'projects',
  'sessions',
  'picker',
  'paste',
  'help',
];

// No arrow keys on the Cardputer: f/z/x/c act as ↑←↓→ wherever no text field needs letters.
const LETTER_ARROW_CONTEXTS: readonly KeyContext[] = [
  'servers',
  'projects',
  'sessions',
  'permission',
  'form_choice',
  'paste',
  'help',
  'connect_menu',
];

const OPTION_DIGIT_BINDINGS: readonly KeyBinding[] = Array.from(
  { length: 9 },
  (_, index) => {
    const digit = String(index + 1);
    return [
      {
        sequence: `\x1b${digit}`,
        label: `Alt+${digit}`,
        action: { type: 'select_option', index } as const,
      },
      {
        sequence: digit,
        label: digit,
        action: { type: 'select_option', index } as const,
        contexts: LIST_AND_PROMPT_CONTEXTS,
      },
    ];
  },
).flat();

/**
 * Single source of truth for all keybindings.
 * Avoid binding Alt+[ (\x1b[), Alt+] (\x1b]), or Alt+O (\x1bO) because they
 * collide with CSI, OSC, and SS3 ANSI escape sequence introducers.
 */
export const KEY_BINDINGS: readonly KeyBinding[] = [
  // Prompt submit & multiline newline (Fn+Enter varies across terminal layers)
  { sequence: '\r', label: 'Enter', action: { type: 'submit' } },
  { sequence: '\n', label: 'Enter', action: { type: 'submit' } },
  { sequence: '\r\n', label: 'Enter', action: { type: 'submit' } },
  { sequence: '\x1b\r', label: 'Alt+Enter', action: { type: 'newline' } },
  { sequence: '\x1b\n', label: 'Alt+Enter', action: { type: 'newline' } },
  { sequence: '\x1b[13;2u', label: 'Shift+Enter', action: { type: 'newline' } },
  { sequence: '\x1b[27;2;13~', label: 'Shift+Enter', action: { type: 'newline' } },
  { sequence: '\x1b[13;5u', label: 'Ctrl+Enter', action: { type: 'newline' } },
  { sequence: '\x1b[27;5;13~', label: 'Ctrl+Enter', action: { type: 'newline' } },
  { sequence: '\x0f', label: 'Ctrl+O', action: { type: 'newline' } },

  // Line editing & cursor movement
  { sequence: '\x7f', label: 'Backspace', action: { type: 'backspace' } },
  { sequence: '\x08', label: 'Ctrl+H', action: { type: 'backspace' } },
  { sequence: '\x1b[3~', label: 'Del', action: { type: 'delete' } },
  { sequence: '\x17', label: 'Ctrl+W', action: { type: 'delete_word' } },
  { sequence: '\x1b\x7f', label: 'Alt+Bksp', action: { type: 'delete_word' } },
  { sequence: '\x1b\x08', label: 'Alt+Bksp', action: { type: 'delete_word' } },
  { sequence: '\x15', label: 'Ctrl+U', action: { type: 'clear_line' } },
  { sequence: '\x1b[D', label: 'Left', action: { type: 'cursor_left' } },
  { sequence: '\x1bOD', label: 'Left', action: { type: 'cursor_left' } },
  { sequence: '\x1b[C', label: 'Right', action: { type: 'cursor_right' } },
  { sequence: '\x1bOC', label: 'Right', action: { type: 'cursor_right' } },
  { sequence: '\x1b[H', label: 'Home', action: { type: 'cursor_home' } },
  { sequence: '\x1bOH', label: 'Home', action: { type: 'cursor_home' } },
  { sequence: '\x1b[1~', label: 'Home', action: { type: 'cursor_home' } },
  { sequence: '\x1b[7~', label: 'Home', action: { type: 'cursor_home' } },
  { sequence: '\x1b[F', label: 'End', action: { type: 'cursor_end' } },
  { sequence: '\x1bOF', label: 'End', action: { type: 'cursor_end' } },
  { sequence: '\x1b[4~', label: 'End', action: { type: 'cursor_end' } },
  { sequence: '\x1b[8~', label: 'End', action: { type: 'cursor_end' } },
  { sequence: '\x05', label: 'Ctrl+E', action: { type: 'cursor_end' } },

  // Scrolling (Fn chords, PageUp/PageDown, Alt+k/j, and arrows in chat)
  { sequence: '\x1b[5~', label: 'PgUp', action: { type: 'scroll_up' } },
  { sequence: '\x1b[6~', label: 'PgDn', action: { type: 'scroll_down' } },
  { sequence: '\x1bk', label: 'Alt+k', action: { type: 'scroll_up' } },
  { sequence: '\x1bj', label: 'Alt+j', action: { type: 'scroll_down' } },
  { sequence: '\x1b[1;2A', label: 'Shift+Up', action: { type: 'scroll_up' } },
  { sequence: '\x1b[1;3A', label: 'Alt+Up', action: { type: 'scroll_up' } },
  { sequence: '\x1b[1;5A', label: 'Ctrl+Up', action: { type: 'scroll_up' } },
  { sequence: '\x1b[1;2B', label: 'Shift+Down', action: { type: 'scroll_down' } },
  { sequence: '\x1b[1;3B', label: 'Alt+Down', action: { type: 'scroll_down' } },
  { sequence: '\x1b[1;5B', label: 'Ctrl+Down', action: { type: 'scroll_down' } },
  { sequence: '\x1b[A', label: 'Up', action: { type: 'scroll_up' }, contexts: ['chat'] },
  { sequence: '\x1bOA', label: 'Up', action: { type: 'scroll_up' }, contexts: ['chat'] },
  { sequence: '\x1b[B', label: 'Down', action: { type: 'scroll_down' }, contexts: ['chat'] },
  { sequence: '\x1bOB', label: 'Down', action: { type: 'scroll_down' }, contexts: ['chat'] },

  // Option & list navigation
  { sequence: '\x1b[A', label: 'Up', action: { type: 'nav_up' }, contexts: NAV_CONTEXTS },
  { sequence: '\x1bOA', label: 'Up', action: { type: 'nav_up' }, contexts: NAV_CONTEXTS },
  { sequence: '\x1b[B', label: 'Down', action: { type: 'nav_down' }, contexts: NAV_CONTEXTS },
  { sequence: '\x1bOB', label: 'Down', action: { type: 'nav_down' }, contexts: NAV_CONTEXTS },
  { sequence: 'f', label: 'f', action: { type: 'nav_up' }, contexts: LETTER_ARROW_CONTEXTS },
  { sequence: 'x', label: 'x', action: { type: 'nav_down' }, contexts: LETTER_ARROW_CONTEXTS },
  { sequence: 'z', label: 'z', action: { type: 'cursor_left' }, contexts: LETTER_ARROW_CONTEXTS },
  { sequence: 'c', label: 'c', action: { type: 'cursor_right' }, contexts: LETTER_ARROW_CONTEXTS },
  { sequence: 'k', label: 'k', action: { type: 'nav_up' }, contexts: LIST_ONLY_CONTEXTS },
  { sequence: 'j', label: 'j', action: { type: 'nav_down' }, contexts: LIST_ONLY_CONTEXTS },
  { sequence: '\t', label: 'Tab', action: { type: 'cycle_option', direction: 1 } },
  { sequence: '\x1b[Z', label: 'Shift+Tab', action: { type: 'cycle_option', direction: -1 } },

  // Inline permission / form actions
  { sequence: '\x1by', label: 'Alt+y', action: { type: 'approve' } },
  { sequence: '\x1bn', label: 'Alt+n', action: { type: 'reject' } },
  { sequence: 'y', label: 'y', action: { type: 'approve' }, contexts: ['permission'] },
  { sequence: 'Y', label: 'y', action: { type: 'approve' }, contexts: ['permission'] },
  { sequence: 'n', label: 'n', action: { type: 'reject' }, contexts: ['permission'] },
  { sequence: 'N', label: 'n', action: { type: 'reject' }, contexts: ['permission'] },
  { sequence: 'a', label: 'a', action: { type: 'approve_always' }, contexts: ['permission'] },
  { sequence: 'A', label: 'a', action: { type: 'approve_always' }, contexts: ['permission'] },
  ...OPTION_DIGIT_BINDINGS,

  // Interrupt & back
  { sequence: '\x03', label: 'Ctrl+C', action: { type: 'interrupt' } },
  { sequence: '\x1b', label: 'Esc', action: { type: 'interrupt' }, contexts: INTERRUPT_ON_ESC_CONTEXTS },
  { sequence: '\x1b', label: 'Esc', action: { type: 'back' }, contexts: BACK_ON_ESC_CONTEXTS },

  // Session, picker & application controls (Ctrl+B / Alt+s avoid XON/XOFF stalls)
  { sequence: '\x1bg', label: 'Alt+g', action: { type: 'switch_server' } },
  { sequence: '\x07', label: 'Ctrl+G', action: { type: 'switch_server' } },
  { sequence: '\x02', label: 'Ctrl+B', action: { type: 'session_list' } },
  { sequence: '\x1bs', label: 'Alt+s', action: { type: 'session_list' } },
  { sequence: '\x13', label: 'Ctrl+S', action: { type: 'session_list' } },
  { sequence: '\x0e', label: 'Ctrl+N', action: { type: 'new_session' } },
  { sequence: 'n', label: 'n', action: { type: 'new_session' }, contexts: ['sessions', 'projects'] },
  { sequence: '\x1bm', label: 'Alt+m', action: { type: 'pick_model' } },
  { sequence: '\x10', label: 'Ctrl+P', action: { type: 'pick_model' } },
  { sequence: '\x1ba', label: 'Alt+a', action: { type: 'pick_agent' } },
  { sequence: '\x01', label: 'Ctrl+A', action: { type: 'pick_agent' } },
  { sequence: '\x0c', label: 'Ctrl+L', action: { type: 'redraw' } },
  { sequence: '\x04', label: 'Ctrl+D', action: { type: 'quit' } },
  { sequence: '\x1bq', label: 'Alt+q', action: { type: 'quit' } },
  { sequence: '\x11', label: 'Ctrl+Q', action: { type: 'quit' } },
  { sequence: 'q', label: 'q', action: { type: 'quit' }, contexts: ['sessions', 'servers', 'projects'] },

  // Redesign additions (help overlay, filters, server list, pairing, paste bridge)
  { sequence: '?', label: '?', action: { type: 'help' }, contexts: ['sessions', 'servers', 'projects'] },
  { sequence: '\x1b?', label: 'Alt+?', action: { type: 'help' } },
  { sequence: '/', label: '/', action: { type: 'filter' }, contexts: ['sessions', 'projects'] },
  { sequence: '+', label: '+', action: { type: 'add_item' }, contexts: ['servers'] },
  { sequence: 'e', label: 'e', action: { type: 'edit_item' }, contexts: ['servers', 'paste', 'sessions'] },
  { sequence: 'd', label: 'd', action: { type: 'delete_item' }, contexts: ['servers', 'sessions'] },
  { sequence: 'a', label: 'a', action: { type: 'archive_item' }, contexts: ['sessions'] },
  { sequence: '\x1br', label: 'Alt+r', action: { type: 'retry' } },
  { sequence: '\x1br', label: 'Alt+r', action: { type: 'request_pair_code' }, contexts: ['connect', 'connect_menu'] },
  { sequence: '\t', label: 'Tab', action: { type: 'cycle_agent' }, contexts: ['chat'] },
  { sequence: '\x1bt', label: 'Alt+t', action: { type: 'toggle_thinking' } },
  { sequence: '\x1bp', label: 'Alt+p', action: { type: 'paste_remote' }, contexts: ['connect', 'connect_menu'] },
  { sequence: '\x1bn', label: 'Alt+n', action: { type: 'regenerate' }, contexts: ['paste'] },
  { sequence: 'n', label: 'n', action: { type: 'reject' }, contexts: ['paste'] },
];

const globalMap = new Map<string, KeyAction>();
const contextMaps = new Map<KeyContext, Map<string, KeyAction>>();

for (const binding of KEY_BINDINGS) {
  if (!binding.contexts) {
    globalMap.set(binding.sequence, binding.action);
    continue;
  }
  for (const ctx of binding.contexts) {
    let map = contextMaps.get(ctx);
    if (!map) {
      map = new Map<string, KeyAction>();
      contextMaps.set(ctx, map);
    }
    map.set(binding.sequence, binding.action);
  }
}

function isPrintableText(sequence: string): boolean {
  if (sequence.length === 0 || sequence.charCodeAt(0) === 0x1b) {
    return false;
  }
  for (const ch of sequence) {
    const code = ch.codePointAt(0);
    if (code === undefined || code < 0x20 || code === 0x7f) {
      return false;
    }
  }
  return true;
}

/** Resolve a single complete byte/character sequence into a semantic action. */
export function resolveKeySequence(
  sequence: string,
  context: KeyContext = 'chat',
): KeyAction {
  const ctxAction = contextMaps.get(context)?.get(sequence);
  if (ctxAction) {
    return ctxAction;
  }
  const globalAction = globalMap.get(sequence);
  if (globalAction) {
    return globalAction;
  }
  if (isPrintableText(sequence)) {
    return { type: 'input', text: sequence };
  }
  return { type: 'unknown', sequence };
}

/** Return unique human-readable key labels for an action in a given context. */
export function getBindingLabels(
  actionType: KeyAction['type'],
  context: KeyContext = 'chat',
): string[] {
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const binding of KEY_BINDINGS) {
    if (binding.action.type !== actionType) {
      continue;
    }
    if (binding.contexts && !binding.contexts.includes(context)) {
      continue;
    }
    if (!seen.has(binding.label)) {
      seen.add(binding.label);
      labels.push(binding.label);
    }
  }
  return labels;
}

const MAX_CSI_LEN = 32;
const MAX_STRING_SEQ_LEN = 256;
const encoder = new TextEncoder();

function utf8ExpectedLength(leadByte: number): number {
  if (leadByte >= 0xc2 && leadByte <= 0xdf) return 2;
  if (leadByte >= 0xe0 && leadByte <= 0xef) return 3;
  if (leadByte >= 0xf0 && leadByte <= 0xf4) return 4;
  return 0;
}

function bytesToAscii(bytes: readonly number[], start: number, end: number): string {
  let out = '';
  for (let i = start; i < end; i++) {
    out += String.fromCharCode(bytes[i]!);
  }
  return out;
}

interface ParseStep {
  consumed: number;
  action: KeyAction;
}

/**
 * Stateful byte-stream parser that splits raw stdin chunks into semantic
 * KeyActions while keeping incomplete ANSI CSI/SS3/OSC and UTF-8 sequences
 * buffered across chunks.
 */
export class KeyParser {
  private pending: number[] = [];
  private _context: KeyContext;
  private readonly decoder = new TextDecoder('utf-8', { fatal: false });

  constructor(initialContext: KeyContext = 'chat') {
    this._context = initialContext;
  }

  get context(): KeyContext {
    return this._context;
  }

  setContext(context: KeyContext): void {
    this._context = context;
  }

  hasPending(): boolean {
    return this.pending.length > 0;
  }

  pendingLength(): number {
    return this.pending.length;
  }

  reset(): void {
    this.pending.length = 0;
  }

  /**
   * Feed a raw stdin chunk and return all complete KeyActions.
   * Incomplete escape or UTF-8 prefixes stay buffered until more bytes arrive
   * or flush() is called after DEFAULT_ESC_TIMEOUT_MS.
   */
  feed(chunk: Uint8Array | string, context: KeyContext = this._context): KeyAction[] {
    const bytes = typeof chunk === 'string' ? encoder.encode(chunk) : chunk;
    for (let i = 0; i < bytes.length; i++) {
      this.pending.push(bytes[i]!);
    }

    const actions: KeyAction[] = [];
    let offset = 0;

    while (offset < this.pending.length) {
      const step = this.parseNext(offset, context);
      if (!step) {
        break;
      }
      offset += step.consumed;
      const prev = actions[actions.length - 1];
      if (prev && prev.type === 'input' && step.action.type === 'input') {
        prev.text += step.action.text;
      } else {
        actions.push(step.action);
      }
    }

    if (offset > 0) {
      this.pending = this.pending.slice(offset);
    }
    return actions;
  }

  /**
   * Flush buffered bytes when the ESC timeout fires or stdin ends.
   * A bare [0x1b] resolves as the Esc key; truncated multi-byte sequences
   * emit { type: 'unknown' } instead of triggering an accidental interrupt.
   */
  flush(context: KeyContext = this._context): KeyAction[] {
    if (this.pending.length === 0) {
      return [];
    }
    if (this.pending.length === 1 && this.pending[0] === 0x1b) {
      this.pending.length = 0;
      return [resolveKeySequence('\x1b', context)];
    }
    const sequence = this.decoder.decode(Uint8Array.from(this.pending));
    this.pending.length = 0;
    return [{ type: 'unknown', sequence }];
  }

  private parseNext(offset: number, context: KeyContext): ParseStep | null {
    const b0 = this.pending[offset]!;

    if (b0 === 0x1b) {
      return this.parseEscape(offset, context);
    }

    if (b0 === 0x0d) {
      if (offset + 1 < this.pending.length && this.pending[offset + 1] === 0x0a) {
        return { consumed: 2, action: resolveKeySequence('\r\n', context) };
      }
      return { consumed: 1, action: resolveKeySequence('\r', context) };
    }

    if (b0 < 0x80) {
      const seq = String.fromCharCode(b0);
      return { consumed: 1, action: resolveKeySequence(seq, context) };
    }

    return this.parseUtf8(offset, context);
  }

  private parseEscape(offset: number, context: KeyContext): ParseStep | null {
    if (offset + 1 >= this.pending.length) {
      return null;
    }
    const b1 = this.pending[offset + 1]!;

    // Two consecutive ESC bytes: emit the first as standalone Esc immediately.
    if (b1 === 0x1b) {
      return { consumed: 1, action: resolveKeySequence('\x1b', context) };
    }

    if (b1 === 0x5b) {
      return this.parseCsi(offset, context);
    }

    if (b1 === 0x4f) {
      return this.parseSs3(offset, context);
    }

    // String sequences (OSC/DCS/SOS/PM/APC) terminated by BEL or ST (\x1b\\).
    if (b1 === 0x5d || b1 === 0x50 || b1 === 0x58 || b1 === 0x5e || b1 === 0x5f) {
      return this.parseStringSequence(offset);
    }

    if (b1 < 0x80) {
      const seq = String.fromCharCode(0x1b, b1);
      return { consumed: 2, action: resolveKeySequence(seq, context) };
    }

    const utf8 = this.parseUtf8(offset + 1, context);
    if (!utf8) {
      return null;
    }
    const seq = this.decoder.decode(
      Uint8Array.from(this.pending.slice(offset, offset + 1 + utf8.consumed)),
    );
    return { consumed: 1 + utf8.consumed, action: resolveKeySequence(seq, context) };
  }

  private parseCsi(offset: number, context: KeyContext): ParseStep | null {
    const limit = Math.min(this.pending.length, offset + MAX_CSI_LEN);
    for (let i = offset + 2; i < limit; i++) {
      const bi = this.pending[i]!;
      if (bi >= 0x40 && bi <= 0x7e) {
        const seq = bytesToAscii(this.pending, offset, i + 1);
        return { consumed: i + 1 - offset, action: resolveKeySequence(seq, context) };
      }
      if (bi < 0x20 || bi > 0x3f) {
        // Malformed CSI: drop before control bytes so Esc/Ctrl+C still fire.
        const end = bi < 0x20 ? i : i + 1;
        const seq = bytesToAscii(this.pending, offset, end);
        return { consumed: end - offset, action: { type: 'unknown', sequence: seq } };
      }
    }
    if (this.pending.length - offset < MAX_CSI_LEN) {
      return null;
    }
    const seq = bytesToAscii(this.pending, offset, offset + MAX_CSI_LEN);
    return { consumed: MAX_CSI_LEN, action: { type: 'unknown', sequence: seq } };
  }

  private parseSs3(offset: number, context: KeyContext): ParseStep | null {
    if (offset + 2 >= this.pending.length) {
      return null;
    }
    const b2 = this.pending[offset + 2]!;
    if (b2 >= 0x20 && b2 <= 0x7e) {
      const seq = bytesToAscii(this.pending, offset, offset + 3);
      return { consumed: 3, action: resolveKeySequence(seq, context) };
    }
    const end = b2 < 0x20 ? offset + 2 : offset + 3;
    const seq = bytesToAscii(this.pending, offset, end);
    return { consumed: end - offset, action: { type: 'unknown', sequence: seq } };
  }

  private parseStringSequence(offset: number): ParseStep | null {
    const limit = Math.min(this.pending.length, offset + MAX_STRING_SEQ_LEN);
    for (let i = offset + 2; i < limit; i++) {
      const bi = this.pending[i]!;
      if (bi === 0x07) {
        const seq = this.decoder.decode(Uint8Array.from(this.pending.slice(offset, i + 1)));
        return { consumed: i + 1 - offset, action: { type: 'unknown', sequence: seq } };
      }
      if (bi === 0x1b) {
        if (i + 1 >= this.pending.length) {
          return null;
        }
        if (this.pending[i + 1] === 0x5c) {
          const seq = this.decoder.decode(Uint8Array.from(this.pending.slice(offset, i + 2)));
          return { consumed: i + 2 - offset, action: { type: 'unknown', sequence: seq } };
        }
      }
    }
    if (this.pending.length - offset < MAX_STRING_SEQ_LEN) {
      return null;
    }
    const seq = this.decoder.decode(
      Uint8Array.from(this.pending.slice(offset, offset + MAX_STRING_SEQ_LEN)),
    );
    return { consumed: MAX_STRING_SEQ_LEN, action: { type: 'unknown', sequence: seq } };
  }

  private parseUtf8(offset: number, context: KeyContext): ParseStep | null {
    const b0 = this.pending[offset]!;
    const expected = utf8ExpectedLength(b0);
    if (expected === 0) {
      return {
        consumed: 1,
        action: { type: 'unknown', sequence: String.fromCharCode(b0) },
      };
    }
    if (offset + expected > this.pending.length) {
      return null;
    }
    for (let i = 1; i < expected; i++) {
      if ((this.pending[offset + i]! & 0xc0) !== 0x80) {
        return {
          consumed: 1,
          action: { type: 'unknown', sequence: String.fromCharCode(b0) },
        };
      }
    }
    const text = this.decoder.decode(
      Uint8Array.from(this.pending.slice(offset, offset + expected)),
    );
    return { consumed: expected, action: resolveKeySequence(text, context) };
  }
}
