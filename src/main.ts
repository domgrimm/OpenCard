import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createOpenCardClient,
  pairAndConnect,
  redeemPairingCode,
  type AgentInfo,
  type ClientFactory,
  type ConnectionPhase,
  type FormInfo,
  type ModelInfo,
  type OpenCardClient,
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
  DEFAULT_ESC_TIMEOUT_MS,
  KeyParser,
  type KeyAction,
} from './keymap.ts';
import {
  PROFILES_ENV_VAR,
  loadProfiles,
  resolveProfilesPath,
  saveProfiles,
  selectProfile,
  type EnvMap,
  type Profile,
  type ProfilesConfig,
} from './profiles.ts';
import {
  ScreenRenderer,
  getActiveKeyContext,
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
  UiView,
} from './ui/types.ts';
import { applyFormKeyAction, createFormPromptState } from './ui/views/form.ts';
import { getPermissionDecisionForAction } from './ui/views/permission.ts';
import { computeListScrollOffset } from './ui/views/sessions.ts';

export const PROFILE_ENV_VAR = 'OPENCARD_PROFILE';

export interface CliArgs {
  readonly profile?: string;
  readonly profilesPath?: string;
  readonly dir: string;
  readonly sessionID?: string;
  readonly pairCode?: string;
  readonly pair: boolean;
  readonly tokenFile?: string;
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
}

export interface OpenCardAppOptions {
  readonly client: OpenCardClient;
  readonly profileName: string;
  readonly profileTarget?: string;
  readonly dir?: string;
  readonly initialSessionID?: string;
  readonly stdin?: StdinStreamLike;
  readonly stdout?: StdoutStreamLike;
  readonly signalTarget?: SignalTargetLike;
  readonly terminalSize?: Partial<TerminalSize>;
  readonly escTimeoutMs?: number;
  readonly attachProcessSignals?: boolean;
  readonly onExit?: (code: number) => void;
}

export interface OpenCardApp {
  readonly done: Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
  render(): string[];
  getState(): UiState;
  getLastFrame(): string[];
  dispatchKeyAction(action: KeyAction): Promise<void>;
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
}

function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Return CLI usage instructions for `--help`. */
export function formatHelpText(): string {
  return [
    'OpenCard — thin keyboard-driven OpenCode terminal client',
    '',
    'Usage:',
    '  opencard [options]',
    '',
    'Options:',
    '  --profile <name>      Profile name from profiles.json (env: OPENCARD_PROFILE)',
    '  --profiles <path>     Path to profiles.json (env: OPENCARD_PROFILES)',
    '  --dir <path>          Working directory for new sessions (default: cwd)',
    '  --session <id>        Open an existing session directly',
    '  --pair-code <code>    Redeem a single-use pairing code',
    '  --pair                Request and redeem a new pairing code',
    '  --token-file <path>   Token file (0600) to read or write redeemed bearer token',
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
    help,
  };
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
      );
      if (fs.existsSync(resolvedProfilesFile)) {
        const updatedConfig: ProfilesConfig = {
          ...options.config,
          profiles: {
            ...options.config.profiles,
            [name]: effectiveProfile,
          },
        };
        saveProfiles(updatedConfig, { path: resolvedProfilesFile, env, cwd });
      }
    } else {
      // Keep single-session redeemed token in memory; never persist raw secrets.
      effectiveProfile = {
        ...effectiveProfile,
        tokenRef: { kind: 'none' },
      };
      transientAuthHeader = `Bearer ${pairing.token}`;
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

  return { client, profileName: name, profile: effectiveProfile };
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
  },
): ChatViewState {
  const isBusy = syncState.status.type === 'busy';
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

/**
 * Create the testable OpenCard UI + session controller decoupled from real TTY
 * globals and `process.exit`.
 */
export function createOpenCardApp(options: OpenCardAppOptions): OpenCardApp {
  const client = options.client;
  const stdin: StdinStreamLike = options.stdin ?? process.stdin;
  const stdout: StdoutStreamLike = options.stdout ?? process.stdout;
  const signalTarget: SignalTargetLike | undefined =
    options.signalTarget ?? (options.attachProcessSignals === false ? undefined : process);
  const escTimeoutMs = options.escTimeoutMs ?? DEFAULT_ESC_TIMEOUT_MS;
  const workingDir = options.dir ?? process.cwd();

  const renderer = new ScreenRenderer(stdout);
  const keyParser = new KeyParser(options.initialSessionID ? 'chat' : 'sessions');

  let view: UiView = options.initialSessionID ? 'chat' : 'sessions';
  let connection: ConnectionState = 'connecting';
  let connectionError: string | undefined;

  let sessionsData: SessionInfo[] = [];
  let sessionSelectedIndex = 0;
  let sessionScrollOffset = 0;
  let sessionsLoading = true;
  let sessionsError: string | undefined;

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
  let permissionState: PermissionPromptState | null = null;
  let formState: FormPromptState | null = null;

  const resolvedPermissionIds = new Set<string>();
  const resolvedFormIds = new Set<string>();

  let activeSync: SessionSync | undefined;
  let unsubscribeSync: (() => void) | undefined;
  let latestSyncState: SessionSyncState | undefined;

  let escTimer: ReturnType<typeof setTimeout> | undefined;
  let rawModeEnabled = false;
  let started = false;
  let stopped = false;
  let listenersAttached = false;
  let lastFrame: string[] = [];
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
    return sessionsData.map((session) => {
      const isActive = session.id === activeSessionId;
      return {
        session,
        active: isActive,
        running: isActive && chatState.status.type === 'busy',
        ...(isActive && permissionState
          ? { pendingPermissions: permissionState.pendingCount ?? 1 }
          : {}),
      };
    });
  }

  function getState(): UiState {
    // Keep permission/form hidden while picker overlay is active so key context matches rendered screen.
    const effectivePermission = pickerState ? null : permissionState;
    const effectiveForm = pickerState || effectivePermission ? null : formState;

    return {
      view,
      connection,
      ...(connectionError !== undefined ? { connectionError } : {}),
      profileName: options.profileName,
      sessions: {
        profileName: options.profileName,
        ...(options.profileTarget !== undefined
          ? { profileTarget: options.profileTarget }
          : {}),
        items: buildSessionListItems(),
        selectedIndex: sessionSelectedIndex,
        scrollOffset: sessionScrollOffset,
        loading: sessionsLoading,
        ...(sessionsError !== undefined ? { error: sessionsError } : {}),
      },
      chat: chatState,
      picker: pickerState,
      permission: effectivePermission,
      form: effectiveForm,
    };
  }

  function render(): string[] {
    if (stopped) {
      return lastFrame;
    }
    const state = getState();
    keyParser.setContext(getActiveKeyContext(state));
    lastFrame = renderer.render(state, options.terminalSize);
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

  async function openSession(sessionID: string, sessionInfo?: SessionInfo): Promise<void> {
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

      const sync = client.syncSession({
        sessionID,
        location: { directory: workingDir },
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

  async function refreshSessionsList(): Promise<void> {
    try {
      const res = await client.session.list();
      sessionsData = [...res.data];
      sessionsError = undefined;
      if (activeSessionId) {
        const idx = sessionsData.findIndex((s) => s.id === activeSessionId);
        if (idx >= 0) {
          sessionSelectedIndex = idx;
        }
      }
      if (sessionSelectedIndex >= sessionsData.length) {
        sessionSelectedIndex = Math.max(0, sessionsData.length - 1);
      }
    } catch (err) {
      sessionsError = getErrorMessage(err);
    }
  }

  async function createAndOpenSession(): Promise<void> {
    try {
      const created = await client.session.create({
        location: { directory: workingDir },
      });
      sessionsError = undefined;
      sessionsData = [created, ...sessionsData.filter((s) => s.id !== created.id)];
      sessionSelectedIndex = 0;
      sessionScrollOffset = 0;
      await openSession(created.id, created);
    } catch (err) {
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
    if (kind === 'model') {
      if (modelsData.length === 0) {
        try {
          const [listRes, defRes] = await Promise.all([
            client.model.list(),
            client.model.default(),
          ]);
          modelsData = listRes.data.filter((m) => m.enabled);
          if (modelsData.length === 0) {
            modelsData = [...listRes.data];
          }
          defaultModel = defRes.data;
        } catch (err) {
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
      const activeIdx = Math.max(0, items.findIndex((it) => it.active));
      const bodyRows = Math.max(1, renderer.getSize(options.terminalSize).rows - 2);
      pickerState = {
        kind: 'model',
        items,
        selectedIndex: activeIdx,
        scrollOffset: computeListScrollOffset(activeIdx, 0, items.length, bodyRows),
      };
      render();
      return;
    }

    if (agentsData.length === 0) {
      try {
        const res = await client.agent.list();
        const visible = res.data.filter((a) => !a.hidden && a.mode !== 'subagent');
        agentsData = visible.length > 0 ? visible : [...res.data];
      } catch (err) {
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
    const activeIdx = Math.max(0, items.findIndex((it) => it.active));
    const bodyRows = Math.max(1, renderer.getSize(options.terminalSize).rows - 2);
    pickerState = {
      kind: 'agent',
      items,
      selectedIndex: activeIdx,
      scrollOffset: computeListScrollOffset(activeIdx, 0, items.length, bodyRows),
    };
    render();
  }

  async function applyPickerSelection(item: PickerItem): Promise<void> {
    const kind = pickerState?.kind;
    pickerState = null;
    if (!activeSessionId || !kind) {
      render();
      return;
    }

    if (kind === 'model' && item.model) {
      const modelId = item.model.modelID || item.model.id;
      try {
        await client.session.switchModel({
          sessionID: activeSessionId,
          model: { id: modelId, providerID: item.model.providerID },
        });
        overrideModelLabel = `${item.model.providerID}/${modelId}`;
        chatState = {
          ...chatState,
          modelLabel: overrideModelLabel,
          notice: undefined,
        };
      } catch (err) {
        chatState = { ...chatState, notice: `Err: ${getErrorMessage(err)}` };
      }
      render();
      return;
    }

    if (kind === 'agent' && item.agent) {
      const agentId = item.agent.id || item.agent.name;
      try {
        await client.session.switchAgent({
          sessionID: activeSessionId,
          agent: agentId,
        });
        overrideAgentLabel = agentId;
        chatState = {
          ...chatState,
          agentLabel: agentId,
          notice: undefined,
        };
      } catch (err) {
        chatState = { ...chatState, notice: `Err: ${getErrorMessage(err)}` };
      }
      render();
    }
  }

  async function submitPermissionDecision(decision: PermissionDecision): Promise<void> {
    if (!permissionState) return;
    const req = permissionState.request;
    const targetSessionID = req.sessionID || activeSessionId;
    if (!targetSessionID) return;

    permissionState = { ...permissionState, submitting: true, error: undefined };
    render();

    try {
      await client.permission.reply({
        sessionID: targetSessionID,
        requestID: req.id,
        decision,
      });
      resolvedPermissionIds.add(req.id);
      if (latestSyncState) {
        reconcilePendingPrompts(latestSyncState);
      } else {
        permissionState = null;
      }
    } catch (err) {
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
    if (!formState) return;
    const res = applyFormKeyAction(formState, action);

    if (res.cancelled) {
      const targetForm = formState.form;
      const targetSessionID =
        targetForm.sessionID && targetForm.sessionID !== 'global'
          ? targetForm.sessionID
          : activeSessionId;
      if (!targetSessionID) {
        formState = null;
        render();
        return;
      }
      formState = { ...res.state, submitting: true, error: undefined };
      render();
      try {
        await client.session.form.cancel({
          sessionID: targetSessionID,
          formID: targetForm.id,
        });
        resolvedFormIds.add(targetForm.id);
        if (latestSyncState) {
          reconcilePendingPrompts(latestSyncState);
        } else {
          formState = null;
        }
      } catch (err) {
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
      if (!targetSessionID) return;
      formState = { ...res.state, submitting: true, error: undefined };
      render();
      try {
        await client.session.form.reply({
          sessionID: targetSessionID,
          formID: targetForm.id,
          answer: res.submitted,
        });
        resolvedFormIds.add(targetForm.id);
        if (latestSyncState) {
          reconcilePendingPrompts(latestSyncState);
        } else {
          formState = null;
        }
      } catch (err) {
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
    const bodyRows = Math.max(1, renderer.getSize(options.terminalSize).rows - 2);

    if (action.type === 'back' || action.type === 'interrupt') {
      pickerState = null;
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

  async function handleSessionsAction(action: KeyAction): Promise<void> {
    const count = sessionsData.length;
    const bodyRows = Math.max(1, renderer.getSize(options.terminalSize).rows - 2);

    switch (action.type) {
      case 'nav_up':
      case 'scroll_up': {
        if (count === 0) return;
        sessionSelectedIndex = Math.max(0, sessionSelectedIndex - 1);
        sessionScrollOffset = computeListScrollOffset(
          sessionSelectedIndex,
          sessionScrollOffset,
          count,
          bodyRows,
        );
        render();
        return;
      }
      case 'nav_down':
      case 'scroll_down': {
        if (count === 0) return;
        sessionSelectedIndex = Math.min(count - 1, sessionSelectedIndex + 1);
        sessionScrollOffset = computeListScrollOffset(
          sessionSelectedIndex,
          sessionScrollOffset,
          count,
          bodyRows,
        );
        render();
        return;
      }
      case 'select_option': {
        const target = sessionsData[action.index];
        if (!target) return;
        sessionSelectedIndex = action.index;
        sessionScrollOffset = computeListScrollOffset(
          sessionSelectedIndex,
          sessionScrollOffset,
          count,
          bodyRows,
        );
        await openSession(target.id, target);
        return;
      }
      case 'submit': {
        if (count === 0) {
          await createAndOpenSession();
          return;
        }
        const target = sessionsData[sessionSelectedIndex];
        if (target) {
          await openSession(target.id, target);
        }
        return;
      }
      case 'new_session':
        await createAndOpenSession();
        return;
      case 'back':
        if (activeSessionId) {
          view = 'chat';
          render();
        }
        return;
      case 'interrupt':
        await stop();
        return;
      default:
        return;
    }
  }

  async function interruptActiveSession(): Promise<void> {
    if (!activeSessionId) return;
    try {
      await client.session.interrupt({ sessionID: activeSessionId });
      chatState = { ...chatState, notice: undefined };
    } catch (err) {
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
        const text = chatState.input.text;
        if (text.trim().length === 0 || !activeSessionId) {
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
          await client.session.prompt({
            sessionID: activeSessionId,
            text,
          });
        } catch (err) {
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
        render();
        await refreshSessionsList();
        if (view === 'sessions' && !stopped) {
          render();
        }
        return;

      case 'new_session':
        await createAndOpenSession();
        return;

      default:
        return;
    }
  }

  async function handleAction(action: KeyAction): Promise<void> {
    if (stopped) {
      return;
    }

    if (action.type === 'quit') {
      await stop();
      return;
    }
    if (action.type === 'redraw') {
      renderer.invalidate();
      render();
      return;
    }

    const context = getActiveKeyContext(getState());
    switch (context) {
      case 'sessions':
        await handleSessionsAction(action);
        return;
      case 'picker':
        await handlePickerAction(action);
        return;
      case 'permission':
        await handlePermissionAction(action);
        return;
      case 'form':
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

  const onStdinData = (chunk: Uint8Array | string) => {
    if (stopped) return;
    clearEscTimer();

    const context = getActiveKeyContext(getState());
    const actions = keyParser.feed(chunk, context);
    if (actions.length > 0) {
      void enqueueActions(actions);
    }

    if (keyParser.hasPending() && !stopped) {
      escTimer = setTimeout(() => {
        escTimer = undefined;
        if (stopped) return;
        const flushed = keyParser.flush(getActiveKeyContext(getState()));
        if (flushed.length > 0) {
          void enqueueActions(flushed);
        }
      }, escTimeoutMs);
    }
  };

  const onStdinEnd = () => {
    if (stopped) return;
    clearEscTimer();
    const flushed = keyParser.flush(getActiveKeyContext(getState()));
    if (flushed.length > 0) {
      void enqueueActions(flushed).then(() => stop());
    } else {
      void stop();
    }
  };

  const onResize = () => {
    if (stopped) return;
    renderer.invalidate();
    render();
  };

  const onExitSignal = () => {
    void stop();
  };

  function attachListeners(): void {
    if (listenersAttached) return;
    listenersAttached = true;

    if (stdin.isTTY && typeof stdin.setRawMode === 'function') {
      stdin.setRawMode(true);
      rawModeEnabled = true;
    }
    stdin.resume?.();
    stdin.on('data', onStdinData);
    stdin.on('end', onStdinEnd);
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

    renderer.enter();
    attachListeners();
    render();

    try {
      await client.server.info();
      if (stopped) return;
      connection = 'connected';
      connectionError = undefined;
    } catch (err) {
      if (stopped) return;
      const message = getErrorMessage(err);
      connection = 'error';
      connectionError = message;
      sessionsLoading = false;
      sessionsError = message;
      render();
      return;
    }

    const [sessionsRes, modelsRes, defaultModelRes, agentsRes] = await Promise.allSettled([
      client.session.list(),
      client.model.list(),
      client.model.default(),
      client.agent.list(),
    ]);

    if (stopped) return;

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

    if (options.initialSessionID) {
      let targetInfo = sessionsData.find((s) => s.id === options.initialSessionID);
      if (!targetInfo) {
        try {
          targetInfo = await client.session.get({
            sessionID: options.initialSessionID,
          });
        } catch {
          // Fall back to opening the session ID directly so SessionSync can surface errors.
        }
      }
      if (!stopped) {
        await openSession(options.initialSessionID, targetInfo);
      }
      return;
    }

    render();
  }

  async function stop(): Promise<void> {
    if (stopped) return;
    stopped = true;
    clearEscTimer();
    detachListeners();
    renderer.exit();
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
    dispatchKeyAction: (action) => enqueueActions([action]),
  };
}

/** CLI entrypoint: parse args, load/connect profile, and run the terminal UI loop. */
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

  const config = loadProfiles({ path: args.profilesPath, env, cwd });
  const { client, profileName, profile } = await connectProfileClient({
    args,
    config,
    env,
    cwd,
    homeDir,
    fetch: deps?.fetch,
    makeClient: deps?.makeClient,
  });

  const app = createOpenCardApp({
    client,
    profileName,
    profileTarget: profile.baseUrl,
    dir: args.dir,
    initialSessionID: args.sessionID,
    stdin,
    stdout,
    signalTarget: deps?.signalTarget,
    terminalSize: deps?.terminalSize,
    escTimeoutMs: deps?.escTimeoutMs,
  });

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
  runCli().then(
    (code) => {
      if (code !== 0) {
        process.exitCode = code;
      }
    },
    (err) => {
      process.stderr.write(`opencard: ${getErrorMessage(err)}\n`);
      process.exitCode = 1;
    },
  );
}
