import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ClientError,
  OpenCode,
  type AgentInfo,
  type AgentListInput,
  type AgentListOutput,
  type ClientOptions,
  type FormCreated,
  type FormDetail,
  type FormField,
  type FormInfo,
  type FormListInput,
  type FormListOutput,
  type FormReplied,
  type FormCancelled,
  type MessageListInput,
  type ModelDefaultInput,
  type ModelDefaultOutput,
  type ModelInfo,
  type ModelListInput,
  type ModelListOutput,
  type OpenCodeClient,
  type OpenCodeEvent,
  type PairingCode,
  type PairingSession,
  type PermissionAsked,
  type PermissionListInput,
  type PermissionReplied,
  type PermissionReplyInput,
  type PermissionRequest,
  type PermissionRequestListInput,
  type PermissionRequestListOutput,
  type RequestOptions,
  type ServerConnectInput,
  type ServerInfo,
  type SessionCreateInput,
  type SessionFormCancelInput,
  type SessionFormListInput,
  type SessionFormReplyInput,
  type SessionGetInput,
  type SessionInboxUser,
  type SessionInfo,
  type SessionInterruptInput,
  type SessionInterruptResponse,
  type SessionListInput,
  type SessionMessageAssistant,
  type SessionMessageAssistantReasoning,
  type SessionMessageAssistantText,
  type SessionMessageAssistantTool,
  type SessionMessageInfo,
  type SessionMessageUser,
  type SessionMessagesResponse,
  type SessionPromptInput,
  type SessionRemoveInput,
  type SessionStatus,
  type SessionSwitchAgentInput,
  type SessionSwitchModelInput,
  type SessionTextDelta,
  type SessionsResponse,
  type TokenUsageInfo,
  type V2EventServerConnected,
} from "@opencode/client";
import {
  resolveProfileAuth,
  resolveProfileHeaders,
  type AuthRef,
  type EnvMap,
  type Profile,
  type ResolvedProfileAuth,
} from "./profiles.ts";

export { ClientError, OpenCode };
export type {
  AgentInfo,
  AgentListInput,
  AgentListOutput,
  ClientOptions,
  FormCancelled,
  FormCreated,
  FormDetail,
  FormField,
  FormInfo,
  FormListInput,
  FormListOutput,
  FormReplied,
  MessageListInput,
  ModelDefaultInput,
  ModelDefaultOutput,
  ModelInfo,
  ModelListInput,
  ModelListOutput,
  OpenCodeClient,
  OpenCodeEvent,
  PairingCode,
  PairingSession,
  PermissionAsked,
  PermissionListInput,
  PermissionReplied,
  PermissionReplyInput,
  PermissionRequest,
  PermissionRequestListInput,
  PermissionRequestListOutput,
  RequestOptions,
  ServerConnectInput,
  ServerInfo,
  SessionCreateInput,
  SessionFormCancelInput,
  SessionFormListInput,
  SessionFormReplyInput,
  SessionGetInput,
  SessionInboxUser,
  SessionInfo,
  SessionInterruptInput,
  SessionInterruptResponse,
  SessionListInput,
  SessionMessageAssistant,
  SessionMessageAssistantReasoning,
  SessionMessageAssistantText,
  SessionMessageAssistantTool,
  SessionMessageInfo,
  SessionMessageUser,
  SessionMessagesResponse,
  SessionPromptInput,
  SessionRemoveInput,
  SessionStatus,
  SessionSwitchAgentInput,
  SessionSwitchModelInput,
  SessionTextDelta,
  SessionsResponse,
  TokenUsageInfo,
  V2EventServerConnected,
};

export const TOKEN_FILE_MODE = 0o600;
const MAX_SEEN_EVENT_IDS = 8192;

export type ClientFactory = (options: ClientOptions) => OpenCodeClient;

export type SessionEventType = Exclude<OpenCodeEvent["type"], "server.connected">;

export const DEFAULT_SESSION_EVENT_TYPES: readonly SessionEventType[] = [
  "session.created",
  "session.deleted",
  "session.renamed",
  "session.agent.selected",
  "session.model.selected",
  "session.status",
  "session.idle",
  "session.usage.updated",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.step.started",
  "session.step.first-token",
  "session.step.streamed",
  "session.step.ended",
  "session.step.failed",
  "session.text.started",
  "session.text.delta",
  "session.text.ended",
  "session.reasoning.started",
  "session.reasoning.delta",
  "session.reasoning.ended",
  "session.tool.input.started",
  "session.tool.input.delta",
  "session.tool.input.ended",
  "session.tool.called",
  "session.tool.progress",
  "session.tool.success",
  "session.tool.failed",
  "session.retry.scheduled",
  "session.message.content.updated",
  "session.inbox.enqueued",
  "session.inbox.delivered",
  "session.inbox.cancelled",
  "session.compaction.started",
  "session.compaction.delta",
  "session.compaction.ended",
  "session.compaction.failed",
  "session.synthetic",
  "session.shell.started",
  "session.shell.ended",
  "permission.asked",
  "permission.replied",
  "form.created",
  "form.replied",
  "form.cancelled",
];

export interface CreateOpenCodeClientOptions {
  profile: Profile;
  env?: EnvMap;
  homeDir?: string;
  fetch?: typeof globalThis.fetch;
  headers?: Record<string, string>;
  requireAuth?: boolean;
  makeClient?: ClientFactory;
}

export interface CreateOpenCardClientOptions {
  profile?: Profile;
  client?: OpenCodeClient;
  env?: EnvMap;
  homeDir?: string;
  fetch?: typeof globalThis.fetch;
  headers?: Record<string, string>;
  requireAuth?: boolean;
  makeClient?: ClientFactory;
}

export interface RedeemPairingOptions {
  code: string;
  client?: OpenCodeClient;
  baseUrl?: string;
  headers?: Record<string, string>;
  fetch?: typeof globalThis.fetch;
  makeClient?: ClientFactory;
  tokenFile?: string;
  homeDir?: string;
  requestOptions?: RequestOptions;
}

export interface PairingResult {
  token: string;
  tokenFile?: string;
  tokenRef?: AuthRef;
}

export interface PairAndConnectOptions {
  client?: OpenCodeClient;
  baseUrl?: string;
  headers?: Record<string, string>;
  fetch?: typeof globalThis.fetch;
  makeClient?: ClientFactory;
  tokenFile?: string;
  homeDir?: string;
  requestOptions?: RequestOptions;
}

export interface PairAndConnectResult extends PairingResult {
  code: string;
  expiresIn: number;
}

export type ConnectionPhase =
  | "idle"
  | "connecting"
  | "resyncing"
  | "connected"
  | "reconnecting"
  | "stopped";

export interface BackoffOptions {
  initialDelayMs?: number;
  maxDelayMs?: number;
  factor?: number;
  jitter?: number;
}

export interface SessionSnapshot {
  messages: SessionMessageInfo[];
  permissions: PermissionRequest[];
  forms: FormInfo[];
}

export interface SessionUsageSummary {
  cost: number;
  tokens: TokenUsageInfo;
}

export interface SessionSyncState {
  sessionID: string;
  connectionPhase: ConnectionPhase;
  reconnectAttempt: number;
  /** Epoch ms when the pending backoff retry fires (set only while waiting). */
  nextRetryAt?: number;
  lastConnectedAt?: number;
  lastResyncAt?: number;
  lastError?: Error;
  messages: SessionMessageInfo[];
  pendingPermissions: PermissionRequest[];
  pendingForms: FormInfo[];
  status: SessionStatus;
  usage?: SessionUsageSummary;
}

export type SessionSyncListener = (state: SessionSyncState, event?: OpenCodeEvent) => void;

export interface FetchSessionSnapshotOptions {
  sessionID: string;
  location?: { directory?: string };
  includeAllLocationPending?: boolean;
  signal?: AbortSignal;
}

export interface SessionSyncOptions {
  sessionID: string;
  location?: { directory?: string };
  includeAllLocationPending?: boolean;
  eventTypes?: readonly SessionEventType[];
  signal?: AbortSignal;
  backoff?: BackoffOptions;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  shouldReconnect?: (error: unknown, attempt: number) => boolean;
  onActivity?: () => void;
  onError?: (error: unknown, attempt: number) => void;
  onResync?: (snapshot: SessionSnapshot, drainedCount: number) => void;
}

export interface SessionSync {
  readonly done: Promise<void>;
  start(): void;
  stop(): Promise<void>;
  waitForConnected(signal?: AbortSignal): Promise<SessionSyncState>;
  getState(): SessionSyncState;
  subscribe(listener: SessionSyncListener): () => void;
  /** Skip the remaining backoff wait and reconnect now (no-op unless waiting). */
  retryNow(): void;
}

export interface OpenCardClient {
  readonly raw: OpenCodeClient;
  readonly baseUrl?: string;
  readonly auth?: ResolvedProfileAuth;
  readonly server: {
    info: (requestOptions?: RequestOptions) => Promise<ServerInfo>;
    pair: (requestOptions?: RequestOptions) => Promise<PairingCode>;
    connect: (input: ServerConnectInput, requestOptions?: RequestOptions) => Promise<PairingSession>;
  };
  readonly session: {
    list: (input?: SessionListInput, requestOptions?: RequestOptions) => Promise<SessionsResponse>;
    create: (input?: SessionCreateInput, requestOptions?: RequestOptions) => Promise<SessionInfo>;
    get: (input: SessionGetInput, requestOptions?: RequestOptions) => Promise<SessionInfo>;
    remove: (input: SessionRemoveInput, requestOptions?: RequestOptions) => Promise<void>;
    update: OpenCodeClient["session"]["update"];
    prompt: (input: SessionPromptInput, requestOptions?: RequestOptions) => Promise<SessionInboxUser>;
    interrupt: (
      input: SessionInterruptInput,
      requestOptions?: RequestOptions,
    ) => Promise<SessionInterruptResponse>;
    switchModel: (input: SessionSwitchModelInput, requestOptions?: RequestOptions) => Promise<void>;
    switchAgent: (input: SessionSwitchAgentInput, requestOptions?: RequestOptions) => Promise<void>;
    form: {
      list: (input: SessionFormListInput, requestOptions?: RequestOptions) => Promise<FormInfo[]>;
      reply: (input: SessionFormReplyInput, requestOptions?: RequestOptions) => Promise<void>;
      cancel: (input: SessionFormCancelInput, requestOptions?: RequestOptions) => Promise<void>;
    };
  };
  readonly message: {
    list: (
      input: MessageListInput,
      requestOptions?: RequestOptions,
    ) => Promise<SessionMessagesResponse>;
  };
  readonly permission: {
    list: (
      input: PermissionListInput,
      requestOptions?: RequestOptions,
    ) => Promise<PermissionRequest[]>;
    request: {
      list: (
        input?: PermissionRequestListInput,
        requestOptions?: RequestOptions,
      ) => Promise<PermissionRequestListOutput>;
    };
    reply: (input: PermissionReplyInput, requestOptions?: RequestOptions) => Promise<void>;
  };
  readonly form: {
    list: (input?: FormListInput, requestOptions?: RequestOptions) => Promise<FormListOutput>;
  };
  readonly model: {
    list: (input?: ModelListInput, requestOptions?: RequestOptions) => Promise<ModelListOutput>;
    default: (
      input?: ModelDefaultInput,
      requestOptions?: RequestOptions,
    ) => Promise<ModelDefaultOutput>;
  };
  readonly agent: {
    list: (input?: AgentListInput, requestOptions?: RequestOptions) => Promise<AgentListOutput>;
  };
  readonly project: {
    list: OpenCodeClient["project"]["list"];
  };
  readonly event: {
    subscribe: OpenCodeClient["event"]["subscribe"];
  };
  fetchSessionSnapshot: (options: FetchSessionSnapshotOptions) => Promise<SessionSnapshot>;
  syncSession: (options: SessionSyncOptions) => SessionSync;
}

function expandHome(filePath: string, homeDir: string = os.homedir()): string {
  if (filePath === "~") return homeDir;
  if (filePath.startsWith("~/") || filePath.startsWith("~\\")) {
    return path.join(homeDir, filePath.slice(2));
  }
  return filePath;
}

function mergeHeaders(
  profileHeaders: Record<string, string>,
  extraHeaders?: Record<string, string>,
): Record<string, string> {
  if (!extraHeaders) return profileHeaders;
  const merged: Record<string, string> = { ...profileHeaders };
  for (const [key, value] of Object.entries(extraHeaders)) {
    if (key.toLowerCase() === "authorization" && merged.Authorization) {
      continue;
    }
    merged[key] = value;
  }
  return merged;
}

function formatMissingAuthError(ref: AuthRef): Error {
  const sources: string[] = [];
  if (ref.env) sources.push(`env "${ref.env}"`);
  if (ref.file) sources.push(`file "${ref.file}"`);
  const detail = sources.length > 0 ? sources.join(" or ") : "configured tokenRef";
  return new Error(`Missing ${ref.kind} credentials from ${detail}`);
}

/**
 * Creates a raw `@opencode/client` instance configured from a profile's baseUrl and tokenRef.
 */
export function createOpenCodeClient(options: CreateOpenCodeClientOptions): OpenCodeClient {
  const auth = resolveProfileAuth(options.profile, options.env, options.homeDir);
  if (options.requireAuth && !auth.resolved && auth.missingRef) {
    throw formatMissingAuthError(auth.missingRef);
  }

  const profileHeaders = resolveProfileHeaders(options.profile, options.env, options.homeDir);
  const headers = mergeHeaders(profileHeaders, options.headers);
  const makeClient = options.makeClient ?? OpenCode.make;

  return makeClient({
    baseUrl: options.profile.baseUrl,
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    fetch: options.fetch,
  });
}

/**
 * Creates the thin OpenCard API wrapper + reconnect/resync helpers around `@opencode/client`.
 */
export function createOpenCardClient(options: CreateOpenCardClientOptions): OpenCardClient {
  let raw: OpenCodeClient;
  let auth: ResolvedProfileAuth | undefined;
  let baseUrl: string | undefined;

  if (options.client) {
    raw = options.client;
    if (options.profile) {
      auth = resolveProfileAuth(options.profile, options.env, options.homeDir);
      baseUrl = options.profile.baseUrl;
    }
  } else if (options.profile) {
    auth = resolveProfileAuth(options.profile, options.env, options.homeDir);
    baseUrl = options.profile.baseUrl;
    raw = createOpenCodeClient({
      profile: options.profile,
      env: options.env,
      homeDir: options.homeDir,
      fetch: options.fetch,
      headers: options.headers,
      requireAuth: options.requireAuth,
      makeClient: options.makeClient,
    });
  } else {
    throw new Error("createOpenCardClient requires either options.client or options.profile");
  }

  return {
    raw,
    baseUrl,
    auth,
    server: {
      info: (requestOptions) => raw.server.info(requestOptions),
      pair: (requestOptions) => raw.server.pair(requestOptions),
      connect: (input, requestOptions) => raw.server.connect(input, requestOptions),
    },
    session: {
      list: (input, requestOptions) => raw.session.list(input, requestOptions),
      create: (input, requestOptions) => raw.session.create(input, requestOptions),
      get: (input, requestOptions) => raw.session.get(input, requestOptions),
      remove: (input, requestOptions) => raw.session.remove(input, requestOptions),
      update: (input, requestOptions) => raw.session.update(input, requestOptions),
      prompt: (input, requestOptions) => raw.session.prompt(input, requestOptions),
      interrupt: (input, requestOptions) => raw.session.interrupt(input, requestOptions),
      switchModel: (input, requestOptions) => raw.session.switchModel(input, requestOptions),
      switchAgent: (input, requestOptions) => raw.session.switchAgent(input, requestOptions),
      form: {
        list: (input, requestOptions) => raw.session.form.list(input, requestOptions),
        reply: (input, requestOptions) => raw.session.form.reply(input, requestOptions),
        cancel: (input, requestOptions) => raw.session.form.cancel(input, requestOptions),
      },
    },
    message: {
      list: (input, requestOptions) => raw.message.list(input, requestOptions),
    },
    permission: {
      list: (input, requestOptions) => raw.permission.list(input, requestOptions),
      request: {
        list: (input, requestOptions) => raw.permission.request.list(input, requestOptions),
      },
      reply: (input, requestOptions) => raw.permission.reply(input, requestOptions),
    },
    form: {
      list: (input, requestOptions) => raw.form.list(input, requestOptions),
    },
    model: {
      list: (input, requestOptions) => raw.model.list(input, requestOptions),
      default: (input, requestOptions) => raw.model.default(input, requestOptions),
    },
    agent: {
      list: (input, requestOptions) => raw.agent.list(input, requestOptions),
    },
    project: {
      list: (input, requestOptions) => raw.project.list(input, requestOptions),
    },
    event: {
      subscribe: (subscribeOptions) => raw.event.subscribe(subscribeOptions),
    },
    fetchSessionSnapshot: (snapshotOptions) => fetchSessionSnapshot(raw, snapshotOptions),
    syncSession: (syncOptions) => createSessionSync(raw, syncOptions),
  };
}

function writeSecretFile0600(
  targetPath: string,
  secret: string,
  homeDir: string = os.homedir(),
): string {
  const resolved = path.resolve(expandHome(targetPath, homeDir));
  const dir = path.dirname(resolved);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  // Atomic sibling temp file with 0o600 avoids exposing token on creation.
  const tmpPath = path.join(dir, `.${path.basename(resolved)}.tmp-${process.pid}-${Date.now()}`);
  try {
    fs.writeFileSync(tmpPath, `${secret}\n`, { encoding: "utf8", mode: TOKEN_FILE_MODE });
    fs.chmodSync(tmpPath, TOKEN_FILE_MODE);
    fs.renameSync(tmpPath, resolved);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // Ignore cleanup failure when rethrowing primary write error.
    }
    throw err;
  }
  return resolved;
}

function resolvePairingClient(options: {
  client?: OpenCodeClient;
  baseUrl?: string;
  headers?: Record<string, string>;
  fetch?: typeof globalThis.fetch;
  makeClient?: ClientFactory;
}): OpenCodeClient {
  if (options.client) return options.client;
  if (!options.baseUrl) {
    throw new Error("Pairing helper requires either client or baseUrl");
  }
  const makeClient = options.makeClient ?? OpenCode.make;
  return makeClient({
    baseUrl: options.baseUrl,
    headers: options.headers,
    fetch: options.fetch,
  });
}

/**
 * Exchanges a single-use pairing code for a bearer token without saving secrets to profiles.json.
 */
export async function redeemPairingCode(options: RedeemPairingOptions): Promise<PairingResult> {
  const code = options.code.trim();
  if (!code) {
    throw new Error("Pairing code must be a non-empty string");
  }

  const client = resolvePairingClient(options);
  const session = await client.server.connect({ code }, options.requestOptions);

  if (options.tokenFile) {
    const resolvedPath = writeSecretFile0600(options.tokenFile, session.token, options.homeDir);
    return {
      token: session.token,
      tokenFile: resolvedPath,
      // OpenCode's pairing token is the Basic-auth password for user "opencode", not a bearer token.
      tokenRef: {
        kind: "basic",
        username: "opencode",
        file: options.tokenFile,
      },
    };
  }

  return { token: session.token };
}

/**
 * Requests a pairing code via POST /api/pair and redeems it via GET /auth/connect/{code}.
 */
export async function pairAndConnect(options: PairAndConnectOptions): Promise<PairAndConnectResult> {
  const client = resolvePairingClient(options);
  const pairing = await client.server.pair(options.requestOptions);
  const redeemed = await redeemPairingCode({
    code: pairing.code,
    client,
    tokenFile: options.tokenFile,
    homeDir: options.homeDir,
    requestOptions: options.requestOptions,
  });

  return {
    ...redeemed,
    code: pairing.code,
    expiresIn: pairing.expires_in,
  };
}

/**
 * Computes exponential backoff delay with optional jitter for stream reconnects.
 */
export function computeBackoffDelay(
  attempt: number,
  options?: BackoffOptions,
  random: () => number = Math.random,
): number {
  const initialDelayMs = options?.initialDelayMs ?? 250;
  const maxDelayMs = options?.maxDelayMs ?? 10_000;
  const factor = options?.factor ?? 2;
  const jitter = options?.jitter ?? 0.2;

  const exponent = Math.max(0, attempt - 1);
  const base = Math.min(maxDelayMs, initialDelayMs * Math.pow(factor, exponent));
  if (jitter <= 0) return Math.round(base);

  const spread = base * jitter;
  const offset = (random() * 2 - 1) * spread;
  return Math.max(0, Math.round(Math.min(maxDelayMs, base + offset)));
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** A permission request or question waiting on the user, in any session. */
export interface PendingPrompt {
  readonly id: string;
  readonly sessionID: string;
  readonly kind: "permission" | "form";
  /** The permission's action (e.g. "bash") or the question's title. */
  readonly label: string;
}

const PROMPT_EVENT_TYPES = [
  "server.connected",
  "permission.asked",
  "permission.replied",
  "form.created",
  "form.replied",
  "form.cancelled",
] as const;

/** Fold one event into `prompts`; returns true when the set changed. */
export function applyPromptEvent(prompts: Map<string, PendingPrompt>, event: OpenCodeEvent): boolean {
  const data = event.data as Record<string, unknown> | undefined;
  switch (event.type) {
    case "server.connected": {
      // Live-only stream: answers given while disconnected were missed, so start clean rather than alert on stale prompts.
      const had = prompts.size > 0;
      prompts.clear();
      return had;
    }
    case "permission.asked": {
      const id = String(data?.id ?? "");
      if (!id) return false;
      prompts.set(id, { id, sessionID: String(data?.sessionID ?? ""), kind: "permission", label: String(data?.action ?? "") });
      return true;
    }
    case "form.created": {
      const form = data?.form as Record<string, unknown> | undefined;
      const id = String(form?.id ?? "");
      if (!id) return false;
      prompts.set(id, { id, sessionID: String(form?.sessionID ?? ""), kind: "form", label: String(form?.title ?? "") });
      return true;
    }
    case "permission.replied":
      return prompts.delete(String(data?.requestID ?? ""));
    case "form.replied":
    case "form.cancelled":
      return prompts.delete(String(data?.id ?? ""));
    default:
      return false;
  }
}

export interface PromptWatcher {
  stop(): void;
}

/**
 * Follow prompts across every session on the server (one GET /api/event
 * stream filtered to prompt events), reconnecting with backoff. No polling.
 */
export function watchPendingPrompts(
  client: Pick<OpenCardClient, "event">,
  onChange: (prompts: readonly PendingPrompt[]) => void,
  options?: { backoff?: BackoffOptions; sleep?: (ms: number, signal: AbortSignal) => Promise<void> },
): PromptWatcher {
  const controller = new AbortController();
  const prompts = new Map<string, PendingPrompt>();
  const sleep = options?.sleep ?? defaultSleep;
  void (async () => {
    let attempt = 0;
    while (!controller.signal.aborted) {
      try {
        const events = client.event.subscribe({ types: [...PROMPT_EVENT_TYPES], signal: controller.signal });
        for await (const event of events) {
          if (controller.signal.aborted) break;
          attempt = 0;
          if (applyPromptEvent(prompts, event)) onChange([...prompts.values()]);
        }
      } catch {
        // Dropped stream: retry below.
      }
      if (controller.signal.aborted) break;
      attempt += 1;
      await sleep(computeBackoffDelay(attempt, options?.backoff), controller.signal);
    }
  })();
  return { stop: () => controller.abort() };
}

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

function dedupeById<T extends { id: string }>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    result.push(item);
  }
  return result;
}

/**
 * Deduplicates session messages by id while preserving order and keeping the latest snapshot copy.
 */
export function dedupeMessagesById(messages: readonly SessionMessageInfo[]): SessionMessageInfo[] {
  const indexById = new Map<string, number>();
  const result: SessionMessageInfo[] = [];

  for (const msg of messages) {
    const existingIndex = indexById.get(msg.id);
    if (existingIndex === undefined) {
      indexById.set(msg.id, result.length);
      result.push(msg);
    } else {
      result[existingIndex] = msg;
    }
  }
  return result;
}

async function listAllMessages(
  client: OpenCodeClient,
  sessionID: string,
  signal?: AbortSignal,
): Promise<SessionMessageInfo[]> {
  const collected: SessionMessageInfo[] = [];
  let cursor: string | undefined;
  const seenCursors = new Set<string>();

  for (;;) {
    const page = await client.message.list(
      cursor === undefined ? { sessionID } : { sessionID, cursor },
      signal ? { signal } : undefined,
    );
    collected.push(...page.data);

    const nextCursor = page.cursor?.next;
    if (!nextCursor || seenCursors.has(nextCursor)) {
      break;
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  return dedupeMessagesById(collected);
}

/**
 * Fetches full message history plus pending permissions and forms for a session resync.
 */
export async function fetchSessionSnapshot(
  client: OpenCodeClient,
  options: FetchSessionSnapshotOptions,
): Promise<SessionSnapshot> {
  const requestOptions: RequestOptions | undefined = options.signal
    ? { signal: options.signal }
    : undefined;
  const locationInput = options.location ? { location: options.location } : undefined;

  const [messages, sessionPerms, locationPerms, sessionForms, locationForms] = await Promise.all([
    listAllMessages(client, options.sessionID, options.signal),
    client.permission.list({ sessionID: options.sessionID }, requestOptions),
    client.permission.request.list(locationInput, requestOptions),
    client.session.form.list({ sessionID: options.sessionID }, requestOptions),
    client.form.list(locationInput, requestOptions),
  ]);

  const filteredLocationPerms = options.includeAllLocationPending
    ? locationPerms.data
    : locationPerms.data.filter((req) => req.sessionID === options.sessionID);

  const filteredLocationForms = options.includeAllLocationPending
    ? locationForms.data
    : locationForms.data.filter(
        (form) => form.sessionID === options.sessionID || form.sessionID === "global",
      );

  return {
    messages,
    permissions: dedupeById([...sessionPerms, ...filteredLocationPerms]),
    forms: dedupeById([...sessionForms, ...filteredLocationForms]),
  };
}

function linkAbortSignals(parent: AbortSignal, child: AbortController): () => void {
  if (parent.aborted) {
    child.abort(parent.reason);
    return () => {};
  }
  const onAbort = () => child.abort(parent.reason);
  parent.addEventListener("abort", onAbort, { once: true });
  return () => parent.removeEventListener("abort", onAbort);
}

function nextWithAbort<T>(
  iterator: AsyncIterator<T>,
  signal: AbortSignal,
): Promise<IteratorResult<T>> {
  if (signal.aborted) {
    return Promise.resolve({ done: true, value: undefined as unknown as T });
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      resolve({ done: true, value: undefined as unknown as T });
    };
    signal.addEventListener("abort", onAbort, { once: true });
    iterator.next().then(
      (result) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        resolve(result);
      },
      (err) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

function cloneAssistantMessage(msg: SessionMessageAssistant): SessionMessageAssistant {
  return {
    ...msg,
    time: { ...msg.time },
    content: msg.content.map((part) => ({ ...part })),
  };
}

function cloneMessage(msg: SessionMessageInfo): SessionMessageInfo {
  if (msg.type === "assistant") {
    return cloneAssistantMessage(msg);
  }
  return { ...msg };
}

function getEventSessionID(event: OpenCodeEvent): string | undefined {
  if (event.type === "server.connected") return undefined;
  if (event.type === "form.created") return event.data.form.sessionID;
  const data = event.data as { sessionID?: unknown } | undefined;
  return typeof data?.sessionID === "string" ? data.sessionID : undefined;
}

function findPartIndexForOrdinal(
  content: SessionMessageAssistant["content"],
  partType: "text" | "reasoning",
  ordinal: number,
  recordedIndex: number | undefined,
): number | undefined {
  if (recordedIndex !== undefined) {
    const recorded = content[recordedIndex];
    if (recorded && recorded.type === partType) {
      return recordedIndex;
    }
  }

  const direct = content[ordinal];
  if (direct && direct.type === partType) {
    return ordinal;
  }

  let matchCount = 0;
  for (let i = 0; i < content.length; i++) {
    const part = content[i];
    if (part && part.type === partType) {
      if (matchCount === ordinal) return i;
      matchCount += 1;
    }
  }
  return undefined;
}

/**
 * Stateful session synchronization engine implementing subscribe-first reconnect + resync.
 */
export function createSessionSync(
  client: OpenCodeClient,
  options: SessionSyncOptions,
): SessionSync {
  const sessionID = options.sessionID;
  const sleep = options.sleep ?? defaultSleep;
  const eventTypes =
    options.eventTypes === undefined ? DEFAULT_SESSION_EVENT_TYPES : options.eventTypes;

  const rootController = new AbortController();
  const detachParentSignal = options.signal
    ? linkAbortSignals(options.signal, rootController)
    : undefined;

  let messages: SessionMessageInfo[] = [];
  let messageIndexById = new Map<string, number>();
  let pendingPermissions: PermissionRequest[] = [];
  let pendingForms: FormInfo[] = [];
  let status: SessionStatus = { type: "idle" };
  let usage: SessionUsageSummary | undefined;
  let connectionPhase: ConnectionPhase = "idle";
  let reconnectAttempt = 0;
  let nextRetryAt: number | undefined;
  let retryWake: AbortController | undefined;
  let lastConnectedAt: number | undefined;
  let lastResyncAt: number | undefined;
  let lastError: Error | undefined;

  // Maps `${assistantMessageID}:${ordinal}` -> index in assistant.content for deterministic part lookup.
  const textPartIndex = new Map<string, number>();
  const reasoningPartIndex = new Map<string, number>();
  const seenEventIds = new Set<string>();
  const listeners = new Set<SessionSyncListener>();
  const connectedWaiters = new Set<{
    resolve: (state: SessionSyncState) => void;
    reject: (err: Error) => void;
    cleanup: () => void;
  }>();

  let started = false;
  let stopped = false;
  let loopPromise: Promise<void> = Promise.resolve();

  function rememberEventId(id: string): boolean {
    if (!id) return true;
    if (seenEventIds.has(id)) return false;
    seenEventIds.add(id);
    if (seenEventIds.size > MAX_SEEN_EVENT_IDS) {
      const oldest = seenEventIds.values().next().value;
      if (oldest !== undefined) {
        seenEventIds.delete(oldest);
      }
    }
    return true;
  }

  function snapshotState(): SessionSyncState {
    return {
      sessionID,
      connectionPhase,
      reconnectAttempt,
      ...(nextRetryAt !== undefined ? { nextRetryAt } : {}),
      ...(lastConnectedAt !== undefined ? { lastConnectedAt } : {}),
      ...(lastResyncAt !== undefined ? { lastResyncAt } : {}),
      ...(lastError !== undefined ? { lastError } : {}),
      messages: [...messages],
      pendingPermissions: [...pendingPermissions],
      pendingForms: [...pendingForms],
      status,
      ...(usage !== undefined ? { usage } : {}),
    };
  }

  function notify(event?: OpenCodeEvent): void {
    const current = snapshotState();
    for (const listener of listeners) {
      listener(current, event);
    }
    if (connectionPhase === "connected" && connectedWaiters.size > 0) {
      for (const waiter of [...connectedWaiters]) {
        waiter.cleanup();
        waiter.resolve(current);
      }
    }
  }

  function rejectConnectedWaiters(err: Error): void {
    for (const waiter of [...connectedWaiters]) {
      waiter.cleanup();
      waiter.reject(err);
    }
  }

  function rebuildIndicesFromMessages(): void {
    messageIndexById = new Map<string, number>();
    textPartIndex.clear();
    reasoningPartIndex.clear();

    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i];
      if (!msg) continue;
      messageIndexById.set(msg.id, i);
      if (msg.type === "assistant") {
        let textOrd = 0;
        let reasoningOrd = 0;
        for (let pIdx = 0; pIdx < msg.content.length; pIdx++) {
          const part = msg.content[pIdx];
          if (!part) continue;
          if (part.type === "text") {
            textPartIndex.set(`${msg.id}:${textOrd}`, pIdx);
            textOrd += 1;
          } else if (part.type === "reasoning") {
            reasoningPartIndex.set(`${msg.id}:${reasoningOrd}`, pIdx);
            reasoningOrd += 1;
          }
        }
      }
    }
  }

  function upsertMessage(msg: SessionMessageInfo): void {
    const existingIdx = messageIndexById.get(msg.id);
    if (existingIdx === undefined) {
      messageIndexById.set(msg.id, messages.length);
      messages.push(msg);
    } else {
      messages[existingIdx] = msg;
    }
  }

  function ensureAssistantMessage(
    assistantMessageID: string,
    created: number,
  ): SessionMessageAssistant {
    const existingIdx = messageIndexById.get(assistantMessageID);
    const existing = existingIdx === undefined ? undefined : messages[existingIdx];
    if (existing && existing.type === "assistant") {
      return existing;
    }

    const createdMsg: SessionMessageAssistant = {
      id: assistantMessageID,
      type: "assistant",
      agent: "",
      model: { id: "", providerID: "" },
      content: [],
      time: { created },
    };
    upsertMessage(createdMsg);
    return createdMsg;
  }

  function ensureTextPart(
    assistant: SessionMessageAssistant,
    ordinal: number,
  ): SessionMessageAssistantText {
    const key = `${assistant.id}:${ordinal}`;
    const foundIdx = findPartIndexForOrdinal(
      assistant.content,
      "text",
      ordinal,
      textPartIndex.get(key),
    );
    if (foundIdx !== undefined) {
      textPartIndex.set(key, foundIdx);
      const part = assistant.content[foundIdx];
      if (part && part.type === "text") return part;
    }

    const part: SessionMessageAssistantText = { type: "text", text: "" };
    const idx = assistant.content.length;
    assistant.content.push(part);
    textPartIndex.set(key, idx);
    return part;
  }

  function ensureReasoningPart(
    assistant: SessionMessageAssistant,
    ordinal: number,
    created: number,
  ): SessionMessageAssistantReasoning {
    const key = `${assistant.id}:${ordinal}`;
    const foundIdx = findPartIndexForOrdinal(
      assistant.content,
      "reasoning",
      ordinal,
      reasoningPartIndex.get(key),
    );
    if (foundIdx !== undefined) {
      reasoningPartIndex.set(key, foundIdx);
      const part = assistant.content[foundIdx];
      if (part && part.type === "reasoning") return part;
    }

    const part: SessionMessageAssistantReasoning = {
      type: "reasoning",
      text: "",
      time: { created },
    };
    const idx = assistant.content.length;
    assistant.content.push(part);
    reasoningPartIndex.set(key, idx);
    return part;
  }

  function findToolPart(
    assistant: SessionMessageAssistant,
    toolID: string,
  ): SessionMessageAssistantTool | undefined {
    for (let i = assistant.content.length - 1; i >= 0; i--) {
      const part = assistant.content[i];
      if (part && part.type === "tool" && part.id === toolID) {
        return part;
      }
    }
    return undefined;
  }

  function getExistingPartText(
    assistantMessageID: string,
    partType: "text" | "reasoning",
    ordinal: number,
  ): string {
    const idx = messageIndexById.get(assistantMessageID);
    if (idx === undefined) return "";
    const msg = messages[idx];
    if (!msg || msg.type !== "assistant") return "";

    const map = partType === "text" ? textPartIndex : reasoningPartIndex;
    const foundIdx = findPartIndexForOrdinal(
      msg.content,
      partType,
      ordinal,
      map.get(`${assistantMessageID}:${ordinal}`),
    );
    if (foundIdx === undefined) return "";
    const part = msg.content[foundIdx];
    if (!part || part.type !== partType) return "";
    return part.text;
  }

  function applySnapshot(snapshot: SessionSnapshot): void {
    messages = dedupeMessagesById(snapshot.messages).map(cloneMessage);
    pendingPermissions = dedupeById(snapshot.permissions).map((req) => ({ ...req }));
    pendingForms = dedupeById(snapshot.forms).map((form) => ({ ...form }));
    rebuildIndicesFromMessages();

    const lastMsg = messages[messages.length - 1];
    if (lastMsg?.type === "assistant" && lastMsg.time.completed === undefined && !lastMsg.finish) {
      status = { type: "busy" };
    } else {
      status = { type: "idle" };
    }

    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i];
      if (msg?.type === "assistant" && msg.tokens !== undefined) {
        usage = { cost: msg.cost ?? 0, tokens: msg.tokens };
        break;
      }
    }
  }

  function belongsToSyncedSession(event: OpenCodeEvent): boolean {
    if (event.type === "server.connected") return false;
    const evSessionID = getEventSessionID(event);
    if (evSessionID === sessionID) return true;
    if (
      (event.type === "form.created" ||
        event.type === "form.replied" ||
        event.type === "form.cancelled") &&
      evSessionID === "global"
    ) {
      return true;
    }
    return false;
  }

  function computeBufferedSkipSet(buffer: readonly OpenCodeEvent[]): Set<string> {
    // Group buffered text/reasoning deltas by (assistantMessageID, ordinal) to skip prefix deltas already in the snapshot.
    const grouped = new Map<
      string,
      {
        partType: "text" | "reasoning";
        assistantMessageID: string;
        ordinal: number;
        deltas: Array<{ id: string; delta: string }>;
      }
    >();

    for (const ev of buffer) {
      if (!belongsToSyncedSession(ev)) continue;
      if (ev.id && seenEventIds.has(ev.id)) continue;
      if (ev.type !== "session.text.delta" && ev.type !== "session.reasoning.delta") continue;

      const partType = ev.type === "session.text.delta" ? "text" : "reasoning";
      const key = `${partType}\0${ev.data.assistantMessageID}\0${ev.data.ordinal}`;
      let entry = grouped.get(key);
      if (!entry) {
        entry = {
          partType,
          assistantMessageID: ev.data.assistantMessageID,
          ordinal: ev.data.ordinal,
          deltas: [],
        };
        grouped.set(key, entry);
      }
      entry.deltas.push({ id: ev.id, delta: ev.data.delta });
    }

    const skipIds = new Set<string>();
    for (const entry of grouped.values()) {
      const snapshotText = getExistingPartText(
        entry.assistantMessageID,
        entry.partType,
        entry.ordinal,
      );
      if (!snapshotText) continue;

      const prefixes: string[] = [];
      let acc = "";
      for (const item of entry.deltas) {
        acc += item.delta;
        prefixes.push(acc);
      }

      let overlapCount = 0;
      for (let m = prefixes.length; m >= 1; m--) {
        const prefix = prefixes[m - 1];
        if (prefix !== undefined && snapshotText.endsWith(prefix)) {
          overlapCount = m;
          break;
        }
      }

      for (let i = 0; i < overlapCount; i++) {
        const item = entry.deltas[i];
        if (item?.id) {
          skipIds.add(item.id);
        }
      }
    }

    return skipIds;
  }

  function applyEvent(event: OpenCodeEvent): boolean {
    if (!belongsToSyncedSession(event)) return false;
    if (!rememberEventId(event.id)) return false;

    switch (event.type) {
      case "session.status":
        status = event.data.status;
        return true;

      case "session.idle":
        status = { type: "idle" };
        return true;

      case "session.execution.started":
        status = { type: "busy" };
        return true;

      case "session.execution.succeeded":
      case "session.execution.failed":
      case "session.execution.interrupted":
        status = { type: "idle" };
        return true;

      case "session.usage.updated":
        usage = { cost: event.data.cost, tokens: event.data.tokens };
        return true;

      case "session.step.started": {
        const existingIdx = messageIndexById.get(event.data.assistantMessageID);
        const existing = existingIdx === undefined ? undefined : messages[existingIdx];
        if (existing?.type === "assistant") {
          existing.agent = event.data.agent;
          existing.model = event.data.model;
          existing.retry = undefined;
          existing.error = undefined;
          existing.finish = undefined;
          existing.rawFinish = undefined;
          existing.time.created = event.data.started;
          existing.time.firstToken = undefined;
          existing.time.streamed = undefined;
          existing.time.completed = undefined;
        } else {
          upsertMessage({
            id: event.data.assistantMessageID,
            type: "assistant",
            agent: event.data.agent,
            model: event.data.model,
            metadata: event.metadata,
            content: [],
            time: { created: event.data.started },
          });
        }
        return true;
      }

      case "session.step.first-token": {
        const msg = ensureAssistantMessage(event.data.assistantMessageID, event.created);
        msg.time.firstToken = event.created;
        return true;
      }

      case "session.step.streamed": {
        const msg = ensureAssistantMessage(event.data.assistantMessageID, event.created);
        msg.time.streamed = event.created;
        return true;
      }

      case "session.step.ended": {
        const msg = ensureAssistantMessage(event.data.assistantMessageID, event.created);
        msg.time.completed = event.created;
        msg.finish = event.data.finish;
        msg.rawFinish = event.data.rawFinish;
        msg.cost = event.data.cost;
        msg.tokens = event.data.tokens;
        usage = { cost: event.data.cost, tokens: event.data.tokens };
        return true;
      }

      case "session.step.failed": {
        const msg = ensureAssistantMessage(event.data.assistantMessageID, event.created);
        msg.time.completed = event.created;
        msg.finish = event.data.finish ?? "error";
        msg.rawFinish = event.data.rawFinish;
        msg.error = event.data.error;
        msg.retry = undefined;
        if (event.data.cost !== undefined && event.data.tokens !== undefined) {
          msg.cost = event.data.cost;
          msg.tokens = event.data.tokens;
          usage = { cost: event.data.cost, tokens: event.data.tokens };
        }
        return true;
      }

      case "session.text.started": {
        const msg = ensureAssistantMessage(event.data.assistantMessageID, event.created);
        ensureTextPart(msg, event.data.ordinal);
        return true;
      }

      case "session.text.delta": {
        const msg = ensureAssistantMessage(event.data.assistantMessageID, event.created);
        const part = ensureTextPart(msg, event.data.ordinal);
        part.text += event.data.delta;
        return true;
      }

      case "session.text.ended": {
        const msg = ensureAssistantMessage(event.data.assistantMessageID, event.created);
        const part = ensureTextPart(msg, event.data.ordinal);
        part.text = event.data.text;
        return true;
      }

      case "session.reasoning.started": {
        const msg = ensureAssistantMessage(event.data.assistantMessageID, event.created);
        ensureReasoningPart(msg, event.data.ordinal, event.created);
        return true;
      }

      case "session.reasoning.delta": {
        const msg = ensureAssistantMessage(event.data.assistantMessageID, event.created);
        const part = ensureReasoningPart(msg, event.data.ordinal, event.created);
        part.text += event.data.delta;
        return true;
      }

      case "session.reasoning.ended": {
        const msg = ensureAssistantMessage(event.data.assistantMessageID, event.created);
        const part = ensureReasoningPart(msg, event.data.ordinal, event.created);
        part.text = event.data.text;
        part.time = {
          created: part.time?.created ?? event.created,
          completed: event.created,
        };
        return true;
      }

      case "session.tool.input.started": {
        const msg = ensureAssistantMessage(event.data.assistantMessageID, event.created);
        if (!findToolPart(msg, event.data.id)) {
          msg.content.push({
            type: "tool",
            id: event.data.id,
            name: event.data.name,
            time: { created: event.created },
            state: { status: "streaming", input: "" },
          });
        }
        return true;
      }

      case "session.tool.input.delta": {
        const msg = ensureAssistantMessage(event.data.assistantMessageID, event.created);
        const tool = findToolPart(msg, event.data.id);
        if (tool && tool.state.status === "streaming") {
          tool.state.input += event.data.delta;
        }
        return true;
      }

      case "session.tool.input.ended": {
        const msg = ensureAssistantMessage(event.data.assistantMessageID, event.created);
        const tool = findToolPart(msg, event.data.id);
        if (tool && tool.state.status === "streaming") {
          tool.state.input = event.data.text;
        }
        return true;
      }

      case "session.tool.called": {
        const msg = ensureAssistantMessage(event.data.assistantMessageID, event.created);
        const tool = findToolPart(msg, event.data.id);
        if (tool) {
          tool.time.ran = event.created;
          tool.executed = event.data.executed;
          tool.state = { status: "running", input: event.data.input, metadata: {} };
        } else {
          msg.content.push({
            type: "tool",
            id: event.data.id,
            name: event.data.id,
            executed: event.data.executed,
            time: { created: event.created, ran: event.created },
            state: { status: "running", input: event.data.input, metadata: {} },
          });
        }
        return true;
      }

      case "session.tool.progress": {
        const msg = ensureAssistantMessage(event.data.assistantMessageID, event.created);
        const tool = findToolPart(msg, event.data.id);
        if (tool && tool.state.status === "running") {
          tool.state.metadata = event.data.metadata;
        }
        return true;
      }

      case "session.tool.success": {
        const msg = ensureAssistantMessage(event.data.assistantMessageID, event.created);
        const tool = findToolPart(msg, event.data.id);
        if (tool && tool.state.status === "running") {
          tool.state = {
            status: "completed",
            input: tool.state.input,
            metadata: event.data.metadata,
            content: [...event.data.content],
          };
          tool.executed = event.data.executed || tool.executed === true;
          tool.time.completed = event.created;
        }
        return true;
      }

      case "session.tool.failed": {
        const msg = ensureAssistantMessage(event.data.assistantMessageID, event.created);
        const tool = findToolPart(msg, event.data.id);
        if (tool && (tool.state.status === "streaming" || tool.state.status === "running")) {
          tool.state = {
            status: "error",
            error: event.data.error,
            input: typeof tool.state.input === "string" ? {} : tool.state.input,
            metadata: event.data.metadata,
            content: event.data.content ? [...event.data.content] : undefined,
          };
          tool.executed = event.data.executed || tool.executed === true;
          tool.time.completed = event.created;
        }
        return true;
      }

      case "session.retry.scheduled": {
        const msg = ensureAssistantMessage(event.data.assistantMessageID, event.created);
        msg.retry = {
          attempt: event.data.attempt,
          at: event.data.at,
          error: event.data.error,
        };
        return true;
      }

      case "session.inbox.enqueued": {
        if (event.data.item.type === "user" && !messageIndexById.has(event.data.inboxID)) {
          const userMsg: SessionMessageUser = {
            id: event.data.inboxID,
            type: "user",
            text: event.data.item.payload.text,
            ...(event.data.item.payload.files ? { files: event.data.item.payload.files } : {}),
            ...(event.data.item.payload.agents ? { agents: event.data.item.payload.agents } : {}),
            ...(event.data.item.payload.skills ? { skills: event.data.item.payload.skills } : {}),
            ...(event.data.item.payload.metadata
              ? { metadata: event.data.item.payload.metadata }
              : {}),
            time: { created: event.created },
          };
          upsertMessage(userMsg);
          return true;
        }
        return false;
      }

      case "session.message.content.updated": {
        const existingIdx = messageIndexById.get(event.data.messageID);
        const existing = existingIdx === undefined ? undefined : messages[existingIdx];
        if (existing?.type === "assistant") {
          existing.content = event.data.content.map(
            (part) => ({ ...part }) as SessionMessageAssistant["content"][number],
          );
          rebuildIndicesFromMessages();
          return true;
        }
        return false;
      }

      case "permission.asked": {
        if (!pendingPermissions.some((req) => req.id === event.data.id)) {
          pendingPermissions = [...pendingPermissions, { ...event.data }];
        }
        return true;
      }

      case "permission.replied": {
        const next = pendingPermissions.filter((req) => req.id !== event.data.requestID);
        if (next.length !== pendingPermissions.length) {
          pendingPermissions = next;
        }
        return true;
      }

      case "form.created": {
        if (!pendingForms.some((form) => form.id === event.data.form.id)) {
          pendingForms = [...pendingForms, { ...event.data.form }];
        }
        return true;
      }

      case "form.replied":
      case "form.cancelled": {
        const next = pendingForms.filter((form) => form.id !== event.data.id);
        if (next.length !== pendingForms.length) {
          pendingForms = next;
        }
        return true;
      }

      default:
        return false;
    }
  }

  function drainBuffer(buffer: OpenCodeEvent[]): number {
    const skipDeltaIds = computeBufferedSkipSet(buffer);
    let appliedCount = 0;

    for (const ev of buffer) {
      if (ev.id && skipDeltaIds.has(ev.id)) {
        rememberEventId(ev.id);
        continue;
      }
      if (applyEvent(ev)) {
        appliedCount += 1;
      }
    }

    buffer.length = 0;
    return appliedCount;
  }

  async function runConnectionAttempt(signal: AbortSignal): Promise<void> {
    const attemptController = new AbortController();
    const detachAttemptSignal = linkAbortSignals(signal, attemptController);

    let resyncState: "waiting_connected" | "fetching" | "live" = "waiting_connected";
    const buffer: OpenCodeEvent[] = [];
    let resyncGeneration = 0;
    let snapshotAbort: AbortController | null = null;
    let resyncError: unknown = null;
    let iterator: AsyncIterator<OpenCodeEvent> | null = null;

    try {
      // Subscribe FIRST so the SSE connection is open before any snapshot fetch begins.
      const iterable = client.event.subscribe({
        types: eventTypes.length > 0 ? eventTypes : undefined,
        signal: attemptController.signal,
        onActivity: options.onActivity,
      });
      iterator = iterable[Symbol.asyncIterator]();

      while (!attemptController.signal.aborted) {
        const step = await nextWithAbort(iterator, attemptController.signal);
        if (step.done || attemptController.signal.aborted) {
          break;
        }

        const event = step.value;
        if (event.type === "server.connected") {
          lastConnectedAt = Date.now();
          snapshotAbort?.abort();
          resyncGeneration += 1;
          const myGeneration = resyncGeneration;

          snapshotAbort = new AbortController();
          const detachSnapshot = linkAbortSignals(attemptController.signal, snapshotAbort);

          resyncState = "fetching";
          buffer.length = 0;
          connectionPhase = "resyncing";
          notify(event);

          fetchSessionSnapshot(client, {
            sessionID,
            location: options.location,
            includeAllLocationPending: options.includeAllLocationPending,
            signal: snapshotAbort.signal,
          }).then(
            (snapshot) => {
              detachSnapshot();
              if (myGeneration !== resyncGeneration || attemptController.signal.aborted) {
                return;
              }
              applySnapshot(snapshot);
              const drainedCount = drainBuffer(buffer);
              resyncState = "live";
              reconnectAttempt = 0;
              lastError = undefined;
              lastResyncAt = Date.now();
              connectionPhase = "connected";
              options.onResync?.(snapshot, drainedCount);
              notify();
            },
            (err) => {
              detachSnapshot();
              if (myGeneration !== resyncGeneration || attemptController.signal.aborted) {
                return;
              }
              resyncError = err;
              attemptController.abort();
            },
          );
          continue;
        }

        if (resyncState === "fetching") {
          buffer.push(event);
          continue;
        }

        if (resyncState === "live") {
          if (applyEvent(event)) {
            notify(event);
          }
        }
      }

      if (resyncError !== null) {
        throw resyncError;
      }

      if (!signal.aborted) {
        throw new ClientError("Transport", { detail: "Event stream closed unexpectedly" });
      }
    } finally {
      snapshotAbort?.abort();
      attemptController.abort();
      detachAttemptSignal();
      try {
        await iterator?.return?.();
      } catch {
        // Ignore iterator teardown errors on aborted/dropped streams.
      }
    }
  }

  async function runLoop(): Promise<void> {
    const signal = rootController.signal;

    try {
      while (!signal.aborted) {
        connectionPhase = reconnectAttempt === 0 ? "connecting" : "reconnecting";
        notify();

        try {
          await runConnectionAttempt(signal);
        } catch (err) {
          if (signal.aborted) break;
          reconnectAttempt += 1;
          lastError = toError(err);
          options.onError?.(err, reconnectAttempt);

          if (options.shouldReconnect && !options.shouldReconnect(err, reconnectAttempt)) {
            connectionPhase = "stopped";
            notify();
            rejectConnectedWaiters(lastError);
            break;
          }

          const delayMs = computeBackoffDelay(reconnectAttempt, options.backoff);
          const wake = new AbortController();
          const detachWake = linkAbortSignals(signal, wake);
          retryWake = wake;
          nextRetryAt = Date.now() + delayMs;
          connectionPhase = "reconnecting";
          notify();
          try {
            await sleep(delayMs, wake.signal);
          } finally {
            detachWake();
            retryWake = undefined;
            nextRetryAt = undefined;
          }
        }
      }
    } finally {
      if (connectionPhase !== "stopped") {
        connectionPhase = "stopped";
        notify();
      }
      rejectConnectedWaiters(new Error("SessionSync stopped before connecting"));
      detachParentSignal?.();
    }
  }

  return {
    get done() {
      return loopPromise;
    },
    start() {
      if (started || stopped) return;
      started = true;
      if (rootController.signal.aborted) {
        connectionPhase = "stopped";
        return;
      }
      loopPromise = runLoop();
    },
    async stop() {
      if (stopped) return loopPromise;
      stopped = true;
      rootController.abort();
      await loopPromise;
    },
    waitForConnected(waitSignal?: AbortSignal): Promise<SessionSyncState> {
      if (connectionPhase === "connected") {
        return Promise.resolve(snapshotState());
      }
      if (stopped || connectionPhase === "stopped") {
        return Promise.reject(lastError ?? new Error("SessionSync stopped before connecting"));
      }
      if (waitSignal?.aborted) {
        return Promise.reject(toError(waitSignal.reason ?? "Aborted"));
      }

      return new Promise((resolve, reject) => {
        const entry = {
          resolve,
          reject,
          cleanup: () => {
            connectedWaiters.delete(entry);
            waitSignal?.removeEventListener("abort", onAbort);
          },
        };
        const onAbort = () => {
          entry.cleanup();
          reject(toError(waitSignal?.reason ?? "Aborted"));
        };
        waitSignal?.addEventListener("abort", onAbort, { once: true });
        connectedWaiters.add(entry);
      });
    },
    getState: snapshotState,
    subscribe(listener: SessionSyncListener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    retryNow() {
      retryWake?.abort();
    },
  };
}
