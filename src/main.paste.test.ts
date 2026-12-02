import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createMemoryBackend } from './gui/backend.ts';
import { createOpenCardApp } from './main.ts';
import type { PasteBridge, PasteBridgeOptions } from './pastebridge.ts';
import { createDefaultProfilesConfig } from './profiles.ts';

const CODE = 'q8ZtRw3KvN7pLx2Mc9FhYa4EjB6sUk1DgT5nHr0WeQi';

class FakeIO extends EventEmitter {
  readonly isTTY = true;
  columns = 40;
  rows = 13;
  setRawMode(): void {}
  resume(): void {}
  pause(): void {}
  setEncoding(): void {}
  write(): boolean {
    return true;
  }
}

function fakeBridgeFactory() {
  const started: { opts: PasteBridgeOptions; stopped: boolean }[] = [];
  const factory = (opts: PasteBridgeOptions): PasteBridge => {
    const entry = { opts, stopped: false };
    started.push(entry);
    return {
      url: 'http://192.168.1.42:8731/k7q2-m9xz',
      host: '192.168.1.42',
      port: 8731,
      token: 'k7q2-m9xz',
      expiresAt: Date.now() + 180_000,
      encrypted: false,
      get closed() {
        return entry.stopped;
      },
      stop: () => {
        entry.stopped = true;
      },
    };
  };
  return { started, factory };
}

function makeApp(factory: (opts: PasteBridgeOptions) => PasteBridge, tmpDir: string) {
  const io = new FakeIO();
  return createOpenCardApp({
    initialView: 'connect',
    profilesConfig: createDefaultProfilesConfig(),
    profilesPath: path.join(tmpDir, 'profiles.json'),
    env: {},
    cwd: tmpDir,
    homeDir: tmpDir,
    stdin: io as never,
    stdout: io as never,
    displayBackend: createMemoryBackend(),
    attachProcessSignals: false,
    startPasteBridge: factory,
    makeClient: () => {
      throw new Error('pair attempted');
    },
  });
}

test('paste flow: open, visit, receive, discard / edit / pair, and the bridge always stops', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencard-paste-'));
  const { started, factory } = fakeBridgeFactory();
  const app = makeApp(factory, tmpDir);
  try {
    await app.start();
    const entered = app.getState().connect.baseUrl;

    await app.dispatchKeyAction({ type: 'paste_remote' });
    assert.equal(app.getState().paste?.phase, 'waiting');
    started[0]!.opts.onVisit?.('192.168.1.23');
    assert.equal(app.getState().paste?.visitedBy, '.23');
    started[0]!.opts.onVisit?.('192.168.1.99');
    assert.equal(app.getState().paste?.visitedBy, '.99 +1');
    started[0]!.opts.onVisit?.('192.168.1.23');
    assert.equal(app.getState().paste?.visitedBy, '.23 +1', 'latest visitor shown');

    // Alt n: new address stops the old bridge.
    await app.dispatchKeyAction({ type: 'regenerate' });
    assert.equal(started.length, 2);
    assert.equal(started[0]!.stopped, true);
    started[0]!.opts.onReceive?.({ sender: 'x', code: CODE, loopback: false });
    assert.equal(app.getState().paste?.phase, 'waiting', 'stale bridge ignored');

    started[1]!.opts.onReceive?.({
      sender: '192.168.1.23',
      code: CODE,
      origin: 'http://127.0.0.1:49374',
      host: '127.0.0.1',
      loopback: true,
    });
    const confirm = app.getState().paste;
    assert.equal(confirm?.phase, 'confirm');
    assert.equal(confirm?.received?.server, entered);
    assert.equal(confirm?.received?.linkHost, '127.0.0.1');

    // n discards: nothing is applied.
    await app.dispatchKeyAction({ type: 'reject' });
    assert.equal(app.getState().paste, null);
    assert.equal(app.getState().connect.secret, '');

    // e edits: fields filled, back on the connect screen.
    await app.dispatchKeyAction({ type: 'paste_remote' });
    started[2]!.opts.onReceive?.({
      sender: '192.168.1.23',
      code: CODE,
      origin: 'http://100.84.12.7:49374',
      host: '100.84.12.7',
      loopback: false,
    });
    await app.dispatchKeyAction({ type: 'edit_item' });
    let connect = app.getState().connect;
    assert.equal(app.getState().paste, null);
    assert.equal(connect.baseUrl, 'http://100.84.12.7:49374');
    assert.equal(connect.authMethod, 'pair-code');
    assert.equal(connect.secret, CODE);
    assert.equal(connect.step, 2, 'lands on the pairing step');
    assert.equal(connect.method, 'pair');

    // Enter redeems on the pairing step; nothing is saved until step 3 names the profile.
    await app.dispatchKeyAction({ type: 'paste_remote' });
    started[3]!.opts.onReceive?.({ sender: '192.168.1.23', code: CODE, loopback: false });
    await app.dispatchKeyAction({ type: 'submit' });
    connect = app.getState().connect;
    assert.equal(connect.authMethod, 'pair-code');
    assert.match(connect.errorMessage ?? '', /pair attempted/);
    assert.equal(connect.step, 2);
    assert.equal(fs.existsSync(path.join(tmpDir, 'profiles.json')), false, 'no profile overwritten');

    // Expiry shows an error; app stop stops an open bridge.
    await app.dispatchKeyAction({ type: 'paste_remote' });
    started[4]!.opts.onClose?.('expired');
    assert.equal(app.getState().paste?.phase, 'error');
    assert.equal(started[4]!.stopped, true);
    await app.dispatchKeyAction({ type: 'regenerate' });
    assert.equal(app.getState().paste?.phase, 'waiting');
  } finally {
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  assert.ok(started.every((s) => s.stopped), 'every bridge stopped');
});
