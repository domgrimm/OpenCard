import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type {
  AgentInfo,
  FormInfo,
  ModelInfo,
  OpenCodeClient,
  OpenCodeEvent,
  PermissionReplyInput,
  PermissionRequest,
  SessionFormCancelInput,
  SessionFormReplyInput,
  SessionInfo,
  SessionInterruptInput,
  SessionPromptInput,
  SessionSwitchAgentInput,
  SessionSwitchModelInput,
} from '@opencode/client';
import type {
  OpenCardClient,
  SessionSnapshot,
  SessionSync,
  SessionSyncListener,
  SessionSyncOptions,
  SessionSyncState,
} from './client.ts';
import {
  connectProfileClient,
  createOpenCardApp,
  mapSnapshotToUiState,
  mapSessionSyncToChatState,
  parseArgs,
  runCli,
  type SignalTargetLike,
  type StdinStreamLike,
  type StdoutStreamLike,
} from './main.ts';
import {
  createDefaultProfilesConfig,
  loadProfiles,
  saveProfiles,
} from './profiles.ts';
import { stripAnsi, visibleLength } from './ui/renderer.ts';
import type { UiState } from './ui/types.ts';

class FakeStdin extends EventEmitter implements StdinStreamLike {
  readonly isTTY: boolean;
  readonly rawModeHistory: boolean[] = [];
  resumed = false;
  paused = false;

  constructor(isTTY = true) {
    super();
    this.isTTY = isTTY;
  }

  setRawMode(mode: boolean): void {
    this.rawModeHistory.push(mode);
  }

  resume(): void {
    this.resumed = true;
  }

  pause(): void {
    this.paused = true;
  }

  pushBytes(chunk: string | Uint8Array): void {
    this.emit('data', chunk);
  }
}

class FakeStdout extends EventEmitter implements StdoutStreamLike {
  readonly isTTY = true;
  columns: number;
  rows: number;
  readonly chunks: string[] = [];

  constructor(columns = 40, rows = 13) {
    super();
    this.columns = columns;
    this.rows = rows;
  }

  write(chunk: string): boolean {
    this.chunks.push(chunk);
    return true;
  }

  resize(columns: number, rows: number): void {
    this.columns = columns;
    this.rows = rows;
    this.emit('resize');
  }
}

class FakeSignalTarget extends EventEmitter implements SignalTargetLike {}

class MockSessionSync {
  readonly options: SessionSyncOptions;
  private state: SessionSyncState;
  private readonly listeners = new Set<SessionSyncListener>();
  started = false;
  stopped = false;
  private resolveDone!: () => void;
  readonly done: Promise<void>;

  constructor(options: SessionSyncOptions, initial?: Partial<SessionSyncState>) {
    this.options = options;
    this.done = new Promise<void>((resolve) => {
      this.resolveDone = resolve;
    });
    this.state = {
      sessionID: options.sessionID,
      connectionPhase: 'idle',
      reconnectAttempt: 0,
      messages: [],
      pendingPermissions: [],
      pendingForms: [],
      status: { type: 'idle' },
      ...initial,
    };
  }

  readonly api: SessionSync = {
    done: new Promise<void>((resolve) => {
      // Forwarded via getter below if needed; keep reference synced on stop.
      queueMicrotask(() => {
        void this.done.then(resolve);
      });
    }),
    start: () => {
      this.started = true;
      this.emitState({ connectionPhase: 'connected' });
    },
    stop: async () => {
      if (this.stopped) return;
      this.stopped = true;
      this.state = { ...this.state, connectionPhase: 'stopped' };
      this.resolveDone();
    },
    waitForConnected: async () => this.state,
    getState: () => this.state,
    subscribe: (listener) => {
      this.listeners.add(listener);
      return () => {
        this.listeners.delete(listener);
      };
    },
  };

  emitState(patch: Partial<SessionSyncState>, event?: OpenCodeEvent): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      listener(this.state, event);
    }
  }
}

function makeSession(id: string, title: string, updated = 1_700_000_000_000): SessionInfo {
  return {
    id,
    projectID: 'proj-1',
    cost: 0,
    tokens: {
      input: 100,
      output: 50,
      reasoning: 0,
      cache: { read: 0, write: 0 },
    },
    time: { created: updated - 10_000, updated },
    title,
    location: {
      directory: '/work/opencard',
    },
  };
}

function makeModel(providerID: string, modelID: string, name: string): ModelInfo {
  return {
    id: `${providerID}/${modelID}`,
    modelID,
    providerID,
    name,
    capabilities: {
      reasoning: true,
      attachment: false,
      temperature: true,
      toolcall: true,
      input: { text: true, audio: false, image: false, video: false, pdf: false },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
      interleaved: false,
    },
    variants: [],
    time: { released: 0 },
    cost: [],
    status: 'active',
    enabled: true,
    limit: { context: 200_000, output: 8_192 },
  };
}

function makeAgent(id: string, name: string, description?: string): AgentInfo {
  return {
    id,
    name,
    ...(description ? { description } : {}),
    mode: 'primary',
    hidden: false,
    request: {},
    permissions: [],
  };
}

function createMockClient(config?: {
  sessions?: SessionInfo[];
  models?: ModelInfo[];
  defaultModel?: ModelInfo | null;
  agents?: AgentInfo[];
}) {
  const sessions = [...(config?.sessions ?? [makeSession('sess-1', 'First Session')])];
  const models = config?.models ?? [
    makeModel('anthropic', 'claude-sonnet-4', 'Claude Sonnet 4'),
    makeModel('openai', 'gpt-5-codex', 'GPT-5 Codex'),
  ];
  const defaultModel = config?.defaultModel === undefined ? models[0] ?? null : config.defaultModel;
  const agents = config?.agents ?? [
    makeAgent('build', 'build', 'Default builder'),
    makeAgent('plan', 'plan', 'Read-only planner'),
  ];

  const syncs: MockSessionSync[] = [];
  const calls = {
    serverInfo: 0,
    prompts: [] as SessionPromptInput[],
    interrupts: [] as SessionInterruptInput[],
    creates: [] as Array<{ directory?: string }>,
    permissionReplies: [] as PermissionReplyInput[],
    formReplies: [] as SessionFormReplyInput[],
    formCancels: [] as SessionFormCancelInput[],
    switchModels: [] as SessionSwitchModelInput[],
    switchAgents: [] as SessionSwitchAgentInput[],
  };

  const client: OpenCardClient = {
    raw: {} as OpenCodeClient,
    server: {
      info: async () => {
        calls.serverInfo += 1;
        return {
          version: '2.4.3',
          pid: 1234,
          urls: ['http://127.0.0.1:4096'],
          paths: { tmp: '/tmp' },
        };
      },
      pair: async () => ({ code: '999999', expires_in: 300 }),
      connect: async () => ({ token: 'tok-mock' }),
    },
    session: {
      list: async () => ({ data: sessions, cursor: {} }),
      create: async (input) => {
        calls.creates.push({ directory: input?.location?.directory });
        const created = makeSession(`sess-${sessions.length + 1}`, 'New Session');
        sessions.unshift(created);
        return created;
      },
      get: async ({ sessionID }) => {
        const found = sessions.find((s) => s.id === sessionID);
        if (!found) throw new Error(`Not found: ${sessionID}`);
        return found;
      },
      remove: async () => {},
      prompt: async (input) => {
        calls.prompts.push(input);
        return {
          id: `inbox-${calls.prompts.length}`,
          sessionID: input.sessionID,
          time: { created: Date.now() },
          type: 'user',
          payload: { text: input.text },
          delivery: 'steer',
        };
      },
      interrupt: async (input) => {
        calls.interrupts.push(input);
        return { interrupted: true };
      },
      switchModel: async (input) => {
        calls.switchModels.push(input);
      },
      switchAgent: async (input) => {
        calls.switchAgents.push(input);
      },
      form: {
        list: async () => [],
        reply: async (input) => {
          calls.formReplies.push(input);
        },
        cancel: async (input) => {
          calls.formCancels.push(input);
        },
      },
    },
    message: {
      list: async () => ({ data: [], cursor: {} }),
    },
    permission: {
      list: async () => [],
      request: { list: async () => ({ location: { directory: '/work' }, data: [] }) },
      reply: async (input) => {
        calls.permissionReplies.push(input);
      },
    },
    form: {
      list: async () => ({ location: { directory: '/work' }, data: [] }),
    },
    model: {
      list: async () => ({
        location: { directory: '/work' },
        data: models,
      }),
      default: async () => ({
        location: { directory: '/work' },
        data: defaultModel,
      }),
    },
    agent: {
      list: async () => ({
        location: { directory: '/work' },
        data: agents,
      }),
    },
    event: {
      subscribe: async function* () {},
    },
    fetchSessionSnapshot: async () => ({ messages: [], permissions: [], forms: [] }),
    syncSession: (syncOptions) => {
      const mock = new MockSessionSync(syncOptions);
      syncs.push(mock);
      return mock.api;
    },
  };

  return { client, calls, syncs, sessions };
}

function makeBaseUiState(): UiState {
  return {
    view: 'sessions',
    connection: 'disconnected',
    profileName: 'local',
    sessions: {
      profileName: 'local',
      items: [],
      selectedIndex: 0,
      scrollOffset: 0,
    },
    chat: {
      messages: [],
      streamingText: '',
      activeTools: [],
      scrollOffset: 0,
      input: { text: '', cursor: 0 },
      status: { type: 'idle' },
    },
    picker: null,
    permission: null,
    form: null,
  };
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('main CLI arg parsing and pairing', () => {
  it('parses CLI flags and env defaults cleanly', () => {
    const parsed = parseArgs(
      [
        '--profile',
        'tailscale',
        '--profiles=./custom.json',
        '--dir',
        'sub/repo',
        '--session',
        'sess-42',
        '--pair-code=123456',
        '--token-file',
        '~/.config/opencard/ts.token',
      ],
      { OPENCARD_PROFILE: 'ignored', OPENCARD_PROFILES: './env.json' },
      '/tmp/workspace',
    );

    assert.equal(parsed.profile, 'tailscale');
    assert.equal(parsed.profilesPath, './custom.json');
    assert.equal(parsed.dir, '/tmp/workspace/sub/repo');
    assert.equal(parsed.sessionID, 'sess-42');
    assert.equal(parsed.pairCode, '123456');
    assert.equal(parsed.tokenFile, '~/.config/opencard/ts.token');
    assert.equal(parsed.help, false);

    const fromEnv = parseArgs(
      [],
      { OPENCARD_PROFILE: 'ssh-tunnel', OPENCARD_PROFILES: '/etc/opencard.json' },
      '/work',
    );
    assert.equal(fromEnv.profile, 'ssh-tunnel');
    assert.equal(fromEnv.profilesPath, '/etc/opencard.json');
    assert.equal(fromEnv.dir, '/work');

    const helpArgs = parseArgs(['-h'], {}, '/work');
    assert.equal(helpArgs.help, true);

    assert.throws(() => parseArgs(['--unknown'], {}, '/work'), /Unknown argument/);
    assert.throws(() => parseArgs(['--profile'], {}, '/work'), /Missing value/);
  });

  it('prints help text cleanly in runCli without connecting', async () => {
    const stdout = new FakeStdout();
    const stdin = new FakeStdin();
    const code = await runCli(['--help'], { stdin, stdout });
    assert.equal(code, 0);
    assert.match(stdout.chunks.join(''), /Usage:/);
    assert.match(stdout.chunks.join(''), /--pair-code/);
  });

  it('redeems pairing code into 0o600 token file without storing raw secrets in profiles.json', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencard-main-pair-'));
    try {
      const profilesPath = path.join(tmpDir, 'profiles.json');
      const tokenFile = path.join(tmpDir, 'opentunnel.token');
      const cfg = createDefaultProfilesConfig();
      cfg.profiles.opentunnel = {
        kind: 'opentunnel',
        baseUrl: 'https://tunnel.example.test',
        tokenRef: { kind: 'bearer', env: 'OPENCODE_TUNNEL_TOKEN' },
      };
      saveProfiles(cfg, { path: profilesPath });

      const fakeRawClient = {
        server: {
          connect: async (input: { code: string }) => {
            assert.equal(input.code, 'PAIR-777');
            return { token: 'super-secret-bearer-token' };
          },
        },
      } as unknown as OpenCodeClient;

      let capturedHeaders: RequestInit['headers'] | undefined;
      const args = parseArgs(
        [
          '--profile',
          'opentunnel',
          '--profiles',
          profilesPath,
          '--pair-code',
          'PAIR-777',
          '--token-file',
          tokenFile,
        ],
        {},
        tmpDir,
      );

      const connected = await connectProfileClient({
        args,
        config: loadProfiles({ path: profilesPath }),
        cwd: tmpDir,
        homeDir: tmpDir,
        makeClient: (opts) => {
          capturedHeaders = opts.headers;
          return fakeRawClient;
        },
      });

      assert.equal(connected.profileName, 'opentunnel');
      assert.equal(
        new Headers(capturedHeaders).get('Authorization'),
        'Bearer super-secret-bearer-token',
      );
      assert.equal(fs.readFileSync(tokenFile, 'utf8').trim(), 'super-secret-bearer-token');
      assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);

      const savedRaw = fs.readFileSync(profilesPath, 'utf8');
      assert.equal(savedRaw.includes('super-secret-bearer-token'), false);
      const reloaded = loadProfiles({ path: profilesPath });
      assert.deepEqual(reloaded.profiles.opentunnel?.tokenRef, {
        kind: 'bearer',
        file: tokenFile,
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('snapshot and sync state to UiState mapping', () => {
  it('maps messages, reasoning, active/completed tools, usage, status, permissions, and forms', () => {
    const perm: PermissionRequest = {
      id: 'perm-1',
      sessionID: 'sess-1',
      action: 'bash',
      resources: ['npm test'],
      message: 'Run unit tests',
    };
    const form: FormInfo = {
      id: 'form-1',
      sessionID: 'sess-1',
      title: 'Confirm branch',
      fields: [{ key: 'confirm', type: 'boolean', title: 'Proceed?', default: true }],
    };

    const snapshot: SessionSnapshot = {
      messages: [
        {
          id: 'u1',
          type: 'user',
          text: 'Check repo status',
          time: { created: 1000 },
        },
        {
          id: 'a1',
          type: 'assistant',
          agent: 'build',
          model: { providerID: 'anthropic', id: 'claude-sonnet-4' },
          content: [
            { type: 'reasoning', text: 'Need to inspect git status' },
            { type: 'text', text: 'Running checks now.' },
            {
              type: 'tool',
              id: 't1',
              name: 'read_file',
              time: { created: 1001, ran: 1002, completed: 1003 },
              state: {
                status: 'completed',
                input: { path: 'src/main.ts' },
                content: [{ type: 'text', text: 'ok' }],
              },
            },
            {
              type: 'tool',
              id: 't2',
              name: 'bash',
              time: { created: 1004, ran: 1005 },
              state: {
                status: 'running',
                input: { command: 'node --test' },
                metadata: {},
              },
            },
          ],
          time: { created: 1001 },
          tokens: {
            input: 800,
            output: 200,
            reasoning: 50,
            cache: { read: 0, write: 0 },
          },
        },
      ],
      permissions: [perm],
      forms: [form],
    };

    const ui = mapSnapshotToUiState('sess-1', snapshot, makeBaseUiState(), {
      session: makeSession('sess-1', 'Test Session'),
    });

    assert.equal(ui.view, 'chat');
    assert.equal(ui.connection, 'connected');
    assert.equal(ui.chat.status.type, 'busy');
    assert.equal(ui.chat.modelLabel, 'anthropic/claude-sonnet-4');
    assert.equal(ui.chat.agentLabel, 'build');
    assert.equal(ui.chat.tokens?.input, 800);
    assert.equal(ui.chat.messages.length, 2);
    assert.equal(ui.chat.messages[1]?.streaming, true);
    assert.equal(ui.chat.messages[1]?.parts?.length, 4);
    assert.deepEqual(ui.chat.activeTools, [
      { id: 't2', name: 'bash', status: 'running', detail: 'node --test' },
    ]);
    assert.equal(ui.permission?.request.id, 'perm-1');
    assert.equal(ui.form?.form.id, 'form-1');

    // Sync update with usage & reconnecting preserves user prompt input and scrollOffset.
    const updatedChat = mapSessionSyncToChatState(
      {
        sessionID: 'sess-1',
        connectionPhase: 'reconnecting',
        reconnectAttempt: 1,
        messages: snapshot.messages,
        pendingPermissions: [],
        pendingForms: [],
        status: { type: 'idle' },
        usage: {
          cost: 0.02,
          tokens: {
            input: 1200,
            output: 400,
            reasoning: 100,
            cache: { read: 0, write: 0 },
          },
        },
      },
      {
        ...ui.chat,
        input: { text: 'draft', cursor: 5 },
        scrollOffset: 3,
      },
    );

    assert.equal(updatedChat.input.text, 'draft');
    assert.equal(updatedChat.scrollOffset, 3);
    assert.equal(updatedChat.tokens?.input, 1200);
    assert.equal(updatedChat.messages[1]?.streaming, false);
  });
});

describe('OpenCardApp end-to-end key action and lifecycle handling', () => {
  it('handles session open, prompt submit, streaming update, scroll, and Esc interrupt', async () => {
    const { client, calls, syncs } = createMockClient({
      sessions: [makeSession('sess-1', 'Cardputer Chat')],
    });
    const stdin = new FakeStdin(true);
    const stdout = new FakeStdout(40, 13);
    const signals = new FakeSignalTarget();

    const app = createOpenCardApp({
      client,
      profileName: 'ssh-tunnel',
      stdin,
      stdout,
      signalTarget: signals,
      escTimeoutMs: 10,
      attachProcessSignals: false,
    });

    await app.start();
    assert.equal(calls.serverInfo, 1);
    assert.deepEqual(stdin.rawModeHistory, [true]);
    assert.equal(app.getState().view, 'sessions');

    // Press Enter on first session -> opens chat view and starts SessionSync.
    stdin.pushBytes('\r');
    await flushMicrotasks();
    assert.equal(app.getState().view, 'chat');
    assert.equal(syncs.length, 1);
    assert.equal(syncs[0]?.started, true);

    // Type prompt with Alt+Enter newline and submit with Enter.
    stdin.pushBytes('hello\x1b\rworld\r');
    await flushMicrotasks();
    assert.equal(calls.prompts.length, 1);
    assert.deepEqual(calls.prompts[0], {
      sessionID: 'sess-1',
      text: 'hello\nworld',
    });
    assert.equal(app.getState().chat.input.text, '');

    // Emit streamed assistant lines and verify scrolling + 40x13 frame bounds.
    const longLines = Array.from({ length: 16 }, (_, idx) => `reply-line-${idx + 1}`).join('\n');
    syncs[0]!.emitState({
      connectionPhase: 'connected',
      status: { type: 'busy' },
      messages: [
        { id: 'u1', type: 'user', text: 'hello\nworld', time: { created: 1 } },
        {
          id: 'a1',
          type: 'assistant',
          agent: 'build',
          model: { providerID: 'anthropic', id: 'claude-sonnet-4' },
          content: [{ type: 'text', text: longLines }],
          time: { created: 2 },
        },
      ],
    });
    for (const line of app.getLastFrame()) {
      assert.ok(visibleLength(line) <= 40);
    }
    assert.match(app.getLastFrame().map(stripAnsi).join('\n'), /reply-line-16/);

    // Scroll up via PgUp (\x1b[5~) and down via PgDn (\x1b[6~).
    stdin.pushBytes('\x1b[5~\x1b[5~');
    await flushMicrotasks();
    assert.equal(app.getState().chat.scrollOffset, 2);
    stdin.pushBytes('\x1b[6~');
    await flushMicrotasks();
    assert.equal(app.getState().chat.scrollOffset, 1);

    // Send bare Esc and wait past escTimeoutMs -> interrupts session.
    stdin.pushBytes('\x1b');
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(calls.interrupts.length, 1);
    assert.deepEqual(calls.interrupts[0], { sessionID: 'sess-1' });

    // Resize terminal via stdout resize and verify frame re-renders to new width.
    stdout.resize(28, 10);
    assert.ok(app.getLastFrame().length <= 10);
    for (const line of app.getLastFrame()) {
      assert.ok(visibleLength(line) <= 28);
    }

    // Quit cleanly via Ctrl+D -> stops sync, restores raw mode, resolves done.
    stdin.pushBytes('\x04');
    await app.done;
    assert.equal(syncs[0]?.stopped, true);
    assert.deepEqual(stdin.rawModeHistory, [true, false]);
    assert.match(stdout.chunks[stdout.chunks.length - 1] ?? '', /\x1b\[\?1049l/);
  });

  it('handles permission reply, form reply/cancel, model/agent picker, and session switching', async () => {
    const s1 = makeSession('sess-1', 'Session One');
    const s2 = makeSession('sess-2', 'Session Two');
    const { client, calls, syncs } = createMockClient({
      sessions: [s1, s2],
    });
    const stdin = new FakeStdin(true);
    const stdout = new FakeStdout(40, 13);

    const app = createOpenCardApp({
      client,
      profileName: 'tailscale',
      initialSessionID: 'sess-1',
      dir: '/work/opencard',
      stdin,
      stdout,
      escTimeoutMs: 10,
      attachProcessSignals: false,
    });

    await app.start();
    assert.equal(app.getState().view, 'chat');
    assert.equal(syncs.length, 1);

    // 1. Permission prompt: approve ('y')
    const perm: PermissionRequest = {
      id: 'perm-1',
      sessionID: 'sess-1',
      action: 'bash',
      resources: ['ls -la'],
    };
    syncs[0]!.emitState({ pendingPermissions: [perm] });
    assert.equal(app.getState().permission?.request.id, 'perm-1');

    stdin.pushBytes('y');
    await flushMicrotasks();
    assert.deepEqual(calls.permissionReplies, [
      { sessionID: 'sess-1', requestID: 'perm-1', decision: 'once' },
    ]);
    assert.equal(app.getState().permission, null);

    // 2. Form prompt: submit boolean/text answer, then cancel a second form.
    const form1: FormInfo = {
      id: 'form-1',
      sessionID: 'sess-1',
      title: 'Target config',
      fields: [
        { key: 'confirm', type: 'boolean', title: 'Enable?', default: false },
        { key: 'host', type: 'string', title: 'Host', required: true },
      ],
    };
    syncs[0]!.emitState({ pendingForms: [form1] });
    assert.equal(app.getState().form?.form.id, 'form-1');

    // Toggle boolean to true ('y'), submit ('\r'), enter host 'node1', submit ('\r').
    stdin.pushBytes('y\rnode1\r');
    await flushMicrotasks();
    assert.deepEqual(calls.formReplies, [
      {
        sessionID: 'sess-1',
        formID: 'form-1',
        answer: { confirm: true, host: 'node1' },
      },
    ]);
    assert.equal(app.getState().form, null);

    const form2: FormInfo = {
      id: 'form-2',
      sessionID: 'sess-1',
      title: 'Cancel test',
      fields: [{ key: 'note', type: 'string', title: 'Note' }],
    };
    syncs[0]!.emitState({ pendingForms: [form2] });
    assert.equal(app.getState().form?.form.id, 'form-2');
    stdin.pushBytes('\x03'); // Ctrl+C -> interrupt -> cancels form
    await flushMicrotasks();
    assert.deepEqual(calls.formCancels, [
      { sessionID: 'sess-1', formID: 'form-2' },
    ]);
    assert.equal(app.getState().form, null);

    // 3. Model picker (Alt+m -> select option 2) & Agent picker (Alt+a -> select option 2).
    stdin.pushBytes('\x1bm');
    await flushMicrotasks();
    assert.equal(app.getState().picker?.kind, 'model');
    stdin.pushBytes('2');
    await flushMicrotasks();
    assert.equal(app.getState().picker, null);
    assert.deepEqual(calls.switchModels, [
      {
        sessionID: 'sess-1',
        model: { providerID: 'openai', id: 'gpt-5-codex' },
      },
    ]);
    assert.equal(app.getState().chat.modelLabel, 'openai/gpt-5-codex');

    stdin.pushBytes('\x1ba');
    await flushMicrotasks();
    assert.equal(app.getState().picker?.kind, 'agent');
    stdin.pushBytes('\x1b[B\r'); // Down + Enter -> 'plan'
    await flushMicrotasks();
    assert.deepEqual(calls.switchAgents, [{ sessionID: 'sess-1', agent: 'plan' }]);
    assert.equal(app.getState().chat.agentLabel, 'plan');

    // 4. Switch session via Ctrl+B -> Down -> Enter.
    stdin.pushBytes('\x02');
    await flushMicrotasks();
    assert.equal(app.getState().view, 'sessions');
    stdin.pushBytes('j\r');
    await flushMicrotasks();
    assert.equal(app.getState().view, 'chat');
    assert.equal(app.getState().chat.sessionId, 'sess-2');
    assert.equal(syncs[0]?.stopped, true);
    assert.equal(syncs.length, 2);
    assert.equal(syncs[1]?.options.sessionID, 'sess-2');

    // 5. Create new session via Ctrl+N -> uses configured --dir.
    stdin.pushBytes('\x0e');
    await flushMicrotasks();
    assert.deepEqual(calls.creates, [{ directory: '/work/opencard' }]);
    assert.equal(syncs.length, 3);
    assert.equal(app.getState().chat.sessionId, 'sess-3');

    await app.stop();
    await app.done;
  });
});
