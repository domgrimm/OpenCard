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
  | 'port'
  | 'authMethod'
  | 'secret'
  | 'openOnBoot'
  | 'connectBtn'
  | 'testBtn'
  | 'deleteBtn';

/** Add-server wizard step 1 choices (AddMethod artboard), each maps to a ProfileKind. */
export type ConnectMethod = 'pair' | 'url' | 'ssh' | 'proxy' | 'local';

/** 0 = servers list (no wizard), 1 = method, 2 = details, 3 = test & save. */
export type ConnectStep = 0 | 1 | 2 | 3;

/** Step 3 checklist, filled by the probe that runs when leaving step 2. */
export interface ConnectCheckResult {
  readonly serverVersion?: string;
  readonly credential: 'paired' | 'entered' | 'saved' | 'none';
  readonly sessionsFound?: number;
  readonly sessionsError?: string;
}

/** Boot countdown before auto-opening the `openOnBoot` profile. */
export interface ConnectAutoOpen {
  readonly name: string;
  readonly startedAt: number;
  readonly durationMs: number;
}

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
  /** Wizard step; 0 (or absent) means the servers list is showing. */
  readonly step?: ConnectStep;
  readonly method?: ConnectMethod;
  /** Local port for the SSH-tunnel / this-device methods (baseUrl follows it). */
  readonly port?: string;
  readonly portCursor?: number;
  readonly openOnBoot?: boolean;
  /** Name of the saved profile being edited (undefined when adding). */
  readonly editingName?: string;
  readonly check?: ConnectCheckResult;
  /** Servers list: delete confirmation sheet for the selected row. */
  readonly confirmDelete?: boolean;
  readonly autoOpen?: ConnectAutoOpen;
}

export type GuiView = 'servers' | 'connect' | 'projects' | 'sessions' | 'chat';

/** One row on the Projects screen (src/gui/views/projects.ts). */
export interface ProjectListItem {
  readonly id: string;
  /** Every project record for this folder (OpenCode keeps old ones when a repo's ID changes). */
  readonly ids: readonly string[];
  readonly name: string;
  /** Project folder on the server. */
  readonly directory: string;
  readonly activeAt?: number;
  /** Prompts waiting on you in this project; absent when not checked. */
  readonly waiting?: number;
}

/** Projects screen state; `selectedIndex === items.length` is the "All sessions" row. */
export interface ProjectsViewState {
  /** Rows shown (recent, all, or filter matches). */
  readonly items: readonly ProjectListItem[];
  readonly selectedIndex: number;
  readonly scrollOffset: number;
  readonly loading?: boolean;
  readonly error?: string;
  /** Projects with no recent activity; > 0 adds a show/hide row. */
  readonly olderCount?: number;
  readonly showingOlder?: boolean;
  /** Name/path filter text (items are already filtered). */
  readonly filter?: string;
  /** True while `/` filter input has focus. */
  readonly filtering?: boolean;
  /** Project count before hiding and filtering. */
  readonly totalCount?: number;
}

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
  readonly projects?: ProjectsViewState;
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
