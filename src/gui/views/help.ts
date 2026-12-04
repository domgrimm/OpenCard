import { getBindingLabels, type KeyAction, type KeyContext } from '../../keymap.ts';
import type { PixelCanvas } from '../canvas.ts';
import {
  drawHintBar,
  drawKeycap,
  drawStatusBarFrame,
  STATUS_TEXT_Y,
  type KeycapTone,
} from '../chrome.ts';
import { GUI_LAYOUT, GUI_THEME, type GuiState } from '../types.ts';

const NAMED_KEYS: Readonly<Record<string, string>> = {
  Enter: '⏎',
  Up: '↑',
  Down: '↓',
  Left: '←',
  Right: '→',
};

/** Turn a keymap label (`Alt+Enter`, `Ctrl+N`, `Alt+g`) into keycap text (`Alt⏎`, `Ctrl n`, `Alt g`). */
export function formatKeycapLabel(label: string): string {
  const parts = label.split('+');
  const key = parts.pop() ?? label;
  const keyText = NAMED_KEYS[key] ?? (key.length === 1 ? key.toLowerCase() : key);
  if (parts.length === 0) return keyText;
  const mods = parts.join(' ');
  return NAMED_KEYS[key] ? `${mods}${keyText}` : `${mods} ${keyText}`;
}

/** Keycap text for `action` in `context`, preferring `prefer` labels; `fallback` if unbound. */
export function keycapFor(
  action: KeyAction['type'],
  context: KeyContext,
  prefer: readonly string[] = [],
  fallback = '',
): string {
  const label = pickLabel(getBindingLabels(action, context), prefer);
  return label ? formatKeycapLabel(label) : fallback;
}

/** One cheat-sheet row: the keycap comes from the keymap so it cannot drift. */
interface SheetRow {
  readonly actions: readonly KeyAction['type'][];
  /** Preferred keymap labels, in order; first one bound wins, else first bound label. */
  readonly prefer?: readonly string[];
  /** Cap text to show instead of the label (e.g. `1-9`), still only when bound. */
  readonly display?: string;
  readonly label: string;
  readonly context?: KeyContext;
  readonly tone?: KeycapTone;
}

interface SheetSection {
  readonly title: string;
  readonly rows: readonly SheetRow[];
}

export interface ResolvedSheetRow {
  readonly key: string;
  readonly label: string;
  readonly tone: KeycapTone;
}

export interface ResolvedSheetSection {
  readonly title: string;
  readonly rows: readonly ResolvedSheetRow[];
}

function pickLabel(labels: readonly string[], prefer?: readonly string[]): string | undefined {
  for (const p of prefer ?? []) {
    if (labels.includes(p)) return p;
  }
  return labels[0];
}

function resolveRow(row: SheetRow, context: KeyContext): ResolvedSheetRow | null {
  const ctx = row.context ?? context;
  const keys: string[] = [];
  for (const action of row.actions) {
    const label = pickLabel(getBindingLabels(action, ctx), row.prefer);
    if (!label) return null;
    keys.push(formatKeycapLabel(label));
  }
  // Pairs like Alt k / Alt j collapse to `Alt kj`.
  let key = keys[0] ?? '';
  if (keys.length === 2) {
    const [a, b] = keys as [string, string];
    const ai = a.lastIndexOf(' ');
    const bi = b.lastIndexOf(' ');
    key =
      ai >= 0 && bi >= 0 && a.slice(0, ai) === b.slice(0, bi)
        ? `${a}${b.slice(bi + 1)}`
        : `${a}${b}`;
  }
  return { key: row.display ?? key, label: row.label, tone: row.tone ?? 'default' };
}

const WHEN_ASKED: SheetSection = {
  title: 'WHEN ASKED',
  rows: [
    { actions: ['approve'], prefer: ['y'], label: 'allow once', context: 'permission', tone: 'warn' },
    { actions: ['approve_always'], prefer: ['a'], label: 'always allow', context: 'permission', tone: 'warn' },
    { actions: ['reject'], prefer: ['n'], label: 'reject', context: 'permission', tone: 'warn' },
  ],
};

const GO_TO: SheetSection = {
  title: 'GO TO',
  rows: [
    { actions: ['session_list'], prefer: ['Alt+s'], label: 'sessions' },
    { actions: ['switch_server'], prefer: ['Alt+g'], label: 'servers' },
    { actions: ['new_session'], prefer: ['Ctrl+N'], label: 'new session' },
    { actions: ['quit'], prefer: ['Alt+q'], label: 'quit' },
  ],
};

const SHEETS: Partial<Record<KeyContext, readonly [SheetSection, readonly SheetSection[]]>> = {
  chat: [
    {
      title: 'CHAT',
      rows: [
        { actions: ['submit'], prefer: ['Enter'], label: 'send' },
        { actions: ['newline'], prefer: ['Alt+Enter'], label: 'new line' },
        { actions: ['interrupt'], prefer: ['Esc'], label: 'stop run' },
        { actions: ['scroll_down', 'scroll_up'], prefer: ['Alt+j', 'Alt+k'], label: 'scroll' },
        { actions: ['cycle_agent'], prefer: ['Tab'], label: 'next agent' },
        { actions: ['pick_model'], prefer: ['Alt+m'], label: 'model' },
        { actions: ['toggle_thinking'], prefer: ['Alt+t'], label: 'show thinking' },
      ],
    },
    [GO_TO, WHEN_ASKED],
  ],
  sessions: [
    {
      title: 'SESSIONS',
      rows: [
        { actions: ['submit'], prefer: ['Enter'], label: 'open' },
        { actions: ['nav_down', 'nav_up'], prefer: ['j', 'k'], label: 'move' },
        { actions: ['select_option'], prefer: ['1'], display: '1-9', label: 'open #' },
        { actions: ['new_session'], prefer: ['n'], label: 'new session' },
        { actions: ['filter'], prefer: ['/'], label: 'filter' },
        { actions: ['edit_item'], prefer: ['e'], label: 'rename' },
        { actions: ['archive_item'], prefer: ['a'], label: 'archive' },
        { actions: ['delete_item'], prefer: ['d'], label: 'delete' },
        { actions: ['retry'], prefer: ['Alt+r'], label: 'retry now' },
        { actions: ['back'], prefer: ['Esc'], label: 'projects' },
      ],
    },
    [
      {
        title: 'GO TO',
        rows: [
          { actions: ['switch_server'], prefer: ['Alt+g'], label: 'servers' },
          { actions: ['quit'], prefer: ['q', 'Alt+q'], label: 'quit' },
        ],
      },
      WHEN_ASKED,
    ],
  ],
  connect: [
    {
      title: 'ADD SERVER',
      rows: [
        { actions: ['submit'], prefer: ['Enter'], label: 'next / pair' },
        { actions: ['cycle_option'], prefer: ['Tab'], label: 'next field' },
        { actions: ['paste_remote'], prefer: ['Alt+p'], label: 'paste from device' },
        { actions: ['request_pair_code'], prefer: ['Alt+r'], label: 'ask server' },
        { actions: ['back'], prefer: ['Esc'], label: 'back' },
      ],
    },
    [
      {
        title: 'GO TO',
        rows: [{ actions: ['quit'], prefer: ['Alt+q'], label: 'quit' }],
      },
    ],
  ],
  paste: [
    {
      title: 'PASTE',
      rows: [
        { actions: ['submit'], prefer: ['Enter'], label: 'pair' },
        { actions: ['edit_item'], prefer: ['e'], label: 'edit first' },
        { actions: ['reject'], prefer: ['n'], label: 'discard' },
        { actions: ['regenerate'], prefer: ['Alt+n'], label: 'new address' },
        { actions: ['back'], prefer: ['Esc'], label: 'cancel' },
      ],
    },
    [
      {
        title: 'GO TO',
        rows: [{ actions: ['quit'], prefer: ['Alt+q'], label: 'quit' }],
      },
    ],
  ],
  projects: [
    {
      title: 'PROJECTS',
      rows: [
        { actions: ['submit'], prefer: ['Enter'], label: 'open sessions' },
        { actions: ['nav_down', 'nav_up'], prefer: ['j', 'k'], label: 'move' },
        { actions: ['select_option'], prefer: ['1'], display: '1-9', label: 'open #' },
        { actions: ['new_session'], prefer: ['n'], label: 'new session here' },
        { actions: ['filter'], prefer: ['/'], label: 'filter' },
        { actions: ['retry'], prefer: ['Alt+r'], label: 'refresh' },
        { actions: ['back'], prefer: ['Esc'], label: 'servers' },
      ],
    },
    [
      {
        title: 'GO TO',
        rows: [
          { actions: ['switch_server'], prefer: ['Alt+g'], label: 'servers' },
          { actions: ['quit'], prefer: ['q', 'Alt+q'], label: 'quit' },
        ],
      },
      WHEN_ASKED,
    ],
  ],
  servers: [
    {
      title: 'SERVERS',
      rows: [
        { actions: ['submit'], prefer: ['Enter'], label: 'connect' },
        { actions: ['nav_down', 'nav_up'], prefer: ['j', 'k'], label: 'move' },
        { actions: ['add_item'], prefer: ['+'], label: 'add' },
        { actions: ['edit_item'], prefer: ['e'], label: 'edit' },
        { actions: ['delete_item'], prefer: ['d'], label: 'delete' },
      ],
    },
    [
      {
        title: 'GO TO',
        rows: [{ actions: ['quit'], prefer: ['q', 'Alt+q'], label: 'quit' }],
      },
    ],
  ],
};

/** The context the overlay describes: the screen under it. */
export function helpContextFor(state: GuiState): KeyContext {
  if (state.paste) return 'paste';
  switch (state.activeView) {
    case 'sessions':
      return 'sessions';
    case 'servers':
      return 'servers';
    case 'projects':
      return 'projects';
    case 'connect':
      return 'connect';
    default:
      return 'chat';
  }
}

/** Build the two cheat-sheet columns for `context` from live keymap bindings. */
export function buildKeySheet(
  context: KeyContext,
): readonly [ResolvedSheetSection[], ResolvedSheetSection[]] {
  const sheet = SHEETS[context] ?? [GO_TO, [WHEN_ASKED]];
  const resolve = (section: SheetSection): ResolvedSheetSection => ({
    title: section.title,
    rows: section.rows
      .map((row) => resolveRow(row, context))
      .filter((row): row is ResolvedSheetRow => row !== null),
  });
  return [[resolve(sheet[0])], sheet[1].map(resolve)];
}

const KEY_COL_W = 44;
const ROW_STEP = GUI_LAYOUT.lineStep + 1;

function drawColumn(
  canvas: PixelCanvas,
  sections: readonly ResolvedSheetSection[],
  x: number,
  top: number,
  bottom: number,
): void {
  let y = top;
  sections.forEach((section, i) => {
    if (i > 0) y += 4;
    if (y + ROW_STEP > bottom) return;
    canvas.drawText(section.title, x, y + 1, GUI_THEME.textDim);
    y += ROW_STEP;
    for (const row of section.rows) {
      if (y + ROW_STEP > bottom) return;
      drawKeycap(canvas, x, y, row.key, row.tone);
      canvas.drawText(row.label, x + KEY_COL_W, y + 1, GUI_THEME.text, {
        maxWidth: 150 - KEY_COL_W,
      });
      y += ROW_STEP;
    }
  });
}

/** Render the full-screen keys overlay opened with `?` / Alt+?. */
export function renderHelpOverlay(state: GuiState, canvas: PixelCanvas): void {
  const w = canvas.width;
  const h = canvas.height;
  canvas.clear(GUI_THEME.bg);
  const bodyTop = drawStatusBarFrame(canvas);
  const capW = drawKeycap(canvas, 4, 2, '?', 'accent');
  canvas.drawText('Keys', 4 + capW + 5, STATUS_TEXT_Y, GUI_THEME.text);
  const context = helpContextFor(state);
  const where = `in ${context}`;
  canvas.drawText(where, w - 4 - canvas.measureText(where).width, STATUS_TEXT_Y, GUI_THEME.textMuted);

  const [left, right] = buildKeySheet(context);
  const colW = Math.floor((w - 12 - 8) / 2);
  const bottom = h - GUI_LAYOUT.hintBarH;
  drawColumn(canvas, left, 6, bodyTop + 4, bottom);
  drawColumn(canvas, right, 6 + colW + 8, bodyTop + 4, bottom);

  drawHintBar(canvas, [{ key: 'Esc', label: 'close' }]);
  const note = 'all keys remap in keymap.ts';
  canvas.drawText(
    note,
    w - 4 - canvas.measureText(note).width,
    bottom + 3,
    GUI_THEME.textDim,
  );
}
