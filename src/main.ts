import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createOpenCardClient,
  pairAndConnect,
  redeemPairingCode,
  watchPendingPrompts,
  type AgentInfo,
  type ClientFactory,
  type ConnectionPhase,
  type FormInfo,
  type ModelInfo,
  type OpenCardClient,
  type PendingPrompt,
  type PromptWatcher,
  type OpenCodeEvent,
  type PermissionRequest,
  type SessionInfo,
  type SessionMessageAssistant,
  type SessionMessageAssistantTool,
  type SessionMessageInfo,
  type SessionSnapshot,
  type SessionStatus,
  type SessionSync,
  type SessionSyncState,
} from './client.ts';
import {
  DEFAULT_CANVAS_HEIGHT,
  DEFAULT_CANVAS_WIDTH,
  PixelCanvas,
} from './gui/canvas.ts';
import {
  createFbdevBackend,
  createMemoryBackend,
  createSdl2Backend,
  detectDisplayKind,
  type DisplayBackend,
  type DisplayMode,
  type ResolvedDisplayMode,
} from './gui/backend.ts';
import {
  createEvdevKeyboard,
  loadLauncherKeymap,
  resolveKeyboardDevice,
  type KeyboardSource,
} from './gui/evdev.ts';
import {
  connectShellLink,
  gh0stNoticeDir,
  removeNotice,
  writeNotice,
  type ShellLink,
  type ShellLinkHandlers,
} from './gui/gh0st.ts';
import { getGuiKeyContext, renderGuiFrame } from './gui/renderer.ts';
import type {
  ConnectCheckResult,
  ConnectViewState,
  GuiState,
  GuiView,
  PasteViewState,
  ProjectListItem,
} from './gui/types.ts';
import { buildPasteReceived, formatPasteVisitor } from './gui/views/paste.ts';
import { startPasteBridge, type PasteBridge, type PasteBridgeOptions } from './pastebridge.ts';
import {
  CONNECT_METHODS,
  applyConnectKeyAction,
  beginAddWizard,
  beginEditWizard,
  buildProfileFromConnectState,
  createConnectViewState,
  enterTestStep,
  getEditedProfile,
  getWizardFields,
  kindForPairUrl,
  normalizeServerUrl,
} from './gui/views/connect.ts';
import { applyServersKeyAction, formatServerDetails } from './gui/views/servers.ts';
import {
  PROJECTS_VISIBLE_ROWS,
  groupProjectsByFolder,
  projectRowLayout,
  visibleProjects,
} from './gui/views/projects.ts';
import { PICKER_VISIBLE_ROWS } from './gui/views/chat.ts';
import {
  SESSIONS_VISIBLE_ROWS,
  compactDirectory,
  orderSessionItems,
} from './gui/views/sessions.ts';
import {
  DEFAULT_ESC_TIMEOUT_MS,
  KeyParser,
  resolveKeySequence,
  type KeyAction,
} from './keymap.ts';
import {
  PROFILES_ENV_VAR,
  TOKENS_DIR_NAME,
  createDefaultProfilesConfig,
  defaultTokenFilePath,
  deleteProfile,
  getAutoOpenProfile,
  listProfiles,
  loadProfiles,
  resolveProfileAuth,
  resolveProfilesPath,
  saveProfiles,
  selectProfile,
  setOpenOnBoot,
  upsertProfile,
  writeProfileTokenFile,
  type EnvMap,
  type Profile,
  type ProfilesConfig,
} from './profiles.ts';
import {
  ScreenRenderer,
  sanitizeDisplayText,
  writeFrame,
  type TerminalStreamLike,
} from './ui/renderer.ts';
import type {
  ChatMessage,
  ChatPart,
  ChatToolCall,
  ChatViewState,
  ConnectionState,
  FormPromptState,
  PermissionDecision,
  PermissionPromptState,
  PickerItem,
  PickerKind,
  PickerState,
  SessionListItem,
  TerminalSize,
  UiState,
} from './ui/types.ts';
import { applyFormKeyAction, createFormPromptState } from './ui/views/form.ts';
import { getPermissionDecisionForAction } from './ui/views/permission.ts';
import { computeListScrollOffset } from './ui/views/sessions.ts';

export const PROFILE_ENV_VAR = 'OPENCARD_PROFILE';
export const DISPLAY_ENV_VAR = 'OPENCARD_DISPLAY';
export const DEFAULT_SDL_POLL_INTERVAL_MS = 16;
/** Boot countdown before the `openOnBoot` server opens (Main artboard banner). */
export const AUTO_OPEN_DELAY_MS = 3000;
const AUTO_OPEN_TICK_MS = 100;

const DISPLAY_MODES: readonly DisplayMode[] = [
  'auto',
  'fb',
  'sdl',
  'tui',
  'headless',
];

export interface CliArgs {
  readonly profile?: string;
  readonly profilesPath?: string;
  readonly dir: string;
  readonly sessionID?: string;
  readonly pairCode?: string;
  readonly pair: boolean;
  readonly tokenFile?: string;
  readonly display: DisplayMode;
  readonly help: boolean;
}

export interface StdinStreamLike {
  readonly isTTY?: boolean;
  setRawMode?: (mode: boolean) => unknown;
  resume?: () => unknown;
  pause?: () => unknown;
  on(event: 'data', listener: (chunk: Uint8Array | string) => void): unknown;
  on(event: 'end', listener: () => void): unknown;
  off?(event: 'data' | 'end', listener: (...args: never[]) => void): unknown;
  removeListener?(event: 'data' | 'end', listener: (...args: never[]) => void): unknown;
}

export interface StdoutStreamLike extends TerminalStreamLike {
  readonly isTTY?: boolean;
  on?(event: 'resize', listener: () => void): unknown;
  off?(event: 'resize', listener: () => void): unknown;
  removeListener?(event: 'resize', listener: () => void): unknown;
}

export interface SignalTargetLike {
  on(event: string, listener: () => void): unknown;
  off?(event: string, listener: () => void): unknown;
  removeListener?(event: string, listener: () => void): unknown;
}

export interface ConnectProfileOptions {
  readonly args: CliArgs;
  readonly config: ProfilesConfig;
  readonly env?: EnvMap;
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly makeClient?: ClientFactory;
}

export interface ConnectedProfileResult {
  readonly client: OpenCardClient;
  readonly profileName: string;
  readonly profile: Profile;
  readonly config: ProfilesConfig;
}

export interface AppState extends GuiState {
  readonly view: GuiView;
}

export interface OpenCardAppOptions {
  readonly client?: OpenCardClient;
  readonly profileName?: string;
  readonly profileTarget?: string;
  readonly initialView?: GuiView;
  readonly initialConnectError?: string;
  readonly fallbackToConnectOnError?: boolean;
  readonly profilesConfig?: ProfilesConfig;
  readonly profilesPath?: string;
  readonly env?: EnvMap;
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly makeClient?: ClientFactory;
  readonly dir?: string;
  readonly initialSessionID?: string;
  readonly displayBackend?: DisplayBackend;
  readonly display?: DisplayMode;
  readonly canvas?: PixelCanvas;
  readonly pollIntervalMs?: number;
  readonly stdin?: StdinStreamLike;
  readonly stdout?: StdoutStreamLike;
  readonly signalTarget?: SignalTargetLike;
  readonly terminalSize?: Partial<TerminalSize>;
  readonly escTimeoutMs?: number;
  readonly attachProcessSignals?: boolean;
  readonly onExit?: (code: number) => void;
  /** Start the boot countdown for `profilesConfig.openOnBoot`; omitted = no auto-open. */
  readonly autoOpenDelayMs?: number;
  /** Override the LAN paste bridge (tests bind to 127.0.0.1). */
  readonly startPasteBridge?: (options: PasteBridgeOptions) => PasteBridge;
  /** Key source used instead of stdin (the built-in keyboard when started from the launcher). */
  readonly keyboard?: KeyboardSource;
  /** Override the Gh0st OS shell link (tests); default connects when GH0ST_SHELL_FD is set. */
  readonly connectShell?: (handlers: ShellLinkHandlers) => ShellLink | undefined;
  /** Override where Gh0st OS notices are written (tests). */
  readonly noticeDir?: string;
}

export interface OpenCardApp {
  readonly done: Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
  render(): string[];
  getState(): AppState;
  getLastFrame(): string[];
  getCanvas(): PixelCanvas | undefined;
  dispatchKeyAction(action: KeyAction): Promise<void>;
  pollDisplayEvents(): Promise<void>;
}

export interface ResolveDisplayOptions {
  readonly requestedMode: DisplayMode;
  readonly env?: EnvMap;
  readonly stdout?: StdoutStreamLike;
  readonly overrideBackend?: DisplayBackend;
  readonly detectKind?: typeof detectDisplayKind;
  readonly createFbdev?: typeof createFbdevBackend;
  readonly createSdl2?: typeof createSdl2Backend;
  readonly createMemory?: typeof createMemoryBackend;
}

export interface ResolvedCliDisplay {
  readonly mode: ResolvedDisplayMode;
  readonly backend?: DisplayBackend;
}

export interface RunCliDeps {
  readonly env?: EnvMap;
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly stdin?: StdinStreamLike;
  readonly stdout?: StdoutStreamLike;
  readonly signalTarget?: SignalTargetLike;
  readonly makeClient?: ClientFactory;
  readonly fetch?: typeof globalThis.fetch;
  readonly terminalSize?: Partial<TerminalSize>;
  readonly escTimeoutMs?: number;
  readonly displayBackend?: DisplayBackend;
  readonly canvas?: PixelCanvas;
  readonly pollIntervalMs?: number;
  /** Override keyboard selection; null forces stdin. */
  readonly keyboard?: KeyboardSource | null;
}

/**
 * Use the built-in keyboard (evdev) when drawing to the framebuffer without a
 * terminal, as the launcher starts apps; `OPENCARD_INPUT=tty|evdev` overrides.
 */
export function shouldUseEvdevKeyboard(
  env: EnvMap,
  displayMode: DisplayMode | ResolvedDisplayMode,
  stdinIsTty: boolean,
): boolean {
  const forced = env.OPENCARD_INPUT?.trim().toLowerCase();
  if (forced === 'evdev') return true;
  if (forced === 'tty') return false;
  return displayMode === 'fb' && !stdinIsTty;
}

function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function parseDisplayMode(raw: string, source: string): DisplayMode {
  const normalized = raw.trim().toLowerCase();
  if ((DISPLAY_MODES as readonly string[]).includes(normalized)) {
    return normalized as DisplayMode;
  }
  throw new Error(
    `Invalid ${source} "${raw}". Expected one of: ${DISPLAY_MODES.join(', ')}`,
  );
}

/** Return CLI usage instructions for `--help`. */
export function formatHelpText(): string {
  return [
    'OpenCard — thin keyboard-driven OpenCode GUI & terminal client',
    '',
    'Usage:',
    '  opencard [options]',
    '',
    'Options:',
    '  --display <mode>      Display backend: auto|fb|sdl|tui|headless (env: OPENCARD_DISPLAY, default: auto)',
    '  --profile <name>      Profile name from profiles.json (env: OPENCARD_PROFILE)',
    '  --profiles <path>     Path to profiles.json (env: OPENCARD_PROFILES)',
    '  --dir <path>          Server folder for new sessions outside a project (default: the server\'s own)',
    '  --session <id>        Open an existing session directly',
    '  --pair-code <code>    Redeem a single-use pairing code',
    '  --pair                Request and redeem a new pairing code',
    '  --token-file <path>   Token file (0600) to read or write the redeemed pairing token',
    '  -h, --help            Show this help message',
    '',
  ].join('\n');
}

function takeFlagValue(
  argv: readonly string[],
  index: number,
  flagName: string,
  inlineValue: string | undefined,
): { value: string; nextIndex: number } {
  if (inlineValue !== undefined) {
    if (inlineValue.length === 0) {
      throw new Error(`Missing value for ${flagName}`);
    }
    return { value: inlineValue, nextIndex: index };
  }
  const next = argv[index + 1];
  if (next === undefined || next.startsWith('-')) {
    throw new Error(`Missing value for ${flagName}`);
  }
  return { value: next, nextIndex: index + 1 };
}

/** Parse OpenCard CLI arguments with env/cwd defaults. */
export function parseArgs(
  argv: readonly string[] = process.argv.slice(2),
  env: EnvMap = process.env,
  cwd: string = process.cwd(),
): CliArgs {
  let profile = env[PROFILE_ENV_VAR]?.trim() || undefined;
  let profilesPath = env[PROFILES_ENV_VAR]?.trim() || undefined;
  let dir = cwd;
  let sessionID: string | undefined;
  let pairCode: string | undefined;
  let pair = false;
  let tokenFile: string | undefined;
  const envDisplay = env[DISPLAY_ENV_VAR]?.trim();
  let display: DisplayMode = envDisplay
    ? parseDisplayMode(envDisplay, DISPLAY_ENV_VAR)
    : 'auto';
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]!;
    if (raw === '-h' || raw === '--help') {
      help = true;
      continue;
    }
    if (raw === '--pair') {
      pair = true;
      continue;
    }

    const eqIdx = raw.indexOf('=');
    const flag = eqIdx >= 0 ? raw.slice(0, eqIdx) : raw;
    const inlineValue = eqIdx >= 0 ? raw.slice(eqIdx + 1) : undefined;

    switch (flag) {
      case '--display': {
        const res = takeFlagValue(argv, i, flag, inlineValue);
        display = parseDisplayMode(res.value, '--display');
        i = res.nextIndex;
        break;
      }
      case '--profile': {
        const res = takeFlagValue(argv, i, flag, inlineValue);
        profile = res.value.trim();
        i = res.nextIndex;
        break;
      }
      case '--profiles': {
        const res = takeFlagValue(argv, i, flag, inlineValue);
        profilesPath = res.value.trim();
        i = res.nextIndex;
        break;
      }
      case '--dir': {
        const res = takeFlagValue(argv, i, flag, inlineValue);
        dir = path.resolve(cwd, res.value);
        i = res.nextIndex;
        break;
      }
      case '--session': {
        const res = takeFlagValue(argv, i, flag, inlineValue);
        sessionID = res.value.trim();
        i = res.nextIndex;
        break;
      }
      case '--pair-code': {
        const res = takeFlagValue(argv, i, flag, inlineValue);
        pairCode = res.value.trim();
        i = res.nextIndex;
        break;
      }
      case '--token-file': {
        const res = takeFlagValue(argv, i, flag, inlineValue);
        tokenFile = res.value.trim();
        i = res.nextIndex;
        break;
      }
      default:
        throw new Error(`Unknown argument: ${raw}`);
    }
  }

  return {
    ...(profile !== undefined ? { profile } : {}),
    ...(profilesPath !== undefined ? { profilesPath } : {}),
    dir,
    ...(sessionID !== undefined ? { sessionID } : {}),
    ...(pairCode !== undefined ? { pairCode } : {}),
    pair,
    ...(tokenFile !== undefined ? { tokenFile } : {}),
    display,
    help,
  };
}

/**
 * Resolve the display backend for `requestedMode`, falling back to `tui` (or
 * `headless` when not on a TTY) if `auto` cannot initialize SDL2 or fbdev.
 */
export async function resolveCliDisplay(
  options: ResolveDisplayOptions,
): Promise<ResolvedCliDisplay> {
  if (options.overrideBackend) {
    const kind = options.overrideBackend.kind;
    return {
      mode: kind === 'fbdev' ? 'fb' : kind === 'sdl2' ? 'sdl' : 'headless',
      backend: options.overrideBackend,
    };
  }

  const env = options.env ?? process.env;
  const detect = options.detectKind ?? detectDisplayKind;
  const makeFbdev = options.createFbdev ?? createFbdevBackend;
  const makeSdl2 = options.createSdl2 ?? createSdl2Backend;
  const makeMemory = options.createMemory ?? createMemoryBackend;
  const isTTY = Boolean(options.stdout?.isTTY);

  const detected = detect({
    mode: options.requestedMode,
    env,
    isTTY,
  });

  if (options.requestedMode !== 'auto') {
    switch (detected) {
      case 'fb':
        return { mode: 'fb', backend: makeFbdev({ env, ttyStream: isTTY ? options.stdout : undefined }) };
      case 'sdl':
        return { mode: 'sdl', backend: await makeSdl2({ env }) };
      case 'headless':
        return { mode: 'headless', backend: makeMemory() };
      case 'tui':
        return { mode: 'tui' };
    }
  }

  if (detected === 'sdl') {
    try {
      return { mode: 'sdl', backend: await makeSdl2({ env }) };
    } catch {
      const fbDetected = detect({
        mode: 'auto',
        env,
        isBun: false,
        isTTY,
      });
      if (fbDetected === 'fb') {
        try {
          return { mode: 'fb', backend: makeFbdev({ env, ttyStream: isTTY ? options.stdout : undefined }) };
        } catch {
          // Fall through to TUI/headless below.
        }
      }
      return isTTY ? { mode: 'tui' } : { mode: 'headless', backend: makeMemory() };
    }
  }

  if (detected === 'fb') {
    try {
      return { mode: 'fb', backend: makeFbdev({ env, ttyStream: isTTY ? options.stdout : undefined }) };
    } catch (err) {
      // Without this a launcher-started run falls back to an invisible display and exits silently.
      process.stderr.write(`opencard: can't use the framebuffer: ${getErrorMessage(err)}\n`);
      return isTTY ? { mode: 'tui' } : { mode: 'headless', backend: makeMemory() };
    }
  }

  if (detected === 'tui') {
    return { mode: 'tui' };
  }

  return { mode: 'headless', backend: makeMemory() };
}

/**
 * Resolves the selected profile and constructs an OpenCardClient, redeeming
 * pairing codes into a 0o600 token file (or memory) without writing raw secrets
 * into profiles.json.
 */
export async function connectProfileClient(
  options: ConnectProfileOptions,
): Promise<ConnectedProfileResult> {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const homeDir = options.homeDir ?? os.homedir();
  const { name, profile } = selectProfile(options.config, options.args.profile);

  let nextConfig = options.config;
  let effectiveProfile: Profile = {
    ...profile,
    ...(profile.tokenRef ? { tokenRef: { ...profile.tokenRef } } : {}),
    ...(profile.headers ? { headers: { ...profile.headers } } : {}),
  };
  let transientAuthHeader: string | undefined;

  if (options.args.pairCode || options.args.pair) {
    const pairing = options.args.pairCode
      ? await redeemPairingCode({
          code: options.args.pairCode,
          baseUrl: effectiveProfile.baseUrl,
          headers: effectiveProfile.headers,
          fetch: options.fetch,
          makeClient: options.makeClient,
          tokenFile: options.args.tokenFile,
          homeDir,
        })
      : await pairAndConnect({
          baseUrl: effectiveProfile.baseUrl,
          headers: effectiveProfile.headers,
          fetch: options.fetch,
          makeClient: options.makeClient,
          tokenFile: options.args.tokenFile,
          homeDir,
        });

    if (pairing.tokenRef) {
      effectiveProfile = {
        ...effectiveProfile,
        tokenRef: pairing.tokenRef,
      };
      const resolvedProfilesFile = resolveProfilesPath(
        options.args.profilesPath,
        env,
        cwd,
        homeDir,
      );
      if (fs.existsSync(resolvedProfilesFile)) {
        nextConfig = {
          ...options.config,
          profiles: {
            ...options.config.profiles,
            [name]: effectiveProfile,
          },
        };
        saveProfiles(nextConfig, { path: resolvedProfilesFile, env, cwd });
      }
    } else {
      // Keep single-session redeemed token in memory; never persist raw secrets.
      effectiveProfile = {
        ...effectiveProfile,
        tokenRef: { kind: 'none' },
      };
      transientAuthHeader = buildTransientAuthHeader('basic', pairing.token);
    }
  } else if (options.args.tokenFile) {
    effectiveProfile = {
      ...effectiveProfile,
      tokenRef: {
        kind: 'bearer',
        file: options.args.tokenFile,
      },
    };
  }

  const client = createOpenCardClient({
    profile: effectiveProfile,
    env,
    homeDir,
    fetch: options.fetch,
    makeClient: options.makeClient,
    headers: transientAuthHeader ? { Authorization: transientAuthHeader } : undefined,
  });

  return { client, profileName: name, profile: effectiveProfile, config: nextConfig };
}

/** Map SessionSync connection phase to UI connection indicator state. */
export function mapConnectionPhase(
  phase: ConnectionPhase,
  lastError?: Error,
): ConnectionState {
  switch (phase) {
    case 'connected':
      return 'connected';
    case 'connecting':
      return 'connecting';
    case 'resyncing':
    case 'reconnecting':
      return 'reconnecting';
    case 'stopped':
      return lastError ? 'error' : 'disconnected';
    case 'idle':
      return 'disconnected';
  }
}

function summarizeToolDetail(part: SessionMessageAssistantTool): string | undefined {
  if (part.state.status === 'streaming') {
    const clean = part.state.input.replace(/\s+/g, ' ').trim();
    return clean.length > 0 ? clean.slice(0, 24) : undefined;
  }

  const input = part.state.input;
  const preferredKeys = [
    'command',
    'filePath',
    'path',
    'pattern',
    'query',
    'url',
    'description',
  ];
  for (const key of preferredKeys) {
    const val = input[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.replace(/\s+/g, ' ').trim();
    }
  }

  const metaTitle = part.state.metadata?.title;
  if (typeof metaTitle === 'string' && metaTitle.trim().length > 0) {
    return metaTitle.replace(/\s+/g, ' ').trim();
  }
  return undefined;
}

/** Map an OpenCode assistant tool part to UI ChatToolCall. */
export function mapToolPart(part: SessionMessageAssistantTool): ChatToolCall {
  const detail = summarizeToolDetail(part);
  if (part.state.status === 'error') {
    return {
      id: part.id,
      name: part.name,
      status: 'error',
      ...(detail !== undefined ? { detail } : {}),
      error: part.state.error.message || part.state.error.type,
    };
  }
  return {
    id: part.id,
    name: part.name,
    status: part.state.status,
    ...(detail !== undefined ? { detail } : {}),
  };
}

/** Map an OpenCode SessionMessageInfo into one or more ChatMessages. */
export function mapSessionMessage(
  msg: SessionMessageInfo,
  options?: { readonly isBusy?: boolean; readonly isLastAssistant?: boolean },
): ChatMessage[] {
  switch (msg.type) {
    case 'user':
      return [
        {
          id: msg.id,
          role: 'user',
          text: msg.text,
          createdAt: msg.time.created,
        },
      ];

    case 'assistant': {
      const parts: ChatPart[] = [];
      const textFragments: string[] = [];
      for (const part of msg.content) {
        if (part.type === 'text') {
          parts.push({ type: 'text', text: part.text });
          if (part.text.length > 0) {
            textFragments.push(part.text);
          }
        } else if (part.type === 'reasoning') {
          parts.push({ type: 'reasoning', text: part.text });
        } else if (part.type === 'tool') {
          parts.push({ type: 'tool', tool: mapToolPart(part) });
        }
      }

      const streaming = Boolean(
        options?.isBusy &&
          options?.isLastAssistant &&
          msg.time.completed === undefined &&
          !msg.finish,
      );

      const out: ChatMessage[] = [];
      if (parts.length > 0 || streaming) {
        out.push({
          id: msg.id,
          role: 'assistant',
          text: textFragments.join('\n'),
          parts,
          streaming,
          createdAt: msg.time.created,
        });
      }
      if (msg.error) {
        out.push({
          id: `${msg.id}:error`,
          role: 'error',
          text: msg.error.message || msg.error.type,
          createdAt: msg.time.completed ?? msg.time.created,
        });
      }
      return out;
    }

    case 'system':
      return [
        {
          id: msg.id,
          role: 'system',
          text: msg.description ? `${msg.description}: ${msg.text}` : msg.text,
          createdAt: msg.time.created,
        },
      ];

    case 'synthetic':
      return [
        {
          id: msg.id,
          role: 'system',
          text: msg.description || msg.text,
          createdAt: msg.time.created,
        },
      ];

    case 'agent-switched':
      return [
        {
          id: msg.id,
          role: 'system',
          text: `agent -> ${msg.agent}`,
          createdAt: msg.time.created,
        },
      ];

    case 'model-switched':
      return [
        {
          id: msg.id,
          role: 'system',
          text: `model -> ${msg.model.providerID}/${msg.model.id}`,
          createdAt: msg.time.created,
        },
      ];

    case 'location-switched':
      return [
        {
          id: msg.id,
          role: 'system',
          text: `dir -> ${msg.location.directory}`,
          createdAt: msg.time.created,
        },
      ];

    case 'skill':
      return [
        {
          id: msg.id,
          role: 'system',
          text: `skill: ${msg.name}`,
          createdAt: msg.time.created,
        },
      ];

    case 'shell':
      return [
        {
          id: msg.id,
          role: 'system',
          text: `$ ${msg.command} (${msg.status}${msg.exit !== undefined ? ` ${msg.exit}` : ''})`,
          createdAt: msg.time.created,
        },
      ];

    case 'compaction':
      if (msg.status === 'failed') {
        return [
          {
            id: msg.id,
            role: 'error',
            text: `compaction failed: ${msg.error.message || msg.error.type}`,
            createdAt: msg.time.created,
          },
        ];
      }
      return [
        {
          id: msg.id,
          role: 'system',
          text:
            msg.status === 'running'
              ? `compacting (${msg.reason})...`
              : msg.summary
                ? `compacted: ${msg.summary}`
                : `compacted (${msg.reason})`,
          createdAt: msg.time.created,
        },
      ];

    case 'idle':
      if (msg.outcome === 'failed' && msg.error) {
        return [
          {
            id: msg.id,
            role: 'error',
            text: msg.error.message || msg.error.type,
            createdAt: msg.time.created,
          },
        ];
      }
      if (msg.outcome === 'interrupted') {
        return [
          {
            id: msg.id,
            role: 'system',
            text: 'interrupted',
            createdAt: msg.time.created,
          },
        ];
      }
      return [];
  }
}

/** Extract currently streaming or running tools across session messages. */
export function extractActiveTools(
  messages: readonly SessionMessageInfo[],
): ChatToolCall[] {
  const active: ChatToolCall[] = [];
  for (const msg of messages) {
    if (msg.type !== 'assistant') {
      continue;
    }
    for (const part of msg.content) {
      if (
        part.type === 'tool' &&
        (part.state.status === 'streaming' || part.state.status === 'running')
      ) {
        active.push(mapToolPart(part));
      }
    }
  }
  return active;
}

function formatModelRefLabel(
  model?: { readonly id: string; readonly providerID?: string } | null,
): string | undefined {
  if (!model || !model.id) {
    return undefined;
  }
  return model.providerID ? `${model.providerID}/${model.id}` : model.id;
}

function formatModelInfoLabel(model?: ModelInfo | null): string | undefined {
  if (!model) {
    return undefined;
  }
  const modelId = model.modelID || model.id;
  if (!modelId) {
    return undefined;
  }
  return model.providerID ? `${model.providerID}/${modelId}` : modelId;
}

function inferModelAndAgentFromMessages(
  messages: readonly SessionMessageInfo[],
): { modelLabel?: string; agentLabel?: string } {
  let modelLabel: string | undefined;
  let agentLabel: string | undefined;

  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (!msg) continue;
    if (!modelLabel) {
      if (msg.type === 'model-switched') {
        modelLabel = formatModelRefLabel(msg.model);
      } else if (msg.type === 'assistant' && msg.model.id) {
        modelLabel = formatModelRefLabel(msg.model);
      }
    }
    if (!agentLabel) {
      if (msg.type === 'agent-switched' && msg.agent) {
        agentLabel = msg.agent;
      } else if (msg.type === 'assistant' && msg.agent) {
        agentLabel = msg.agent;
      }
    }
    if (modelLabel && agentLabel) {
      break;
    }
  }

  return { modelLabel, agentLabel };
}

/**
 * Pure mapper converting a `SessionSyncState` (plus optional session/model metadata)
 * into `ChatViewState` while preserving user input, scroll offset, and notice.
 */
export function mapSessionSyncToChatState(
  syncState: SessionSyncState,
  prevChat: ChatViewState,
  context?: {
    readonly session?: SessionInfo;
    readonly defaultModel?: ModelInfo | null;
    readonly overrideModelLabel?: string;
    readonly overrideAgentLabel?: string;
    readonly nowMs?: number;
  },
): ChatViewState {
  const isBusy = syncState.status.type === 'busy';
  const inRun = isBusy || syncState.status.type === 'retry';
  const busyAt = context?.session?.time.busy;
  const idleAt = context?.session?.time.idle;
  // Server's busy stamp (s or ms) only counts while the listed session was still running.
  const serverRunStart =
    busyAt !== undefined && (idleAt === undefined || busyAt > idleAt)
      ? busyAt < 1e12
        ? busyAt * 1000
        : busyAt
      : undefined;
  const runStartedAt = inRun
    ? (prevChat.status.type !== 'idle' ? prevChat.runStartedAt : undefined) ??
      serverRunStart ??
      context?.nowMs ??
      Date.now()
    : undefined;
  let lastAssistantIndex = -1;
  for (let i = syncState.messages.length - 1; i >= 0; i--) {
    if (syncState.messages[i]?.type === 'assistant') {
      lastAssistantIndex = i;
      break;
    }
  }

  const messages: ChatMessage[] = [];
  for (let i = 0; i < syncState.messages.length; i++) {
    const msg = syncState.messages[i];
    if (!msg) continue;
    messages.push(
      ...mapSessionMessage(msg, {
        isBusy,
        isLastAssistant: i === lastAssistantIndex,
      }),
    );
  }

  const activeTools = extractActiveTools(syncState.messages);
  const inferred = inferModelAndAgentFromMessages(syncState.messages);

  const modelLabel =
    context?.overrideModelLabel ??
    inferred.modelLabel ??
    formatModelRefLabel(context?.session?.model) ??
    formatModelInfoLabel(context?.defaultModel) ??
    prevChat.modelLabel;

  const agentLabel =
    context?.overrideAgentLabel ??
    inferred.agentLabel ??
    context?.session?.agent ??
    prevChat.agentLabel;

  const sessionTitle =
    context?.session?.title ??
    prevChat.sessionTitle ??
    context?.session?.subpath;

  const tokens = syncState.usage?.tokens ?? context?.session?.tokens ?? prevChat.tokens;

  return {
    sessionId: syncState.sessionID,
    ...(sessionTitle !== undefined ? { sessionTitle } : {}),
    messages,
    // SessionSync already merges session.text.delta directly into assistant parts.
    streamingText: '',
    activeTools,
    scrollOffset: prevChat.scrollOffset,
    input: prevChat.input,
    status: syncState.status,
    ...(modelLabel !== undefined ? { modelLabel } : {}),
    ...(agentLabel !== undefined ? { agentLabel } : {}),
    ...(tokens !== undefined ? { tokens } : {}),
    ...(prevChat.notice !== undefined ? { notice: prevChat.notice } : {}),
    ...(runStartedAt !== undefined ? { runStartedAt } : {}),
    ...(prevChat.showThinking ? { showThinking: true } : {}),
    ...(syncState.reconnectAttempt > 0
      ? { reconnectAttempt: syncState.reconnectAttempt }
      : {}),
    ...(syncState.nextRetryAt !== undefined ? { nextRetryAt: syncState.nextRetryAt } : {}),
  };
}

/** Convert a raw `SessionSnapshot` into an equivalent connected `SessionSyncState`. */
export function snapshotToSyncState(
  sessionID: string,
  snapshot: SessionSnapshot,
): SessionSyncState {
  const lastMsg = snapshot.messages[snapshot.messages.length - 1];
  const lastAssistant: SessionMessageAssistant | undefined =
    lastMsg?.type === 'assistant' ? lastMsg : undefined;
  const status: SessionStatus =
    lastAssistant && lastAssistant.time.completed === undefined && !lastAssistant.finish
      ? { type: 'busy' }
      : { type: 'idle' };

  let usage: SessionSyncState['usage'];
  for (let i = snapshot.messages.length - 1; i >= 0; i--) {
    const msg = snapshot.messages[i];
    if (msg?.type === 'assistant' && msg.tokens !== undefined) {
      usage = { cost: msg.cost ?? 0, tokens: msg.tokens };
      break;
    }
  }

  return {
    sessionID,
    connectionPhase: 'connected',
    reconnectAttempt: 0,
    messages: [...snapshot.messages],
    pendingPermissions: [...snapshot.permissions],
    pendingForms: [...snapshot.forms],
    status,
    ...(usage !== undefined ? { usage } : {}),
  };
}

/** Map a `SessionSnapshot` + base `UiState` directly into an updated `UiState`. */
export function mapSnapshotToUiState(
  sessionID: string,
  snapshot: SessionSnapshot,
  baseState: UiState,
  context?: {
    readonly session?: SessionInfo;
    readonly defaultModel?: ModelInfo | null;
  },
): UiState {
  const syncState = snapshotToSyncState(sessionID, snapshot);
  const chat = mapSessionSyncToChatState(syncState, baseState.chat, context);
  const headPerm = syncState.pendingPermissions[0];
  const permission: PermissionPromptState | null = headPerm
    ? {
        request: headPerm,
        pendingCount: syncState.pendingPermissions.length,
        selectedOption: 0,
      }
    : null;
  const headForm = syncState.pendingForms[0];
  const form: FormPromptState | null = headForm
    ? createFormPromptState(headForm)
    : null;

  return {
    ...baseState,
    view: 'chat',
    connection: mapConnectionPhase(syncState.connectionPhase, syncState.lastError),
    chat,
    permission,
    form,
  };
}

function editPromptBuffer(
  text: string,
  cursor: number,
  action: KeyAction,
): { text: string; cursor: number } | null {
  const pos = Math.max(0, Math.min(cursor, text.length));
  switch (action.type) {
    case 'input':
      return {
        text: text.slice(0, pos) + action.text + text.slice(pos),
        cursor: pos + action.text.length,
      };
    case 'newline':
      return {
        text: text.slice(0, pos) + '\n' + text.slice(pos),
        cursor: pos + 1,
      };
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
      return {
        text: text.slice(0, idx) + text.slice(pos),
        cursor: idx,
      };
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

function removeListener(
  emitter: {
    off?: (event: never, listener: never) => unknown;
    removeListener?: (event: never, listener: never) => unknown;
  },
  event: string,
  listener: unknown,
): void {
  if (typeof emitter.off === 'function') {
    (emitter.off as (ev: string, fn: unknown) => unknown)(event, listener);
  } else if (typeof emitter.removeListener === 'function') {
    (emitter.removeListener as (ev: string, fn: unknown) => unknown)(event, listener);
  }
}

function tuiMark(focused: boolean, text: string): string {
  return focused ? `> ${text}` : `  ${text}`;
}

function formatServersTuiLines(
  connect: ConnectViewState,
  connection: ConnectionState,
  connectionError: string | undefined,
  size: TerminalSize,
  nowMs: number = Date.now(),
): string[] {
  const { cols, rows } = size;
  const state = connect.busy ? 'connecting' : connection === 'error' ? 'error' : 'offline';
  const lines = [`OpenCard  ${state}`, `Servers (${connect.profiles.length} saved)`];
  const count = connect.profiles.length;
  // Header 2 + add row + banner + footer = 5 lines; each server takes 2.
  const visible = Math.max(1, Math.floor((rows - 5) / 2));
  const sel = Math.min(connect.selectedProfileIndex, count);
  const offset = Math.max(0, Math.min(sel, count - 1) - visible + 1);
  connect.profiles.slice(offset, offset + visible).forEach((p, j) => {
    const selected = offset + j === connect.selectedProfileIndex;
    lines.push(tuiMark(selected, `${sanitizeDisplayText(p.name)} [${p.profile.kind}]`));
    lines.push(`    ${formatServerDetails(p, nowMs)}`);
  });
  lines.push(tuiMark(connect.selectedProfileIndex >= connect.profiles.length, '+ Add server'));
  if (connect.autoOpen) {
    const left = connect.autoOpen.startedAt + connect.autoOpen.durationMs - nowMs;
    lines.push(
      `Opening ${sanitizeDisplayText(connect.autoOpen.name)} in ${Math.max(0, Math.ceil(left / 1000))}s · any key stays`,
    );
  } else if (connect.confirmDelete) {
    lines.push('Delete this server? y delete · Esc keep');
  } else if (connect.errorMessage || connectionError) {
    lines.push(`! ${sanitizeDisplayText(connect.errorMessage ?? connectionError ?? '')}`);
  } else if (connect.statusMessage) {
    lines.push(`* ${sanitizeDisplayText(connect.statusMessage)}`);
  }
  lines.push('Enter:connect e:edit +:add d:del q:quit');
  return lines.map((line) => line.slice(0, Math.max(0, cols)));
}

function formatConnectTuiLines(connect: ConnectViewState, cols: number): string[] {
  const step = connect.step || 1;
  const lines: string[] = [`Add server ${step}/3${connect.busy ? ' [BUSY]' : ''}`];
  if (step === 1) {
    CONNECT_METHODS.forEach((m, i) => {
      lines.push(tuiMark(m.id === connect.method, `${i + 1} ${m.title}`));
    });
    lines.push('Up/Down:choose Enter:next Esc:cancel');
  } else if (step === 2) {
    const fields = getWizardFields(connect);
    for (const field of fields) {
      const focused = connect.focus === field;
      if (field === 'baseUrl') {
        lines.push(tuiMark(focused, `Server: ${sanitizeDisplayText(connect.baseUrl)}`));
      } else if (field === 'port') {
        lines.push(tuiMark(focused, `Port: ${connect.port ?? ''}`));
      } else if (field === 'authMethod') {
        lines.push(tuiMark(focused, `Auth: < ${connect.authMethod} >`));
      } else if (field === 'secret') {
        const shown =
          connect.method === 'pair'
            ? connect.secret
            : '•'.repeat(connect.secret.length);
        lines.push(tuiMark(focused, `${connect.method === 'pair' ? 'Code' : 'Secret'}: ${shown}`));
      }
    }
    if (connect.method === 'pair') lines.push('Alt+r ask server  Alt+p paste');
    lines.push('Enter:test Tab:field Esc:back');
  } else {
    const check = connect.check;
    lines.push(`Server ${check?.serverVersion ?? '?'} · ${check?.sessionsFound ?? 0} sessions`);
    lines.push(tuiMark(connect.focus === 'profileName', `Name: ${sanitizeDisplayText(connect.profileName)}`));
    lines.push(
      tuiMark(connect.focus === 'openOnBoot', `[${connect.openOnBoot ? 'x' : ' '}] Open on boot`),
    );
    lines.push('Enter:save&open Space:toggle Esc:back');
  }
  if (connect.errorMessage) {
    lines.push(`! ${sanitizeDisplayText(connect.errorMessage)}`);
  } else if (connect.statusMessage) {
    lines.push(`* ${sanitizeDisplayText(connect.statusMessage)}`);
  }
  return lines.map((line) => line.slice(0, Math.max(0, cols)));
}

function validateConnectInputs(state: ConnectViewState): {
  name: string;
  baseUrl: string;
} {
  const name = sanitizeDisplayText(state.profileName).trim() || 'remote';
  const baseUrl = normalizeServerUrl(state.baseUrl);
  if (!baseUrl) {
    throw new Error('Server URL is required');
  }
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error(`Invalid Server URL: ${baseUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Server URL must start with http:// or https://');
  }
  return { name, baseUrl };
}

function buildTransientAuthHeader(
  method: 'basic' | 'bearer',
  secret: string,
  username: string = 'opencode',
): string {
  if (method === 'bearer') {
    return `Bearer ${secret}`;
  }
  const encoded = Buffer.from(`${username}:${secret}`, 'utf8').toString('base64');
  return `Basic ${encoded}`;
}

/**
 * Create the testable OpenCard UI + session controller decoupled from real TTY
 * globals and `process.exit`.
 */
export function createOpenCardApp(options: OpenCardAppOptions): OpenCardApp {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const homeDir = options.homeDir ?? os.homedir();
  const stdin: StdinStreamLike = options.stdin ?? process.stdin;
  const stdout: StdoutStreamLike = options.stdout ?? process.stdout;
  const signalTarget: SignalTargetLike | undefined =
    options.signalTarget ?? (options.attachProcessSignals === false ? undefined : process);
  const escTimeoutMs = options.escTimeoutMs ?? DEFAULT_ESC_TIMEOUT_MS;
  // The Cardputer's cwd means nothing on a remote server, so only an explicit --dir is sent.
  const workingDir: string | undefined = options.dir;
  const resolvedProfilesPath = resolveProfilesPath(
    options.profilesPath,
    env,
    cwd,
    homeDir,
  );

  const displayBackend: DisplayBackend | undefined =
    options.displayBackend ??
    (options.display === 'headless' ? createMemoryBackend() : undefined);
  const guiCanvas: PixelCanvas | undefined = displayBackend
    ? (options.canvas ?? new PixelCanvas(DEFAULT_CANVAS_WIDTH, DEFAULT_CANVAS_HEIGHT))
    : undefined;

  const renderer = new ScreenRenderer(stdout);
  let profilesConfig: ProfilesConfig =
    options.profilesConfig ?? createDefaultProfilesConfig();
  let activeClient: OpenCardClient | undefined = options.client;
  let activeProfileName: string =
    options.profileName ??
    profilesConfig.defaultProfile ??
    Object.keys(profilesConfig.profiles)[0] ??
    'local';
  let activeProfileTarget: string | undefined = options.profileTarget;

  let view: GuiView =
    options.initialView ??
    (options.initialSessionID ? 'chat' : activeClient ? (displayBackend ? 'projects' : 'sessions') : 'servers');
  const isConnectView = (v: GuiView): boolean => v === 'connect' || v === 'servers';
  const keyParser = new KeyParser(view);

  let connectState: ConnectViewState = createConnectViewState(
    listProfiles(profilesConfig),
    options.profileName,
  );
  if (view === 'connect') {
    connectState = beginAddWizard(connectState);
  }
  // Redeemed pairing token held only in memory between wizard steps 2 and 3.
  let pairedToken: { baseUrl: string; code: string; token: string } | undefined;
  let autoOpenTimer: ReturnType<typeof setTimeout> | undefined;
  let autoOpenTicker: ReturnType<typeof setInterval> | undefined;
  if (options.initialConnectError) {
    connectState = {
      ...connectState,
      errorMessage: options.initialConnectError,
    };
  }

  let connection: ConnectionState = options.initialConnectError
    ? 'error'
    : isConnectView(view)
      ? 'disconnected'
      : 'connecting';
  let connectionError: string | undefined = options.initialConnectError;
  let serverInfoLabel: string | undefined;
  let spinnerTick = 0;

  let sessionsData: SessionInfo[] = [];
  let sessionSelectedIndex = 0;
  let sessionScrollOffset = 0;
  let sessionsLoading = !isConnectView(view);
  let sessionsError: string | undefined;

  // The Projects screen is pixel-display only; --display tui keeps the flat list (currentProject stays undefined).
  let projectsData: ProjectListItem[] = [];
  let projectsLoading = view === 'projects';
  let projectsError: string | undefined;
  let projectSelectedIndex = 0;
  let projectScrollOffset = 0;
  /** Project whose sessions are listed; undefined = all sessions. */
  let currentProject: ProjectListItem | undefined;
  let projectShowOlder = false;
  let projectFilter = '';
  let projectFiltering = false;

  function projectRows() {
    const rows = visibleProjects(projectsData, {
      nowMs: Date.now(),
      showOlder: projectShowOlder,
      filter: projectFilter,
    });
    return { ...rows, layout: projectRowLayout(rows.items.length, rows.olderCount) };
  }

  let modelsData: ModelInfo[] = [];
  let defaultModel: ModelInfo | null = null;
  let agentsData: AgentInfo[] = [];

  let activeSessionId: string | undefined = options.initialSessionID;
  let overrideModelLabel: string | undefined;
  let overrideAgentLabel: string | undefined;

  let chatState: ChatViewState = {
    ...(options.initialSessionID ? { sessionId: options.initialSessionID } : {}),
    messages: [],
    streamingText: '',
    activeTools: [],
    scrollOffset: 0,
    input: { text: '', cursor: 0 },
    status: { type: 'idle' },
  };

  let pickerState: PickerState | null = null;
  let pickerAllItems: PickerItem[] = [];
  let permissionState: PermissionPromptState | null = null;
  let formState: FormPromptState | null = null;

  let helpOpen = false;
  let sessionFilter = '';
  let sessionFiltering = false;
  /** Rename in progress: the session and the title being typed. */
  let sessionRename: { id: string; text: string } | undefined;
  /** Session awaiting `y` to delete. */
  let sessionDeleteId: string | undefined;
  /** Result of the last rename/archive/delete, cleared by the next key. */
  let sessionsNotice: string | undefined;
  // Selection follows a session id because waiting sessions re-sort to the top live.
  let sessionSelectedId: string | undefined;
  // Pending permission/form per session from one-shot lists on navigation (never polled).
  let pendingBySession = new Map<string, { kind: 'permission' | 'form'; label: string; count: number }>();
  let tickTimer: ReturnType<typeof setInterval> | undefined;

  const resolvedPermissionIds = new Set<string>();
  const resolvedFormIds = new Set<string>();

  let activeSync: SessionSync | undefined;
  let unsubscribeSync: (() => void) | undefined;
  let latestSyncState: SessionSyncState | undefined;

  let escTimer: ReturnType<typeof setTimeout> | undefined;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let rawModeEnabled = false;
  let started = false;
  let stopped = false;
  let listenersAttached = false;
  let lastFrame: string[] = [];
  let tuiConnectPrevLines: string[] | undefined;
  let actionChain: Promise<void> = Promise.resolve();

  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  function getActiveSessionInfo(): SessionInfo | undefined {
    if (!activeSessionId) return undefined;
    return sessionsData.find((s) => s.id === activeSessionId);
  }

  function buildSessionListItems(): SessionListItem[] {
    const items = sessionsData.map((session): SessionListItem => {
      const isActive = session.id === activeSessionId && activeSync !== undefined;
      if (isActive) {
        const tool = chatState.activeTools[0];
        const pending = permissionState
          ? {
              pendingPermissions: permissionState.pendingCount ?? 1,
              pendingKind: 'permission' as const,
              pendingLabel: permissionState.request.action,
            }
          : formState
            ? { pendingKind: 'form' as const, pendingLabel: formState.form.title }
            : {};
        return {
          session,
          active: true,
          running: chatState.status.type === 'busy',
          ...(tool
            ? { runningDetail: tool.detail ? `${tool.name} ${tool.detail}` : tool.name }
            : {}),
          messageCount: chatState.messages.filter(
            (m) => m.role === 'user' || m.role === 'assistant',
          ).length,
          ...pending,
        };
      }
      const pending = pendingBySession.get(session.id);
      // shortcut: running inferred from time.busy > time.idle at list time; switch to a session-status endpoint if one lands in openapi.json.
      const { busy, idle } = session.time;
      return {
        session,
        running: busy !== undefined && (idle === undefined || busy > idle),
        ...(pending?.kind === 'permission' ? { pendingPermissions: pending.count } : {}),
        ...(pending ? { pendingKind: pending.kind, pendingLabel: pending.label } : {}),
      };
    });
    return orderSessionItems(items, sessionFilter);
  }

  function syncSessionSelection(visible: SessionListItem[]): SessionListItem[] {
    if (sessionSelectedId !== undefined) {
      const idx = visible.findIndex((it) => it.session.id === sessionSelectedId);
      if (idx >= 0) sessionSelectedIndex = idx;
    }
    if (sessionSelectedIndex >= visible.length) {
      sessionSelectedIndex = Math.max(0, visible.length - 1);
    }
    sessionSelectedId = visible[sessionSelectedIndex]?.session.id;
    return visible;
  }

  /** Server folder new sessions start in and pending prompts are listed for; undefined = server default. */
  function scopeDirectory(): string | undefined {
    return currentProject?.directory ?? workingDir;
  }

  function locationFor(directory: string | undefined): { location?: { directory: string } } {
    return directory ? { location: { directory } } : {};
  }

  async function listPendingAt(targetClient: OpenCardClient, directory: string | undefined) {
    const location = locationFor(directory);
    return Promise.allSettled([
      Promise.resolve().then(() => targetClient.permission.request.list(location)),
      Promise.resolve().then(() => targetClient.form.list(location)),
    ]);
  }

  // shortcut: pending lists are per location, so only the current project's (or default folder's) prompts mark sessions; widen once the API lists pending across locations.
  async function refreshPendingIndex(targetClient: OpenCardClient): Promise<void> {
    const [perms, forms] = await listPendingAt(targetClient, scopeDirectory());
    if (stopped || activeClient !== targetClient) return;
    const next = new Map<string, { kind: 'permission' | 'form'; label: string; count: number }>();
    if (forms.status === 'fulfilled') {
      for (const form of forms.value?.data ?? []) {
        if (!next.has(form.sessionID)) {
          next.set(form.sessionID, { kind: 'form', label: form.title, count: 1 });
        }
      }
    }
    if (perms.status === 'fulfilled') {
      for (const req of perms.value?.data ?? []) {
        const prev = next.get(req.sessionID);
        next.set(req.sessionID, {
          kind: 'permission',
          label: prev?.kind === 'permission' ? prev.label : req.action,
          count: prev?.kind === 'permission' ? prev.count + 1 : 1,
        });
      }
    }
    pendingBySession = next;
  }

  function getListBodyRows(): number {
    if (displayBackend) {
      if (pickerState) return PICKER_VISIBLE_ROWS;
      return view === 'sessions' ? SESSIONS_VISIBLE_ROWS : view === 'projects' ? PROJECTS_VISIBLE_ROWS : 6;
    }
    return Math.max(1, renderer.getSize(options.terminalSize).rows - 2);
  }

  function getState(): AppState {
    // Keep permission/form hidden while picker overlay is active so key context matches rendered screen.
    const effectivePermission = pickerState ? null : permissionState;
    const effectiveForm = pickerState || effectivePermission ? null : formState;

    return {
      view,
      activeView: view,
      connection,
      ...(connectionError !== undefined ? { connectionError } : {}),
      profileName: activeProfileName,
      ...(serverInfoLabel !== undefined ? { serverInfoLabel } : {}),
      connect: connectState,
      projects: (() => {
        const rows = projectRows();
        return {
          items: rows.items,
          selectedIndex: projectSelectedIndex,
          scrollOffset: projectScrollOffset,
          loading: projectsLoading,
          ...(projectsError !== undefined ? { error: projectsError } : {}),
          olderCount: rows.olderCount,
          showingOlder: projectShowOlder,
          ...(projectFilter ? { filter: projectFilter } : {}),
          ...(projectFiltering ? { filtering: true } : {}),
          totalCount: projectsData.length,
        };
      })(),
      sessions: {
        profileName: activeProfileName,
        ...(activeProfileTarget !== undefined
          ? { profileTarget: activeProfileTarget }
          : {}),
        items: syncSessionSelection(buildSessionListItems()),
        selectedIndex: sessionSelectedIndex,
        scrollOffset: sessionScrollOffset,
        loading: sessionsLoading,
        ...(sessionsError !== undefined ? { error: sessionsError } : {}),
        directory: currentProject
          ? currentProject.name
          : displayBackend
            ? 'All projects'
            : workingDir
              ? compactDirectory(workingDir, homeDir)
              : undefined,
        totalCount: sessionsData.length,
        ...(sessionFilter ? { filter: sessionFilter } : {}),
        ...(sessionFiltering ? { filtering: true } : {}),
        ...(sessionRename ? { rename: sessionRename.text } : {}),
        ...(sessionDeleteId
          ? { confirmDelete: sessionTitleFor(sessionsData.find((s) => s.id === sessionDeleteId)) }
          : {}),
        ...(sessionsNotice ? { notice: sessionsNotice } : {}),
        ...(sessionsModelLabel() ? { modelLabel: sessionsModelLabel() } : {}),
        ...(sessionsAgentLabel() ? { agentLabel: sessionsAgentLabel() } : {}),
      },
      chat: chatState,
      picker: pickerState,
      permission: effectivePermission,
      form: effectiveForm,
      paste: pasteState,
      ...(helpOpen ? { helpOpen: true } : {}),
      spinnerTick,
    };
  }

  function sessionsModelLabel(): string | undefined {
    return chatState.modelLabel ?? formatModelInfoLabel(defaultModel);
  }

  function sessionsAgentLabel(): string | undefined {
    const agent = agentsData[0];
    return chatState.agentLabel ?? (agent ? agent.name || agent.id : undefined);
  }

  // Repaint once a second only while a RUN/RECONN countdown is on screen (no network).
  function syncTicker(state: GuiState): void {
    const needsTick =
      displayBackend !== undefined &&
      !stopped &&
      (state.connection === 'reconnecting' ||
        (state.activeView === 'chat' && state.chat.status.type === 'busy'));
    if (needsTick && tickTimer === undefined) {
      tickTimer = setInterval(() => render(), 1000);
      (tickTimer as { unref?: () => void }).unref?.();
    } else if (!needsTick && tickTimer !== undefined) {
      clearInterval(tickTimer);
      tickTimer = undefined;
    }
  }

  function render(): string[] {
    if (stopped) {
      return lastFrame;
    }
    const state = getState();
    keyParser.setContext(getGuiKeyContext(state));

    if (displayBackend && guiCanvas) {
      // Paused by Gh0st OS: another app owns the panel until resume.
      if (paused) return lastFrame;
      if (
        state.connection === 'connecting' ||
        state.connection === 'reconnecting' ||
        state.connect.busy ||
        state.chat.status.type === 'busy'
      ) {
        spinnerTick = (spinnerTick + 1) % 4;
      }
      syncTicker(state);
      renderGuiFrame({ ...state, spinnerTick }, guiCanvas);
      displayBackend.present(guiCanvas);
      return lastFrame;
    }

    if (isConnectView(state.activeView)) {
      const size = renderer.getSize(options.terminalSize);
      const lines =
        state.activeView === 'servers'
          ? formatServersTuiLines(state.connect, state.connection, state.connectionError, size)
          : formatConnectTuiLines(state.connect, size.cols);
      tuiConnectPrevLines = writeFrame(
        stdout,
        lines,
        size,
        tuiConnectPrevLines,
        null,
        null,
      );
      lastFrame = tuiConnectPrevLines;
      renderer.invalidate();
      return lastFrame;
    }

    tuiConnectPrevLines = undefined;
    const uiState: UiState = {
      ...state,
      view: state.activeView === 'chat' ? 'chat' : 'sessions',
    };
    lastFrame = renderer.render(uiState, options.terminalSize);
    return lastFrame;
  }

  function clearEscTimer(): void {
    if (escTimer !== undefined) {
      clearTimeout(escTimer);
      escTimer = undefined;
    }
  }

  function reconcilePendingPrompts(syncState: SessionSyncState): void {
    for (const id of [...resolvedPermissionIds]) {
      if (!syncState.pendingPermissions.some((req) => req.id === id)) {
        resolvedPermissionIds.delete(id);
      }
    }
    const visiblePerms = syncState.pendingPermissions.filter(
      (req) => !resolvedPermissionIds.has(req.id),
    );
    const headPerm = visiblePerms[0];
    if (!headPerm) {
      permissionState = null;
    } else if (permissionState && permissionState.request.id === headPerm.id) {
      permissionState = {
        ...permissionState,
        request: headPerm,
        pendingCount: visiblePerms.length,
      };
    } else {
      permissionState = {
        request: headPerm,
        pendingCount: visiblePerms.length,
        selectedOption: 0,
      };
    }

    for (const id of [...resolvedFormIds]) {
      if (!syncState.pendingForms.some((f) => f.id === id)) {
        resolvedFormIds.delete(id);
      }
    }
    const visibleForms = syncState.pendingForms.filter(
      (f) => !resolvedFormIds.has(f.id),
    );
    const headForm = visibleForms[0];
    if (!headForm) {
      formState = null;
    } else if (formState && formState.form.id === headForm.id) {
      formState = {
        ...formState,
        form: headForm,
      };
    } else {
      formState = createFormPromptState(headForm);
    }
  }

  function handleSyncUpdate(syncState: SessionSyncState, event?: OpenCodeEvent): void {
    if (stopped || syncState.sessionID !== activeSessionId) {
      return;
    }
    latestSyncState = syncState;

    if (event) {
      if (
        event.type === 'session.model.selected' &&
        event.data.sessionID === activeSessionId
      ) {
        overrideModelLabel = formatModelRefLabel(event.data.model);
      } else if (
        event.type === 'session.agent.selected' &&
        event.data.sessionID === activeSessionId
      ) {
        overrideAgentLabel = event.data.agent;
      } else if (
        event.type === 'session.renamed' &&
        event.data.sessionID === activeSessionId
      ) {
        const idx = sessionsData.findIndex((s) => s.id === activeSessionId);
        if (idx >= 0) {
          const existing = sessionsData[idx]!;
          sessionsData[idx] = { ...existing, title: event.data.title };
        }
      }
    }

    connection = mapConnectionPhase(syncState.connectionPhase, syncState.lastError);
    connectionError =
      syncState.connectionPhase === 'connected'
        ? undefined
        : syncState.lastError?.message;

    reconcilePendingPrompts(syncState);
    pendingBySession.delete(syncState.sessionID);

    chatState = mapSessionSyncToChatState(syncState, chatState, {
      session: getActiveSessionInfo(),
      defaultModel,
      overrideModelLabel,
      overrideAgentLabel,
    });

    render();
  }

  async function stopActiveSync(): Promise<void> {
    if (unsubscribeSync) {
      unsubscribeSync();
      unsubscribeSync = undefined;
    }
    if (activeSync) {
      const syncToStop = activeSync;
      activeSync = undefined;
      await syncToStop.stop();
    }
  }

  function resetProjects(): void {
    projectsData = [];
    projectsLoading = false;
    projectsError = undefined;
    projectSelectedIndex = 0;
    projectScrollOffset = 0;
    currentProject = undefined;
    projectShowOlder = false;
    projectFilter = '';
    projectFiltering = false;
  }

  async function switchToConnect(errorMessage?: string): Promise<void> {
    stopWatchingPrompts();
    await stopActiveSync();
    activeClient = undefined;
    activeSessionId = undefined;
    latestSyncState = undefined;
    overrideModelLabel = undefined;
    overrideAgentLabel = undefined;
    sessionsData = [];
    sessionSelectedIndex = 0;
    sessionSelectedId = undefined;
    sessionScrollOffset = 0;
    sessionsLoading = false;
    sessionsError = undefined;
    resetProjects();
    modelsData = [];
    defaultModel = null;
    agentsData = [];
    chatState = {
      messages: [],
      streamingText: '',
      activeTools: [],
      scrollOffset: 0,
      input: { text: '', cursor: 0 },
      status: { type: 'idle' },
    };
    pickerState = null;
    pickerAllItems = [];
    permissionState = null;
    formState = null;
    helpOpen = false;
    sessionFilter = '';
    sessionFiltering = false;
    sessionRename = undefined;
    sessionDeleteId = undefined;
    sessionsNotice = undefined;
    pendingBySession = new Map();
    resolvedPermissionIds.clear();
    resolvedFormIds.clear();
    connection = errorMessage ? 'error' : 'disconnected';
    connectionError = errorMessage;
    serverInfoLabel = undefined;
    pairedToken = undefined;
    view = 'servers';
    connectState = createConnectViewState(
      listProfiles(profilesConfig),
      activeProfileName,
    );
    if (errorMessage) {
      connectState = {
        ...connectState,
        errorMessage,
      };
    }
    tuiConnectPrevLines = undefined;
    renderer.invalidate();
    render();
  }

  // shortcut: waiting counts cost 2 requests per project, so only the most recently active few are checked.
  const PROJECTS_PENDING_CHECKED = 6;

  async function refreshProjects(targetClient: OpenCardClient): Promise<void> {
    projectsLoading = true;
    try {
      const list = await targetClient.project.list();
      if (stopped || activeClient !== targetClient) return;
      const items = groupProjectsByFolder(list);
      const waiting = await Promise.all(
        items.slice(0, PROJECTS_PENDING_CHECKED).map(async (p) => {
          const [perms, forms] = await listPendingAt(targetClient, p.directory);
          const count =
            (perms.status === 'fulfilled' ? (perms.value?.data?.length ?? 0) : 0) +
            (forms.status === 'fulfilled' ? (forms.value?.data?.length ?? 0) : 0);
          return [p.id, count] as const;
        }),
      );
      if (stopped || activeClient !== targetClient) return;
      const counts = new Map(waiting);
      projectsData = items.map((p) => (counts.has(p.id) ? { ...p, waiting: counts.get(p.id) } : p));
      projectsError = undefined;
      const rows = projectRows();
      if (currentProject) {
        const idx = rows.items.findIndex((p) => p.directory === currentProject!.directory);
        if (idx >= 0) projectSelectedIndex = idx;
      }
      projectSelectedIndex = Math.min(projectSelectedIndex, rows.layout.rowCount - 1);
    } catch (err) {
      if (stopped || activeClient !== targetClient) return;
      projectsError = getErrorMessage(err);
    } finally {
      if (!stopped && activeClient === targetClient) projectsLoading = false;
    }
  }

  function moveProjectSelection(index: number): void {
    const rows = projectRows().layout.rowCount;
    projectSelectedIndex = Math.max(0, Math.min(index, rows - 1));
    projectScrollOffset = computeListScrollOffset(
      projectSelectedIndex,
      projectScrollOffset,
      rows,
      PROJECTS_VISIBLE_ROWS,
    );
  }

  /** Show the Projects screen (pixel display) or, in --display tui, the server list. */
  async function showProjects(): Promise<void> {
    const currentClient = activeClient;
    if (!displayBackend || !currentClient) {
      await switchToConnect();
      return;
    }
    view = 'projects';
    sessionFilter = '';
    sessionFiltering = false;
    render();
    await refreshProjects(currentClient);
    if (view === 'projects' && !stopped) render();
  }

  /** Open the row at `index`: a project, the older-projects toggle, or all sessions. */
  async function openProject(index: number): Promise<void> {
    const currentClient = activeClient;
    const rows = projectRows();
    if (!currentClient || index < 0 || index >= rows.layout.rowCount) return;
    if (index === rows.layout.toggleRow) {
      projectShowOlder = !projectShowOlder;
      // The toggle row moves below the newly shown projects; keep it selected.
      moveProjectSelection(projectRows().layout.toggleRow);
      render();
      return;
    }
    moveProjectSelection(index);
    currentProject = rows.items[index];
    projectFilter = '';
    projectFiltering = false;
    view = 'sessions';
    sessionsData = [];
    sessionSelectedIndex = 0;
    sessionSelectedId = undefined;
    sessionScrollOffset = 0;
    sessionsLoading = true;
    sessionsError = undefined;
    pendingBySession = new Map();
    render();
    await refreshSessionsList();
    if (stopped || activeClient !== currentClient) return;
    sessionsLoading = false;
    render();
  }

  async function handleProjectsAction(action: KeyAction): Promise<void> {
    switch (action.type) {
      case 'nav_up':
      case 'scroll_up':
        moveProjectSelection(projectSelectedIndex - 1);
        render();
        return;
      case 'nav_down':
      case 'scroll_down':
        moveProjectSelection(projectSelectedIndex + 1);
        render();
        return;
      case 'select_option':
        if (action.index < projectRows().items.length) await openProject(action.index);
        return;
      case 'submit':
        await openProject(projectSelectedIndex);
        return;
      case 'new_session': {
        const rows = projectRows();
        if (projectSelectedIndex === rows.layout.toggleRow) return;
        currentProject = rows.items[projectSelectedIndex];
        await createAndOpenSession();
        return;
      }
      case 'filter':
        // shortcut: --display tui has no Projects screen, so this is GUI-only like the sessions filter.
        projectFiltering = true;
        render();
        return;
      case 'retry':
        if (activeClient) {
          await refreshProjects(activeClient);
          render();
        }
        return;
      case 'back':
        if (projectFilter) {
          projectFilter = '';
          moveProjectSelection(0);
          render();
          return;
        }
        await switchToConnect();
        return;
      case 'interrupt':
        await stop();
        return;
      default:
        return;
    }
  }

  /** `/` filter on Projects: keys arrive in the picker context so letters type into the query. */
  async function handleProjectsFilterAction(action: KeyAction): Promise<void> {
    switch (action.type) {
      case 'back':
      case 'interrupt':
        projectFiltering = false;
        projectFilter = '';
        moveProjectSelection(0);
        render();
        return;
      case 'submit':
      case 'select_option':
        projectFiltering = false;
        await handleProjectsAction(action);
        return;
      case 'nav_up':
      case 'nav_down':
      case 'scroll_up':
      case 'scroll_down':
        await handleProjectsAction(action);
        return;
      default: {
        if (action.type === 'newline') return;
        const edited = editPromptBuffer(projectFilter, projectFilter.length, action);
        if (!edited) return;
        projectFilter = edited.text;
        moveProjectSelection(0);
        render();
      }
    }
  }

  async function loadInitialServerData(
    targetClient: OpenCardClient,
    initialSessionID?: string,
  ): Promise<void> {
    watchPrompts(targetClient);
    const [sessionsRes, modelsRes, defaultModelRes, agentsRes] =
      await Promise.allSettled([
        targetClient.session.list({ archived: 'false' }),
        targetClient.model.list(),
        targetClient.model.default(),
        targetClient.agent.list(),
        refreshPendingIndex(targetClient),
        displayBackend ? refreshProjects(targetClient) : undefined,
      ]);

    if (stopped || activeClient !== targetClient) return;

    sessionsLoading = false;
    if (sessionsRes.status === 'fulfilled') {
      sessionsData = [...sessionsRes.value.data];
      sessionsError = undefined;
    } else {
      sessionsError = getErrorMessage(sessionsRes.reason);
    }

    if (modelsRes.status === 'fulfilled') {
      const enabled = modelsRes.value.data.filter((m) => m.enabled);
      modelsData = enabled.length > 0 ? enabled : [...modelsRes.value.data];
    }
    if (defaultModelRes.status === 'fulfilled') {
      defaultModel = defaultModelRes.value.data;
    }
    if (agentsRes.status === 'fulfilled') {
      const visible = agentsRes.value.data.filter(
        (a) => !a.hidden && a.mode !== 'subagent',
      );
      agentsData = visible.length > 0 ? visible : [...agentsRes.value.data];
    }

    if (initialSessionID) {
      let targetInfo = sessionsData.find((s) => s.id === initialSessionID);
      if (!targetInfo) {
        try {
          targetInfo = await targetClient.session.get({
            sessionID: initialSessionID,
          });
        } catch {
          // Fall back to opening the session ID directly so SessionSync can surface errors.
        }
      }
      if (!stopped && activeClient === targetClient) {
        await openSession(initialSessionID, targetInfo);
      }
      return;
    }

    render();
  }

  function showServersList(selectedName?: string): void {
    pairedToken = undefined;
    connection = 'disconnected';
    connectionError = undefined;
    connectState = createConnectViewState(listProfiles(profilesConfig), selectedName);
    view = 'servers';
    tuiConnectPrevLines = undefined;
    renderer.invalidate();
    render();
  }

  function activateConnectedClient(
    nextClient: OpenCardClient,
    name: string,
    profile: Profile,
    serverVerLabel: string | undefined,
  ): Promise<void> {
    pairedToken = undefined;
    activeClient = nextClient;
    activeProfileName = name;
    activeProfileTarget = profile.baseUrl;
    serverInfoLabel = serverVerLabel;
    connection = 'connected';
    connectionError = undefined;
    connectState = createConnectViewState(listProfiles(profilesConfig), name);
    sessionsData = [];
    sessionSelectedIndex = 0;
    sessionSelectedId = undefined;
    sessionScrollOffset = 0;
    sessionsLoading = true;
    sessionsError = undefined;
    resetProjects();
    projectsLoading = Boolean(displayBackend);
    modelsData = [];
    defaultModel = null;
    agentsData = [];
    view = displayBackend ? 'projects' : 'sessions';
    tuiConnectPrevLines = undefined;
    renderer.invalidate();
    render();
    return loadInitialServerData(nextClient);
  }

  function markProfileUsed(name: string): void {
    const profile = profilesConfig.profiles[name];
    // Only stamp configs that already live on disk; never create profiles.json as a side effect.
    if (!profile || !fs.existsSync(resolvedProfilesPath)) return;
    try {
      const nextConfig = upsertProfile(profilesConfig, name, {
        ...profile,
        lastUsedAt: new Date().toISOString(),
      });
      saveProfiles(nextConfig, { path: resolvedProfilesPath, env, cwd });
      profilesConfig = nextConfig;
    } catch {
      // lastUsedAt is cosmetic; a read-only profiles.json must not block connecting.
    }
  }

  function setConnectBusy(statusMessage: string): void {
    connectState = { ...connectState, busy: true, errorMessage: undefined, statusMessage };
    connection = 'connecting';
    connectionError = undefined;
    render();
  }

  function failConnect(err: unknown, prefix?: string): void {
    const msg = prefix ? `${prefix}: ${getErrorMessage(err)}` : getErrorMessage(err);
    connection = 'error';
    connectionError = msg;
    connectState = { ...connectState, busy: false, errorMessage: msg, statusMessage: undefined };
    render();
  }

  /** Connect to the saved profile at `index` from the servers list (or the boot countdown). */
  async function connectSavedProfile(index: number): Promise<void> {
    const summary = connectState.profiles[index];
    if (!summary || view !== 'servers') return;
    let resolved: boolean;
    try {
      resolved = resolveProfileAuth(summary.profile, env, homeDir).resolved;
    } catch (err) {
      failConnect(err, summary.name);
      return;
    }
    if (!resolved) {
      connectState = {
        ...beginEditWizard(connectState, index),
        errorMessage:
          summary.profile.kind === 'opentunnel'
            ? 'No saved token: pair again to connect'
            : 'No saved credential: enter it to connect',
      };
      view = 'connect';
      tuiConnectPrevLines = undefined;
      render();
      return;
    }

    setConnectBusy(`Connecting to ${summary.name}…`);
    try {
      const nextClient = createOpenCardClient({
        profile: summary.profile,
        env,
        homeDir,
        fetch: options.fetch,
        makeClient: options.makeClient,
      });
      const info = await nextClient.server.info();
      if (stopped || view !== 'servers') {
        connectState = { ...connectState, busy: false };
        return;
      }
      markProfileUsed(summary.name);
      await activateConnectedClient(
        nextClient,
        summary.name,
        summary.profile,
        info?.version ? `v${info.version}` : undefined,
      );
    } catch (err) {
      if (stopped || view !== 'servers') {
        connectState = { ...connectState, busy: false };
        return;
      }
      failConnect(err, summary.name);
    }
  }

  /** Step 2 → 3: redeem/validate the credential, reach /api/info and list sessions. */
  async function testConnectCandidate(): Promise<void> {
    setConnectBusy(connectState.method === 'pair' ? 'Pairing…' : 'Testing…');
    try {
      const { baseUrl } = validateConnectInputs(connectState);
      if ((connectState.method === 'ssh' || connectState.method === 'local') && !connectState.port) {
        throw new Error('Enter the local port');
      }
      const existing = getEditedProfile(connectState);
      const enteredSecret = connectState.secret.replace(/[\r\n]+$/, '');
      if (/[\r\n\0]/.test(enteredSecret)) {
        throw new Error('Token secret must not contain newline or NUL characters');
      }

      let profile: Profile;
      let transientHeaders: Record<string, string> | undefined;
      let credential: ConnectCheckResult['credential'];

      if (connectState.method === 'pair') {
        const code = enteredSecret.trim();
        if (code) {
          let token = pairedToken?.baseUrl === baseUrl && pairedToken.code === code
            ? pairedToken.token
            : undefined;
          if (!token) {
            const redeemed = await redeemPairingCode({
              code,
              baseUrl,
              headers: existing?.headers,
              fetch: options.fetch,
              makeClient: options.makeClient,
            });
            token = redeemed.token;
            pairedToken = { baseUrl, code, token };
          }
          // The pairing token is the Basic-auth password for user "opencode".
          transientHeaders = { Authorization: buildTransientAuthHeader('basic', token) };
          profile = { kind: kindForPairUrl(baseUrl), baseUrl, tokenRef: { kind: 'none' } };
          credential = 'paired';
        } else if (existing?.tokenRef && existing.tokenRef.kind !== 'none') {
          profile = { ...existing, baseUrl };
          credential = 'saved';
        } else {
          throw new Error('Enter the pairing code, or press Alt r to ask the server');
        }
      } else if (connectState.authMethod === 'none') {
        profile = { kind: connectState.kind, baseUrl, tokenRef: { kind: 'none' } };
        credential = 'none';
      } else if (enteredSecret.trim().length > 0) {
        const method = connectState.authMethod === 'basic' ? 'basic' : 'bearer';
        transientHeaders = {
          Authorization: buildTransientAuthHeader(
            method,
            enteredSecret,
            existing?.tokenRef?.username ?? 'opencode',
          ),
        };
        profile = { kind: connectState.kind, baseUrl, tokenRef: { kind: 'none' } };
        credential = 'entered';
      } else {
        profile = buildProfileFromConnectState(connectState).profile;
        if (!resolveProfileAuth(profile, env, homeDir).resolved) {
          throw new Error(
            `Enter the ${connectState.authMethod === 'basic' ? 'password' : 'token'}`,
          );
        }
        credential = 'saved';
      }

      const probe = createOpenCardClient({
        profile: { ...profile, ...(existing?.headers ? { headers: { ...existing.headers } } : {}) },
        env,
        homeDir,
        fetch: options.fetch,
        makeClient: options.makeClient,
        headers: transientHeaders,
      });
      const info = await probe.server.info();
      let sessionsFound: number | undefined;
      let sessionsError: string | undefined;
      try {
        sessionsFound = (await probe.session.list()).data.length;
      } catch (err) {
        sessionsError = getErrorMessage(err);
      }
      if (stopped || view !== 'connect') return;

      const serverVersion = info?.version ? `v${info.version}` : undefined;
      serverInfoLabel = serverVersion;
      connection = 'disconnected';
      connectionError = undefined;
      connectState = enterTestStep(connectState, {
        ...(serverVersion ? { serverVersion } : {}),
        credential,
        ...(sessionsFound !== undefined ? { sessionsFound } : {}),
        ...(sessionsError !== undefined ? { sessionsError } : {}),
      });
      render();
    } catch (err) {
      if (stopped || view !== 'connect') return;
      failConnect(err);
    }
  }

  /** Alt r on the pairing step: ask the server for a code (POST /api/pair) and redeem it. */
  async function requestPairCode(): Promise<void> {
    setConnectBusy('Asking server for a code…');
    try {
      const { baseUrl } = validateConnectInputs(connectState);
      const existing = getEditedProfile(connectState);
      const paired = await pairAndConnect({
        baseUrl,
        headers: existing?.headers,
        fetch: options.fetch,
        makeClient: options.makeClient,
      });
      if (stopped || view !== 'connect') return;
      pairedToken = { baseUrl, code: paired.code, token: paired.token };
      connectState = {
        ...connectState,
        busy: false,
        baseUrl,
        baseUrlCursor: baseUrl.length,
        secret: paired.code,
        secretCursor: paired.code.length,
      };
    } catch (err) {
      if (stopped || view !== 'connect') return;
      failConnect(err, 'Server refused to pair (run `opencode pair` on the host)');
      return;
    }
    await testConnectCandidate();
  }

  /** Step 3 ⏎: persist credential (0600) + secret-free profile, then open it. */
  async function executeConnectAndSave(): Promise<void> {
    setConnectBusy('Saving…');
    try {
      const { name, baseUrl } = validateConnectInputs(connectState);
      const editingName = connectState.editingName;
      if (name !== editingName && name in profilesConfig.profiles) {
        throw new Error(`A server named "${name}" already exists`);
      }

      const credential = connectState.check?.credential;
      const secret =
        credential === 'paired'
          ? pairedToken?.token
          : credential === 'entered'
            ? connectState.secret.replace(/[\r\n]+$/, '')
            : undefined;
      if (credential === 'paired' && !secret) {
        throw new Error('Pairing expired: go back and pair again');
      }
      const tokenFilePath = secret
        ? defaultTokenFilePath(name, resolvedProfilesPath, env, cwd, homeDir)
        : undefined;

      const built = buildProfileFromConnectState(
        { ...connectState, baseUrl },
        tokenFilePath,
      );
      const savedProfile: Profile = { ...built.profile, lastUsedAt: new Date().toISOString() };
      let nextConfig = upsertProfile(
        profilesConfig,
        name,
        savedProfile,
        profilesConfig.defaultProfile === undefined,
      );
      const renamedFrom =
        editingName && editingName !== name ? nextConfig.profiles[editingName] : undefined;
      if (editingName && renamedFrom) {
        const wasDefault = nextConfig.defaultProfile === editingName;
        nextConfig = deleteProfile(nextConfig, editingName);
        if (wasDefault) nextConfig = { ...nextConfig, defaultProfile: name };
      }
      const bootName = connectState.openOnBoot
        ? name
        : nextConfig.openOnBoot === name
          ? undefined
          : nextConfig.openOnBoot;
      nextConfig = setOpenOnBoot(nextConfig, bootName);

      // Validate everything first so a failed save never leaves an unreferenced secret behind.
      const tokenPreexisted = tokenFilePath ? fs.existsSync(tokenFilePath) : true;
      if (secret) {
        writeProfileTokenFile(name, secret, {
          profilesPath: resolvedProfilesPath,
          env,
          cwd,
          homeDir,
        });
      }
      try {
        saveProfiles(nextConfig, { path: resolvedProfilesPath, env, cwd });
      } catch (err) {
        if (tokenFilePath && !tokenPreexisted) fs.rmSync(tokenFilePath, { force: true });
        throw err;
      }
      profilesConfig = nextConfig;
      removeOwnedTokenFile(renamedFrom, nextConfig);

      const nextClient = createOpenCardClient({
        profile: savedProfile,
        env,
        homeDir,
        fetch: options.fetch,
        makeClient: options.makeClient,
      });
      if (stopped || view !== 'connect') return;
      await activateConnectedClient(
        nextClient,
        name,
        savedProfile,
        connectState.check?.serverVersion,
      );
    } catch (err) {
      if (stopped || view !== 'connect') return;
      failConnect(err);
    }
  }

  /** Remove the profile's token file when it lives in our tokens/ dir and nothing else uses it. */
  function removeOwnedTokenFile(profile: Profile | undefined, remaining: ProfilesConfig): void {
    const file = profile?.tokenRef?.file;
    if (!file) return;
    const tokensDir = path.join(path.dirname(resolvedProfilesPath), TOKENS_DIR_NAME);
    const resolved = path.resolve(
      cwd,
      file.startsWith('~/') ? path.join(homeDir, file.slice(2)) : file,
    );
    if (path.dirname(resolved) !== tokensDir) return;
    const shared = Object.values(remaining.profiles).some((p) => p.tokenRef?.file === file);
    if (shared) return;
    fs.rmSync(resolved, { force: true });
  }

  function deleteSelectedProfile(): void {
    const target = connectState.profiles[connectState.selectedProfileIndex];
    if (!target) return;
    try {
      const nextConfig = deleteProfile(profilesConfig, target.name);
      saveProfiles(nextConfig, { path: resolvedProfilesPath, env, cwd });
      profilesConfig = nextConfig;
      removeOwnedTokenFile(target.profile, nextConfig);
      connectState = {
        ...createConnectViewState(listProfiles(profilesConfig)),
        statusMessage: `Deleted ${target.name}`,
      };
      connection = 'disconnected';
      connectionError = undefined;
    } catch (err) {
      connectState = {
        ...connectState,
        errorMessage: getErrorMessage(err),
        statusMessage: undefined,
      };
    }
    render();
  }

  function cancelAutoOpen(): void {
    if (autoOpenTimer !== undefined) {
      clearTimeout(autoOpenTimer);
      autoOpenTimer = undefined;
    }
    if (autoOpenTicker !== undefined) {
      clearInterval(autoOpenTicker);
      autoOpenTicker = undefined;
    }
    if (connectState.autoOpen) {
      connectState = { ...connectState, autoOpen: undefined };
    }
  }

  function startAutoOpen(delayMs: number): void {
    const target = getAutoOpenProfile(profilesConfig, env, homeDir);
    const index = target
      ? connectState.profiles.findIndex((p) => p.name === target.name)
      : -1;
    if (!target || index < 0) return;
    connectState = {
      ...connectState,
      selectedProfileIndex: index,
      autoOpen: { name: target.name, startedAt: Date.now(), durationMs: delayMs },
    };
    autoOpenTicker = setInterval(() => {
      if (!stopped) render();
    }, AUTO_OPEN_TICK_MS);
    autoOpenTimer = setTimeout(() => {
      autoOpenTimer = undefined;
      if (stopped || !connectState.autoOpen) return;
      cancelAutoOpen();
      // A key queued before the timer fired may have left the list; then stay put.
      actionChain = actionChain.then(
        () => connectSavedProfile(index),
        () => connectSavedProfile(index),
      );
    }, delayMs);
  }

  async function handleServersAction(action: KeyAction): Promise<void> {
    if (connectState.busy) {
      if (action.type === 'interrupt') await stop();
      return;
    }
    const res = applyServersKeyAction(connectState, action);
    if (res.state.errorMessage === undefined && connectState.errorMessage !== undefined) {
      connection = 'disconnected';
      connectionError = undefined;
    }
    connectState = res.state;
    switch (res.command) {
      case 'connect':
        await connectSavedProfile(connectState.selectedProfileIndex);
        return;
      case 'add':
        pairedToken = undefined;
        connectState = beginAddWizard(connectState);
        view = 'connect';
        tuiConnectPrevLines = undefined;
        break;
      case 'edit':
        pairedToken = undefined;
        connectState = beginEditWizard(connectState, connectState.selectedProfileIndex);
        view = 'connect';
        tuiConnectPrevLines = undefined;
        break;
      case 'delete':
        deleteSelectedProfile();
        return;
      case 'quit':
        await stop();
        return;
    }
    render();
  }

  async function handleConnectAction(action: KeyAction): Promise<void> {
    if (action.type === 'interrupt' && !activeClient) {
      await stop();
      return;
    }
    if (connectState.busy) {
      return;
    }
    if (action.type === 'paste_remote') {
      openPaste();
      return;
    }

    const res = applyConnectKeyAction(connectState, action);
    connectState = res.state;

    switch (res.command) {
      case 'cancel':
        showServersList(connectState.editingName);
        return;
      case 'probe':
        await testConnectCandidate();
        return;
      case 'request_pair':
        await requestPairCode();
        return;
      case 'save':
        await executeConnectAndSave();
        return;
    }
    render();
  }

  // --- Paste from other device: one-shot LAN bridge (src/pastebridge.ts) ---
  let pasteState: PasteViewState | null = null;
  let pasteBridge: PasteBridge | undefined;
  let pasteTicker: ReturnType<typeof setInterval> | undefined;

  function closePaste(): void {
    const bridge = pasteBridge;
    pasteBridge = undefined;
    bridge?.stop();
    if (pasteTicker !== undefined) {
      clearInterval(pasteTicker);
      pasteTicker = undefined;
    }
    pasteState = null;
  }

  function openPaste(): void {
    closePaste();
    if (!displayBackend) {
      connectState = { ...connectState, errorMessage: 'Paste from other device needs the pixel display' };
      render();
      return;
    }
    const visitors: string[] = [];
    let bridge: PasteBridge | undefined;
    try {
      bridge = (options.startPasteBridge ?? startPasteBridge)({
        onVisit: (ip) => {
          if (pasteBridge !== bridge || pasteState?.phase !== 'waiting') return;
          const seen = visitors.indexOf(ip);
          if (seen >= 0) visitors.splice(seen, 1);
          visitors.push(ip);
          const latest = formatPasteVisitor(visitors[visitors.length - 1]!, bridge!.host);
          const visitedBy = visitors.length > 1 ? `${latest} +${visitors.length - 1}` : latest;
          pasteState = { ...pasteState, visitedBy };
          render();
        },
        onReceive: (payload) => {
          if (pasteBridge !== bridge) return;
          closePaste();
          pasteState = {
            phase: 'confirm',
            received: buildPasteReceived(payload, connectState.baseUrl, Date.now()),
          };
          pasteTicker = setInterval(render, 1000);
          render();
        },
        onClose: (reason) => {
          if (pasteBridge !== bridge || (reason !== 'expired' && reason !== 'abuse')) return;
          closePaste();
          pasteState = {
            phase: 'error',
            error: reason === 'expired'
              ? 'The address expired.'
              : 'Too many wrong requests. The address is closed.',
          };
          render();
        },
      });
    } catch (err) {
      pasteState = { phase: 'error', error: getErrorMessage(err) };
      render();
      return;
    }
    pasteBridge = bridge;
    pasteState = { phase: 'waiting', url: bridge.url, expiresAt: bridge.expiresAt, encrypted: bridge.encrypted };
    pasteTicker = setInterval(render, 1000);
    render();
  }

  async function handlePasteAction(action: KeyAction): Promise<void> {
    const received = pasteState?.phase === 'confirm' ? pasteState.received : undefined;
    switch (action.type) {
      case 'back':
      case 'interrupt':
      case 'reject':
        if (action.type === 'reject' && !received) return;
        closePaste();
        render();
        return;
      case 'regenerate':
        if (!received) openPaste();
        return;
      case 'submit':
      case 'edit_item': {
        if (!received) return;
        closePaste();
        // Land on the pairing step so the code is redeemed and the profile is named before saving.
        const base = connectState.step ? connectState : beginAddWizard(connectState);
        const baseUrl = received.server || base.baseUrl;
        connectState = {
          ...base,
          step: 2,
          method: 'pair',
          authMethod: 'pair-code',
          baseUrl,
          baseUrlCursor: baseUrl.length,
          secret: received.code,
          secretCursor: received.code.length,
          focus: received.server ? 'secret' : 'baseUrl',
          check: undefined,
          errorMessage: received.server || action.type === 'edit_item' ? undefined : 'Enter the server address',
          statusMessage: undefined,
        };
        if (action.type === 'submit' && received.server) {
          await testConnectCandidate();
          return;
        }
        render();
        return;
      }
    }
  }

  async function openSession(sessionID: string, sessionInfo?: SessionInfo): Promise<void> {
    const currentClient = activeClient;
    if (!currentClient) return;

    if (sessionInfo && !sessionsData.some((s) => s.id === sessionID)) {
      sessionsData = [sessionInfo, ...sessionsData];
    }

    const switching = activeSessionId !== sessionID || !activeSync;
    activeSessionId = sessionID;
    view = 'chat';
    pickerState = null;

    if (switching) {
      await stopActiveSync();
      resolvedPermissionIds.clear();
      resolvedFormIds.clear();
      permissionState = null;
      formState = null;
      overrideModelLabel = undefined;
      overrideAgentLabel = undefined;
      latestSyncState = undefined;

      const info = sessionInfo ?? getActiveSessionInfo();
      chatState = {
        sessionId: sessionID,
        ...(info?.title ? { sessionTitle: info.title } : {}),
        messages: [],
        streamingText: '',
        activeTools: [],
        scrollOffset: 0,
        input: { text: '', cursor: 0 },
        status: { type: 'idle' },
        ...(formatModelRefLabel(info?.model) ?? formatModelInfoLabel(defaultModel)
          ? {
              modelLabel:
                formatModelRefLabel(info?.model) ?? formatModelInfoLabel(defaultModel),
            }
          : {}),
        ...(info?.agent ? { agentLabel: info.agent } : {}),
        ...(info?.tokens ? { tokens: info.tokens } : {}),
      };

      const sync = currentClient.syncSession({
        sessionID,
        // A session lives in its own folder on the server.
        ...locationFor(info?.location?.directory ?? scopeDirectory()),
      });
      activeSync = sync;
      unsubscribeSync = sync.subscribe(handleSyncUpdate);
      connection = 'connecting';
      connectionError = undefined;
      render();
      sync.start();
    } else {
      render();
    }
  }

  /** A folder's sessions across all its project records, newest first. */
  async function listSessionsFor(
    targetClient: OpenCardClient,
    project: ProjectListItem | undefined,
  ): Promise<SessionInfo[]> {
    // Archived sessions stay on the server but leave the list.
    if (!project) return [...(await targetClient.session.list({ archived: 'false' })).data];
    const pages = await Promise.all(
      project.ids.map((id) => targetClient.session.list({ project: id, archived: 'false' })),
    );
    const seen = new Set<string>();
    return pages
      .flatMap((page) => page.data)
      .filter((s) => !seen.has(s.id) && Boolean(seen.add(s.id)))
      .sort((a, b) => (b.time.updated ?? 0) - (a.time.updated ?? 0));
  }

  async function refreshSessionsList(): Promise<void> {
    const currentClient = activeClient;
    if (!currentClient) return;
    const project = currentProject;
    try {
      const [sessions] = await Promise.all([
        listSessionsFor(currentClient, project),
        refreshPendingIndex(currentClient),
      ]);
      if (stopped || activeClient !== currentClient || currentProject !== project) return;
      sessionsData = sessions;
      sessionsError = undefined;
      if (activeSessionId && sessionsData.some((s) => s.id === activeSessionId)) {
        sessionSelectedId = activeSessionId;
      }
      syncSessionSelection(buildSessionListItems());
    } catch (err) {
      if (stopped || activeClient !== currentClient || currentProject !== project) return;
      sessionsError = getErrorMessage(err);
    }
  }

  async function createAndOpenSession(): Promise<void> {
    const currentClient = activeClient;
    if (!currentClient) return;
    try {
      const created = await currentClient.session.create(locationFor(scopeDirectory()));
      if (stopped || activeClient !== currentClient) return;
      sessionsError = undefined;
      sessionsData = [created, ...sessionsData.filter((s) => s.id !== created.id)];
      sessionSelectedIndex = 0;
      sessionSelectedId = created.id;
      sessionScrollOffset = 0;
      await openSession(created.id, created);
    } catch (err) {
      if (stopped || activeClient !== currentClient) return;
      const msg = getErrorMessage(err);
      if (view === 'sessions') {
        sessionsError = msg;
      } else {
        chatState = { ...chatState, notice: `Err: ${msg}` };
      }
      render();
    }
  }

  async function openPicker(kind: PickerKind): Promise<void> {
    const currentClient = activeClient;
    if (!currentClient) return;
    if (kind === 'model') {
      if (modelsData.length === 0) {
        try {
          const [listRes, defRes] = await Promise.all([
            currentClient.model.list(),
            currentClient.model.default(),
          ]);
          if (stopped || activeClient !== currentClient) return;
          modelsData = listRes.data.filter((m) => m.enabled);
          if (modelsData.length === 0) {
            modelsData = [...listRes.data];
          }
          defaultModel = defRes.data;
        } catch (err) {
          if (stopped || activeClient !== currentClient) return;
          chatState = { ...chatState, notice: `Err: ${getErrorMessage(err)}` };
          render();
          return;
        }
      }
      const currentLabel = chatState.modelLabel;
      const items: PickerItem[] = modelsData.map((model) => {
        const label = model.name || model.modelID || model.id;
        const fullRef = formatModelInfoLabel(model);
        const isActive = Boolean(currentLabel && fullRef && currentLabel === fullRef);
        return {
          id: `${model.providerID}/${model.modelID || model.id}`,
          label,
          detail: model.providerID,
          active: isActive,
          model,
        };
      });
      setPickerItems('model', items);
      render();
      return;
    }

    if (agentsData.length === 0) {
      try {
        const res = await currentClient.agent.list();
        if (stopped || activeClient !== currentClient) return;
        const visible = res.data.filter((a) => !a.hidden && a.mode !== 'subagent');
        agentsData = visible.length > 0 ? visible : [...res.data];
      } catch (err) {
        if (stopped || activeClient !== currentClient) return;
        chatState = { ...chatState, notice: `Err: ${getErrorMessage(err)}` };
        render();
        return;
      }
    }
    const currentAgent = chatState.agentLabel;
    const items: PickerItem[] = agentsData.map((agent) => ({
      id: agent.id,
      label: agent.name || agent.id,
      ...(agent.description ? { detail: agent.description } : {}),
      active: Boolean(currentAgent && (agent.id === currentAgent || agent.name === currentAgent)),
      agent,
    }));
    setPickerItems('agent', items);
    render();
  }

  function pickerRows(): number {
    return displayBackend
      ? PICKER_VISIBLE_ROWS
      : Math.max(1, renderer.getSize(options.terminalSize).rows - 2);
  }

  function setPickerItems(kind: PickerKind, items: PickerItem[]): void {
    pickerAllItems = items;
    const activeIdx = Math.max(0, items.findIndex((it) => it.active));
    pickerState = {
      kind,
      items,
      selectedIndex: activeIdx,
      scrollOffset: computeListScrollOffset(activeIdx, 0, items.length, pickerRows()),
      totalCount: items.length,
    };
  }

  function applyPickerFilter(filter: string): void {
    if (!pickerState) return;
    const query = filter.trim().toLowerCase();
    const items = query
      ? pickerAllItems.filter((it) =>
          [it.label, it.detail ?? '', it.id].some((f) => f.toLowerCase().includes(query)),
        )
      : pickerAllItems;
    const activeIdx = Math.max(0, items.findIndex((it) => it.active));
    pickerState = {
      ...pickerState,
      items,
      filter,
      selectedIndex: activeIdx,
      scrollOffset: computeListScrollOffset(activeIdx, 0, items.length, pickerRows()),
    };
  }

  async function applyPickerSelection(item: PickerItem): Promise<void> {
    const currentClient = activeClient;
    const kind = pickerState?.kind;
    pickerState = null;
    pickerAllItems = [];
    if (!currentClient || !activeSessionId || !kind) {
      render();
      return;
    }

    if (kind === 'model' && item.model) {
      const modelId = item.model.modelID || item.model.id;
      try {
        await currentClient.session.switchModel({
          sessionID: activeSessionId,
          model: { id: modelId, providerID: item.model.providerID },
        });
        if (stopped || activeClient !== currentClient) return;
        overrideModelLabel = `${item.model.providerID}/${modelId}`;
        chatState = {
          ...chatState,
          modelLabel: overrideModelLabel,
          notice: undefined,
        };
      } catch (err) {
        if (stopped || activeClient !== currentClient) return;
        chatState = { ...chatState, notice: `Err: ${getErrorMessage(err)}` };
      }
      render();
      return;
    }

    if (kind === 'agent' && item.agent) {
      await switchAgentTo(item.agent);
    }
  }

  async function switchAgentTo(agent: AgentInfo): Promise<void> {
    const currentClient = activeClient;
    if (!currentClient || !activeSessionId) return;
    const agentId = agent.id || agent.name;
    try {
      await currentClient.session.switchAgent({
        sessionID: activeSessionId,
        agent: agentId,
      });
      if (stopped || activeClient !== currentClient) return;
      overrideAgentLabel = agentId;
      chatState = {
        ...chatState,
        agentLabel: agentId,
        notice: undefined,
      };
    } catch (err) {
      if (stopped || activeClient !== currentClient) return;
      chatState = { ...chatState, notice: `Err: ${getErrorMessage(err)}` };
    }
    render();
  }

  async function submitPermissionDecision(decision: PermissionDecision): Promise<void> {
    const currentClient = activeClient;
    if (!currentClient || !permissionState) return;
    const req = permissionState.request;
    const targetSessionID = req.sessionID || activeSessionId;
    if (!targetSessionID) return;

    permissionState = { ...permissionState, submitting: true, error: undefined };
    render();

    try {
      await currentClient.permission.reply({
        sessionID: targetSessionID,
        requestID: req.id,
        decision,
      });
      if (stopped || activeClient !== currentClient) return;
      resolvedPermissionIds.add(req.id);
      if (latestSyncState) {
        reconcilePendingPrompts(latestSyncState);
      } else {
        permissionState = null;
      }
    } catch (err) {
      if (stopped || activeClient !== currentClient) return;
      permissionState = {
        ...permissionState,
        submitting: false,
        error: getErrorMessage(err),
      };
    }
    render();
  }

  async function handlePermissionAction(action: KeyAction): Promise<void> {
    if (!permissionState) return;

    if (action.type === 'interrupt') {
      await interruptActiveSession();
      return;
    }

    const directDecision = getPermissionDecisionForAction(action);
    if (directDecision) {
      await submitPermissionDecision(directDecision);
      return;
    }

    const currentOpt = permissionState.selectedOption ?? 0;
    if (
      action.type === 'nav_up' ||
      action.type === 'cursor_left' ||
      (action.type === 'cycle_option' && action.direction === -1)
    ) {
      const next = ((currentOpt + 2) % 3) as 0 | 1 | 2;
      permissionState = { ...permissionState, selectedOption: next, error: undefined };
      render();
      return;
    }
    if (
      action.type === 'nav_down' ||
      action.type === 'cursor_right' ||
      (action.type === 'cycle_option' && action.direction === 1)
    ) {
      const next = ((currentOpt + 1) % 3) as 0 | 1 | 2;
      permissionState = { ...permissionState, selectedOption: next, error: undefined };
      render();
      return;
    }
    if (action.type === 'submit') {
      const decisions: readonly PermissionDecision[] = ['once', 'always', 'reject'];
      const chosen = decisions[currentOpt] ?? 'once';
      await submitPermissionDecision(chosen);
    }
  }

  async function handleFormAction(action: KeyAction): Promise<void> {
    const currentClient = activeClient;
    if (!formState) return;
    const res = applyFormKeyAction(formState, action);

    if (res.cancelled) {
      const targetForm = formState.form;
      const targetSessionID =
        targetForm.sessionID && targetForm.sessionID !== 'global'
          ? targetForm.sessionID
          : activeSessionId;
      if (!currentClient || !targetSessionID) {
        formState = null;
        render();
        return;
      }
      formState = { ...res.state, submitting: true, error: undefined };
      render();
      try {
        await currentClient.session.form.cancel({
          sessionID: targetSessionID,
          formID: targetForm.id,
        });
        if (stopped || activeClient !== currentClient) return;
        resolvedFormIds.add(targetForm.id);
        if (latestSyncState) {
          reconcilePendingPrompts(latestSyncState);
        } else {
          formState = null;
        }
      } catch (err) {
        if (stopped || activeClient !== currentClient) return;
        formState = {
          ...res.state,
          submitting: false,
          error: getErrorMessage(err),
        };
      }
      render();
      return;
    }

    if (res.submitted) {
      const targetForm = formState.form;
      const targetSessionID =
        targetForm.sessionID && targetForm.sessionID !== 'global'
          ? targetForm.sessionID
          : activeSessionId;
      if (!currentClient || !targetSessionID) return;
      formState = { ...res.state, submitting: true, error: undefined };
      render();
      try {
        await currentClient.session.form.reply({
          sessionID: targetSessionID,
          formID: targetForm.id,
          answer: res.submitted,
        });
        if (stopped || activeClient !== currentClient) return;
        resolvedFormIds.add(targetForm.id);
        if (latestSyncState) {
          reconcilePendingPrompts(latestSyncState);
        } else {
          formState = null;
        }
      } catch (err) {
        if (stopped || activeClient !== currentClient) return;
        formState = {
          ...res.state,
          submitting: false,
          error: getErrorMessage(err),
        };
      }
      render();
      return;
    }

    formState = res.state;
    render();
  }

  async function handlePickerAction(action: KeyAction): Promise<void> {
    if (!pickerState) return;
    const count = pickerState.items.length;
    const bodyRows = getListBodyRows();

    if (action.type === 'back' || action.type === 'interrupt') {
      pickerState = null;
      pickerAllItems = [];
      render();
      return;
    }
    const filter = pickerState.filter ?? '';
    const editedFilter = editPromptBuffer(filter, filter.length, action);
    if (editedFilter && action.type !== 'newline' && editedFilter.text !== filter) {
      applyPickerFilter(editedFilter.text.replace(/\n/g, ''));
      render();
      return;
    }
    if (count === 0) {
      return;
    }
    if (action.type === 'nav_up' || action.type === 'scroll_up') {
      const nextIdx = Math.max(0, pickerState.selectedIndex - 1);
      pickerState = {
        ...pickerState,
        selectedIndex: nextIdx,
        scrollOffset: computeListScrollOffset(
          nextIdx,
          pickerState.scrollOffset,
          count,
          bodyRows,
        ),
      };
      render();
      return;
    }
    if (action.type === 'nav_down' || action.type === 'scroll_down') {
      const nextIdx = Math.min(count - 1, pickerState.selectedIndex + 1);
      pickerState = {
        ...pickerState,
        selectedIndex: nextIdx,
        scrollOffset: computeListScrollOffset(
          nextIdx,
          pickerState.scrollOffset,
          count,
          bodyRows,
        ),
      };
      render();
      return;
    }
    if (action.type === 'select_option') {
      const item = pickerState.items[action.index];
      if (item) {
        await applyPickerSelection(item);
      }
      return;
    }
    if (action.type === 'submit') {
      const item = pickerState.items[pickerState.selectedIndex];
      if (item) {
        await applyPickerSelection(item);
      }
    }
  }

  function moveSessionSelection(index: number, visible: readonly SessionListItem[]): void {
    const count = visible.length;
    sessionSelectedIndex = Math.max(0, Math.min(count - 1, index));
    sessionSelectedId = visible[sessionSelectedIndex]?.session.id;
    sessionScrollOffset = computeListScrollOffset(
      sessionSelectedIndex,
      sessionScrollOffset,
      count,
      getListBodyRows(),
    );
  }

  function sessionTitleFor(session: SessionInfo | undefined): string {
    return session?.title?.trim() || session?.id || '';
  }

  /** Apply a rename, archive or delete on the server, then refresh the list. */
  async function changeSession(
    session: SessionInfo,
    change: 'archive' | 'delete' | { title: string },
  ): Promise<void> {
    const currentClient = activeClient;
    if (!currentClient) return;
    const name = sessionTitleFor(session);
    try {
      if (change === 'delete' || change === 'archive') {
        if (session.id === activeSessionId) {
          await stopActiveSync();
          activeSessionId = undefined;
        }
        if (change === 'delete') await currentClient.session.remove({ sessionID: session.id });
        else await currentClient.session.update({ sessionID: session.id, archived: true });
        sessionsNotice = change === 'delete' ? `Deleted "${name}"` : `Archived "${name}"`;
      } else {
        await currentClient.session.update({ sessionID: session.id, title: change.title });
        sessionsNotice = `Renamed to "${change.title}"`;
      }
      if (stopped || activeClient !== currentClient) return;
      await refreshSessionsList();
    } catch (err) {
      if (stopped || activeClient !== currentClient) return;
      sessionsError = getErrorMessage(err);
    }
    render();
  }

  /** Rename mode: keys arrive in the picker context so letters type into the title. */
  async function handleSessionRenameAction(action: KeyAction): Promise<void> {
    const rename = sessionRename;
    if (!rename) return;
    switch (action.type) {
      case 'back':
      case 'interrupt':
        sessionRename = undefined;
        render();
        return;
      case 'submit': {
        sessionRename = undefined;
        const title = rename.text.trim();
        const session = sessionsData.find((s) => s.id === rename.id);
        if (title && session && title !== session.title) await changeSession(session, { title });
        else render();
        return;
      }
      default: {
        if (action.type === 'newline') return;
        const edited = editPromptBuffer(rename.text, rename.text.length, action);
        if (!edited) return;
        sessionRename = { ...rename, text: edited.text.slice(0, 120) };
        render();
      }
    }
  }

  async function handleSessionsAction(action: KeyAction): Promise<void> {
    const visible = syncSessionSelection(buildSessionListItems());
    const count = visible.length;
    sessionsNotice = undefined;

    if (sessionDeleteId) {
      // Only the shown key confirms; a habitual ⏎ must never delete.
      const target = sessionsData.find((s) => s.id === sessionDeleteId);
      sessionDeleteId = undefined;
      if (target && action.type === 'input' && (action.text === 'y' || action.text === 'Y')) {
        await changeSession(target, 'delete');
      } else {
        render();
      }
      return;
    }

    switch (action.type) {
      case 'nav_up':
      case 'scroll_up': {
        if (count === 0) return;
        moveSessionSelection(sessionSelectedIndex - 1, visible);
        render();
        return;
      }
      case 'nav_down':
      case 'scroll_down': {
        if (count === 0) return;
        moveSessionSelection(sessionSelectedIndex + 1, visible);
        render();
        return;
      }
      case 'select_option': {
        const target = visible[action.index]?.session;
        if (!target) return;
        moveSessionSelection(action.index, visible);
        await openSession(target.id, target);
        return;
      }
      case 'submit': {
        if (count === 0) {
          if (sessionFilter) return;
          await createAndOpenSession();
          return;
        }
        const target = visible[sessionSelectedIndex]?.session;
        if (target) {
          await openSession(target.id, target);
        }
        return;
      }
      case 'new_session':
        await createAndOpenSession();
        return;
      // shortcut: rename/archive/delete are drawn by the pixel GUI only; --display tui ignores them.
      case 'edit_item': {
        const target = visible[sessionSelectedIndex]?.session;
        if (!displayBackend || !target) return;
        sessionRename = { id: target.id, text: target.title ?? '' };
        render();
        return;
      }
      case 'archive_item': {
        const target = visible[sessionSelectedIndex]?.session;
        if (!displayBackend || !target) return;
        await changeSession(target, 'archive');
        return;
      }
      case 'delete_item': {
        const target = visible[sessionSelectedIndex]?.session;
        if (!displayBackend || !target) return;
        sessionDeleteId = target.id;
        render();
        return;
      }
      case 'filter':
        // shortcut: --display tui doesn't draw the filter line, so `/` is GUI-only; add it to src/ui/views/sessions.ts to enable.
        if (!displayBackend) return;
        sessionFiltering = true;
        render();
        return;
      case 'retry':
        activeSync?.retryNow();
        return;
      case 'input':
        if (action.text === 's' || action.text === 'S') {
          await switchToConnect();
        }
        return;
      case 'back':
        if (sessionFilter) {
          sessionFilter = '';
          moveSessionSelection(0, buildSessionListItems());
          render();
          return;
        }
        await showProjects();
        return;
      case 'interrupt':
        await stop();
        return;
      default:
        return;
    }
  }

  /** `/` filter mode: keys arrive in the picker context so letters type into the query. */
  async function handleSessionsFilterAction(action: KeyAction): Promise<void> {
    switch (action.type) {
      case 'back':
      case 'interrupt':
        sessionFiltering = false;
        sessionFilter = '';
        moveSessionSelection(0, buildSessionListItems());
        render();
        return;
      case 'submit':
      case 'select_option':
        sessionFiltering = false;
        await handleSessionsAction(action);
        if (view === 'chat') sessionFilter = '';
        return;
      case 'nav_up':
      case 'nav_down':
      case 'scroll_up':
      case 'scroll_down':
        await handleSessionsAction(action);
        return;
      default: {
        if (action.type === 'newline') return;
        const edited = editPromptBuffer(sessionFilter, sessionFilter.length, action);
        if (!edited) return;
        sessionFilter = edited.text;
        moveSessionSelection(0, buildSessionListItems());
        render();
      }
    }
  }

  async function interruptActiveSession(): Promise<void> {
    const currentClient = activeClient;
    if (!currentClient || !activeSessionId) return;
    try {
      await currentClient.session.interrupt({ sessionID: activeSessionId });
      if (stopped || activeClient !== currentClient) return;
      chatState = { ...chatState, notice: undefined };
    } catch (err) {
      if (stopped || activeClient !== currentClient) return;
      chatState = { ...chatState, notice: `Err: ${getErrorMessage(err)}` };
    }
    render();
  }

  async function handleChatAction(action: KeyAction): Promise<void> {
    const edited = editPromptBuffer(
      chatState.input.text,
      chatState.input.cursor,
      action,
    );
    if (edited) {
      chatState = {
        ...chatState,
        input: edited,
        notice: undefined,
      };
      render();
      return;
    }

    switch (action.type) {
      case 'scroll_up':
        chatState = {
          ...chatState,
          scrollOffset: chatState.scrollOffset + 1,
        };
        render();
        return;

      case 'scroll_down':
        chatState = {
          ...chatState,
          scrollOffset: Math.max(0, chatState.scrollOffset - 1),
        };
        render();
        return;

      case 'submit': {
        const currentClient = activeClient;
        const text = chatState.input.text;
        if (!currentClient || text.trim().length === 0 || !activeSessionId) {
          return;
        }
        const prevInput = chatState.input;
        chatState = {
          ...chatState,
          input: { text: '', cursor: 0 },
          scrollOffset: 0,
          notice: undefined,
        };
        render();
        try {
          await currentClient.session.prompt({
            sessionID: activeSessionId,
            text,
          });
        } catch (err) {
          if (stopped || activeClient !== currentClient) return;
          chatState = {
            ...chatState,
            input: chatState.input.text.length === 0 ? prevInput : chatState.input,
            notice: `Err: ${getErrorMessage(err)}`,
          };
          render();
        }
        return;
      }

      case 'interrupt':
        await interruptActiveSession();
        return;

      case 'pick_model':
        await openPicker('model');
        return;

      case 'pick_agent':
        await openPicker('agent');
        return;

      case 'session_list':
        view = 'sessions';
        pickerState = null;
        pickerAllItems = [];
        sessionFiltering = false;
        render();
        await refreshSessionsList();
        if (view === 'sessions' && !stopped) {
          render();
        }
        return;

      case 'new_session':
        await createAndOpenSession();
        return;

      case 'cycle_agent':
        await cycleAgent();
        return;

      case 'toggle_thinking':
        chatState = { ...chatState, showThinking: !chatState.showThinking };
        render();
        return;

      case 'retry':
        activeSync?.retryNow();
        return;

      default:
        return;
    }
  }

  async function cycleAgent(): Promise<void> {
    const currentClient = activeClient;
    if (!currentClient || !activeSessionId) return;
    if (agentsData.length === 0) {
      try {
        const res = await currentClient.agent.list();
        if (stopped || activeClient !== currentClient) return;
        const visible = res.data.filter((a) => !a.hidden && a.mode !== 'subagent');
        agentsData = visible.length > 0 ? visible : [...res.data];
      } catch (err) {
        if (stopped || activeClient !== currentClient) return;
        chatState = { ...chatState, notice: `Err: ${getErrorMessage(err)}` };
        render();
        return;
      }
    }
    if (agentsData.length === 0) return;
    const current = chatState.agentLabel;
    const idx = agentsData.findIndex((a) => a.id === current || a.name === current);
    const next = agentsData[(idx + 1) % agentsData.length];
    if (next) await switchAgentTo(next);
  }

  async function handleAction(action: KeyAction): Promise<void> {
    if (stopped) {
      return;
    }

    if (connectState.autoOpen) {
      // Any key keeps the list; only quit/Ctrl+C still act.
      cancelAutoOpen();
      if (action.type !== 'quit' && action.type !== 'interrupt') {
        render();
        return;
      }
    }
    if (helpOpen && getGuiKeyContext(getState()) === 'help') {
      // Any key closes the keys overlay (and is swallowed so it can't act underneath).
      helpOpen = false;
      render();
      return;
    }
    // A prompt that arrived over the overlay takes the key and dismisses the overlay.
    helpOpen = false;
    if (action.type === 'help') {
      const ctx = getGuiKeyContext(getState());
      // The --display tui fallback has no keys overlay to show.
      if (displayBackend && ctx !== 'permission' && ctx !== 'form' && ctx !== 'form_choice') {
        helpOpen = true;
        render();
      }
      return;
    }

    if (action.type === 'quit') {
      await stop();
      return;
    }
    if (action.type === 'redraw') {
      tuiConnectPrevLines = undefined;
      renderer.invalidate();
      render();
      return;
    }
    if (action.type === 'switch_server') {
      closePaste();
      await switchToConnect();
      return;
    }

    const context = getGuiKeyContext(getState());
    switch (context) {
      case 'servers':
        await handleServersAction(action);
        return;
      case 'projects':
        await handleProjectsAction(action);
        return;
      case 'connect':
      case 'connect_menu':
        await handleConnectAction(action);
        return;
      case 'paste':
        await handlePasteAction(action);
        return;
      case 'sessions':
        await handleSessionsAction(action);
        return;
      case 'picker':
        if (pickerState) {
          await handlePickerAction(action);
        } else if (view === 'sessions' && sessionRename) {
          await handleSessionRenameAction(action);
        } else if (view === 'sessions' && sessionFiltering) {
          await handleSessionsFilterAction(action);
        } else if (view === 'projects' && projectFiltering) {
          await handleProjectsFilterAction(action);
        }
        return;
      case 'permission':
        await handlePermissionAction(action);
        return;
      case 'form':
      case 'form_choice':
        await handleFormAction(action);
        return;
      case 'chat':
        await handleChatAction(action);
        return;
    }
  }

  function enqueueActions(actions: readonly KeyAction[]): Promise<void> {
    for (const action of actions) {
      actionChain = actionChain.then(
        () => handleAction(action),
        () => handleAction(action),
      );
    }
    return actionChain;
  }

  async function pollDisplayEvents(): Promise<void> {
    if (stopped || !displayBackend?.pollEvents) {
      return;
    }
    const context = getGuiKeyContext(getState());
    const actions = displayBackend.pollEvents(context);
    if (actions.length > 0) {
      await enqueueActions(actions);
    }
  }

  const onStdinData = (chunk: Uint8Array | string) => {
    if (stopped) return;
    clearEscTimer();

    const context = getGuiKeyContext(getState());
    const actions = keyParser.feed(chunk, context);
    if (actions.length > 0) {
      void enqueueActions(actions);
    }

    if (keyParser.hasPending() && !stopped) {
      escTimer = setTimeout(() => {
        escTimer = undefined;
        if (stopped) return;
        const flushed = keyParser.flush(getGuiKeyContext(getState()));
        if (flushed.length > 0) {
          void enqueueActions(flushed);
        }
      }, escTimeoutMs);
    }
  };

  const onStdinEnd = () => {
    if (stopped) return;
    clearEscTimer();
    const flushed = keyParser.flush(getGuiKeyContext(getState()));
    if (flushed.length > 0) {
      void enqueueActions(flushed).then(() => stop());
    } else {
      void stop();
    }
  };

  const onResize = () => {
    if (stopped) return;
    tuiConnectPrevLines = undefined;
    renderer.invalidate();
    render();
  };

  const onExitSignal = () => {
    void stop();
  };

  function startKeyboard(): void {
    options.keyboard?.start(
      (sequence) => {
        if (stopped || paused) return;
        void enqueueActions([resolveKeySequence(sequence, getGuiKeyContext(getState()))]);
      },
      (err) => {
        if (stopped) return;
        const denied = (err as { code?: string } | undefined)?.code === 'EACCES';
        connectionError = denied
          ? 'Keyboard: permission denied (add this user to the input group)'
          : `Keyboard: ${getErrorMessage(err)}`;
        render();
      },
    );
  }

  // --- Gh0st OS: pause/resume over the shell link, notices for prompts while in the background ---
  let paused = false;
  let shellLink: ShellLink | undefined;
  let promptWatcher: PromptWatcher | undefined;
  let pendingPrompts: readonly PendingPrompt[] = [];
  const postedNotices = new Set<string>();
  const noticeDir = options.noticeDir ?? gh0stNoticeDir(env, homeDir);

  function promptSessionTitle(sessionID: string): string {
    return sessionsData.find((s) => s.id === sessionID)?.title?.trim() || 'a session';
  }

  /** While paused, one notice per session with prompts; cleared ones are removed. */
  function syncNotices(): void {
    const bySession = new Map<string, PendingPrompt[]>();
    if (paused) {
      for (const p of pendingPrompts) bySession.set(p.sessionID, [...(bySession.get(p.sessionID) ?? []), p]);
    }
    for (const sessionID of [...postedNotices]) {
      if (!bySession.has(sessionID)) {
        removeNotice(noticeDir, sessionID);
        postedNotices.delete(sessionID);
      }
    }
    for (const [sessionID, prompts] of bySession) {
      const first = prompts[0]!;
      try {
        writeNotice(noticeDir, sessionID, {
          title: first.kind === 'permission' ? `Approve ${first.label}` : `Answer: ${first.label}`,
          body: `${promptSessionTitle(sessionID)} is waiting on you`,
          tone: 'warning',
          count: prompts.length,
        });
        postedNotices.add(sessionID);
      } catch {
        // A notice is a nicety; never let it break the app.
      }
    }
  }

  function onPromptsChanged(prompts: readonly PendingPrompt[]): void {
    const before = new Set(pendingPrompts.map((p) => p.id));
    pendingPrompts = prompts;
    if (paused) {
      syncNotices();
      return;
    }
    // In front: the open session shows its own prompt; others get a toast.
    const fresh = prompts.find(
      (p) => !before.has(p.id) && !(view === 'chat' && p.sessionID === activeSessionId),
    );
    if (fresh) shellLink?.toast(`${promptSessionTitle(fresh.sessionID)} needs you`);
  }

  function watchPrompts(client: OpenCardClient): void {
    promptWatcher?.stop();
    pendingPrompts = [];
    promptWatcher = shellLink ? watchPendingPrompts(client, onPromptsChanged) : undefined;
  }

  function stopWatchingPrompts(): void {
    promptWatcher?.stop();
    promptWatcher = undefined;
    pendingPrompts = [];
    syncNotices();
  }

  const shellHandlers: ShellLinkHandlers = {
    onPause() {
      paused = true;
      options.keyboard?.close();
      syncNotices();
    },
    onResume() {
      paused = false;
      syncNotices();
      startKeyboard();
      renderer.invalidate();
      render();
    },
  };

  function attachListeners(): void {
    if (listenersAttached) return;
    listenersAttached = true;

    if (options.keyboard) {
      startKeyboard();
    } else {
      if (stdin.isTTY && typeof stdin.setRawMode === 'function') {
        stdin.setRawMode(true);
        rawModeEnabled = true;
      }
      stdin.resume?.();
      stdin.on('data', onStdinData);
      // Launcher-started runs have no stdin, so its end only quits when it is the key source.
      stdin.on('end', onStdinEnd);
    }
    stdout.on?.('resize', onResize);

    if (signalTarget) {
      signalTarget.on('SIGWINCH', onResize);
      signalTarget.on('SIGINT', onExitSignal);
      signalTarget.on('SIGTERM', onExitSignal);
    }
  }

  function detachListeners(): void {
    if (!listenersAttached) return;
    listenersAttached = false;

    options.keyboard?.close();
    removeListener(stdin, 'data', onStdinData);
    removeListener(stdin, 'end', onStdinEnd);
    if (stdout.on) {
      removeListener(stdout, 'resize', onResize);
    }
    if (signalTarget) {
      removeListener(signalTarget, 'SIGWINCH', onResize);
      removeListener(signalTarget, 'SIGINT', onExitSignal);
      removeListener(signalTarget, 'SIGTERM', onExitSignal);
    }

    if (rawModeEnabled && typeof stdin.setRawMode === 'function') {
      try {
        stdin.setRawMode(false);
      } catch {
        // Ignore TTY teardown errors when stream is already closed.
      }
      rawModeEnabled = false;
    }
    try {
      stdin.pause?.();
    } catch {
      // Ignore stream pause errors on teardown.
    }
  }

  async function start(): Promise<void> {
    if (started || stopped) return;
    started = true;

    if (!displayBackend) {
      renderer.enter();
    }
    attachListeners();
    shellLink = options.connectShell
      ? options.connectShell(shellHandlers)
      : displayBackend
        ? connectShellLink(env, shellHandlers)
        : undefined;
    if (
      displayBackend?.pollEvents &&
      (displayBackend.kind === 'sdl2' ||
        (options.pollIntervalMs !== undefined && options.pollIntervalMs > 0))
    ) {
      const intervalMs = Math.max(
        1,
        options.pollIntervalMs ?? DEFAULT_SDL_POLL_INTERVAL_MS,
      );
      pollTimer = setInterval(() => {
        void pollDisplayEvents();
      }, intervalMs);
    }
    if (view === 'servers' && !activeClient && options.autoOpenDelayMs !== undefined) {
      startAutoOpen(options.autoOpenDelayMs);
    }
    render();

    if (isConnectView(view) || !activeClient) {
      return;
    }

    const startClient = activeClient;
    try {
      const info = await startClient.server.info();
      if (stopped || isConnectView(view) || activeClient !== startClient) return;
      serverInfoLabel = info?.version ? `v${info.version}` : undefined;
      connection = 'connected';
      connectionError = undefined;
    } catch (err) {
      if (stopped || isConnectView(view) || activeClient !== startClient) return;
      const message = getErrorMessage(err);
      if (options.fallbackToConnectOnError) {
        await switchToConnect(message);
        return;
      }
      connection = 'error';
      connectionError = message;
      sessionsLoading = false;
      sessionsError = message;
      render();
      return;
    }

    await loadInitialServerData(startClient, options.initialSessionID);
  }

  async function stop(): Promise<void> {
    if (stopped) return;
    stopped = true;
    stopWatchingPrompts();
    shellLink?.close();
    closePaste();
    clearEscTimer();
    cancelAutoOpen();
    if (pollTimer !== undefined) {
      clearInterval(pollTimer);
      pollTimer = undefined;
    }
    if (tickTimer !== undefined) {
      clearInterval(tickTimer);
      tickTimer = undefined;
    }
    detachListeners();
    if (displayBackend) {
      displayBackend.close();
    } else {
      renderer.exit();
    }
    await stopActiveSync();
    options.onExit?.(0);
    resolveDone();
  }

  return {
    done,
    start,
    stop,
    render,
    getState,
    getLastFrame: () => lastFrame,
    getCanvas: () => guiCanvas,
    dispatchKeyAction: (action) => enqueueActions([action]),
    pollDisplayEvents,
  };
}

/** CLI entrypoint: parse args, resolve display backend, and run the UI loop. */
export async function runCli(
  argv: readonly string[] = process.argv.slice(2),
  deps?: RunCliDeps,
): Promise<number> {
  const env = deps?.env ?? process.env;
  const cwd = deps?.cwd ?? process.cwd();
  const homeDir = deps?.homeDir ?? os.homedir();
  const stdout: StdoutStreamLike = deps?.stdout ?? process.stdout;
  const stdin: StdinStreamLike = deps?.stdin ?? process.stdin;

  const args = parseArgs(argv, env, cwd);
  if (args.help) {
    stdout.write(formatHelpText());
    return 0;
  }

  const resolvedProfilesPath = resolveProfilesPath(
    args.profilesPath,
    env,
    cwd,
    homeDir,
  );
  let config = loadProfiles({ path: resolvedProfilesPath, env, cwd });
  const resolvedDisplay = await resolveCliDisplay({
    requestedMode: args.display,
    env,
    stdout,
    overrideBackend: deps?.displayBackend,
  });

  let keyboard: KeyboardSource | undefined = deps?.keyboard ?? undefined;
  if (deps?.keyboard === undefined && shouldUseEvdevKeyboard(env, resolvedDisplay.mode, Boolean(stdin.isTTY))) {
    const device = resolveKeyboardDevice({ env });
    if (device) {
      keyboard = createEvdevKeyboard(device, loadLauncherKeymap(env));
    } else {
      stdout.write('opencard: no keyboard input device found (set OPENCARD_KEYDEV); reading stdin\n');
    }
  }

  const shouldAutoConnect = Boolean(
    args.profile || args.sessionID || args.pair || args.pairCode,
  );

  let app: OpenCardApp;
  if (!shouldAutoConnect) {
    app = createOpenCardApp({
      initialView: 'servers',
      autoOpenDelayMs: AUTO_OPEN_DELAY_MS,
      profilesConfig: config,
      profilesPath: resolvedProfilesPath,
      env,
      cwd,
      homeDir,
      fetch: deps?.fetch,
      makeClient: deps?.makeClient,
      dir: args.dir,
      stdin,
      stdout,
      signalTarget: deps?.signalTarget,
      terminalSize: deps?.terminalSize,
      escTimeoutMs: deps?.escTimeoutMs,
      displayBackend: resolvedDisplay.backend,
      display: resolvedDisplay.mode,
      canvas: deps?.canvas,
      pollIntervalMs: deps?.pollIntervalMs,
      keyboard,
    });
  } else {
    try {
      const connected = await connectProfileClient({
        args,
        config,
        env,
        cwd,
        homeDir,
        fetch: deps?.fetch,
        makeClient: deps?.makeClient,
      });
      config = connected.config;
      app = createOpenCardApp({
        client: connected.client,
        profileName: connected.profileName,
        profileTarget: connected.profile.baseUrl,
        fallbackToConnectOnError: true,
        profilesConfig: config,
        profilesPath: resolvedProfilesPath,
        env,
        cwd,
        homeDir,
        fetch: deps?.fetch,
        makeClient: deps?.makeClient,
        dir: args.dir,
        initialSessionID: args.sessionID,
        stdin,
        stdout,
        signalTarget: deps?.signalTarget,
        terminalSize: deps?.terminalSize,
        escTimeoutMs: deps?.escTimeoutMs,
        displayBackend: resolvedDisplay.backend,
        display: resolvedDisplay.mode,
        canvas: deps?.canvas,
        pollIntervalMs: deps?.pollIntervalMs,
        keyboard,
      });
    } catch (err) {
      app = createOpenCardApp({
        initialView: 'servers',
        profileName: args.profile,
        initialConnectError: getErrorMessage(err),
        profilesConfig: config,
        profilesPath: resolvedProfilesPath,
        env,
        cwd,
        homeDir,
        fetch: deps?.fetch,
        makeClient: deps?.makeClient,
        dir: args.dir,
        stdin,
        stdout,
        signalTarget: deps?.signalTarget,
        terminalSize: deps?.terminalSize,
        escTimeoutMs: deps?.escTimeoutMs,
        displayBackend: resolvedDisplay.backend,
        display: resolvedDisplay.mode,
        canvas: deps?.canvas,
        pollIntervalMs: deps?.pollIntervalMs,
        keyboard,
      });
    }
  }

  await app.start();
  await app.done;
  return 0;
}

function isMainModule(): boolean {
  const meta = import.meta as ImportMeta & { main?: boolean };
  if (typeof meta.main === 'boolean') {
    return meta.main;
  }
  const entryArg = process.argv[1];
  if (!entryArg) {
    return false;
  }
  try {
    return (
      fs.realpathSync(entryArg) ===
      fs.realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return (
      path.resolve(entryArg) === path.resolve(fileURLToPath(import.meta.url))
    );
  }
}

if (isMainModule()) {
  // Exit explicitly: a pending read on the keyboard device would otherwise keep the process alive until the next key.
  runCli().then(
    (code) => process.exit(code),
    (err) => {
      process.stderr.write(`opencard: ${getErrorMessage(err)}\n`);
      process.exit(1);
    },
  );
}
