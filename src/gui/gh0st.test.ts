import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  applyPromptEvent,
  watchPendingPrompts,
  type OpenCardClient,
  type OpenCodeEvent,
  type PendingPrompt,
} from '../client.ts';
import { createOpenCardApp } from '../main.ts';
import { createDefaultProfilesConfig } from '../profiles.ts';
import { createMemoryBackend } from './backend.ts';
import type { KeyboardSource } from './evdev.ts';
import { gh0stNoticeDir, noticeTag, removeNotice, writeNotice, type ShellLinkHandlers } from './gh0st.ts';

const ev = (type: string, data?: unknown) => ({ type, data }) as unknown as OpenCodeEvent;

/** An event stream the test pushes into; ends when `end()` is called. */
function eventChannel() {
  const queue: OpenCodeEvent[] = [];
  let wake: (() => void) | undefined;
  let ended = false;
  async function* stream() {
    while (!ended) {
      while (queue.length) yield queue.shift()!;
      if (ended) return;
      await new Promise<void>((r) => (wake = r));
    }
  }
  return {
    push(e: OpenCodeEvent) {
      queue.push(e);
      wake?.();
    },
    end() {
      ended = true;
      wake?.();
    },
    stream,
  };
}

const flush = () => new Promise((r) => setTimeout(r, 5));

test('prompt events fold into the waiting set; reconnect starts clean', () => {
  const prompts = new Map<string, PendingPrompt>();
  assert.equal(applyPromptEvent(prompts, ev('permission.asked', { id: 'p1', sessionID: 's1', action: 'bash' })), true);
  assert.equal(applyPromptEvent(prompts, ev('form.created', { form: { id: 'f1', sessionID: 's2', title: 'Pick a db' } })), true);
  assert.deepEqual([...prompts.values()].map((p) => [p.kind, p.sessionID, p.label]), [
    ['permission', 's1', 'bash'],
    ['form', 's2', 'Pick a db'],
  ]);
  assert.equal(applyPromptEvent(prompts, ev('permission.replied', { requestID: 'p1' })), true);
  assert.equal(applyPromptEvent(prompts, ev('session.text.delta', {})), false);
  assert.equal(applyPromptEvent(prompts, ev('server.connected')), true);
  assert.equal(prompts.size, 0);
});

test('the watcher follows one filtered stream and resubscribes after it drops', async () => {
  const channels = [eventChannel(), eventChannel()];
  const subscribed: unknown[] = [];
  const client = {
    event: {
      subscribe: (opts: { types: string[] }) => {
        subscribed.push(opts.types);
        return channels[subscribed.length - 1]!.stream();
      },
    },
  } as unknown as Pick<OpenCardClient, 'event'>;
  const seen: (readonly PendingPrompt[])[] = [];
  const watcher = watchPendingPrompts(client, (p) => seen.push(p), { sleep: async () => {} });
  await flush();
  channels[0]!.push(ev('permission.asked', { id: 'p1', sessionID: 's1', action: 'edit' }));
  await flush();
  assert.deepEqual(seen.at(-1)!.map((p) => p.label), ['edit']);
  channels[0]!.end();
  await flush();
  assert.equal(subscribed.length, 2, 'resubscribed');
  assert.ok((subscribed[0] as string[]).includes('form.created'));
  assert.ok(!(subscribed[0] as string[]).includes('session.text.delta'), 'prompt events only');
  watcher.stop();
  channels[1]!.end();
});

test('notices are small key=value files with safe names, written atomically', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencard-notice-'));
  try {
    assert.equal(gh0stNoticeDir({}, '/home/me'), '/home/me/.local/state/gh0st/notify');
    assert.equal(gh0stNoticeDir({ XDG_STATE_HOME: '/st' }, '/home/me'), '/st/gh0st/notify');
    assert.equal(noticeTag('ses_AbC.9/x'), 'ses_abc-9-x');
    writeNotice(dir, 'ses_AbC', { title: 'Approve bash\nnow', body: 'x'.repeat(200), count: 2 });
    const file = path.join(dir, 'opencard.ses_abc');
    const text = fs.readFileSync(file, 'utf8');
    assert.match(text, /^title=Approve bash now$/m);
    assert.match(text, /^body=x{119}…$/m);
    assert.match(text, /^open=opencard$/m);
    assert.match(text, /^count=2$/m);
    assert.deepEqual(fs.readdirSync(dir), ['opencard.ses_abc'], 'no hidden temp file left');
    removeNotice(dir, 'ses_AbC');
    removeNotice(dir, 'ses_AbC');
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('on Gh0st OS: pause stops drawing, prompts while away become notices, resume clears them', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencard-gh0st-'));
  class Stream extends EventEmitter {
    readonly isTTY = false;
    write(): boolean {
      return true;
    }
  }
  const events = eventChannel();
  const client = {
    server: { info: async () => ({ version: '2.4.2' }) },
    session: { list: async () => ({ data: [{ id: 's1', title: 'Fix the gusts', time: { created: 1, updated: 2 } }] }) },
    permission: { request: { list: async () => ({ data: [] }) } },
    form: { list: async () => ({ data: [] }) },
    model: { list: async () => ({ data: [] }), default: async () => ({ data: null }) },
    agent: { list: async () => ({ data: [] }) },
    project: { list: async () => [] },
    event: { subscribe: () => events.stream() },
  } as unknown as OpenCardClient;
  let handlers: ShellLinkHandlers | undefined;
  const toasts: string[] = [];
  const keyboardCalls: string[] = [];
  const keyboard: KeyboardSource = {
    start: () => keyboardCalls.push('start'),
    close: () => keyboardCalls.push('close'),
  };
  const mem = createMemoryBackend();
  const app = createOpenCardApp({
    client,
    profileName: 'devbox',
    profilesConfig: createDefaultProfilesConfig(),
    profilesPath: path.join(dir, 'profiles.json'),
    env: {},
    homeDir: dir,
    stdin: new Stream(),
    stdout: new Stream(),
    displayBackend: mem,
    attachProcessSignals: false,
    keyboard,
    noticeDir: dir,
    connectShell: (h) => {
      handlers = h;
      return { toast: (t) => toasts.push(t), close: () => {} };
    },
  });
  try {
    await app.start();
    await flush();
    assert.ok(handlers, 'linked to the shell');

    // In front: a prompt in a session that isn't open shows a toast, not a notice.
    events.push(ev('permission.asked', { id: 'p0', sessionID: 's1', action: 'read' }));
    await flush();
    assert.deepEqual(toasts, ['Fix the gusts needs you']);
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('opencard.')), []);
    events.push(ev('permission.replied', { requestID: 'p0' }));
    await flush();

    handlers!.onPause();
    assert.deepEqual(keyboardCalls, ['start', 'close']);
    const frame = mem.lastPixels;
    app.render();
    assert.equal(mem.lastPixels, frame, 'nothing drawn while paused');

    events.push(ev('permission.asked', { id: 'p1', sessionID: 's1', action: 'bash' }));
    await flush();
    const notice = fs.readFileSync(path.join(dir, 'opencard.s1'), 'utf8');
    assert.match(notice, /^title=Approve bash$/m);
    assert.match(notice, /^body=Fix the gusts is waiting on you$/m);

    events.push(ev('permission.replied', { requestID: 'p1' }));
    await flush();
    assert.equal(fs.existsSync(path.join(dir, 'opencard.s1')), false, 'answered elsewhere: notice removed');

    events.push(ev('form.created', { form: { id: 'f1', sessionID: 's1', title: 'Which branch?' } }));
    await flush();
    assert.match(fs.readFileSync(path.join(dir, 'opencard.s1'), 'utf8'), /^title=Answer: Which branch\?$/m);

    handlers!.onResume();
    assert.deepEqual(keyboardCalls, ['start', 'close', 'start']);
    assert.equal(fs.existsSync(path.join(dir, 'opencard.s1')), false, 'opening OpenCard clears its notices');
    assert.notEqual(mem.lastPixels, frame, 'redrawn on resume');
  } finally {
    events.end();
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
