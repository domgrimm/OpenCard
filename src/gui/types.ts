import type { ProfileKind, ProfileSummary } from '../profiles.ts';
import type {
  ChatViewState,
  ConnectionState,
  FormPromptState,
  PermissionPromptState,
  PickerState,
  SessionsViewState,
} from '../ui/types.ts';
import { rgb, rgba } from './canvas.ts';

export type ConnectAuthMethod = 'basic' | 'bearer' | 'pair-code' | 'none';

export type ConnectFieldId =
  | 'profileSelect'
  | 'profileName'
  | 'kind'
  | 'baseUrl'
  | 'authMethod'
  | 'secret'
  | 'connectBtn'
  | 'testBtn'
  | 'deleteBtn';

export interface ConnectViewState {
  readonly profiles: readonly ProfileSummary[];
  readonly selectedProfileIndex: number;
  readonly isNewProfile?: boolean;
  readonly focus: ConnectFieldId;
  readonly profileName: string;
  readonly profileNameCursor: number;
  readonly kind: ProfileKind;
  readonly baseUrl: string;
  readonly baseUrlCursor: number;
  readonly authMethod: ConnectAuthMethod;
  readonly secret: string;
  readonly secretCursor: number;
  readonly existingTokenSummary?: string;
  readonly statusMessage?: string;
  readonly errorMessage?: string;
  readonly busy: boolean;
}

export type GuiView = 'servers' | 'connect' | 'sessions' | 'chat';

/** Payload received by the paste bridge, awaiting on-device confirmation. */
export interface PasteReceived {
  readonly sender: string;
  readonly server: string;
  readonly code: string;
  readonly linkHost?: string;
  readonly receivedAt: number;
}

/** "Paste from other device" screen state (src/gui/views/paste.ts). */
export interface PasteViewState {
  readonly phase: 'starting' | 'waiting' | 'confirm' | 'error';
  readonly url?: string;
  readonly expiresAt?: number;
  readonly visitedBy?: string;
  readonly encrypted?: boolean;
  readonly received?: PasteReceived;
  readonly error?: string;
}

export interface GuiState {
  readonly activeView: GuiView;
  readonly connection: ConnectionState;
  readonly connectionError?: string;
  readonly profileName?: string;
  readonly serverInfoLabel?: string;
  readonly connect: ConnectViewState;
  readonly sessions: SessionsViewState;
  readonly chat: ChatViewState;
  readonly picker: PickerState | null;
  readonly permission: PermissionPromptState | null;
  readonly form: FormPromptState | null;
  readonly helpOpen?: boolean;
  readonly paste?: PasteViewState | null;
  readonly spinnerTick?: number;
}

/** High-contrast dark pixel palette tuned for 1.9" 320x170 IPS readability. */
export const GUI_THEME = {
  bg: rgb(11, 14, 20),
  bgHeader: rgb(20, 26, 38),
  bgElevated: rgb(19, 24, 34),
  bgInput: rgb(14, 19, 28),
  bgSelected: rgb(29, 53, 87),
  bgCardUser: rgb(21, 34, 56),
  bgCardAssistant: rgb(18, 23, 33),
  bgCardTool: rgb(24, 29, 39),
  bgOverlay: rgba(5, 8, 13, 205),
  border: rgb(42, 54, 74),
  borderFocus: rgb(56, 189, 248),
  borderMuted: rgb(32, 41, 56),
  text: rgb(241, 245, 249),
  textMuted: rgb(148, 163, 184),
  textDim: rgb(122, 135, 156), // 5.3:1 on bg; #64748b was 4.1:1
  accent: rgb(56, 189, 248),
  accentDark: rgb(14, 116, 144),
  accentText: rgb(6, 19, 31),
  green: rgb(34, 197, 94),
  greenBg: rgb(17, 52, 33),
  yellow: rgb(245, 158, 11),
  yellowBg: rgb(58, 40, 12),
  red: rgb(239, 68, 68),
  redBg: rgb(64, 20, 24),
  magenta: rgb(192, 132, 252),
  magentaBg: rgb(48, 27, 74),
  scrollbarTrack: rgb(22, 28, 40),
  scrollbarThumb: rgb(71, 85, 105),
} as const;

/** Fixed 320x170 zones: status bar, body, hint bar (see design canvas). */
export const GUI_LAYOUT = {
  statusBarH: 14,
  hintBarH: 13,
  lineStep: 10,
  keycapH: 9,
  gutter: 6,
} as const;
