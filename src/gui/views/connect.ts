import type { KeyAction } from '../../keymap.ts';
import {
  DEFAULT_LOCAL_BASE_URL,
  PROFILE_KINDS,
  getProfileTokenSummary,
  type AuthRef,
  type Profile,
  type ProfileKind,
  type ProfileSummary,
} from '../../profiles.ts';
import { sanitizeDisplayText } from '../../ui/renderer.ts';
import {
  drawButtonChip,
  drawTextInputBox,
  type PixelCanvas,
} from '../canvas.ts';
import { FONT_HEIGHT, getSpinnerIconName } from '../font.ts';
import {
  GUI_THEME,
  type ConnectAuthMethod,
  type ConnectFieldId,
  type ConnectViewState,
  type GuiState,
} from '../types.ts';

export const CONNECT_FIELD_ORDER: readonly ConnectFieldId[] = [
  'profileSelect',
  'profileName',
  'kind',
  'baseUrl',
  'authMethod',
  'secret',
  'connectBtn',
  'testBtn',
  'deleteBtn',
];

export const CONNECT_AUTH_METHODS: readonly ConnectAuthMethod[] = [
  'basic',
  'bearer',
  'pair-code',
  'none',
];

function summarizeTokenRef(profile?: Profile): string {
  if (!profile) {
    return 'no-auth';
  }
  return getProfileTokenSummary(profile).label;
}

function authMethodFromProfile(profile?: Profile): ConnectAuthMethod {
  const kind = profile?.tokenRef?.kind;
  if (kind === 'basic' || kind === 'bearer' || kind === 'none') {
    return kind;
  }
  return 'none';
}

function defaultUrlForKind(kind: ProfileKind): string {
  switch (kind) {
    case 'local':
    case 'ssh-tunnel':
      return DEFAULT_LOCAL_BASE_URL;
    case 'tailscale':
      return 'http://100.64.0.1:4096';
    case 'reverse-proxy':
    case 'opentunnel':
      return 'https://opencode.example.com';
  }
}

/** Build a `ConnectViewState` initialized from saved `profiles`. */
export function createConnectViewState(
  profiles: readonly ProfileSummary[],
  selectedName?: string,
): ConnectViewState {
  const defaultIdx = Math.max(
    0,
    profiles.findIndex((p) =>
      selectedName ? p.name === selectedName : p.isDefault,
    ),
  );
  const picked = profiles[defaultIdx];
  if (!picked) {
    return {
      profiles,
      selectedProfileIndex: 0,
      isNewProfile: true,
      focus: 'profileName',
      profileName: 'remote',
      profileNameCursor: 6,
      kind: 'ssh-tunnel',
      baseUrl: DEFAULT_LOCAL_BASE_URL,
      baseUrlCursor: DEFAULT_LOCAL_BASE_URL.length,
      authMethod: 'basic',
      secret: '',
      secretCursor: 0,
      existingTokenSummary: 'env:OPENCODE_PASSWORD',
      busy: false,
    };
  }

  return {
    profiles,
    selectedProfileIndex: defaultIdx,
    isNewProfile: false,
    focus: 'connectBtn',
    profileName: picked.name,
    profileNameCursor: picked.name.length,
    kind: picked.profile.kind,
    baseUrl: picked.profile.baseUrl,
    baseUrlCursor: picked.profile.baseUrl.length,
    authMethod: authMethodFromProfile(picked.profile),
    secret: '',
    secretCursor: 0,
    existingTokenSummary: summarizeTokenRef(picked.profile),
    busy: false,
  };
}

function loadProfileSlot(
  state: ConnectViewState,
  slotIndex: number,
): ConnectViewState {
  const totalSlots = state.profiles.length + 1; // last slot is "+ New"
  const clamped = ((slotIndex % totalSlots) + totalSlots) % totalSlots;
  if (clamped >= state.profiles.length) {
    const baseUrl = DEFAULT_LOCAL_BASE_URL;
    return {
      ...state,
      selectedProfileIndex: state.profiles.length,
      isNewProfile: true,
      profileName: '',
      profileNameCursor: 0,
      kind: 'ssh-tunnel',
      baseUrl,
      baseUrlCursor: baseUrl.length,
      authMethod: 'bearer',
      secret: '',
      secretCursor: 0,
      existingTokenSummary: 'new token',
      errorMessage: undefined,
      statusMessage: undefined,
    };
  }

  const picked = state.profiles[clamped]!;
  return {
    ...state,
    selectedProfileIndex: clamped,
    isNewProfile: false,
    profileName: picked.name,
    profileNameCursor: picked.name.length,
    kind: picked.profile.kind,
    baseUrl: picked.profile.baseUrl,
    baseUrlCursor: picked.profile.baseUrl.length,
    authMethod: authMethodFromProfile(picked.profile),
    secret: '',
    secretCursor: 0,
    existingTokenSummary: summarizeTokenRef(picked.profile),
    errorMessage: undefined,
    statusMessage: undefined,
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

export interface ConnectActionResult {
  readonly state: ConnectViewState;
  readonly command?: 'connect' | 'test' | 'delete' | 'back';
}

/** Pure state reducer driving the integrated Server Login & Connection GUI. */
export function applyConnectKeyAction(
  state: ConnectViewState,
  action: KeyAction,
): ConnectActionResult {
  if (action.type === 'back' || action.type === 'interrupt') {
    return { state, command: 'back' };
  }

  const order = CONNECT_FIELD_ORDER;
  const currentIdx = Math.max(0, order.indexOf(state.focus));

  if (action.type === 'cycle_option') {
    const nextIdx = (currentIdx + action.direction + order.length) % order.length;
    return { state: { ...state, focus: order[nextIdx] ?? 'profileSelect' } };
  }
  if (action.type === 'nav_up' || action.type === 'scroll_up') {
    const nextIdx = (currentIdx - 1 + order.length) % order.length;
    return { state: { ...state, focus: order[nextIdx] ?? 'profileSelect' } };
  }
  if (action.type === 'nav_down' || action.type === 'scroll_down') {
    const nextIdx = (currentIdx + 1) % order.length;
    return { state: { ...state, focus: order[nextIdx] ?? 'profileSelect' } };
  }

  if (state.focus === 'profileSelect') {
    if (action.type === 'cursor_left' || action.type === 'cursor_right') {
      const delta = action.type === 'cursor_right' ? 1 : -1;
      return { state: loadProfileSlot(state, state.selectedProfileIndex + delta) };
    }
    if (action.type === 'submit') {
      return { state: { ...state, focus: 'connectBtn' } };
    }
    return { state };
  }

  if (state.focus === 'kind') {
    if (action.type === 'cursor_left' || action.type === 'cursor_right') {
      const delta = action.type === 'cursor_right' ? 1 : -1;
      const idx = Math.max(0, PROFILE_KINDS.indexOf(state.kind));
      const nextKind =
        PROFILE_KINDS[(idx + delta + PROFILE_KINDS.length) % PROFILE_KINDS.length] ??
        'local';
      const shouldUpdateUrl =
        state.baseUrl === '' || state.baseUrl === defaultUrlForKind(state.kind);
      const nextUrl = shouldUpdateUrl ? defaultUrlForKind(nextKind) : state.baseUrl;
      return {
        state: {
          ...state,
          kind: nextKind,
          baseUrl: nextUrl,
          baseUrlCursor: nextUrl.length,
          errorMessage: undefined,
        },
      };
    }
    if (action.type === 'submit') {
      return { state: { ...state, focus: 'baseUrl' } };
    }
    return { state };
  }

  if (state.focus === 'authMethod') {
    if (action.type === 'cursor_left' || action.type === 'cursor_right') {
      const delta = action.type === 'cursor_right' ? 1 : -1;
      const idx = Math.max(0, CONNECT_AUTH_METHODS.indexOf(state.authMethod));
      const nextAuth =
        CONNECT_AUTH_METHODS[
          (idx + delta + CONNECT_AUTH_METHODS.length) % CONNECT_AUTH_METHODS.length
        ] ?? 'basic';
      return {
        state: {
          ...state,
          authMethod: nextAuth,
          errorMessage: undefined,
        },
      };
    }
    if (action.type === 'submit') {
      return {
        state: {
          ...state,
          focus: state.authMethod === 'none' ? 'connectBtn' : 'secret',
        },
      };
    }
    return { state };
  }

  if (state.focus === 'profileName') {
    if (action.type === 'submit') {
      return { state: { ...state, focus: 'kind' } };
    }
    const edited = editSingleLineField(
      state.profileName,
      state.profileNameCursor,
      action,
    );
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
    return { state };
  }

  if (state.focus === 'baseUrl') {
    if (action.type === 'submit') {
      return { state: { ...state, focus: 'authMethod' } };
    }
    const edited = editSingleLineField(state.baseUrl, state.baseUrlCursor, action);
    if (edited) {
      return {
        state: {
          ...state,
          baseUrl: edited.text,
          baseUrlCursor: edited.cursor,
          errorMessage: undefined,
        },
      };
    }
    return { state };
  }

  if (state.focus === 'secret') {
    if (action.type === 'submit') {
      return { state: { ...state, focus: 'connectBtn' } };
    }
    if (state.authMethod === 'none') {
      return { state };
    }
    const edited = editSingleLineField(state.secret, state.secretCursor, action);
    if (edited) {
      return {
        state: {
          ...state,
          secret: edited.text,
          secretCursor: edited.cursor,
          errorMessage: undefined,
        },
      };
    }
    return { state };
  }

  // Action buttons
  if (action.type === 'cursor_left' || action.type === 'cursor_right') {
    const btns: readonly ConnectFieldId[] = ['connectBtn', 'testBtn', 'deleteBtn'];
    const idx = Math.max(0, btns.indexOf(state.focus));
    const delta = action.type === 'cursor_right' ? 1 : -1;
    const nextBtn = btns[(idx + delta + btns.length) % btns.length] ?? 'connectBtn';
    return { state: { ...state, focus: nextBtn } };
  }

  if (action.type === 'submit') {
    if (state.focus === 'connectBtn') {
      return { state, command: 'connect' };
    }
    if (state.focus === 'testBtn') {
      return { state, command: 'test' };
    }
    if (state.focus === 'deleteBtn') {
      return { state, command: 'delete' };
    }
  }

  return { state };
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

/**
 * Build a secret-free `Profile` record from the Connect screen state.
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
  const baseUrl = sanitizeDisplayText(state.baseUrl).trim().replace(/\/+$/, '');
  const existing = !state.isNewProfile
    ? state.profiles[state.selectedProfileIndex]?.profile
    : undefined;

  const tokenRef: AuthRef =
    state.authMethod === 'none'
      ? { kind: 'none' }
      : buildAuthRef(
          state.authMethod === 'basic' ? 'basic' : 'bearer',
          existing?.tokenRef,
          tokenFile,
        );

  const profile: Profile = {
    kind: state.kind,
    baseUrl,
    ...(existing?.description ? { description: existing.description } : {}),
    tokenRef,
    ...(existing?.headers ? { headers: { ...existing.headers } } : {}),
    ...(existing?.sshTunnel ? { sshTunnel: { ...existing.sshTunnel } } : {}),
  };

  return {
    name,
    profile,
    secret: state.secret,
    isPairCode: state.authMethod === 'pair-code',
  };
}

function drawSelectorChip(
  canvas: PixelCanvas,
  x: number,
  y: number,
  w: number,
  h: number,
  valueText: string,
  focused: boolean,
): void {
  const fill = focused ? GUI_THEME.bgSelected : GUI_THEME.bgInput;
  const border = focused ? GUI_THEME.borderFocus : GUI_THEME.border;
  canvas.fillRoundedRect(x, y, w, h, 2, fill);
  canvas.strokeRoundedRect(x, y, w, h, 2, border);

  const arrowColor = focused ? GUI_THEME.accent : GUI_THEME.textMuted;
  const ty = y + Math.floor((h - FONT_HEIGHT) / 2);
  canvas.drawText('<', x + 4, ty, arrowColor);
  canvas.drawText('>', x + w - 9, ty, arrowColor);
  canvas.drawText(valueText, x + 11, ty, GUI_THEME.text, {
    maxWidth: Math.max(6, w - 22),
    align: 'center',
  });
}

function authMethodLabel(method: ConnectAuthMethod): string {
  switch (method) {
    case 'basic':
      return 'Basic Pass';
    case 'bearer':
      return 'Bearer Tok';
    case 'pair-code':
      return 'Pair Code';
    case 'none':
      return 'No Auth';
  }
}

/** Render the 320x170 Server Login & Connection screen. */
export function renderConnectView(state: GuiState, canvas: PixelCanvas): void {
  const c = state.connect;
  const w = canvas.width;
  const h = canvas.height;

  canvas.clear(GUI_THEME.bg);

  // Header bar (y = 0..17)
  canvas.fillRect(0, 0, w, 17, GUI_THEME.bgHeader);
  canvas.drawLine(0, 17, w - 1, 17, GUI_THEME.border);
  canvas.drawIcon('server', 5, 5, GUI_THEME.accent);
  canvas.drawText('OpenCard', 16, 5, GUI_THEME.accent);
  canvas.drawText('Server Login', 68, 5, GUI_THEME.textMuted);

  const dotColor =
    state.connection === 'connected'
      ? GUI_THEME.green
      : state.connection === 'error'
        ? GUI_THEME.red
        : c.busy
          ? GUI_THEME.yellow
          : GUI_THEME.textDim;
  if (c.busy) {
    canvas.drawIcon(getSpinnerIconName(state.spinnerTick ?? 0), w - 58, 5, GUI_THEME.yellow);
  } else {
    canvas.drawIcon('dot', w - 57, 6, dotColor);
  }
  const hdrRight = c.busy
    ? 'CONN'
    : state.serverInfoLabel
      ? sanitizeDisplayText(state.serverInfoLabel)
      : 'SETUP';
  canvas.drawText(hdrRight, w - 48, 5, GUI_THEME.textMuted, { maxWidth: 44 });

  // Row 1: Saved profile selector (< name | + New >) (y = 21..35)
  canvas.drawText('Prof:', 5, 25, GUI_THEME.textMuted);
  const slotLabel = c.isNewProfile
    ? '+ New Profile'
    : `${sanitizeDisplayText(c.profileName || 'local')} (${c.selectedProfileIndex + 1}/${Math.max(1, c.profiles.length)}) | + New`;
  drawSelectorChip(
    canvas,
    40,
    21,
    w - 45,
    15,
    slotLabel,
    c.focus === 'profileSelect',
  );

  // Row 2: Name input + Kind selector (y = 38..53)
  canvas.drawText('Name:', 5, 42, GUI_THEME.textMuted);
  drawTextInputBox(
    canvas,
    { x: 40, y: 38, w: 120, h: 15 },
    {
      text: c.profileName,
      cursor: c.profileNameCursor,
      focused: c.focus === 'profileName',
      fillColor: GUI_THEME.bgInput,
      borderColor: GUI_THEME.border,
      focusBorderColor: GUI_THEME.borderFocus,
      textColor: GUI_THEME.text,
      placeholderColor: GUI_THEME.textDim,
      cursorColor: GUI_THEME.accent,
      placeholder: 'profile',
    },
  );
  canvas.drawText('Mode:', 165, 42, GUI_THEME.textMuted);
  drawSelectorChip(
    canvas,
    198,
    38,
    w - 203,
    15,
    c.kind,
    c.focus === 'kind',
  );

  // Row 3: Server URL input box with cursor & horizontal pan (y = 56..72)
  canvas.drawText('URL:', 5, 61, GUI_THEME.textMuted);
  drawTextInputBox(
    canvas,
    { x: 40, y: 56, w: w - 45, h: 16 },
    {
      text: c.baseUrl,
      cursor: c.baseUrlCursor,
      focused: c.focus === 'baseUrl',
      fillColor: GUI_THEME.bgInput,
      borderColor: GUI_THEME.border,
      focusBorderColor: GUI_THEME.borderFocus,
      textColor: GUI_THEME.text,
      placeholderColor: GUI_THEME.textDim,
      cursorColor: GUI_THEME.accent,
      placeholder: 'http://127.0.0.1:4096',
    },
  );

  // Row 4: Auth method selector + token-ref status pill (y = 75..89)
  canvas.drawText('Auth:', 5, 79, GUI_THEME.textMuted);
  drawSelectorChip(
    canvas,
    40,
    75,
    144,
    15,
    authMethodLabel(c.authMethod),
    c.focus === 'authMethod',
  );

  const pillX = 188;
  const pillW = w - pillX - 5;
  const hasRef =
    c.authMethod !== 'none' &&
    (Boolean(c.existingTokenSummary) || c.secret.length > 0);
  canvas.fillRoundedRect(
    pillX,
    75,
    pillW,
    15,
    2,
    hasRef ? GUI_THEME.greenBg : GUI_THEME.bgElevated,
  );
  canvas.strokeRoundedRect(
    pillX,
    75,
    pillW,
    15,
    2,
    hasRef ? GUI_THEME.green : GUI_THEME.borderMuted,
  );
  canvas.drawIcon(
    c.authMethod === 'none' ? 'cross' : 'lock',
    pillX + 4,
    79,
    hasRef ? GUI_THEME.green : GUI_THEME.textDim,
  );
  const pillText =
    c.authMethod === 'none'
      ? 'none'
      : c.secret.length > 0
        ? 'entered'
        : sanitizeDisplayText(c.existingTokenSummary || 'tokenRef');
  canvas.drawText(
    pillText,
    pillX + 14,
    79,
    hasRef ? GUI_THEME.green : GUI_THEME.textMuted,
    { maxWidth: pillW - 18 },
  );

  // Row 5: Credential (masked ••••) or Pairing Code (visible) input box (y = 93..109)
  const credLabel = c.authMethod === 'pair-code' ? 'Code:' : 'Pass:';
  canvas.drawText(credLabel, 5, 98, GUI_THEME.textMuted);
  const disabledCred = c.authMethod === 'none';
  drawTextInputBox(
    canvas,
    { x: 40, y: 93, w: w - 45, h: 16 },
    {
      text: disabledCred ? '' : c.secret,
      cursor: disabledCred ? 0 : c.secretCursor,
      focused: !disabledCred && c.focus === 'secret',
      fillColor: disabledCred ? GUI_THEME.bgElevated : GUI_THEME.bgInput,
      borderColor: disabledCred ? GUI_THEME.borderMuted : GUI_THEME.border,
      focusBorderColor: GUI_THEME.borderFocus,
      textColor: GUI_THEME.text,
      placeholderColor: GUI_THEME.textDim,
      cursorColor: GUI_THEME.accent,
      maskChar: c.authMethod === 'pair-code' ? undefined : '•',
      placeholder: disabledCred
        ? '(auth disabled)'
        : c.authMethod === 'pair-code'
          ? 'Enter 1-time pairing code'
          : 'Token / password (optional if env/file set)',
    },
  );

  // Row 6: Action buttons (y = 113..129)
  drawButtonChip(
    canvas,
    { x: 5, y: 113, w: 126, h: 16 },
    c.busy ? 'Connecting...' : 'Connect & Save',
    {
      fillColor:
        c.focus === 'connectBtn' ? GUI_THEME.accent : GUI_THEME.accentDark,
      borderColor:
        c.focus === 'connectBtn' ? GUI_THEME.text : GUI_THEME.accent,
      textColor:
        c.focus === 'connectBtn' ? GUI_THEME.accentText : GUI_THEME.text,
    },
  );
  drawButtonChip(
    canvas,
    { x: 136, y: 113, w: 66, h: 16 },
    'Test',
    {
      fillColor:
        c.focus === 'testBtn' ? GUI_THEME.bgSelected : GUI_THEME.bgElevated,
      borderColor:
        c.focus === 'testBtn' ? GUI_THEME.borderFocus : GUI_THEME.border,
      textColor: GUI_THEME.text,
    },
  );
  const canDelete = !c.isNewProfile && c.profiles.length > 1;
  drawButtonChip(
    canvas,
    { x: 207, y: 113, w: 54, h: 16 },
    'Del',
    {
      fillColor:
        c.focus === 'deleteBtn' && canDelete
          ? GUI_THEME.redBg
          : GUI_THEME.bgElevated,
      borderColor:
        c.focus === 'deleteBtn'
          ? canDelete
            ? GUI_THEME.red
            : GUI_THEME.borderFocus
          : GUI_THEME.borderMuted,
      textColor: canDelete ? GUI_THEME.red : GUI_THEME.textDim,
    },
  );
  canvas.drawText('Tab:next', 266, 118, GUI_THEME.textDim, { maxWidth: 50 });

  // Row 7: Status / Error banner (y = 133..154)
  const bannerY = 133;
  const bannerH = 22;
  if (c.errorMessage || state.connectionError) {
    const err = sanitizeDisplayText(c.errorMessage || state.connectionError || '');
    canvas.fillRoundedRect(5, bannerY, w - 10, bannerH, 2, GUI_THEME.redBg);
    canvas.strokeRoundedRect(5, bannerY, w - 10, bannerH, 2, GUI_THEME.red);
    canvas.drawIcon('cross', 10, bannerY + 7, GUI_THEME.red);
    const wrapped = canvas.wrapTextToWidth(err, w - 30);
    canvas.drawText(wrapped[0] ?? err, 21, bannerY + 3, GUI_THEME.text, {
      maxWidth: w - 28,
    });
    if (wrapped[1]) {
      canvas.drawText(wrapped[1], 21, bannerY + 12, GUI_THEME.textMuted, {
        maxWidth: w - 28,
      });
    }
  } else if (c.statusMessage) {
    const msg = sanitizeDisplayText(c.statusMessage);
    canvas.fillRoundedRect(5, bannerY, w - 10, bannerH, 2, GUI_THEME.greenBg);
    canvas.strokeRoundedRect(5, bannerY, w - 10, bannerH, 2, GUI_THEME.green);
    canvas.drawIcon('check', 10, bannerY + 7, GUI_THEME.green);
    const wrapped = canvas.wrapTextToWidth(msg, w - 30);
    canvas.drawText(wrapped[0] ?? msg, 21, bannerY + 7, GUI_THEME.text, {
      maxWidth: w - 28,
    });
  } else {
    canvas.fillRoundedRect(5, bannerY, w - 10, bannerH, 2, GUI_THEME.bgElevated);
    canvas.strokeRoundedRect(5, bannerY, w - 10, bannerH, 2, GUI_THEME.borderMuted);
    canvas.drawText(
      'Token refs stay in profiles.json (0600); secrets stay out.',
      10,
      bannerY + 7,
      GUI_THEME.textDim,
      { maxWidth: w - 20 },
    );
  }

  // Footer key hints (y = 158..169)
  canvas.fillRect(0, h - 12, w, 12, GUI_THEME.bgHeader);
  canvas.drawLine(0, h - 12, w - 1, h - 12, GUI_THEME.borderMuted);
  canvas.drawText(
    'Tab:field  <-/->:opt  Enter:select  Esc:sessions',
    5,
    h - 9,
    GUI_THEME.textMuted,
    { maxWidth: w - 10 },
  );
}
