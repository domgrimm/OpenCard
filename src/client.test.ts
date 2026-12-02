import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  ClientError,
  TOKEN_FILE_MODE,
  computeBackoffDelay,
  createOpenCardClient,
  createOpenCodeClient,
  dedupeMessagesById,
  pairAndConnect,
  redeemPairingCode,
  type AgentInfo,
  type ClientOptions,
  type FormInfo,
  type ModelInfo,
  type OpenCodeClient,
  type OpenCodeEvent,
  type PermissionRequest,
  type ServerInfo,
  type SessionInfo,
  type SessionMessageInfo,
  type SessionSyncState,
} from "./client.ts";
import { saveProfiles, type Profile } from "./profiles.ts";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class MockEventStream {
  private readonly queue: OpenCodeEvent[] = [];
  private readonly waiters: Array<{
    resolve: (result: IteratorResult<OpenCodeEvent>) => void;
    reject: (err: unknown) => void;
  }> = [];
  private closed = false;
  private failure: unknown = null;

  push(event: OpenCodeEvent): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter.resolve({ done: false, value: event });
      return;
    }
    this.queue.push(event);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      waiter?.resolve({ done: true, value: undefined as unknown as OpenCodeEvent });
    }
  }

  fail(err: unknown): void {
    if (this.closed) return;
    this.closed = true;
    this.failure = err;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      waiter?.reject(err);
    }
  }

  iterable(signal?: AbortSignal): AsyncIterable<OpenCodeEvent> {
    const self = this;
    return {
      [Symbol.asyncIterator](): AsyncIterator<OpenCodeEvent> {
        const onAbort = () => self.close();
        signal?.addEventListener("abort", onAbort, { once: true });
        return {
          next(): Promise<IteratorResult<OpenCodeEvent>> {
            if (self.queue.length > 0) {
              const value = self.queue.shift()!;
              return Promise.resolve({ done: false, value });
            }
            if (self.failure !== null) {
              const err = self.failure;
              self.failure = null;
              return Promise.reject(err);
            }
            if (self.closed || signal?.aborted) {
              return Promise.resolve({
                done: true,
                value: undefined as unknown as OpenCodeEvent,
              });
            }
            return new Promise((resolve, reject) => {
              self.waiters.push({ resolve, reject });
            });
          },
          return(): Promise<IteratorResult<OpenCodeEvent>> {
            signal?.removeEventListener("abort", onAbort);
            self.close();
            return Promise.resolve({
              done: true,
              value: undefined as unknown as OpenCodeEvent,
            });
          },
        };
      },
    };
  }
}

interface MockClientHarness {
  client: OpenCodeClient;
  calls: Array<{ op: string; input: unknown; options: unknown }>;
  streams: MockEventStream[];
  setEventSubscribeImpl: (
    fn: (options?: {
      types?: readonly string[];
      signal?: AbortSignal;
      onActivity?: () => void;
    }) => AsyncIterable<OpenCodeEvent>,
  ) => void;
  setMessagesImpl: (
    fn: (input: { sessionID: string; cursor?: string }) => Promise<{
      data: SessionMessageInfo[];
      cursor: { previous?: string | null; next?: string | null };
    }>,
  ) => void;
  setSessionPermissionsImpl: (fn: (input: { sessionID: string }) => Promise<PermissionRequest[]>) => void;
  setLocationPermissionsImpl: (
    fn: (input?: unknown) => Promise<{ location: { directory: string }; data: PermissionRequest[] }>,
  ) => void;
  setSessionFormsImpl: (fn: (input: { sessionID: string }) => Promise<FormInfo[]>) => void;
  setLocationFormsImpl: (
    fn: (input?: unknown) => Promise<{ location: { directory: string }; data: FormInfo[] }>,
  ) => void;
}

function createMockOpenCodeClient(): MockClientHarness {
  const calls: Array<{ op: string; input: unknown; options: unknown }> = [];
  const streams: MockEventStream[] = [];

  let subscribeImpl = (options?: {
    types?: readonly string[];
    signal?: AbortSignal;
    onActivity?: () => void;
  }) => {
    const stream = new MockEventStream();
    streams.push(stream);
    return stream.iterable(options?.signal);
  };

  let messagesImpl = async () => ({
    data: [] as SessionMessageInfo[],
    cursor: { previous: null, next: null },
  });
  let sessionPermissionsImpl = async () => [] as PermissionRequest[];
  let locationPermissionsImpl = async () => ({
    location: { directory: "/repo" },
    data: [] as PermissionRequest[],
  });
  let sessionFormsImpl = async () => [] as FormInfo[];
  let locationFormsImpl = async () => ({
    location: { directory: "/repo" },
    data: [] as FormInfo[],
  });

  const sampleSession: SessionInfo = {
    id: "sess_1",
    projectID: "proj_1",
    location: { directory: "/repo" },
    title: "Test Session",
    agent: "build",
    model: { id: "claude-sonnet", providerID: "anthropic" },
    version: "2",
    time: { created: 1000, updated: 1000 },
  };

  const sampleServerInfo: ServerInfo = {
    version: "2.0.0",
    pid: 1234,
    hostname: "devbox",
    urls: ["http://127.0.0.1:4096"],
    paths: { tmp: "/tmp" },
  };

  const sampleModel: ModelInfo = {
    id: "claude-sonnet",
    providerID: "anthropic",
    name: "Claude Sonnet",
    status: "active",
    capabilities: {
      attachment: false,
      reasoning: true,
      temperature: true,
      toolcall: true,
      input: { text: true, audio: false, image: false, video: false, pdf: false },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 200000, output: 8192 },
  } as unknown as ModelInfo;

  const sampleAgent: AgentInfo = {
    id: "build",
    name: "build",
    mode: "primary",
  } as unknown as AgentInfo;

  const client = {
    server: {
      info: async (opts?: unknown) => {
        calls.push({ op: "server.info", input: undefined, options: opts });
        return sampleServerInfo;
      },
      pair: async (opts?: unknown) => {
        calls.push({ op: "server.pair", input: undefined, options: opts });
        return { code: "PAIR-1234", expires_in: 300 };
      },
      connect: async (input: unknown, opts?: unknown) => {
        calls.push({ op: "server.connect", input, options: opts });
        return { token: "tok_paired_secret" };
      },
    },
    session: {
      list: async (input?: unknown, opts?: unknown) => {
        calls.push({ op: "session.list", input, options: opts });
        return { data: [sampleSession], cursor: { previous: null, next: null } };
      },
      create: async (input?: unknown, opts?: unknown) => {
        calls.push({ op: "session.create", input, options: opts });
        return sampleSession;
      },
      get: async (input: unknown, opts?: unknown) => {
        calls.push({ op: "session.get", input, options: opts });
        return sampleSession;
      },
      remove: async (input: unknown, opts?: unknown) => {
        calls.push({ op: "session.remove", input, options: opts });
      },
      prompt: async (input: unknown, opts?: unknown) => {
        calls.push({ op: "session.prompt", input, options: opts });
        return {
          id: "msg_user_1",
          sessionID: "sess_1",
          time: { created: 1001 },
          type: "user",
          payload: { text: "hello" },
          delivery: "steer",
        };
      },
      interrupt: async (input: unknown, opts?: unknown) => {
        calls.push({ op: "session.interrupt", input, options: opts });
        return { interrupted: true };
      },
      switchModel: async (input: unknown, opts?: unknown) => {
        calls.push({ op: "session.switchModel", input, options: opts });
      },
      switchAgent: async (input: unknown, opts?: unknown) => {
        calls.push({ op: "session.switchAgent", input, options: opts });
      },
      form: {
        list: async (input: { sessionID: string }, opts?: unknown) => {
          calls.push({ op: "session.form.list", input, options: opts });
          return sessionFormsImpl();
        },
        reply: async (input: unknown, opts?: unknown) => {
          calls.push({ op: "session.form.reply", input, options: opts });
        },
        cancel: async (input: unknown, opts?: unknown) => {
          calls.push({ op: "session.form.cancel", input, options: opts });
        },
      },
    },
    message: {
      list: async (input: { sessionID: string; cursor?: string }, opts?: unknown) => {
        calls.push({ op: "message.list", input, options: opts });
        return messagesImpl(input);
      },
    },
    permission: {
      list: async (input: { sessionID: string }, opts?: unknown) => {
        calls.push({ op: "permission.list", input, options: opts });
        return sessionPermissionsImpl(input);
      },
      request: {
        list: async (input?: unknown, opts?: unknown) => {
          calls.push({ op: "permission.request.list", input, options: opts });
          return locationPermissionsImpl(input);
        },
      },
      reply: async (input: unknown, opts?: unknown) => {
        calls.push({ op: "permission.reply", input, options: opts });
      },
    },
    form: {
      list: async (input?: unknown, opts?: unknown) => {
        calls.push({ op: "form.list", input, options: opts });
        return locationFormsImpl(input);
      },
    },
    model: {
      list: async (input?: unknown, opts?: unknown) => {
        calls.push({ op: "model.list", input, options: opts });
        return { location: { directory: "/repo" }, data: [sampleModel] };
      },
      default: async (input?: unknown, opts?: unknown) => {
        calls.push({ op: "model.default", input, options: opts });
        return { location: { directory: "/repo" }, data: sampleModel };
      },
    },
    agent: {
      list: async (input?: unknown, opts?: unknown) => {
        calls.push({ op: "agent.list", input, options: opts });
        return { location: { directory: "/repo" }, data: [sampleAgent] };
      },
    },
    event: {
      subscribe: (options?: {
        types?: readonly string[];
        signal?: AbortSignal;
        onActivity?: () => void;
      }) => {
        calls.push({ op: "event.subscribe", input: options, options: undefined });
        return subscribeImpl(options);
      },
    },
  } as unknown as OpenCodeClient;

  return {
    client,
    calls,
    streams,
    setEventSubscribeImpl(fn) {
      subscribeImpl = fn;
    },
    setMessagesImpl(fn) {
      messagesImpl = fn;
    },
    setSessionPermissionsImpl(fn) {
      sessionPermissionsImpl = fn;
    },
    setLocationPermissionsImpl(fn) {
      locationPermissionsImpl = fn;
    },
    setSessionFormsImpl(fn) {
      sessionFormsImpl = fn;
    },
    setLocationFormsImpl(fn) {
      locationFormsImpl = fn;
    },
  };
}

function makeConnectedEvent(id = "ev_conn_1"): OpenCodeEvent {
  return {
    id,
    type: "server.connected",
    data: { stream: "v2" },
  };
}

function makeTextDeltaEvent(
  id: string,
  sessionID: string,
  assistantMessageID: string,
  ordinal: number,
  delta: string,
  created = 2000,
): OpenCodeEvent {
  return {
    id,
    created,
    type: "session.text.delta",
    data: {
      sessionID,
      assistantMessageID,
      ordinal,
      delta,
    },
  };
}

describe("client factory, wrappers, and pairing", () => {
  it("builds @opencode/client using resolveProfileHeaders and passes options cleanly", async () => {
    const profile: Profile = {
      kind: "reverse-proxy",
      baseUrl: "https://opencode.example.com",
      tokenRef: { kind: "bearer", env: "TEST_TOKEN" },
      headers: { "X-Device": "cardputer" },
    };

    let capturedOptions: ClientOptions | undefined;
    const mockFetch = (async () => new Response("{}")) as unknown as typeof globalThis.fetch;
    const harness = createMockOpenCodeClient();

    const rawClient = createOpenCodeClient({
      profile,
      env: { TEST_TOKEN: "secret-bearer-123" },
      fetch: mockFetch,
      headers: { "X-Extra": "1", Authorization: "Bearer should-not-override" },
      requireAuth: true,
      makeClient: (opts) => {
        capturedOptions = opts;
        return harness.client;
      },
    });

    assert.equal(rawClient, harness.client);
    assert.equal(capturedOptions?.baseUrl, "https://opencode.example.com");
    assert.equal(capturedOptions?.fetch, mockFetch);
    assert.deepEqual(capturedOptions?.headers, {
      "X-Device": "cardputer",
      Authorization: "Bearer secret-bearer-123",
      "X-Extra": "1",
    });
  });

  it("throws when requireAuth is true and tokenRef cannot be resolved", () => {
    const profile: Profile = {
      kind: "local",
      baseUrl: "http://127.0.0.1:4096",
      tokenRef: { kind: "basic", env: "MISSING_PW" },
    };

    assert.throws(
      () => createOpenCodeClient({ profile, env: {}, requireAuth: true }),
      /Missing basic credentials from env "MISSING_PW"/,
    );
  });

  it("wraps all required OpenCode v2 endpoints", async () => {
    const harness = createMockOpenCodeClient();
    const api = createOpenCardClient({ client: harness.client });

    await api.server.info();
    await api.server.pair();
    await api.server.connect({ code: "ABC" });
    await api.session.list();
    await api.session.create({ location: { directory: "/repo" }, title: "New" });
    await api.session.get({ sessionID: "sess_1" });
    await api.session.remove({ sessionID: "sess_1" });
    await api.session.prompt({ sessionID: "sess_1", text: "hi" });
    await api.session.interrupt({ sessionID: "sess_1" });
    await api.session.switchModel({
      sessionID: "sess_1",
      model: { id: "claude-sonnet", providerID: "anthropic" },
    });
    await api.session.switchAgent({ sessionID: "sess_1", agent: "build" });
    await api.message.list({ sessionID: "sess_1" });
    await api.permission.list({ sessionID: "sess_1" });
    await api.permission.request.list();
    await api.permission.reply({ sessionID: "sess_1", requestID: "perm_1", decision: "once" });
    await api.session.form.list({ sessionID: "sess_1" });
    await api.form.list();
    await api.session.form.reply({
      sessionID: "sess_1",
      formID: "form_1",
      answer: { ok: true },
    });
    await api.session.form.cancel({ sessionID: "sess_1", formID: "form_1" });
    await api.model.list();
    await api.model.default();
    await api.agent.list();

    const ops = harness.calls.map((c) => c.op);
    assert.deepEqual(ops, [
      "server.info",
      "server.pair",
      "server.connect",
      "session.list",
      "session.create",
      "session.get",
      "session.remove",
      "session.prompt",
      "session.interrupt",
      "session.switchModel",
      "session.switchAgent",
      "message.list",
      "permission.list",
      "permission.request.list",
      "permission.reply",
      "session.form.list",
      "form.list",
      "session.form.reply",
      "session.form.cancel",
      "model.list",
      "model.default",
      "agent.list",
    ]);
  });

  it("redeems pairing code and writes token to 0o600 token file without storing raw secrets in profiles.json", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opencard-pair-"));
    try {
      const harness = createMockOpenCodeClient();
      const tokenFile = path.join(tmpDir, "secrets", "tunnel.token");
      const result = await pairAndConnect({
        client: harness.client,
        tokenFile,
      });

      assert.equal(result.code, "PAIR-1234");
      assert.equal(result.expiresIn, 300);
      assert.equal(result.token, "tok_paired_secret");
      assert.equal(result.tokenFile, tokenFile);
      assert.deepEqual(result.tokenRef, { kind: "basic", username: "opencode", file: tokenFile });

      const stat = fs.statSync(tokenFile);
      assert.equal(stat.mode & 0o777, TOKEN_FILE_MODE);
      assert.equal(fs.readFileSync(tokenFile, "utf8").trim(), "tok_paired_secret");

      const profilesPath = path.join(tmpDir, "profiles.json");
      saveProfiles(
        {
          defaultProfile: "opentunnel",
          profiles: {
            opentunnel: {
              kind: "opentunnel",
              baseUrl: "https://example.opentunnel.xyz",
              tokenRef: result.tokenRef,
            },
          },
        },
        profilesPath,
      );

      const savedJson = fs.readFileSync(profilesPath, "utf8");
      assert.equal(savedJson.includes("tok_paired_secret"), false);
      assert.equal(savedJson.includes(tokenFile), true);

      const standalone = await redeemPairingCode({
        client: harness.client,
        code: "MANUAL-999",
      });
      assert.equal(standalone.token, "tok_paired_secret");
      assert.equal(standalone.tokenRef, undefined);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("reconnect / resync engine", () => {
  it("subscribes to events BEFORE fetching snapshot and treats server.connected as resync marker without idle polling", async () => {
    const harness = createMockOpenCodeClient();
    const order: string[] = [];

    const stream = new MockEventStream();
    harness.setEventSubscribeImpl((opts) => {
      order.push("subscribe:call");
      const inner = stream.iterable(opts?.signal);
      return {
        [Symbol.asyncIterator]() {
          order.push("subscribe:open");
          return inner[Symbol.asyncIterator]();
        },
      };
    });

    harness.setMessagesImpl(async () => {
      order.push("snapshot:message.list");
      return {
        data: [
          {
            id: "msg_u1",
            type: "user",
            text: "hi",
            time: { created: 100 },
          },
        ],
        cursor: { previous: null, next: null },
      };
    });

    const api = createOpenCardClient({ client: harness.client });
    const sync = api.syncSession({ sessionID: "sess_1" });
    sync.start();

    // Give microtasks a turn: subscribe must be open, but snapshot MUST NOT run until server.connected.
    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual(order, ["subscribe:call", "subscribe:open"]);

    stream.push(makeConnectedEvent("ev_conn_1"));
    const state = await sync.waitForConnected();

    assert.equal(state.connectionPhase, "connected");
    assert.equal(state.messages.length, 1);
    assert.equal(order[0], "subscribe:call");
    assert.equal(order[1], "subscribe:open");
    assert.equal(order[2], "snapshot:message.list");

    // Idle wait must never poll message.list again.
    await new Promise((r) => setTimeout(r, 30));
    const messageListCalls = harness.calls.filter((c) => c.op === "message.list");
    assert.equal(messageListCalls.length, 1);

    await sync.stop();
  });

  it("buffers live events arriving during snapshot fetch and applies them after snapshot in order", async () => {
    const harness = createMockOpenCodeClient();
    const snapshotGate = createDeferred<{
      data: SessionMessageInfo[];
      cursor: { previous: null; next: null };
    }>();

    harness.setMessagesImpl(() => snapshotGate.promise);

    const api = createOpenCardClient({ client: harness.client });
    const sync = api.syncSession({ sessionID: "sess_1" });
    sync.start();

    await new Promise((r) => setTimeout(r, 5));
    const stream = harness.streams[0]!;
    stream.push(makeConnectedEvent("ev_conn_1"));
    await new Promise((r) => setTimeout(r, 5));

    assert.equal(sync.getState().connectionPhase, "resyncing");

    // Live events arrive WHILE snapshot fetch is still pending.
    stream.push(makeTextDeltaEvent("ev_d1", "sess_1", "msg_a1", 0, " world"));
    stream.push({
      id: "ev_tool_1",
      created: 2001,
      type: "session.tool.input.started",
      data: {
        sessionID: "sess_1",
        assistantMessageID: "msg_a1",
        id: "tool_1",
        name: "bash",
      },
    } as OpenCodeEvent);
    stream.push(makeTextDeltaEvent("ev_d2", "sess_1", "msg_a1", 1, "Done"));

    // Resolve snapshot containing initial assistant text before those buffered deltas.
    snapshotGate.resolve({
      data: [
        {
          id: "msg_a1",
          type: "assistant",
          agent: "build",
          model: { id: "claude-sonnet", providerID: "anthropic" },
          content: [{ type: "text", text: "Hello" }],
          time: { created: 1500 },
        },
      ],
      cursor: { previous: null, next: null },
    });

    const connected = await sync.waitForConnected();
    assert.equal(connected.messages.length, 1);
    const assistant = connected.messages[0]!;
    assert.equal(assistant.type, "assistant");
    assert.deepEqual(assistant.content, [
      { type: "text", text: "Hello world" },
      {
        type: "tool",
        id: "tool_1",
        name: "bash",
        time: { created: 2001 },
        state: { status: "streaming", input: "" },
      },
      { type: "text", text: "Done" },
    ]);

    await sync.stop();
  });

  it("dedupes messages by id and merges buffered session.text.delta without duplicating text already in snapshot", async () => {
    const harness = createMockOpenCodeClient();
    const snapshotGate = createDeferred<{
      data: SessionMessageInfo[];
      cursor: { previous: null; next: null };
    }>();
    harness.setMessagesImpl(() => snapshotGate.promise);

    const api = createOpenCardClient({ client: harness.client });
    const sync = api.syncSession({ sessionID: "sess_1" });
    sync.start();

    await new Promise((r) => setTimeout(r, 5));
    const stream = harness.streams[0]!;
    stream.push(makeConnectedEvent("ev_conn_1"));
    await new Promise((r) => setTimeout(r, 5));

    // Buffered events overlap with snapshot:
    // - user message msg_u1 is already in snapshot
    // - text.started for msg_a1 ordinal 0 is already in snapshot
    // - deltas "Hello" + " world" are already in snapshot text "Hello world"
    // - delta "!" is new after snapshot
    // - duplicate event id ev_d3 is sent twice
    stream.push({
      id: "ev_inbox_1",
      created: 1000,
      type: "session.inbox.enqueued",
      durable: { aggregateID: "sess_1", seq: 1, version: 1 },
      data: {
        sessionID: "sess_1",
        inboxID: "msg_u1",
        item: { type: "user", payload: { text: "prompt" }, delivery: "steer" },
      },
    } as OpenCodeEvent);
    stream.push({
      id: "ev_ts_1",
      created: 1500,
      type: "session.text.started",
      durable: { aggregateID: "sess_1", seq: 2, version: 1 },
      data: { sessionID: "sess_1", assistantMessageID: "msg_a1", ordinal: 0 },
    } as OpenCodeEvent);
    stream.push(makeTextDeltaEvent("ev_d1", "sess_1", "msg_a1", 0, "Hello"));
    stream.push(makeTextDeltaEvent("ev_d2", "sess_1", "msg_a1", 0, " world"));
    stream.push(makeTextDeltaEvent("ev_d3", "sess_1", "msg_a1", 0, "!"));
    stream.push(makeTextDeltaEvent("ev_d3", "sess_1", "msg_a1", 0, "!"));

    // Allow the async event iterator to pull and buffer all in-flight events before snapshot resolves.
    await new Promise((r) => setTimeout(r, 5));

    snapshotGate.resolve({
      data: [
        { id: "msg_u1", type: "user", text: "prompt", time: { created: 1000 } },
        { id: "msg_u1", type: "user", text: "prompt", time: { created: 1000 } },
        {
          id: "msg_a1",
          type: "assistant",
          agent: "build",
          model: { id: "claude-sonnet", providerID: "anthropic" },
          content: [{ type: "text", text: "Hello world" }],
          time: { created: 1500 },
        },
      ],
      cursor: { previous: null, next: null },
    });

    const state = await sync.waitForConnected();
    assert.equal(state.messages.length, 2);
    assert.equal(state.messages[0]?.id, "msg_u1");
    assert.equal(state.messages[1]?.type, "assistant");
    if (state.messages[1]?.type === "assistant") {
      assert.equal(state.messages[1].content.length, 1);
      assert.deepEqual(state.messages[1].content[0], {
        type: "text",
        text: "Hello world!",
      });
    }

    // Also verify helper dedupeMessagesById directly keeps latest copy in order.
    const deduped = dedupeMessagesById([
      { id: "m1", type: "user", text: "old", time: { created: 1 } },
      { id: "m2", type: "user", text: "two", time: { created: 2 } },
      { id: "m1", type: "user", text: "new", time: { created: 3 } },
    ]);
    assert.equal(deduped.length, 2);
    assert.equal((deduped[0] as { text: string }).text, "new");

    await sync.stop();
  });

  it("re-lists missed pending permissions and forms on reconnect and dedupes across session + location endpoints", async () => {
    const harness = createMockOpenCodeClient();
    let reconnectPhase = 1;

    const perm1: PermissionRequest = {
      id: "perm_1",
      sessionID: "sess_1",
      action: "bash",
      resources: ["rm -rf /tmp/demo"],
    };
    const permOtherSession: PermissionRequest = {
      id: "perm_other",
      sessionID: "sess_other",
      action: "bash",
      resources: ["ls"],
    };
    const form1: FormInfo = {
      id: "form_1",
      sessionID: "sess_1",
      title: "Select target",
      fields: [{ key: "target", type: "string", title: "Target" }] as unknown as FormInfo["fields"],
    };

    harness.setSessionPermissionsImpl(async () => (reconnectPhase === 1 ? [] : [perm1]));
    harness.setLocationPermissionsImpl(async () => ({
      location: { directory: "/repo" },
      data: reconnectPhase === 1 ? [permOtherSession] : [perm1, permOtherSession],
    }));
    harness.setSessionFormsImpl(async () => []);
    harness.setLocationFormsImpl(async () => ({
      location: { directory: "/repo" },
      data: reconnectPhase === 1 ? [] : [form1],
    }));

    const sleepCalls: number[] = [];
    const api = createOpenCardClient({ client: harness.client });
    const sync = api.syncSession({
      sessionID: "sess_1",
      backoff: { initialDelayMs: 5, maxDelayMs: 20, jitter: 0 },
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
    });
    sync.start();

    await new Promise((r) => setTimeout(r, 5));
    harness.streams[0]!.push(makeConnectedEvent("ev_conn_1"));
    const firstState = await sync.waitForConnected();
    assert.equal(firstState.pendingPermissions.length, 0);
    assert.equal(firstState.pendingForms.length, 0);

    // Server emits permission/form while client is disconnected, so SSE misses them.
    reconnectPhase = 2;
    harness.streams[0]!.fail(new ClientError("Transport", { detail: "tunnel dropped" }));

    // Wait for stream 2 to open, then emit server.connected.
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(harness.streams.length, 2);
    harness.streams[1]!.push(makeConnectedEvent("ev_conn_2"));

    // Wait for resync to finish.
    await new Promise((r) => setTimeout(r, 15));
    const resyncedState = sync.getState();
    assert.equal(resyncedState.connectionPhase, "connected");
    assert.deepEqual(resyncedState.pendingPermissions, [perm1]);
    assert.deepEqual(resyncedState.pendingForms, [form1]);

    // Live reply events clear them cleanly.
    harness.streams[1]!.push({
      id: "ev_perm_reply",
      created: 3000,
      type: "permission.replied",
      data: { sessionID: "sess_1", requestID: "perm_1", reply: "once" },
    } as OpenCodeEvent);
    harness.streams[1]!.push({
      id: "ev_form_reply",
      created: 3001,
      type: "form.replied",
      data: { id: "form_1", sessionID: "sess_1", answer: { target: "pi" } },
    } as OpenCodeEvent);

    await new Promise((r) => setTimeout(r, 10));
    assert.equal(sync.getState().pendingPermissions.length, 0);
    assert.equal(sync.getState().pendingForms.length, 0);
    assert.deepEqual(sleepCalls, [5]);

    await sync.stop();
  });

  it("handles stream drops with exponential backoff and stops cleanly on AbortController/stop", async () => {
    // Verify deterministic exponential backoff calculation first.
    assert.equal(computeBackoffDelay(1, { initialDelayMs: 100, factor: 2, maxDelayMs: 500, jitter: 0 }), 100);
    assert.equal(computeBackoffDelay(2, { initialDelayMs: 100, factor: 2, maxDelayMs: 500, jitter: 0 }), 200);
    assert.equal(computeBackoffDelay(3, { initialDelayMs: 100, factor: 2, maxDelayMs: 500, jitter: 0 }), 400);
    assert.equal(computeBackoffDelay(4, { initialDelayMs: 100, factor: 2, maxDelayMs: 500, jitter: 0 }), 500);

    const harness = createMockOpenCodeClient();
    const recordedDelays: number[] = [];
    const errors: Array<{ attempt: number; message: string }> = [];
    const phases: SessionSyncState["connectionPhase"][] = [];

    const api = createOpenCardClient({ client: harness.client });
    const sync = api.syncSession({
      sessionID: "sess_1",
      backoff: { initialDelayMs: 10, maxDelayMs: 30, factor: 2, jitter: 0 },
      sleep: async (ms, signal) => {
        recordedDelays.push(ms);
        if (signal.aborted) return;
        await new Promise<void>((resolve) => {
          const onAbort = () => resolve();
          signal.addEventListener("abort", onAbort, { once: true });
          setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve();
          }, 1);
        });
      },
      onError: (err, attempt) => {
        errors.push({
          attempt,
          message: err instanceof Error ? err.message : String(err),
        });
      },
    });

    sync.subscribe((state) => {
      if (phases[phases.length - 1] !== state.connectionPhase) {
        phases.push(state.connectionPhase);
      }
    });

    sync.start();
    await new Promise((r) => setTimeout(r, 5));

    // Attempt 1 drops with Transport error -> delay 10ms.
    harness.streams[0]!.fail(new ClientError("Transport", { detail: "EOF" }));
    await new Promise((r) => setTimeout(r, 15));

    // Attempt 2 drops cleanly (unexpected close) -> delay 20ms.
    assert.equal(harness.streams.length, 2);
    harness.streams[1]!.close();
    await new Promise((r) => setTimeout(r, 15));

    // Attempt 3 drops with UnexpectedStatus -> delay 30ms (capped).
    assert.equal(harness.streams.length, 3);
    harness.streams[2]!.fail(new ClientError("UnexpectedStatus", { detail: "502" }));
    await new Promise((r) => setTimeout(r, 15));

    // Attempt 4 succeeds.
    assert.equal(harness.streams.length, 4);
    harness.streams[3]!.push(makeConnectedEvent("ev_conn_4"));
    const connectedState = await sync.waitForConnected();

    assert.equal(connectedState.connectionPhase, "connected");
    assert.equal(connectedState.reconnectAttempt, 0);
    assert.equal(connectedState.lastError, undefined);
    assert.deepEqual(recordedDelays, [10, 20, 30]);
    assert.equal(errors.length, 3);
    assert.ok(phases.includes("reconnecting"));
    assert.ok(phases.includes("resyncing"));
    assert.equal(phases[phases.length - 1], "connected");

    // Stopping aborts cleanly and prevents further reconnects.
    await sync.stop();
    assert.equal(sync.getState().connectionPhase, "stopped");
    assert.equal(harness.streams.length, 4);
  });

  it("integrates end-to-end with real OpenCode.make over SSE fetch including mid-stream drop and resync", async () => {
    const encoder = new TextEncoder();
    const requestLog: string[] = [];
    let sseConnectionCount = 0;
    let stream1Controller: ReadableStreamDefaultController<Uint8Array> | undefined;

    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      requestLog.push(url.pathname);

      if (url.pathname === "/api/event") {
        sseConnectionCount += 1;
        const connNum = sseConnectionCount;
        const signal = init?.signal;
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            const onAbort = () => {
              try {
                controller.error(new DOMException("Aborted", "AbortError"));
              } catch {
                // Ignore if already closed.
              }
            };
            if (signal?.aborted) {
              onAbort();
              return;
            }
            signal?.addEventListener("abort", onAbort, { once: true });

            if (connNum === 1) {
              stream1Controller = controller;
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify(makeConnectedEvent("sse_conn_1"))}\n\n`,
                ),
              );
            } else {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify(makeConnectedEvent("sse_conn_2"))}\n\n`,
                ),
              );
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify(
                    makeTextDeltaEvent("sse_d_dup", "sess_1", "msg_a1", 0, " world"),
                  )}\n\n`,
                ),
              );
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify(
                    makeTextDeltaEvent("sse_d_new", "sess_1", "msg_a1", 0, "!"),
                  )}\n\n`,
                ),
              );
            }
          },
        });
        return new Response(body, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }

      if (url.pathname === "/api/session/sess_1/message") {
        const messages: SessionMessageInfo[] =
          sseConnectionCount === 1
            ? [
                {
                  id: "msg_a1",
                  type: "assistant",
                  agent: "build",
                  model: { id: "claude-sonnet", providerID: "anthropic" },
                  content: [{ type: "text", text: "Hello" }],
                  time: { created: 1000 },
                },
              ]
            : [
                {
                  id: "msg_a1",
                  type: "assistant",
                  agent: "build",
                  model: { id: "claude-sonnet", providerID: "anthropic" },
                  content: [{ type: "text", text: "Hello world" }],
                  time: { created: 1000 },
                },
              ];
        return new Response(
          JSON.stringify({ data: messages, cursor: { previous: null, next: null } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (url.pathname === "/api/session/sess_1/permission" || url.pathname === "/api/session/sess_1/form") {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      if (url.pathname === "/api/permission/request" || url.pathname === "/api/form") {
        return new Response(
          JSON.stringify({ location: { directory: "/repo" }, data: [] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof globalThis.fetch;

    const api = createOpenCardClient({
      profile: {
        kind: "tailscale",
        baseUrl: "http://100.64.0.10:49374",
        tokenRef: { kind: "bearer", env: "TS_TOKEN" },
      },
      env: { TS_TOKEN: "tok_live_test" },
      fetch: mockFetch,
    });

    const sync = api.syncSession({
      sessionID: "sess_1",
      backoff: { initialDelayMs: 5, maxDelayMs: 10, jitter: 0 },
    });
    sync.start();

    const first = await sync.waitForConnected();
    assert.equal(first.messages.length, 1);
    assert.equal(requestLog[0], "/api/event");

    // Drop stream 1 mid-run and wait for stream 2 to resync + apply live delta without duplicating " world".
    stream1Controller?.close();
    await new Promise((r) => setTimeout(r, 40));

    const after = sync.getState();
    assert.equal(after.connectionPhase, "connected");
    assert.equal(sseConnectionCount, 2);
    const assistant = after.messages[0];
    assert.equal(assistant?.type, "assistant");
    if (assistant?.type === "assistant") {
      assert.deepEqual(assistant.content, [{ type: "text", text: "Hello world!" }]);
    }

    await sync.stop();
  });
});
