import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import type {
  AgentInfo,
  ModelInfo,
  OpenCardClient,
  PermissionRequest,
  SessionInfo,
  SessionSync,
  SessionSyncListener,
  SessionSyncState,
} from './client.ts';
import { createMemoryBackend } from './gui/backend.ts';
import {
  createOpenCardApp,
  mapSessionSyncToChatState,
  type StdinStreamLike,
  type StdoutStreamLike,
} from './main.ts';

class Stdin extends EventEmitter implements StdinStreamLike {
  readonly isTTY = false;
}

class Stdout extends EventEmitter implements StdoutStreamLike {
  readonly isTTY = true;
  columns = 40;
  rows = 13;
  write(): boolean {
    return true;
  }
}

function session(id: string, title: string): SessionInfo {
  return {
    id,
    projectID: 'p',
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1, updated: 2 },
    title,
    location: { directory: '/work' },
  } as SessionInfo;
}

function agent(id: string): AgentInfo {
  return { id, name: id, mode: 'primary', hidden: false } as unknown as AgentInfo;
}

function model(providerID: string, modelID: string): ModelInfo {
  return { id: `${providerID}/${modelID}`, providerID, modelID, name: modelID, enabled: true } as unknown as ModelInfo;
}

function harness() {
  const calls = { switchAgents: [] as string[], switchModels: [] as string[], retries: 0 };
  const listeners = new Set<SessionSyncListener>();
  let syncState: SessionSyncState | undefined;
  const sessions = [session('s1', 'Alpha work'), session('s2', 'Beta fixes'), session('s3', 'Gamma')];
  const pending: PermissionRequest[] = [
    { id: 'perm-1', sessionID: 's3', action: 'bash', resources: [] } as PermissionRequest,
  ];
  const client = {
    server: { info: async () => ({ version: '2.4.3' }) },
    session: {
      list: async () => ({ data: sessions, cursor: {} }),
      get: async ({ sessionID }: { sessionID: string }) => sessions.find((s) => s.id === sessionID)!,
      switchAgent: async ({ agent: a }: { agent: string }) => {
        calls.switchAgents.push(a);
      },
      switchModel: async ({ model: m }: { model: { id: string } }) => {
        calls.switchModels.push(m.id);
      },
    },
    permission: { request: { list: async () => ({ data: pending }) } },
    form: { list: async () => ({ data: [] }) },
    model: {
      list: async () => ({ data: [model('anthropic', 'claude-opus'), model('openai', 'gpt-5')] }),
      default: async () => ({ data: model('anthropic', 'claude-opus') }),
    },
    agent: { list: async () => ({ data: [agent('build'), agent('plan')] }) },
    syncSession: (opts: { sessionID: string }): SessionSync => {
      syncState = {
        sessionID: opts.sessionID,
        connectionPhase: 'connected',
        reconnectAttempt: 0,
        messages: [],
        pendingPermissions: [],
        pendingForms: [],
        status: { type: 'idle' },
      };
      return {
        done: Promise.resolve(),
        start: () => {
          for (const l of listeners) l(syncState!);
        },
        stop: async () => {},
        waitForConnected: async () => syncState!,
        getState: () => syncState!,
        subscribe: (l) => {
          listeners.add(l);
          return () => listeners.delete(l);
        },
        retryNow: () => {
          calls.retries += 1;
        },
      };
    },
  } as unknown as OpenCardClient;

  const app = createOpenCardApp({
    client,
    profileName: 'devbox',
    initialView: 'sessions',
    env: {},
    cwd: '/work',
    homeDir: '/home/me',
    dir: '/work',
    stdin: new Stdin(),
    stdout: new Stdout(),
    displayBackend: createMemoryBackend(),
    attachProcessSignals: false,
  });
  const emit = (patch: Partial<SessionSyncState>) => {
    syncState = { ...syncState!, ...patch };
    for (const l of listeners) l(syncState);
  };
  return { app, calls, emit };
}

describe('work screens: sessions, chat, picker, help handlers', () => {
  it('sorts sessions waiting on a permission first and filters by title with /', async () => {
    const { app } = harness();
    await app.start();
    const items = app.getState().sessions.items;
    assert.equal(items[0]?.session.id, 's3');
    assert.equal(items[0]?.pendingKind, 'permission');
    assert.equal(items[0]?.pendingLabel, 'bash');
    assert.equal(app.getState().sessions.directory, '/work');

    await app.dispatchKeyAction({ type: 'filter' });
    assert.equal(app.getState().sessions.filtering, true);
    // Filter mode routes keys through the picker context so letters type.
    await app.dispatchKeyAction({ type: 'input', text: 'bet' });
    assert.deepEqual(
      app.getState().sessions.items.map((it) => it.session.id),
      ['s2'],
    );
    assert.equal(app.getState().sessions.totalCount, 3);
    await app.dispatchKeyAction({ type: 'submit' });
    assert.equal(app.getState().view, 'chat');
    assert.equal(app.getState().chat.sessionId, 's2');
    await app.stop();
  });

  it('keeps the highlighted session when a waiting session re-sorts above it', async () => {
    const { app, emit } = harness();
    await app.start();
    // Order: s3 (waiting), s1, s2. Open s2 so it is the live session, go back, highlight s1.
    await app.dispatchKeyAction({ type: 'select_option', index: 2 });
    await app.dispatchKeyAction({ type: 'session_list' });
    await app.dispatchKeyAction({ type: 'nav_up' });
    assert.equal(app.getState().sessions.items[app.getState().sessions.selectedIndex]?.session.id, 's1');
    // s2 now waits on a permission and sorts above s1.
    emit({
      pendingPermissions: [{ id: 'p2', sessionID: 's2', action: 'edit', resources: [] } as PermissionRequest],
    });
    const st = app.getState().sessions;
    assert.deepEqual(st.items.map((it) => it.session.id), ['s2', 's3', 's1']);
    assert.equal(st.items[st.selectedIndex]?.session.id, 's1');
    await app.stop();
  });

  it('opens the keys overlay with help and closes it on any key without acting', async () => {
    const { app } = harness();
    await app.start();
    await app.dispatchKeyAction({ type: 'help' });
    assert.equal(app.getState().helpOpen, true);
    await app.dispatchKeyAction({ type: 'new_session' });
    assert.equal(app.getState().helpOpen, undefined);
    assert.equal(app.getState().view, 'sessions');
    await app.stop();
  });

  it('cycles agent with Tab, toggles thinking, and retries the stream now', async () => {
    const { app, calls, emit } = harness();
    await app.start();
    await app.dispatchKeyAction({ type: 'select_option', index: 1 });
    assert.equal(app.getState().view, 'chat');
    emit({ connectionPhase: 'reconnecting', reconnectAttempt: 2, nextRetryAt: Date.now() + 3000 });
    assert.equal(app.getState().chat.reconnectAttempt, 2);
    assert.ok(app.getState().chat.nextRetryAt !== undefined);

    await app.dispatchKeyAction({ type: 'input', text: 'draft' });
    await app.dispatchKeyAction({ type: 'retry' });
    assert.equal(calls.retries, 1);
    emit({ connectionPhase: 'connected', reconnectAttempt: 0, nextRetryAt: undefined });
    assert.equal(app.getState().chat.input.text, 'draft');
    assert.equal(app.getState().chat.reconnectAttempt, undefined);

    await app.dispatchKeyAction({ type: 'cycle_agent' });
    assert.deepEqual(calls.switchAgents, ['build']);
    await app.dispatchKeyAction({ type: 'cycle_agent' });
    assert.deepEqual(calls.switchAgents, ['build', 'plan']);

    await app.dispatchKeyAction({ type: 'toggle_thinking' });
    assert.equal(app.getState().chat.showThinking, true);
    emit({ status: { type: 'busy' } });
    assert.equal(app.getState().chat.showThinking, true);
    assert.ok(app.getState().chat.runStartedAt !== undefined);
    await app.stop();
  });

  it('filters the picker by typed text and applies the selection', async () => {
    const { app, calls } = harness();
    await app.start();
    await app.dispatchKeyAction({ type: 'select_option', index: 0 });
    await app.dispatchKeyAction({ type: 'pick_model' });
    assert.equal(app.getState().picker?.items.length, 2);
    await app.dispatchKeyAction({ type: 'input', text: 'gpt' });
    assert.deepEqual(app.getState().picker?.items.map((it) => it.label), ['gpt-5']);
    assert.equal(app.getState().picker?.totalCount, 2);
    await app.dispatchKeyAction({ type: 'backspace' });
    assert.equal(app.getState().picker?.filter, 'gp');
    await app.dispatchKeyAction({ type: 'submit' });
    assert.equal(app.getState().picker, null);
    assert.deepEqual(calls.switchModels, ['gpt-5']);
    await app.stop();
  });

  it('seeds the RUN timer from the server busy stamp and keeps it across retry', () => {
    const base = harness().app.getState().chat;
    const sync = {
      sessionID: 's1',
      connectionPhase: 'connected' as const,
      reconnectAttempt: 0,
      messages: [],
      pendingPermissions: [],
      pendingForms: [],
    };
    const info = { ...session('s1', 'x'), time: { created: 1, updated: 2, busy: 1_000_000, idle: 500 } } as SessionInfo;
    const busy = mapSessionSyncToChatState({ ...sync, status: { type: 'busy' } }, base, { session: info, nowMs: 9e12 });
    assert.equal(busy.runStartedAt, 1_000_000_000);
    const retry = mapSessionSyncToChatState(
      { ...sync, status: { type: 'retry', attempt: 1, message: 'x', next: 0 } },
      busy,
      { nowMs: 9e12 },
    );
    assert.equal(retry.runStartedAt, 1_000_000_000);
    const again = mapSessionSyncToChatState({ ...sync, status: { type: 'busy' } }, retry, { nowMs: 9e12 });
    assert.equal(again.runStartedAt, 1_000_000_000);
    assert.equal(mapSessionSyncToChatState({ ...sync, status: { type: 'idle' } }, again).runStartedAt, undefined);
  });
});
