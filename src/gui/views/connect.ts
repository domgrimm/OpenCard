import type { KeyAction } from '../../keymap.ts';
import {
  DEFAULT_LOCAL_BASE_URL,
  getProfileTokenSummary,
  type AuthRef,
  type Profile,
  type ProfileKind,
  type ProfileSummary,
} from '../../profiles.ts';
import { sanitizeDisplayText } from '../../ui/renderer.ts';
import { drawTextInputBox, type PixelCanvas } from '../canvas.ts';
import {
  drawHintBar,
  drawKeyHint,
  drawSelectedRow,
  drawStatusBarFrame,
  STATUS_TEXT_Y,
  type KeyHint,
} from '../chrome.ts';
import { CELL_WIDTH, FONT_HEIGHT } from '../font.ts';
import {
  GUI_THEME,
  type ConnectAuthMethod,
  type ConnectFieldId,
  type ConnectMethod,
  type ConnectViewState,
  type GuiState,
} from '../types.ts';

export const CONNECT_AUTH_METHODS: readonly ConnectAuthMethod[] = [
  'basic',
  'bearer',
  'pair-code',
  'none',
];

/** Auth choices offered by the step-2 selector (pairing has its own method). */
const SELECTABLE_AUTH: readonly ConnectAuthMethod[] = ['basic', 'bearer', 'none'];

export interface ConnectMethodInfo {
  readonly id: ConnectMethod;
  readonly kind: ProfileKind;
  readonly title: string;
  readonly detail: string;
  readonly tag?: string;
}

/** Step-1 choices in AddMethod order; digits 1-5 jump to them. */
export const CONNECT_METHODS: readonly ConnectMethodInfo[] = [
  {
    id: 'pair',
    kind: 'opentunnel',
    title: 'Pairing link',
    detail: 'type the link `opencode pair` prints',
    tag: 'NO PASSWORD',
  },
  {
    id: 'url',
    kind: 'tailscale',
    title: 'URL on LAN or Tailscale',
    detail: 'http://host:port + password or token',
  },
  { id: 'ssh', kind: 'ssh-tunnel', title: 'SSH tunnel', detail: 'forwarded to 127.0.0.1:port' },
  {
    id: 'proxy',
    kind: 'reverse-proxy',
    title: 'HTTPS reverse proxy',
    detail: 'https://… + bearer token',
  },
  {
    id: 'local',
    kind: 'local',
    title: 'This device',
    detail: 'opencode serve locally · needs ~300 MB',
  },
];

/** Every field the wizard can focus, in on-screen order. */
export const CONNECT_FIELD_ORDER: readonly ConnectFieldId[] = [
  'baseUrl',
  'port',
  'authMethod',
  'secret',
  'profileName',
  'openOnBoot',
];

const PAIR_LINK_MARKER = '/auth/connect/';
const DEFAULT_PORT = '4096';
const CODE_CHARS_PER_ROW = 32;

export function methodForKind(kind: ProfileKind): ConnectMethod {
  switch (kind) {
    case 'opentunnel':
      return 'pair';
    case 'tailscale':
      return 'url';
    case 'ssh-tunnel':
      return 'ssh';
    case 'reverse-proxy':
      return 'proxy';
    case 'local':
      return 'local';
  }
}

function methodInfo(method: ConnectMethod): ConnectMethodInfo {
  return CONNECT_METHODS.find((m) => m.id === method) ?? CONNECT_METHODS[0]!;
}

function authMethodFromProfile(profile?: Profile): ConnectAuthMethod {
  const kind = profile?.tokenRef?.kind;
  if (kind === 'basic' || kind === 'bearer' || kind === 'none') {
    return kind;
  }
  return 'none';
}

function portFromUrl(baseUrl: string): string {
  try {
    return new URL(baseUrl).port || DEFAULT_PORT;
  } catch {
    return DEFAULT_PORT;
  }
}

function localUrlForPort(port: string): string {
  return `http://127.0.0.1:${port || DEFAULT_PORT}`;
}

/** Accept `host:port` as well as full URLs; drop trailing slashes. */
export function normalizeServerUrl(text: string): string {
  const trimmed = sanitizeDisplayText(text).trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
}

/**
 * Split a typed or pasted pairing value into the bare code and, when the whole
 * `…/auth/connect/<code>` link was given, the server it belongs to.
 */
export function normalizePairInput(raw: string): { code: string; server?: string } {
  const compact = raw.replace(/\s+/g, '');
  const idx = compact.indexOf(PAIR_LINK_MARKER);
  if (idx < 0) {
    return { code: compact };
  }
  const code = compact
    .slice(idx + PAIR_LINK_MARKER.length)
    .replace(/[?#].*$/, '')
    .replace(/\/+$/, '');
  const prefix = compact.slice(0, idx);
  if (!prefix) {
    return { code };
  }
  try {
    const server = normalizeServerUrl(prefix);
    new URL(server);
    return { code, server };
  } catch {
    return { code };
  }
}

/** Kind saved for a paired server: the link's host decides where it lives. */
export function kindForPairUrl(baseUrl: string): ProfileKind {
  try {
    const url = new URL(baseUrl);
    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return 'local';
    return url.protocol === 'https:' ? 'opentunnel' : 'tailscale';
  } catch {
    return 'opentunnel';
  }
}

/** Pairing code laid out in groups of 4, 8 groups per row, scrolled to the cursor. */
export function formatPairCodeRows(
  code: string,
  cursor: number,
  maxRows = 2,
): { rows: string[]; cursorRow: number; cursorCol: number } {
  const pos = Math.max(0, Math.min(cursor, code.length));
  const absRow = Math.floor(pos / CODE_CHARS_PER_ROW);
  const firstRow = Math.max(0, absRow - (maxRows - 1));
  const rows: string[] = [];
  for (let r = firstRow; r < firstRow + maxRows; r++) {
    const chunk = code.slice(r * CODE_CHARS_PER_ROW, (r + 1) * CODE_CHARS_PER_ROW);
    if (!chunk && r > absRow) break;
    rows.push(chunk.match(/.{1,4}/g)?.join(' ') ?? '');
  }
  const inRow = pos % CODE_CHARS_PER_ROW;
  return { rows, cursorRow: absRow - firstRow, cursorCol: inRow + Math.floor(inRow / 4) };
}

/** Focusable fields for the current step/method (secret skipped for no-auth). */
export function getWizardFields(state: ConnectViewState): readonly ConnectFieldId[] {
  if (state.step === 3) {
    return ['profileName', 'openOnBoot'];
  }
  if (state.step !== 2) {
    return [];
  }
  const withSecret = (fields: ConnectFieldId[]): ConnectFieldId[] =>
    state.authMethod === 'none' ? fields : [...fields, 'secret'];
  switch (state.method ?? 'pair') {
    case 'pair':
      return ['baseUrl', 'secret'];
    case 'proxy':
      return ['baseUrl', 'secret'];
    case 'url':
      return withSecret(['baseUrl', 'authMethod']);
    case 'ssh':
    case 'local':
      return withSecret(['port', 'authMethod']);
  }
}

/** Build a `ConnectViewState` initialized from saved `profiles` (servers list showing). */
export function createConnectViewState(
  profiles: readonly ProfileSummary[],
  selectedName?: string,
): ConnectViewState {
  const found = profiles.findIndex((p) =>
    selectedName ? p.name === selectedName : p.isDefault,
  );
  const idx = Math.max(0, found);
  const picked = profiles[idx];
  const base: ConnectViewState = {
    profiles,
    selectedProfileIndex: idx,
    isNewProfile: !picked,
    focus: 'baseUrl',
    profileName: picked?.name ?? '',
    profileNameCursor: picked?.name.length ?? 0,
    kind: picked?.profile.kind ?? 'opentunnel',
    baseUrl: picked?.profile.baseUrl ?? '',
    baseUrlCursor: picked?.profile.baseUrl.length ?? 0,
    authMethod: picked ? authMethodFromProfile(picked.profile) : 'pair-code',
    secret: '',
    secretCursor: 0,
    busy: false,
    step: 0,
  };
  return picked ? prefillFromProfile(base, picked, 0) : base;
}

function prefillFromProfile(
  state: ConnectViewState,
  picked: ProfileSummary,
  step: 0 | 2,
): ConnectViewState {
  const method = methodForKind(picked.profile.kind);
  const port = portFromUrl(picked.profile.baseUrl);
  return {
    ...state,
    step,
    method,
    isNewProfile: false,
    editingName: picked.name,
    profileName: picked.name,
    profileNameCursor: picked.name.length,
    kind: picked.profile.kind,
    baseUrl: picked.profile.baseUrl,
    baseUrlCursor: picked.profile.baseUrl.length,
    port,
    portCursor: port.length,
    authMethod: method === 'pair' ? 'pair-code' : authMethodFromProfile(picked.profile),
    secret: '',
    secretCursor: 0,
    openOnBoot: Boolean(picked.openOnBoot),
    existingTokenSummary: getProfileTokenSummary(picked.profile).label,
    check: undefined,
    confirmDelete: false,
    errorMessage: undefined,
    statusMessage: undefined,
    focus: method === 'ssh' || method === 'local' ? 'port' : 'baseUrl',
  };
}

function applyMethodDefaults(state: ConnectViewState, method: ConnectMethod): ConnectViewState {
  const info = methodInfo(method);
  const common = {
    ...state,
    method,
    kind: info.kind,
    secret: '',
    secretCursor: 0,
    check: undefined,
    errorMessage: undefined,
  };
  switch (method) {
    case 'pair':
      return { ...common, baseUrl: '', baseUrlCursor: 0, authMethod: 'pair-code', focus: 'baseUrl' };
    case 'url':
      return { ...common, baseUrl: '', baseUrlCursor: 0, authMethod: 'basic', focus: 'baseUrl' };
    case 'proxy':
      return {
        ...common,
        baseUrl: 'https://',
        baseUrlCursor: 8,
        authMethod: 'bearer',
        focus: 'baseUrl',
      };
    case 'ssh':
    case 'local': {
      const baseUrl = localUrlForPort(DEFAULT_PORT);
      return {
        ...common,
        port: DEFAULT_PORT,
        portCursor: DEFAULT_PORT.length,
        baseUrl,
        baseUrlCursor: baseUrl.length,
        authMethod: 'basic',
        focus: 'port',
      };
    }
  }
}

/** Open the add-server wizard at step 1 (method). */
export function beginAddWizard(state: ConnectViewState): ConnectViewState {
  return {
    ...state,
    step: 1,
    method: 'pair',
    isNewProfile: true,
    editingName: undefined,
    profileName: '',
    profileNameCursor: 0,
    kind: 'opentunnel',
    baseUrl: '',
    baseUrlCursor: 0,
    authMethod: 'pair-code',
    secret: '',
    secretCursor: 0,
    openOnBoot: false,
    existingTokenSummary: undefined,
    check: undefined,
    confirmDelete: false,
    errorMessage: undefined,
    statusMessage: undefined,
    focus: 'baseUrl',
  };
}

/** Open the wizard prefilled at step 2 for the saved profile at `index`. */
export function beginEditWizard(state: ConnectViewState, index: number): ConnectViewState {
  const picked = state.profiles[index];
  if (!picked) return beginAddWizard(state);
  return prefillFromProfile({ ...state, selectedProfileIndex: index }, picked, 2);
}

/** Default step-3 name: the edited profile's, else the server's host. */
function suggestProfileName(state: ConnectViewState): string {
  if (state.editingName) return state.editingName;
  let stem = 'server';
  if (state.method === 'local') {
    stem = 'local';
  } else {
    try {
      const host = new URL(normalizeServerUrl(state.baseUrl)).hostname;
      const isIp = /^[\d.]+$/.test(host) || host.includes(':') || host.startsWith('[');
      if (state.method === 'ssh' || host === '127.0.0.1') stem = 'tunnel';
      else if (!isIp) stem = host.split('.')[0] || 'server';
    } catch {
      // Keep the generic stem for unparsable input.
    }
  }
  const taken = new Set(state.profiles.map((p) => p.name));
  let name = stem;
  for (let n = 2; taken.has(name); n++) name = `${stem}-${n}`;
  return name;
}

/** Move from step 2 to step 3 once the probe succeeded. */
export function enterTestStep(
  state: ConnectViewState,
  check: NonNullable<ConnectViewState['check']>,
): ConnectViewState {
  const name = state.profileName || suggestProfileName(state);
  return {
    ...state,
    step: 3,
    check,
    busy: false,
    errorMessage: undefined,
    statusMessage: undefined,
    profileName: name,
    profileNameCursor: name.length,
    focus: 'profileName',
  };
}

function editSingleLineField(
  text: string,
  cursor: number,
  action: KeyAction,
): { text: string; cursor: number } | null {
  const pos = Math.max(0, Math.min(cursor, text.length));
  switch (action.type) {
    case 'input': {
      const clean = action.text.replace(/[\r\n]+/g, '');
      if (clean.length === 0) return { text, cursor: pos };
      return {
        text: text.slice(0, pos) + clean + text.slice(pos),
        cursor: pos + clean.length,
      };
    }
    case 'backspace': {
      if (pos === 0) return { text, cursor: 0 };
      const chars = Array.from(text.slice(0, pos));
      const removed = chars.pop() ?? '';
      const nextPos = pos - removed.length;
      return { text: text.slice(0, nextPos) + text.slice(pos), cursor: nextPos };
    }
    case 'delete': {
      if (pos >= text.length) return { text, cursor: pos };
      const cp = text.codePointAt(pos);
      const step = cp !== undefined && cp > 0xffff ? 2 : 1;
      return { text: text.slice(0, pos) + text.slice(pos + step), cursor: pos };
    }
    case 'clear_line':
      return { text: '', cursor: 0 };
    case 'delete_word': {
      if (pos === 0) return { text, cursor: 0 };
      let idx = pos;
      while (idx > 0 && text[idx - 1] === ' ') idx--;
      while (idx > 0 && text[idx - 1] !== ' ') idx--;
      return { text: text.slice(0, idx) + text.slice(pos), cursor: idx };
    }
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

export type ConnectCommand = 'probe' | 'save' | 'cancel' | 'request_pair';

export interface ConnectActionResult {
  readonly state: ConnectViewState;
  readonly command?: ConnectCommand;
}

function moveFocus(state: ConnectViewState, delta: number): ConnectViewState {
  const fields = getWizardFields(state);
  if (fields.length === 0) return state;
  const idx = Math.max(0, fields.indexOf(state.focus));
  const next = fields[(idx + delta + fields.length) % fields.length] ?? fields[0]!;
  return { ...state, focus: next };
}

function applyMethodStep(state: ConnectViewState, action: KeyAction): ConnectActionResult {
  const current = Math.max(
    0,
    CONNECT_METHODS.findIndex((m) => m.id === state.method),
  );
  const select = (index: number): ConnectActionResult => {
    const n = CONNECT_METHODS.length;
    const method = CONNECT_METHODS[((index % n) + n) % n]!.id;
    return { state: { ...state, method } };
  };
  switch (action.type) {
    case 'nav_up':
    case 'scroll_up':
      return select(current - 1);
    case 'nav_down':
    case 'scroll_down':
      return select(current + 1);
    case 'cycle_option':
      return select(current + action.direction);
    case 'select_option':
      return action.index < CONNECT_METHODS.length ? select(action.index) : { state };
    case 'input': {
      if (action.text === 'k') return select(current - 1);
      if (action.text === 'j') return select(current + 1);
      const digit = Number.parseInt(action.text, 10);
      if (digit >= 1 && digit <= CONNECT_METHODS.length) return select(digit - 1);
      return { state };
    }
    case 'submit': {
      const method = state.method ?? 'pair';
      const editing = state.editingName
        ? state.profiles.find((p) => p.name === state.editingName)
        : undefined;
      let next: ConnectViewState;
      if (state.kind === methodInfo(method).kind) {
        next = { ...state, errorMessage: undefined };
      } else if (editing && methodForKind(editing.profile.kind) === method) {
        next = prefillFromProfile(state, editing, 2);
      } else {
        next = applyMethodDefaults(state, method);
      }
      const fields = getWizardFields({ ...next, step: 2 });
      return {
        state: { ...next, step: 2, focus: fields.includes(next.focus) ? next.focus : fields[0]! },
      };
    }
    default:
      return { state };
  }
}

function applyDetailsStep(state: ConnectViewState, action: KeyAction): ConnectActionResult {
  if (action.type === 'submit') return { state, command: 'probe' };
  if (action.type === 'request_pair_code') {
    return state.method === 'pair' ? { state, command: 'request_pair' } : { state };
  }

  if (state.focus === 'authMethod') {
    const delta =
      action.type === 'cursor_left' ? -1 : action.type === 'cursor_right' ? 1 : 0;
    const isSpace = action.type === 'input' && action.text === ' ';
    if (delta !== 0 || isSpace) {
      const idx = Math.max(0, SELECTABLE_AUTH.indexOf(state.authMethod));
      const n = SELECTABLE_AUTH.length;
      const authMethod = SELECTABLE_AUTH[(idx + (delta || 1) + n) % n]!;
      return { state: { ...state, authMethod, errorMessage: undefined } };
    }
    return { state };
  }

  if (state.focus === 'port') {
    if (action.type === 'input' && !/^\d+$/.test(action.text)) return { state };
    const edited = editSingleLineField(state.port ?? '', state.portCursor ?? 0, action);
    if (!edited) return { state };
    const port = edited.text.slice(0, 5);
    const baseUrl = localUrlForPort(port);
    return {
      state: {
        ...state,
        port,
        portCursor: Math.min(edited.cursor, port.length),
        baseUrl,
        baseUrlCursor: baseUrl.length,
        errorMessage: undefined,
      },
    };
  }

  if (state.focus === 'baseUrl') {
    const edited = editSingleLineField(state.baseUrl, state.baseUrlCursor, action);
    if (!edited) return { state };
    return {
      state: {
        ...state,
        baseUrl: edited.text,
        baseUrlCursor: edited.cursor,
        check: undefined,
        errorMessage: undefined,
      },
    };
  }

  if (state.focus === 'secret') {
    const edited = editSingleLineField(state.secret, state.secretCursor, action);
    if (!edited) return { state };
    if (state.method !== 'pair') {
      return {
        state: { ...state, secret: edited.text, secretCursor: edited.cursor, errorMessage: undefined },
      };
    }
    const pair = normalizePairInput(edited.text);
    const changed = pair.code !== edited.text;
    return {
      state: {
        ...state,
        secret: pair.code,
        secretCursor: changed ? pair.code.length : edited.cursor,
        ...(pair.server ? { baseUrl: pair.server, baseUrlCursor: pair.server.length } : {}),
        errorMessage: undefined,
      },
    };
  }

  return { state };
}

function applySaveStep(state: ConnectViewState, action: KeyAction): ConnectActionResult {
  if (action.type === 'submit') return { state, command: 'save' };
  if (action.type === 'input' && action.text === ' ') {
    return { state: { ...state, openOnBoot: !state.openOnBoot } };
  }
  if (state.focus === 'profileName') {
    const edited = editSingleLineField(state.profileName, state.profileNameCursor, action);
    if (edited) {
      return {
        state: {
          ...state,
          profileName: edited.text,
          profileNameCursor: edited.cursor,
          errorMessage: undefined,
        },
      };
    }
  }
  return { state };
}

/** Pure reducer for the 3-step add/edit server wizard. */
export function applyConnectKeyAction(
  state: ConnectViewState,
  action: KeyAction,
): ConnectActionResult {
  const step = state.step ?? 0;
  if (state.busy || step === 0) {
    return { state };
  }

  if (action.type === 'back') {
    if (step === 1) return { state, command: 'cancel' };
    return {
      state: {
        ...state,
        step: step === 3 ? 2 : 1,
        errorMessage: undefined,
        statusMessage: undefined,
        ...(step === 3 ? { focus: getWizardFields({ ...state, step: 2 })[0]! } : {}),
      },
    };
  }

  if (step === 1) {
    return applyMethodStep(state, action);
  }

  if (action.type === 'cycle_option') {
    return { state: moveFocus(state, action.direction) };
  }
  if (action.type === 'nav_up' || action.type === 'scroll_up') {
    return { state: moveFocus(state, -1) };
  }
  if (action.type === 'nav_down' || action.type === 'scroll_down') {
    return { state: moveFocus(state, 1) };
  }

  return step === 2 ? applyDetailsStep(state, action) : applySaveStep(state, action);
}

function buildAuthRef(
  kind: 'basic' | 'bearer',
  existingRef: AuthRef | undefined,
  tokenFile: string | undefined,
): AuthRef {
  const usernameProp =
    kind === 'basic'
      ? { username: existingRef?.username ?? 'opencode' }
      : {};
  if (tokenFile) {
    return { kind, ...usernameProp, file: tokenFile };
  }
  const hasExistingFile = Boolean(existingRef?.file);
  const hasExistingEnv = Boolean(existingRef?.env);
  if (hasExistingFile || hasExistingEnv) {
    return {
      kind,
      ...usernameProp,
      ...(existingRef?.env ? { env: existingRef.env } : {}),
      ...(existingRef?.file ? { file: existingRef.file } : {}),
    };
  }
  return {
    kind,
    ...usernameProp,
    env: kind === 'basic' ? 'OPENCODE_PASSWORD' : 'OPENCODE_TOKEN',
  };
}

/** The saved profile the wizard is editing, if any. */
export function getEditedProfile(state: ConnectViewState): Profile | undefined {
  if (state.editingName) {
    return state.profiles.find((p) => p.name === state.editingName)?.profile;
  }
  return !state.isNewProfile
    ? state.profiles[state.selectedProfileIndex]?.profile
    : undefined;
}

/**
 * Build a secret-free `Profile` record from the wizard state.
 * Raw credentials/pairing codes are returned separately so callers can store
 * them in `env` or `0o600` token files without ever persisting secrets in `profiles.json`.
 */
export function buildProfileFromConnectState(
  state: ConnectViewState,
  tokenFile?: string,
): {
  readonly name: string;
  readonly profile: Profile;
  readonly secret: string;
  readonly isPairCode: boolean;
} {
  const name = sanitizeDisplayText(state.profileName).trim() || 'remote';
  const baseUrl = normalizeServerUrl(state.baseUrl);
  const existing = getEditedProfile(state);
  const isPairCode = state.authMethod === 'pair-code';

  // Re-saving a paired server without a new code keeps whatever auth it already had.
  const keepExisting = isPairCode && !tokenFile && existing?.tokenRef !== undefined;
  const tokenRef: AuthRef = keepExisting
    ? { ...existing!.tokenRef! }
    : state.authMethod === 'none'
      ? { kind: 'none' }
      : buildAuthRef(
          state.authMethod === 'basic' || isPairCode ? 'basic' : 'bearer',
          existing?.tokenRef,
          tokenFile,
        );

  const kind = state.method === 'pair' ? kindForPairUrl(baseUrl) : state.kind;
  const profile: Profile = {
    kind,
    baseUrl,
    ...(existing?.description ? { description: existing.description } : {}),
    tokenRef,
    ...(existing?.headers ? { headers: { ...existing.headers } } : {}),
    ...(existing?.sshTunnel ? { sshTunnel: { ...existing.sshTunnel } } : {}),
    ...(existing?.lastUsedAt ? { lastUsedAt: existing.lastUsedAt } : {}),
  };

  return { name, profile, secret: state.secret, isPairCode };
}

const STEP_TITLES: Record<1 | 2 | 3, string> = {
  1: 'Add server',
  2: 'Server details',
  3: 'Test & save',
};

function stepTitle(c: ConnectViewState): string {
  const step = (c.step || 1) as 1 | 2 | 3;
  if (step === 1 && c.editingName && !c.isNewProfile) return `Edit ${c.editingName}`;
  if (step === 2) return methodInfo(c.method ?? 'pair').title;
  return STEP_TITLES[step];
}

function drawWizardStatusBar(canvas: PixelCanvas, c: ConnectViewState): void {
  drawStatusBarFrame(canvas);
  const w = canvas.width;
  const step = c.step || 1;
  canvas.drawText('‹', 4, STATUS_TEXT_Y, GUI_THEME.textMuted);
  canvas.drawText(sanitizeDisplayText(stepTitle(c)), 15, STATUS_TEXT_Y, GUI_THEME.text, {
    maxWidth: w - 80,
  });
  const label = `${step}/3`;
  const labelX = w - 4 - canvas.measureText(label).width;
  canvas.drawText(label, labelX, STATUS_TEXT_Y, GUI_THEME.textMuted);
  const dotsX = labelX - 5 - (3 * 8 + 2 * 2);
  for (let i = 1; i <= 3; i++) {
    const color =
      i < step ? GUI_THEME.accentDark : i === step ? GUI_THEME.accent : GUI_THEME.border;
    canvas.fillRect(dotsX + (i - 1) * 10, 5, 8, 3, color);
  }
}

function inputColors(focused: boolean) {
  return {
    focused,
    fillColor: GUI_THEME.bgInput,
    borderColor: GUI_THEME.border,
    focusBorderColor: GUI_THEME.borderFocus,
    textColor: GUI_THEME.text,
    placeholderColor: GUI_THEME.textDim,
    cursorColor: GUI_THEME.accent,
  } as const;
}

const LABEL_W = 36;

function drawLabeledInput(
  canvas: PixelCanvas,
  y: number,
  label: string,
  text: string,
  cursor: number,
  focused: boolean,
  placeholder: string,
  maskChar?: string,
): void {
  canvas.drawText(label, 6, y + 4, GUI_THEME.textMuted);
  const x = 6 + LABEL_W + 6;
  drawTextInputBox(
    canvas,
    { x, y, w: canvas.width - 6 - x, h: 14 },
    { ...inputColors(focused), text, cursor, placeholder, ...(maskChar ? { maskChar } : {}) },
  );
}

function authLabel(method: ConnectAuthMethod): string {
  switch (method) {
    case 'basic':
      return 'password';
    case 'bearer':
      return 'token';
    case 'pair-code':
      return 'pairing code';
    case 'none':
      return 'none';
  }
}

function drawAuthSelector(canvas: PixelCanvas, y: number, c: ConnectViewState): void {
  const focused = c.focus === 'authMethod';
  canvas.drawText('Auth', 6, y + 4, GUI_THEME.textMuted);
  const x = 6 + LABEL_W + 6;
  const w = canvas.width - 6 - x;
  canvas.fillRoundedRect(x, y, w, 14, 2, GUI_THEME.bgInput);
  canvas.strokeRoundedRect(x, y, w, 14, 2, focused ? GUI_THEME.borderFocus : GUI_THEME.border);
  const arrow = focused ? GUI_THEME.accent : GUI_THEME.textDim;
  canvas.drawText('‹', x + 4, y + 4, arrow);
  canvas.drawText(authLabel(c.authMethod), x + 14, y + 4, GUI_THEME.text);
  canvas.drawText('›', x + w - 9, y + 4, arrow);
}

function drawMessageLine(canvas: PixelCanvas, y: number, c: ConnectViewState, idle: string): void {
  const w = canvas.width - 12;
  if (c.busy) {
    canvas.drawText(c.statusMessage ?? 'Testing…', 6, y, GUI_THEME.textMuted, { maxWidth: w });
  } else if (c.errorMessage) {
    const lines = canvas.wrapTextToWidth(sanitizeDisplayText(c.errorMessage), w);
    canvas.drawText(lines[0] ?? '', 6, y, GUI_THEME.red, { maxWidth: w });
    if (lines[1]) canvas.drawText(lines.slice(1).join(' '), 6, y + 10, GUI_THEME.red, { maxWidth: w });
  } else {
    canvas.drawText(idle, 6, y, GUI_THEME.textDim, { maxWidth: w });
  }
}

function renderMethodStep(c: ConnectViewState, canvas: PixelCanvas): void {
  const w = canvas.width;
  canvas.drawText('How do you reach the server?', 6, 18, GUI_THEME.textMuted);
  CONNECT_METHODS.forEach((m, i) => {
    const y = 30 + i * 22;
    const selected = m.id === (c.method ?? 'pair');
    if (selected) drawSelectedRow(canvas, 0, y, w, 22);
    canvas.drawText(selected ? '●' : '○', 6, y + 1, selected ? GUI_THEME.accent : GUI_THEME.textDim);
    canvas.drawText(m.title, 19, y + 1, GUI_THEME.text);
    if (m.tag) {
      canvas.drawText(m.tag, w - 6 - canvas.measureText(m.tag).width, y + 1, GUI_THEME.green);
    }
    canvas.drawText(m.detail, 19, y + 12, selected ? GUI_THEME.textMuted : GUI_THEME.textDim, {
      maxWidth: w - 25,
    });
  });
  if (c.errorMessage) {
    canvas.drawText(sanitizeDisplayText(c.errorMessage), 6, 142, GUI_THEME.red, { maxWidth: w - 12 });
  }
  drawHintBar(
    canvas,
    [
      { key: '↑↓', label: 'choose' },
      { key: '1-5', label: 'jump' },
      { key: '⏎', label: 'next' },
    ],
    { key: 'Esc', label: 'cancel' },
  );
}

function renderPairStep(c: ConnectViewState, canvas: PixelCanvas): void {
  const w = canvas.width;
  canvas.drawText('On the host run', 6, 20, GUI_THEME.textMuted);
  const chipX = 6 + canvas.measureText('On the host run').width + 5;
  const chip = 'opencode pair';
  canvas.fillRoundedRect(chipX, 17, canvas.measureText(chip).width + 8, 12, 2, GUI_THEME.bgElevated);
  canvas.strokeRoundedRect(chipX, 17, canvas.measureText(chip).width + 8, 12, 2, GUI_THEME.borderMuted);
  canvas.drawText(chip, chipX + 4, 20, GUI_THEME.text);

  drawLabeledInput(
    canvas,
    32,
    'Server',
    c.baseUrl,
    c.baseUrlCursor,
    c.focus === 'baseUrl',
    'host:port or https://…',
  );
  if (c.check?.serverVersion) {
    canvas.drawText('✓', w - 16, 36, GUI_THEME.green);
  }

  canvas.drawText('Code · text after /auth/connect/', 6, 50, GUI_THEME.textMuted, {
    maxWidth: w - 70,
  });
  const count = `${c.secret.length} chars`;
  canvas.drawText(count, w - 6 - canvas.measureText(count).width, 50, GUI_THEME.textDim);

  const focused = c.focus === 'secret';
  const boxY = 60;
  canvas.fillRoundedRect(6, boxY, w - 12, 26, 2, GUI_THEME.bgInput);
  canvas.strokeRoundedRect(6, boxY, w - 12, 26, 2, focused ? GUI_THEME.borderFocus : GUI_THEME.border);
  if (c.secret.length === 0) {
    canvas.drawText('paste or type the code or the whole link', 10, boxY + 4, GUI_THEME.textDim);
    if (focused) canvas.fillRect(10, boxY + 3, 6, 9, GUI_THEME.accent);
  } else {
    const layout = formatPairCodeRows(c.secret, c.secretCursor);
    layout.rows.forEach((row, i) => {
      canvas.drawText(row, 10, boxY + 4 + i * 12, GUI_THEME.text);
    });
    if (focused) {
      const cx = 10 + layout.cursorCol * CELL_WIDTH;
      const cy = boxY + 3 + layout.cursorRow * 12;
      canvas.fillRect(cx, cy, 2, FONT_HEIGHT + 2, GUI_THEME.accent);
    }
  }

  drawMessageLine(canvas, 90, c, 'Groups of 4 so you can check against the host.');

  const hintY = 113;
  const pasteW = drawKeyHint(canvas, 6, hintY, {
    key: 'Alt p',
    label: 'paste from other device',
    tone: 'accent',
  });
  drawKeyHint(canvas, 6 + pasteW + 8, hintY, { key: 'Alt r', label: 'ask server' });

  drawHintBar(
    canvas,
    [
      { key: '⏎', label: 'pair' },
      { key: 'Tab', label: 'field' },
    ],
    { key: 'Esc', label: 'back' },
  );
}

function methodIntro(method: ConnectMethod, port: string): string {
  switch (method) {
    case 'url':
      return 'Server URL and its password or token';
    case 'ssh':
      return `ssh -N -L ${port}:127.0.0.1:<port> host`;
    case 'proxy':
      return 'HTTPS URL of the proxy + bearer token';
    case 'local':
      return `opencode serve --port ${port} on this device`;
    case 'pair':
      return '';
  }
}

function renderDetailsStep(c: ConnectViewState, canvas: PixelCanvas): void {
  const method = c.method ?? 'url';
  if (method === 'pair') {
    renderPairStep(c, canvas);
    return;
  }
  canvas.drawText(methodIntro(method, c.port ?? DEFAULT_PORT), 6, 18, GUI_THEME.textMuted, {
    maxWidth: canvas.width - 12,
  });

  let y = 30;
  if (method === 'ssh' || method === 'local') {
    drawLabeledInput(canvas, y, 'Port', c.port ?? '', c.portCursor ?? 0, c.focus === 'port', DEFAULT_PORT);
  } else {
    drawLabeledInput(
      canvas,
      y,
      'URL',
      c.baseUrl,
      c.baseUrlCursor,
      c.focus === 'baseUrl',
      method === 'proxy' ? 'https://opencode.example.com' : 'http://host:port',
    );
  }
  y += 18;
  if (method !== 'proxy') {
    drawAuthSelector(canvas, y, c);
    y += 18;
  }
  if (c.authMethod !== 'none') {
    const keep = c.editingName && c.existingTokenSummary ? 'blank keeps saved' : '';
    drawLabeledInput(
      canvas,
      y,
      c.authMethod === 'basic' ? 'Pass' : 'Token',
      c.secret,
      c.secretCursor,
      c.focus === 'secret',
      keep || (c.authMethod === 'basic' ? 'server password' : 'bearer token'),
      '•',
    );
    y += 18;
  }
  drawMessageLine(canvas, y + 4, c, 'Tested before anything is saved.');

  const hints: KeyHint[] = [
    { key: '⏎', label: 'test' },
    { key: 'Tab', label: 'field' },
  ];
  if (c.focus === 'authMethod') hints.push({ key: '←→', label: 'auth' });
  drawHintBar(canvas, hints, { key: 'Esc', label: 'back' });
}

function credentialRow(c: ConnectViewState): { ok: boolean; text: string; detail: string } {
  switch (c.check?.credential) {
    case 'paired':
      return { ok: true, text: 'Paired, token ready', detail: '0600 on save' };
    case 'entered':
      return {
        ok: true,
        text: c.authMethod === 'basic' ? 'Password accepted' : 'Token accepted',
        detail: '0600 on save',
      };
    case 'saved':
      return { ok: true, text: 'Saved credential works', detail: 'kept' };
    default:
      return { ok: true, text: 'No credential needed', detail: '' };
  }
}

function drawCheckRow(
  canvas: PixelCanvas,
  y: number,
  ok: boolean,
  text: string,
  detail: string,
): void {
  canvas.drawText(ok ? '✓' : '✗', 6, y, ok ? GUI_THEME.green : GUI_THEME.red);
  const dw = detail ? canvas.measureText(detail).width : 0;
  canvas.drawText(text, 17, y, GUI_THEME.text, { maxWidth: canvas.width - 30 - dw });
  if (detail) {
    canvas.drawText(detail, canvas.width - 6 - dw, y, GUI_THEME.textMuted);
  }
}

function tokenFileNote(c: ConnectViewState): [string, string] {
  const safe = (c.profileName.trim() || 'server').replace(/[^a-zA-Z0-9._-]+/g, '-');
  switch (c.check?.credential) {
    case 'paired':
    case 'entered':
      return [`Token → tokens/${safe}.token (mode 0600).`, 'profiles.json keeps a reference only.'];
    case 'saved':
      return ['Keeps the saved credential reference.', 'profiles.json never holds secrets.'];
    default:
      return ['No credential is stored for this server.', ''];
  }
}

function renderSaveStep(c: ConnectViewState, canvas: PixelCanvas): void {
  const w = canvas.width;
  const check = c.check;
  drawCheckRow(
    canvas,
    19,
    Boolean(check?.serverVersion),
    'Reached server',
    check?.serverVersion ? `OpenCode ${check.serverVersion}` : '',
  );
  const cred = credentialRow(c);
  drawCheckRow(canvas, 32, cred.ok, cred.text, cred.detail);
  if (check?.sessionsError) {
    drawCheckRow(canvas, 45, false, 'Sessions not listed', sanitizeDisplayText(check.sessionsError).slice(0, 18));
  } else {
    drawCheckRow(canvas, 45, true, 'Sessions listed', `${check?.sessionsFound ?? 0} found`);
  }
  canvas.drawLine(6, 57, w - 7, 57, GUI_THEME.borderMuted);

  canvas.drawText('Name', 6, 64, GUI_THEME.textMuted);
  drawTextInputBox(
    canvas,
    { x: 42, y: 60, w: w - 48, h: 14 },
    {
      ...inputColors(c.focus === 'profileName'),
      text: c.profileName,
      cursor: c.profileNameCursor,
      placeholder: 'server name',
    },
  );

  const boxFocused = c.focus === 'openOnBoot';
  const boxColor = c.openOnBoot || boxFocused ? GUI_THEME.accent : GUI_THEME.textDim;
  canvas.strokeRect(6, 80, 7, 7, boxColor);
  if (c.openOnBoot) {
    canvas.fillRect(8, 82, 3, 3, GUI_THEME.accent);
  }
  canvas.drawText('Open this server on boot', 19, 80, boxFocused ? GUI_THEME.text : GUI_THEME.textMuted);

  if (c.busy || c.errorMessage) {
    drawMessageLine(canvas, 131, c, '');
  } else {
    const [l1, l2] = tokenFileNote(c);
    canvas.drawText(l1, 6, 131, GUI_THEME.textDim, { maxWidth: w - 12 });
    if (l2) canvas.drawText(l2, 6, 143, GUI_THEME.textDim, { maxWidth: w - 12 });
  }

  drawHintBar(
    canvas,
    [
      { key: '⏎', label: 'save & open' },
      { key: 'Tab', label: 'field' },
      { key: 'Spc', label: 'toggle' },
    ],
    { key: 'Esc', label: 'back' },
  );
}

/** Render the 320x170 add/edit server wizard (steps 1-3). */
export function renderConnectView(state: GuiState, canvas: PixelCanvas): void {
  const c = state.connect;
  canvas.clear(GUI_THEME.bg);
  drawWizardStatusBar(canvas, c);
  const step = c.step || 1;
  if (step === 1) {
    renderMethodStep(c, canvas);
  } else if (step === 2) {
    renderDetailsStep(c, canvas);
  } else {
    renderSaveStep(c, canvas);
  }
}
