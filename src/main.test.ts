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
  formatHelpText,
  mapSnapshotToUiState,
  mapSessionSyncToChatState,
  parseArgs,
  resolveCliDisplay,
  runCli,
  type SignalTargetLike,
  type StdinStreamLike,
  type StdoutStreamLike,
} from './main.ts';
import { createMemoryBackend } from './gui/backend.ts';
import type { PasteBridgeOptions } from './pastebridge.ts';
import { PixelCanvas } from './gui/canvas.ts';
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
    retryNow: () => {},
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
        '--display',
        'sdl',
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
      {
        OPENCARD_DISPLAY: 'tui',
        OPENCARD_PROFILE: 'ignored',
        OPENCARD_PROFILES: './env.json',
      },
      '/tmp/workspace',
    );

    assert.equal(parsed.display, 'sdl');
    assert.equal(parsed.profile, 'tailscale');
    assert.equal(parsed.profilesPath, './custom.json');
    assert.equal(parsed.dir, '/tmp/workspace/sub/repo');
    assert.equal(parsed.sessionID, 'sess-42');
    assert.equal(parsed.pairCode, '123456');
    assert.equal(parsed.tokenFile, '~/.config/opencard/ts.token');
    assert.equal(parsed.help, false);

    const fromEnv = parseArgs(
      [],
      {
        OPENCARD_DISPLAY: 'fb',
        OPENCARD_PROFILE: 'ssh-tunnel',
        OPENCARD_PROFILES: '/etc/opencard.json',
      },
      '/work',
    );
    assert.equal(fromEnv.display, 'fb');
    assert.equal(fromEnv.profile, 'ssh-tunnel');
    assert.equal(fromEnv.profilesPath, '/etc/opencard.json');
    assert.equal(fromEnv.dir, '/work');

    const defaultDisplay = parseArgs([], {}, '/work');
    assert.equal(defaultDisplay.display, 'auto');

    const helpArgs = parseArgs(['-h'], {}, '/work');
    assert.equal(helpArgs.help, true);

    assert.throws(() => parseArgs(['--display', 'bogus'], {}, '/work'), /Invalid --display/);
    assert.throws(() => parseArgs(['--unknown'], {}, '/work'), /Unknown argument/);
    assert.throws(() => parseArgs(['--profile'], {}, '/work'), /Missing value/);
  });

  it('prints help text cleanly in runCli without connecting', async () => {
    const stdout = new FakeStdout();
    const stdin = new FakeStdin();
    const code = await runCli(['--help'], { stdin, stdout });
    assert.equal(code, 0);
    const out = stdout.chunks.join('');
    assert.match(out, /Usage:/);
    assert.match(out, /--display/);
    assert.match(out, /OPENCARD_DISPLAY/);
    assert.match(out, /--pair-code/);
    assert.equal(out, formatHelpText());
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
        `Basic ${Buffer.from('opencode:super-secret-bearer-token').toString('base64')}`,
      );
      assert.equal(fs.readFileSync(tokenFile, 'utf8').trim(), 'super-secret-bearer-token');
      assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);

      const savedRaw = fs.readFileSync(profilesPath, 'utf8');
      assert.equal(savedRaw.includes('super-secret-bearer-token'), false);
      const reloaded = loadProfiles({ path: profilesPath });
      assert.deepEqual(reloaded.profiles.opentunnel?.tokenRef, {
        kind: 'basic',
        username: 'opencode',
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
    stdin.pushBytes('\x1b2'); // Alt+2: bare digits type into the picker filter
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

function createRawClientSpy(options?: {
  serverInfoError?: Error;
  sessions?: SessionInfo[];
  models?: ModelInfo[];
  agents?: AgentInfo[];
  pairToken?: string;
  pairError?: Error;
}) {
  const captured: Array<{ baseUrl?: string; headers?: Record<string, string> }> = [];
  const calls = {
    serverInfo: 0,
    serverConnect: [] as Array<{ code: string }>,
    sessionList: 0,
    prompts: [] as SessionPromptInput[],
  };
  const sessions = [...(options?.sessions ?? [makeSession('sess-1', 'Remote Chat')])];
  const models = options?.models ?? [
    makeModel('anthropic', 'claude-sonnet-4', 'Claude Sonnet 4'),
  ];
  const agents = options?.agents ?? [makeAgent('build', 'build', 'Builder')];

  const makeClient = (clientOpts: {
    baseUrl?: string;
    headers?: RequestInit['headers'];
  }): OpenCodeClient => {
    const hdrObj: Record<string, string> = {};
    if (clientOpts.headers) {
      new Headers(clientOpts.headers).forEach((v, k) => {
        hdrObj[k] = v;
      });
    }
    captured.push({ baseUrl: clientOpts.baseUrl, headers: hdrObj });

    return {
      server: {
        info: async () => {
          calls.serverInfo += 1;
          if (options?.serverInfoError) {
            throw options.serverInfoError;
          }
          return {
            version: '2.4.3',
            pid: 42,
            urls: [clientOpts.baseUrl ?? 'http://127.0.0.1:4096'],
            paths: { tmp: '/tmp' },
          };
        },
        pair: async () => {
          if (options?.pairError) throw options.pairError;
          return { code: '654321', expires_in: 300 };
        },
        connect: async (input: { code: string }) => {
          calls.serverConnect.push(input);
          return { token: options?.pairToken ?? 'redeemed-tok-999' };
        },
      },
      session: {
        list: async () => {
          calls.sessionList += 1;
          return { data: sessions, cursor: {} };
        },
        create: async () => {
          const created = makeSession(`sess-${sessions.length + 1}`, 'Created');
          sessions.unshift(created);
          return created;
        },
        get: async ({ sessionID }: { sessionID: string }) => {
          const found = sessions.find((s) => s.id === sessionID);
          if (!found) throw new Error(`Not found: ${sessionID}`);
          return found;
        },
        remove: async () => {},
        prompt: async (input: SessionPromptInput) => {
          calls.prompts.push(input);
          return {
            id: 'inbox-1',
            sessionID: input.sessionID,
            time: { created: Date.now() },
            type: 'user',
            payload: { text: input.text },
            delivery: 'steer',
          };
        },
        interrupt: async () => ({ interrupted: true }),
        switchModel: async () => {},
        switchAgent: async () => {},
        form: {
          list: async () => [],
          reply: async () => {},
          cancel: async () => {},
        },
      },
      message: {
        list: async () => ({ data: [], cursor: {} }),
      },
      permission: {
        list: async () => [],
        request: { list: async () => ({ location: { directory: '/work' }, data: [] }) },
        reply: async () => {},
      },
      form: {
        list: async () => ({ location: { directory: '/work' }, data: [] }),
      },
      model: {
        list: async () => ({ location: { directory: '/work' }, data: models }),
        default: async () => ({ location: { directory: '/work' }, data: models[0] ?? null }),
      },
      agent: {
        list: async () => ({ location: { directory: '/work' }, data: agents }),
      },
      event: {
        subscribe: async function* () {},
      },
    } as unknown as OpenCodeClient;
  };

  return { makeClient, captured, calls };
}

describe('native GUI, --display, in-app connect login, and switch_server', () => {
  it('resolves display auto fallback to tui when SDL2 and fbdev are unavailable', async () => {
    const resolvedTui = await resolveCliDisplay({
      requestedMode: 'auto',
      env: { DISPLAY: ':0' },
      stdout: new FakeStdout(40, 13),
      detectKind: () => 'sdl',
      createSdl2: async () => {
        throw new Error('libSDL2-2.0.so.0 missing');
      },
    });
    assert.equal(resolvedTui.mode, 'tui');
    assert.equal(resolvedTui.backend, undefined);

    const resolvedHeadless = await resolveCliDisplay({
      requestedMode: 'auto',
      env: {},
      stdout: { isTTY: false, write: () => true },
      detectKind: () => 'fb',
      createFbdev: () => {
        throw new Error('permission denied');
      },
    });
    assert.equal(resolvedHeadless.mode, 'headless');
    assert.equal(resolvedHeadless.backend?.kind, 'memory');
    resolvedHeadless.backend?.close();
  });

  it('launches into connect view by default in runCli and falls back to connect on failed --profile', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencard-gui-startup-'));
    try {
      const profilesPath = path.join(tmpDir, 'profiles.json');
      const cfg = createDefaultProfilesConfig();
      cfg.profiles.remote = {
        kind: 'tailscale',
        baseUrl: 'http://100.64.0.9:4096',
        tokenRef: { kind: 'bearer', env: 'MISSING_TOK' },
      };
      saveProfiles(cfg, { path: profilesPath });

      // 1. No --profile -> opens connect view immediately without hitting server.info()
      const mem1 = createMemoryBackend();
      const stdin1 = new FakeStdin(true);
      const stdout1 = new FakeStdout(40, 13);
      const spy1 = createRawClientSpy();
      const cli1 = runCli(['--display', 'headless', '--profiles', profilesPath], {
        env: {},
        cwd: tmpDir,
        homeDir: tmpDir,
        stdin: stdin1,
        stdout: stdout1,
        displayBackend: mem1,
        makeClient: spy1.makeClient,
      });

      await flushMicrotasks();
      assert.equal(spy1.calls.serverInfo, 0);
      assert.ok(mem1.framesPresented >= 1);
      assert.ok(mem1.lastPixels !== null);
      stdin1.pushBytes('\x04'); // Ctrl+D quit
      assert.equal(await cli1, 0);
      assert.equal(mem1.closed, true);

      // 2. Explicit --profile whose server.info() fails -> falls back to connect with that profile + error
      const mem2 = createMemoryBackend();
      const stdin2 = new FakeStdin(true);
      const stdout2 = new FakeStdout(40, 13);
      const spy2 = createRawClientSpy({
        serverInfoError: new Error('ECONNREFUSED 100.64.0.9:4096'),
      });
      const cli2 = runCli(
        ['--display', 'headless', '--profiles', profilesPath, '--profile', 'remote'],
        {
          env: {},
          cwd: tmpDir,
          homeDir: tmpDir,
          stdin: stdin2,
          stdout: stdout2,
          displayBackend: mem2,
          makeClient: spy2.makeClient,
        },
      );

      await new Promise((resolve) => setTimeout(resolve, 15));
      assert.equal(spy2.calls.serverInfo, 1);
      assert.ok(mem2.framesPresented >= 2);
      // Pressing Ctrl+C quits from connect when not connected
      stdin2.pushBytes('\x03');
      assert.equal(await cli2, 0);

      // 3. Unknown --profile name -> falls back to connect view instead of throwing/exiting
      const mem3 = createMemoryBackend();
      const stdin3 = new FakeStdin(true);
      const cli3 = runCli(
        ['--display', 'headless', '--profiles', profilesPath, '--profile', 'ghost'],
        {
          env: {},
          cwd: tmpDir,
          homeDir: tmpDir,
          stdin: stdin3,
          stdout: new FakeStdout(40, 13),
          displayBackend: mem3,
          makeClient: spy1.makeClient,
        },
      );
      await flushMicrotasks();
      assert.ok(mem3.framesPresented >= 1);
      stdin3.pushBytes('\x04');
      assert.equal(await cli3, 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  function makeConnectApp(
    tmpDir: string,
    profilesPath: string,
    makeClient: ReturnType<typeof createRawClientSpy>['makeClient'],
    extra?: Partial<Parameters<typeof createOpenCardApp>[0]>,
  ) {
    return createOpenCardApp({
      profilesConfig: loadProfiles({ path: profilesPath }),
      profilesPath,
      env: {},
      cwd: tmpDir,
      homeDir: tmpDir,
      dir: tmpDir,
      stdin: new FakeStdin(true),
      stdout: new FakeStdout(40, 13),
      displayBackend: createMemoryBackend(),
      canvas: new PixelCanvas(320, 170),
      makeClient,
      attachProcessSignals: false,
      ...extra,
    });
  }

  it('adds a server through the 3-step wizard into a 0o600 token file, reconnects from the list, edits and deletes', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencard-gui-login-'));
    try {
      const profilesPath = path.join(tmpDir, 'profiles.json');
      saveProfiles(createDefaultProfilesConfig(), { path: profilesPath });
      const spy = createRawClientSpy();
      const app = makeConnectApp(tmpDir, profilesPath, spy.makeClient);

      await app.start();
      assert.equal(app.getState().view, 'servers');
      assert.equal(app.getCanvas()?.width, 320);
      assert.equal(app.getCanvas()?.height, 170);

      // + add -> step 1, choose "URL on LAN or Tailscale"
      await app.dispatchKeyAction({ type: 'add_item' });
      assert.equal(app.getState().view, 'connect');
      assert.equal(app.getState().connect.step, 1);
      await app.dispatchKeyAction({ type: 'nav_down' });
      assert.equal(app.getState().connect.method, 'url');
      await app.dispatchKeyAction({ type: 'submit' });
      assert.equal(app.getState().connect.step, 2);
      assert.equal(app.getState().connect.focus, 'baseUrl');
      await app.dispatchKeyAction({ type: 'input', text: 'https://oc.work.test' });
      await app.dispatchKeyAction({ type: 'cycle_option', direction: 1 }); // authMethod
      await app.dispatchKeyAction({ type: 'cursor_right' }); // basic -> bearer
      assert.equal(app.getState().connect.authMethod, 'bearer');
      await app.dispatchKeyAction({ type: 'cycle_option', direction: 1 }); // secret
      await app.dispatchKeyAction({ type: 'input', text: 'bearer-secret-42' });

      // ⏎ tests (info + sessions) without writing anything
      await app.dispatchKeyAction({ type: 'submit' });
      assert.equal(spy.calls.serverInfo, 1);
      assert.equal(spy.calls.sessionList, 1);
      const step3 = app.getState().connect;
      assert.equal(step3.step, 3);
      assert.equal(step3.check?.serverVersion, 'v2.4.3');
      assert.equal(step3.check?.credential, 'entered');
      assert.equal(step3.check?.sessionsFound, 1);
      assert.equal(step3.profileName, 'oc');
      assert.equal(fs.existsSync(path.join(tmpDir, 'tokens')), false);

      // Name it, tick "open on boot", ⏎ save & open
      await app.dispatchKeyAction({ type: 'clear_line' });
      await app.dispatchKeyAction({ type: 'input', text: 'workstation' });
      await app.dispatchKeyAction({ type: 'input', text: ' ' });
      assert.equal(app.getState().connect.openOnBoot, true);
      await app.dispatchKeyAction({ type: 'submit' });
      await flushMicrotasks();

      assert.equal(app.getState().view, 'projects', 'connecting lands on Projects');
      assert.equal(app.getState().profileName, 'workstation');
      assert.equal(app.getState().sessions.items.length, 1);

      const tokensDir = path.join(tmpDir, 'tokens');
      const tokenFile = path.join(tokensDir, 'workstation.token');
      assert.equal(fs.statSync(tokensDir).mode & 0o777, 0o700);
      assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);
      assert.equal(fs.readFileSync(tokenFile, 'utf8').trim(), 'bearer-secret-42');
      const savedProfilesRaw = fs.readFileSync(profilesPath, 'utf8');
      assert.equal(savedProfilesRaw.includes('bearer-secret-42'), false);
      assert.equal(fs.statSync(profilesPath).mode & 0o777, 0o600);
      const reloaded = loadProfiles({ path: profilesPath });
      assert.deepEqual(reloaded.profiles.workstation?.tokenRef, { kind: 'bearer', file: tokenFile });
      assert.equal(reloaded.profiles.workstation?.kind, 'tailscale');
      assert.equal(reloaded.openOnBoot, 'workstation');
      assert.ok(reloaded.profiles.workstation?.lastUsedAt);

      // switch_server -> servers list with workstation selected; ⏎ reconnects using the saved file
      await app.dispatchKeyAction({ type: 'switch_server' });
      assert.equal(app.getState().view, 'servers');
      const list = app.getState().connect;
      assert.equal(list.profiles[list.selectedProfileIndex]?.name, 'workstation');
      await app.dispatchKeyAction({ type: 'submit' });
      await flushMicrotasks();
      assert.equal(app.getState().view, 'projects');
      assert.equal(
        spy.captured[spy.captured.length - 1]?.headers?.authorization,
        'Bearer bearer-secret-42',
      );

      // d asks first; y deletes the profile, its token file and the boot flag
      await app.dispatchKeyAction({ type: 'switch_server' });
      await app.dispatchKeyAction({ type: 'delete_item' });
      assert.equal(app.getState().connect.confirmDelete, true);
      await app.dispatchKeyAction({ type: 'input', text: 'y' });
      assert.equal(app.getState().view, 'servers');
      const afterDelete = loadProfiles({ path: profilesPath });
      assert.equal(afterDelete.profiles.workstation, undefined);
      assert.equal(afterDelete.openOnBoot, undefined);
      assert.equal(fs.existsSync(tokenFile), false);

      // e on local opens step 2 prefilled (port + basic); enter password, test, save
      assert.equal(app.getState().connect.profiles[app.getState().connect.selectedProfileIndex]?.name, 'local');
      await app.dispatchKeyAction({ type: 'edit_item' });
      assert.equal(app.getState().connect.step, 2);
      assert.equal(app.getState().connect.method, 'local');
      assert.equal(app.getState().connect.port, '4096');
      assert.equal(app.getState().connect.authMethod, 'basic');
      await app.dispatchKeyAction({ type: 'cycle_option', direction: 1 }); // authMethod
      await app.dispatchKeyAction({ type: 'cycle_option', direction: 1 }); // secret
      await app.dispatchKeyAction({ type: 'input', text: 'local-pass-123' });
      await app.dispatchKeyAction({ type: 'submit' });
      assert.equal(app.getState().connect.step, 3);
      assert.equal(app.getState().connect.profileName, 'local');
      await app.dispatchKeyAction({ type: 'submit' });
      await flushMicrotasks();

      assert.equal(app.getState().view, 'projects');
      const localTokenFile = path.join(tokensDir, 'local.token');
      assert.equal(fs.statSync(localTokenFile).mode & 0o777, 0o600);
      assert.equal(fs.readFileSync(localTokenFile, 'utf8').trim(), 'local-pass-123');
      assert.deepEqual(loadProfiles({ path: profilesPath }).profiles.local?.tokenRef, {
        kind: 'basic',
        username: 'opencode',
        file: localTokenFile,
      });
      assert.equal(
        spy.captured[spy.captured.length - 1]?.headers?.authorization,
        `Basic ${Buffer.from('opencode:local-pass-123').toString('base64')}`,
      );

      // Renaming the default server with a new password keeps it default and drops the old token file
      await app.dispatchKeyAction({ type: 'switch_server' });
      await app.dispatchKeyAction({ type: 'edit_item' });
      await app.dispatchKeyAction({ type: 'cycle_option', direction: 1 }); // authMethod
      await app.dispatchKeyAction({ type: 'cycle_option', direction: 1 }); // secret
      await app.dispatchKeyAction({ type: 'input', text: 'pi-pass' });
      await app.dispatchKeyAction({ type: 'submit' });
      await app.dispatchKeyAction({ type: 'clear_line' });
      await app.dispatchKeyAction({ type: 'input', text: 'pi' });
      await app.dispatchKeyAction({ type: 'submit' });
      await flushMicrotasks();
      assert.equal(app.getState().view, 'projects');
      const renamed = loadProfiles({ path: profilesPath });
      assert.equal(renamed.profiles.local, undefined);
      assert.equal(renamed.defaultProfile, 'pi');
      assert.equal(fs.existsSync(localTokenFile), false);
      assert.equal(fs.readFileSync(path.join(tokensDir, 'pi.token'), 'utf8').trim(), 'pi-pass');

      await app.stop();
      await app.done;
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('stays on the servers list with an error when connecting fails, and asks for a missing credential', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencard-gui-err-'));
    try {
      const profilesPath = path.join(tmpDir, 'profiles.json');
      saveProfiles(createDefaultProfilesConfig(), { path: profilesPath });
      const spy = createRawClientSpy({ serverInfoError: new Error('401 Unauthorized') });

      const app = makeConnectApp(tmpDir, profilesPath, spy.makeClient, {
        env: { OPENCODE_PASSWORD: 'pw' },
      });
      await app.start();
      await app.dispatchKeyAction({ type: 'submit' });
      await flushMicrotasks();
      assert.equal(app.getState().view, 'servers');
      assert.match(app.getState().connect.errorMessage ?? '', /local: 401 Unauthorized/);
      assert.equal(app.getState().connect.busy, false);
      // Moving the selection clears the error banner and the red status.
      await app.dispatchKeyAction({ type: 'nav_down' });
      assert.equal(app.getState().connect.errorMessage, undefined);
      assert.equal(app.getState().connectionError, undefined);
      assert.equal(app.getState().connection, 'disconnected');
      await app.stop();
      await app.done;

      // No password in env or file -> straight to the wizard's step 2 for that server
      const app2 = makeConnectApp(tmpDir, profilesPath, spy.makeClient);
      await app2.start();
      await app2.dispatchKeyAction({ type: 'submit' });
      assert.equal(app2.getState().view, 'connect');
      assert.equal(app2.getState().connect.step, 2);
      assert.match(app2.getState().connect.errorMessage ?? '', /No saved credential/);
      // Esc walks back: step 2 -> step 1 -> servers list
      await app2.dispatchKeyAction({ type: 'back' });
      assert.equal(app2.getState().connect.step, 1);
      await app2.dispatchKeyAction({ type: 'back' });
      assert.equal(app2.getState().view, 'servers');
      await app2.stop();
      await app2.done;
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('pairs from a pasted /auth/connect/ link: redeems once, writes the token only on save', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencard-gui-pair-'));
    try {
      const profilesPath = path.join(tmpDir, 'profiles.json');
      saveProfiles(createDefaultProfilesConfig(), { path: profilesPath });
      const spy = createRawClientSpy({ pairToken: 'paired-secret-token-xyz' });
      const app = makeConnectApp(tmpDir, profilesPath, spy.makeClient);

      await app.start();
      await app.dispatchKeyAction({ type: 'add_item' });
      assert.equal(app.getState().connect.method, 'pair');
      await app.dispatchKeyAction({ type: 'submit' });
      await app.dispatchKeyAction({ type: 'cycle_option', direction: 1 }); // code field
      await app.dispatchKeyAction({
        type: 'input',
        text: 'https://tunnel.example.test/auth/connect/PAIR 888x',
      });
      assert.equal(app.getState().connect.baseUrl, 'https://tunnel.example.test');
      assert.equal(app.getState().connect.secret, 'PAIR888x');

      await app.dispatchKeyAction({ type: 'submit' });
      assert.deepEqual(spy.calls.serverConnect, [{ code: 'PAIR888x' }]);
      assert.equal(app.getState().connect.step, 3);
      assert.equal(app.getState().connect.check?.credential, 'paired');
      assert.equal(fs.existsSync(path.join(tmpDir, 'tokens')), false);

      // Esc back and ⏎ again must not re-redeem the single-use code
      await app.dispatchKeyAction({ type: 'back' });
      assert.equal(app.getState().connect.step, 2);
      await app.dispatchKeyAction({ type: 'submit' });
      assert.equal(spy.calls.serverConnect.length, 1);
      assert.equal(app.getState().connect.profileName, 'tunnel');

      await app.dispatchKeyAction({ type: 'submit' });
      await flushMicrotasks();
      assert.equal(app.getState().view, 'projects');

      const tokenFile = path.join(tmpDir, 'tokens', 'tunnel.token');
      assert.equal(fs.statSync(path.join(tmpDir, 'tokens')).mode & 0o777, 0o700);
      assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);
      assert.equal(fs.readFileSync(tokenFile, 'utf8').trim(), 'paired-secret-token-xyz');
      const profilesRaw = fs.readFileSync(profilesPath, 'utf8');
      assert.equal(profilesRaw.includes('paired-secret-token-xyz'), false);
      assert.equal(profilesRaw.includes('PAIR888x'), false);
      const saved = loadProfiles({ path: profilesPath }).profiles.tunnel;
      assert.deepEqual(saved?.tokenRef, { kind: 'basic', username: 'opencode', file: tokenFile });
      assert.equal(saved?.kind, 'opentunnel');

      await app.stop();
      await app.done;
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('a confirmed paste pairs on step 2 and saves a new named profile, never the selected one', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencard-gui-paste-'));
    try {
      const profilesPath = path.join(tmpDir, 'profiles.json');
      const devbox = { kind: 'tailscale' as const, baseUrl: 'http://10.0.0.9:4096', tokenRef: { kind: 'none' as const } };
      saveProfiles({ ...createDefaultProfilesConfig(), defaultProfile: 'devbox', profiles: { devbox } }, { path: profilesPath });
      const spy = createRawClientSpy({ pairToken: 'pasted-token-abc' });
      const authSeen: (string | null)[] = [];
      const makeClient: typeof spy.makeClient = (opts) => {
        authSeen.push(new Headers(opts.headers).get('Authorization'));
        return spy.makeClient(opts);
      };
      let bridgeOpts: PasteBridgeOptions | undefined;
      const app = makeConnectApp(tmpDir, profilesPath, makeClient, {
        startPasteBridge: (opts) => {
          bridgeOpts = opts;
          return {
            url: 'http://192.168.1.42:8731/k7q2', host: '192.168.1.42', port: 8731, token: 'k7q2',
            expiresAt: Date.now() + 180_000, encrypted: false, closed: false, stop: () => {},
          };
        },
      });

      await app.start();
      await app.dispatchKeyAction({ type: 'add_item' });
      await app.dispatchKeyAction({ type: 'paste_remote' });
      bridgeOpts!.onReceive?.({
        sender: '192.168.1.23', code: 'PASTE123', origin: 'http://100.84.12.7:49374',
        host: '100.84.12.7', loopback: false,
      });
      await app.dispatchKeyAction({ type: 'submit' });
      assert.deepEqual(spy.calls.serverConnect, [{ code: 'PASTE123' }]);
      const connect = app.getState().connect;
      assert.equal(connect.step, 3);
      assert.equal(connect.editingName, undefined);
      assert.ok(connect.profileName.length > 0, 'step 3 names the profile');
      // The pairing token is the Basic-auth password for user "opencode", never a bearer token.
      assert.ok(authSeen.includes(`Basic ${Buffer.from('opencode:pasted-token-abc').toString('base64')}`));
      assert.ok(!authSeen.some((h) => h?.startsWith('Bearer')));

      await app.dispatchKeyAction({ type: 'submit' });
      await flushMicrotasks();
      const saved = loadProfiles({ path: profilesPath }).profiles;
      assert.deepEqual(saved.devbox, devbox);
      assert.equal(saved[connect.profileName]?.baseUrl, 'http://100.84.12.7:49374');
      await app.stop();
      await app.done;
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Alt r asks the server for a pairing code and shows a clear error when refused', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencard-gui-altr-'));
    try {
      const profilesPath = path.join(tmpDir, 'profiles.json');
      saveProfiles(createDefaultProfilesConfig(), { path: profilesPath });

      const spy = createRawClientSpy();
      const app = makeConnectApp(tmpDir, profilesPath, spy.makeClient);
      await app.start();
      await app.dispatchKeyAction({ type: 'add_item' });
      await app.dispatchKeyAction({ type: 'submit' });
      await app.dispatchKeyAction({ type: 'input', text: '10.0.0.5:4096' });
      await app.dispatchKeyAction({ type: 'request_pair_code' });
      assert.deepEqual(spy.calls.serverConnect, [{ code: '654321' }]);
      assert.equal(app.getState().connect.step, 3);
      assert.equal(app.getState().connect.baseUrl, 'http://10.0.0.5:4096');
      await app.stop();
      await app.done;

      const refusing = createRawClientSpy({ pairError: new Error('403 Forbidden') });
      const app2 = makeConnectApp(tmpDir, profilesPath, refusing.makeClient);
      await app2.start();
      await app2.dispatchKeyAction({ type: 'add_item' });
      await app2.dispatchKeyAction({ type: 'submit' });
      await app2.dispatchKeyAction({ type: 'input', text: '10.0.0.5:4096' });
      await app2.dispatchKeyAction({ type: 'request_pair_code' });
      assert.equal(app2.getState().connect.step, 2);
      assert.match(app2.getState().connect.errorMessage ?? '', /Server refused to pair.*403 Forbidden/);
      await app2.stop();
      await app2.done;
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('keeps the --display tui fallback for the servers list and wizard at 40 cols', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencard-tui-servers-'));
    try {
      const profilesPath = path.join(tmpDir, 'profiles.json');
      saveProfiles(createDefaultProfilesConfig(), { path: profilesPath });
      const app = makeConnectApp(tmpDir, profilesPath, createRawClientSpy().makeClient, {
        displayBackend: undefined,
        canvas: undefined,
      });
      await app.start();
      const frame = app.getLastFrame().join('\n');
      assert.match(frame, /Servers \(1 saved\)/);
      assert.match(frame, /\+ Add server/);
      await app.dispatchKeyAction({ type: 'add_item' });
      assert.match(app.getLastFrame().join('\n'), /Add server 1\/3/);
      assert.ok(app.getLastFrame().every((line) => line.length <= 40));
      await app.stop();
      await app.done;
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('auto-opens the openOnBoot server after the countdown unless a key is pressed', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencard-gui-boot-'));
    try {
      const profilesPath = path.join(tmpDir, 'profiles.json');
      const cfg = createDefaultProfilesConfig();
      cfg.profiles.devbox = {
        kind: 'tailscale',
        baseUrl: 'http://100.84.12.7:4096',
        tokenRef: { kind: 'none' },
      };
      cfg.openOnBoot = 'devbox';
      saveProfiles(cfg, { path: profilesPath });
      const spy = createRawClientSpy();

      const app = makeConnectApp(tmpDir, profilesPath, spy.makeClient, { autoOpenDelayMs: 20 });
      await app.start();
      assert.equal(app.getState().view, 'servers');
      assert.equal(app.getState().connect.autoOpen?.name, 'devbox');
      await new Promise((resolve) => setTimeout(resolve, 60));
      await flushMicrotasks();
      assert.equal(app.getState().view, 'projects');
      assert.equal(app.getState().profileName, 'devbox');
      await app.stop();
      await app.done;

      const app2 = makeConnectApp(tmpDir, profilesPath, spy.makeClient, { autoOpenDelayMs: 20 });
      await app2.start();
      await app2.dispatchKeyAction({ type: 'nav_down' });
      assert.equal(app2.getState().connect.autoOpen, undefined);
      await new Promise((resolve) => setTimeout(resolve, 60));
      assert.equal(app2.getState().view, 'servers');
      await app2.stop();
      await app2.done;
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('wires switch_server and renders connect/sessions/chat/permission/form through PixelCanvas + MemoryDisplayBackend', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencard-gui-frames-'));
    try {
      const profilesPath = path.join(tmpDir, 'profiles.json');
      saveProfiles(createDefaultProfilesConfig(), { path: profilesPath });

      const { client, syncs } = createMockClient({
        sessions: [makeSession('sess-1', 'Pixel Session')],
      });
      const mem = createMemoryBackend();
      const canvas = new PixelCanvas(320, 170);
      const stdin = new FakeStdin(true);

      const app = createOpenCardApp({
        client,
        profileName: 'local',
        profileTarget: 'http://127.0.0.1:4096',
        profilesConfig: loadProfiles({ path: profilesPath }),
        profilesPath,
        dir: tmpDir,
        stdin,
        stdout: new FakeStdout(40, 13),
        displayBackend: mem,
        canvas,
        attachProcessSignals: false,
      });

      await app.start();
      assert.equal(app.getState().view, 'projects');
      // ⏎ on Projects opens the highlighted row (here the only one, "All sessions").
      mem.pushEvents({ type: 'submit' });
      await app.pollDisplayEvents();
      await flushMicrotasks();
      assert.equal(app.getState().view, 'sessions');
      const sessionsPixels = new Uint32Array(mem.lastPixels!);

      // Open chat view via MemoryDisplayBackend event polling
      mem.pushEvents({ type: 'submit' });
      await app.pollDisplayEvents();
      assert.equal(app.getState().view, 'chat');
      assert.equal(syncs.length, 1);
      assert.equal(syncs[0]?.started, true);

      syncs[0]!.emitState({
        connectionPhase: 'connected',
        status: { type: 'busy' },
        messages: [
          { id: 'u1', type: 'user', text: 'Render pixels', time: { created: 1 } },
          {
            id: 'a1',
            type: 'assistant',
            agent: 'build',
            model: { providerID: 'anthropic', id: 'claude-sonnet-4' },
            content: [{ type: 'text', text: 'Streaming pixel reply' }],
            time: { created: 2 },
          },
        ],
      });
      const chatPixels = new Uint32Array(mem.lastPixels!);
      assert.notDeepEqual(chatPixels, sessionsPixels);

      // Permission overlay frame
      syncs[0]!.emitState({
        pendingPermissions: [
          {
            id: 'perm-gui',
            sessionID: 'sess-1',
            action: 'bash',
            resources: ['echo hi'],
            message: 'Allow bash?',
          },
        ],
      });
      assert.equal(app.getState().permission?.request.id, 'perm-gui');
      const permPixels = new Uint32Array(mem.lastPixels!);
      assert.notDeepEqual(permPixels, chatPixels);

      // Dismiss permission, show Form overlay frame
      await app.dispatchKeyAction({ type: 'approve' });
      syncs[0]!.emitState({
        pendingPermissions: [],
        pendingForms: [
          {
            id: 'form-gui',
            sessionID: 'sess-1',
            title: 'Deploy target',
            fields: [{ key: 'env', type: 'string', title: 'Environment' }],
          },
        ],
      });
      assert.equal(app.getState().form?.form.id, 'form-gui');
      const formPixels = new Uint32Array(mem.lastPixels!);
      assert.notDeepEqual(formPixels, chatPixels);

      // switch_server via Alt+g from chat/modal stops active SessionSync and returns to connect
      stdin.pushBytes('\x1bg');
      await flushMicrotasks();
      assert.equal(app.getState().view, 'servers');
      assert.equal(syncs[0]?.stopped, true);
      assert.equal(app.getState().permission, null);
      assert.equal(app.getState().form, null);
      const connectPixels = new Uint32Array(mem.lastPixels!);
      assert.notDeepEqual(connectPixels, formPixels);
      assert.ok(mem.lastPpm !== null);
      assert.equal(mem.lastPpm.length > 0, true);

      // Esc walks back sessions -> projects -> servers
      const app2 = createOpenCardApp({
        client,
        profileName: 'local',
        profilesConfig: loadProfiles({ path: profilesPath }),
        profilesPath,
        dir: tmpDir,
        stdin: new FakeStdin(true),
        stdout: new FakeStdout(40, 13),
        displayBackend: createMemoryBackend(),
        attachProcessSignals: false,
      });
      await app2.start();
      assert.equal(app2.getState().view, 'projects');
      await app2.dispatchKeyAction({ type: 'submit' });
      assert.equal(app2.getState().view, 'sessions');
      await app2.dispatchKeyAction({ type: 'back' });
      assert.equal(app2.getState().view, 'projects');
      await app2.dispatchKeyAction({ type: 'back' });
      assert.equal(app2.getState().view, 'servers');
      await app2.stop();
      await app2.done;

      await app.stop();
      await app.done;
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
