import type { KeyAction } from '../../keymap.ts';
import type { ProfileKind, ProfileSummary } from '../../profiles.ts';
import { sanitizeDisplayText } from '../../ui/renderer.ts';
import type { PixelCanvas } from '../canvas.ts';
import {
  drawBottomSheet,
  drawHintBar,
  drawSelectedRow,
  drawStatusBarFrame,
  STATUS_TEXT_Y,
} from '../chrome.ts';
import { GUI_LAYOUT, GUI_THEME, type ConnectViewState, type GuiState } from '../types.ts';

const ROW_H = 24;
const ADD_ROW_H = 16;
const HEADER_H = 15;
const BANNER_H = 17;

export type ServersCommand = 'connect' | 'add' | 'edit' | 'delete' | 'quit';

export interface ServersActionResult {
  readonly state: ConnectViewState;
  readonly command?: ServersCommand;
}

/** Pure reducer for the servers list; the last row (index = profiles.length) is "+ Add server". */
export function applyServersKeyAction(
  state: ConnectViewState,
  action: KeyAction,
): ServersActionResult {
  const count = state.profiles.length;
  const sel = Math.max(0, Math.min(state.selectedProfileIndex, count));
  const onProfile = sel < count;

  if (state.confirmDelete) {
    const confirmed =
      action.type === 'delete_item' ||
      action.type === 'submit' ||
      (action.type === 'input' && (action.text === 'y' || action.text === 'Y'));
    const next = { ...state, confirmDelete: false };
    return confirmed ? { state: next, command: 'delete' } : { state: next };
  }

  const select = (index: number): ConnectViewState => ({
    ...state,
    selectedProfileIndex: Math.max(0, Math.min(index, count)),
    errorMessage: undefined,
    statusMessage: undefined,
  });

  switch (action.type) {
    case 'nav_up':
    case 'scroll_up':
      return { state: select(sel - 1) };
    case 'nav_down':
    case 'scroll_down':
      return { state: select(sel + 1) };
    case 'select_option':
      return action.index < count
        ? { state: select(action.index), command: 'connect' }
        : { state };
    case 'submit':
      return { state, command: onProfile ? 'connect' : 'add' };
    case 'add_item':
      return { state, command: 'add' };
    case 'edit_item':
      return onProfile ? { state, command: 'edit' } : { state };
    case 'delete_item':
      return onProfile
        ? { state: { ...state, confirmDelete: true, errorMessage: undefined, statusMessage: undefined } }
        : { state };
    case 'interrupt':
      return { state, command: 'quit' };
    default:
      return { state };
  }
}

const KIND_TAGS: Record<ProfileKind, string> = {
  local: 'LOCAL',
  'ssh-tunnel': 'SSH',
  tailscale: 'TAILSCALE',
  'reverse-proxy': 'PROXY',
  opentunnel: 'TUNNEL',
};

/** "2h ago" style age for the servers list; empty for missing/invalid input. */
export function formatAge(iso: string | undefined, nowMs: number): string {
  const t = iso ? Date.parse(iso) : Number.NaN;
  if (Number.isNaN(t)) return '';
  const s = Math.max(0, Math.floor((nowMs - t) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86_400)}d ago`;
}

/** Dim second line of a server row: where · how it authenticates · when used. */
export function formatServerDetails(summary: ProfileSummary, nowMs: number): string {
  const p = summary.profile;
  let where = p.baseUrl;
  try {
    const url = new URL(p.baseUrl);
    where = url.host;
    if (p.kind === 'ssh-tunnel' && p.sshTunnel?.host) {
      const host = p.sshTunnel.host.replace(/^.*@/, '');
      where = `tunnel :${url.port || '80'} → ${host}`;
    }
  } catch {
    // Show the raw string when the saved URL is unparsable.
  }
  const auth =
    p.tokenRef?.kind === 'basic' ? 'password' : p.tokenRef?.kind === 'bearer' ? 'token' : 'no auth';
  const age = formatAge(p.lastUsedAt, nowMs);
  const tail = age ? `used ${age}` : summary.openOnBoot ? 'opens on boot' : 'not used yet';
  return sanitizeDisplayText(`${where} · ${auth} · ${tail}`);
}

function drawBanner(
  canvas: PixelCanvas,
  y: number,
  left: string,
  right: string,
  leftColor: number,
  progress?: number,
): void {
  const w = canvas.width;
  canvas.fillRoundedRect(4, y, w - 8, BANNER_H, 2, GUI_THEME.bgElevated);
  canvas.strokeRoundedRect(4, y, w - 8, BANNER_H, 2, GUI_THEME.borderMuted);
  const rw = right ? canvas.measureText(right).width : 0;
  canvas.drawText(left, 9, y + 3, leftColor, { maxWidth: w - 26 - rw });
  if (right) canvas.drawText(right, w - 9 - rw, y + 3, GUI_THEME.textMuted);
  if (progress !== undefined) {
    const trackW = w - 18;
    canvas.fillRect(9, y + 13, trackW, 1, GUI_THEME.borderMuted);
    canvas.fillRect(9, y + 13, Math.round(trackW * progress), 1, GUI_THEME.accent);
  }
}

/** Render the 320x170 saved-servers list (boot screen). */
export function renderServersView(
  state: GuiState,
  canvas: PixelCanvas,
  nowMs: number = Date.now(),
): void {
  const c = state.connect;
  const w = canvas.width;
  canvas.clear(GUI_THEME.bg);
  const top = drawStatusBarFrame(canvas);

  const busy = c.busy || state.connection === 'connecting';
  const dot =
    state.connection === 'error'
      ? GUI_THEME.red
      : busy
        ? GUI_THEME.accent
        : state.connection === 'connected'
          ? GUI_THEME.green
          : GUI_THEME.textDim;
  canvas.drawText('●', 4, STATUS_TEXT_Y, dot);
  canvas.drawText('OpenCard', 14, STATUS_TEXT_Y, GUI_THEME.accent);
  const stateLabel = busy ? 'connecting' : state.connection === 'error' ? 'error' : 'offline';
  canvas.drawText(
    stateLabel,
    w - 4 - canvas.measureText(stateLabel).width,
    STATUS_TEXT_Y,
    state.connection === 'error' ? GUI_THEME.red : GUI_THEME.textDim,
  );

  canvas.drawText('Servers', 6, top + 3, GUI_THEME.textMuted);
  const saved = `${c.profiles.length} saved`;
  canvas.drawText(saved, w - 6 - canvas.measureText(saved).width, top + 3, GUI_THEME.textDim);

  const bodyBottom = canvas.height - GUI_LAYOUT.hintBarH;
  const banner =
    c.autoOpen || c.errorMessage || state.connectionError || c.statusMessage || busy;
  const listTop = top + HEADER_H;
  const listBottom = banner ? bodyBottom - 4 - BANNER_H : bodyBottom;
  const visible = Math.max(1, Math.floor((listBottom - listTop - ADD_ROW_H) / ROW_H));
  const sel = Math.max(0, Math.min(c.selectedProfileIndex, c.profiles.length));
  const offset = Math.max(0, Math.min(sel, c.profiles.length) - visible + 1);

  let y = listTop;
  for (let i = offset; i < c.profiles.length && i < offset + visible; i++) {
    const p = c.profiles[i]!;
    const selected = i === sel;
    if (selected) drawSelectedRow(canvas, 0, y, w, ROW_H);
    const tag = KIND_TAGS[p.profile.kind];
    const tagW = canvas.measureText(tag).width;
    canvas.drawText(sanitizeDisplayText(p.name), 6, y + 2, GUI_THEME.text, {
      maxWidth: w - 18 - tagW,
    });
    const muted = selected ? GUI_THEME.textMuted : GUI_THEME.textDim;
    canvas.drawText(tag, w - 6 - tagW, y + 2, muted);
    canvas.drawText(formatServerDetails(p, nowMs), 6, y + 13, muted, { maxWidth: w - 12 });
    y += ROW_H;
  }
  if (sel === c.profiles.length) drawSelectedRow(canvas, 0, y, w, ADD_ROW_H);
  canvas.drawText('+ Add server', 6, y + 3, GUI_THEME.accent);

  const bannerY = bodyBottom - 4 - BANNER_H;
  if (c.autoOpen) {
    const remaining = Math.max(0, c.autoOpen.startedAt + c.autoOpen.durationMs - nowMs);
    const secs = Math.ceil(remaining / 1000);
    drawBanner(
      canvas,
      bannerY,
      sanitizeDisplayText(`Opening ${c.autoOpen.name} in ${secs}s`),
      'any key stays',
      GUI_THEME.text,
      c.autoOpen.durationMs > 0 ? remaining / c.autoOpen.durationMs : 0,
    );
  } else if (busy) {
    drawBanner(canvas, bannerY, sanitizeDisplayText(c.statusMessage ?? 'Connecting…'), '', GUI_THEME.textMuted);
  } else if (c.errorMessage || state.connectionError) {
    drawBanner(
      canvas,
      bannerY,
      sanitizeDisplayText(c.errorMessage ?? state.connectionError ?? ''),
      '',
      GUI_THEME.red,
    );
  } else if (c.statusMessage) {
    drawBanner(canvas, bannerY, sanitizeDisplayText(c.statusMessage), '', GUI_THEME.textMuted);
  }

  if (c.confirmDelete && sel < c.profiles.length) {
    const name = sanitizeDisplayText(c.profiles[sel]!.name);
    const sheetTop = drawBottomSheet(canvas, GUI_LAYOUT.hintBarH + 30, GUI_THEME.red);
    canvas.drawText(`Delete ${name}?`, 6, sheetTop + 5, GUI_THEME.text, { maxWidth: w - 12 });
    canvas.drawText('Its saved token file is removed too.', 6, sheetTop + 16, GUI_THEME.textMuted, {
      maxWidth: w - 12,
    });
    drawHintBar(canvas, [{ key: 'y', label: 'delete' }], { key: 'Esc', label: 'keep' });
    return;
  }

  drawHintBar(
    canvas,
    [
      { key: '⏎', label: 'connect' },
      { key: 'e', label: 'edit' },
      { key: '+', label: 'add' },
      { key: 'd', label: 'delete' },
      { key: 'q', label: 'quit' },
    ],
    { key: '?', label: 'keys' },
  );
}
