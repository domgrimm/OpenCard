import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSessionSync, type OpenCodeClient, type SessionSyncState } from './client.ts';

test('retryNow skips the backoff wait and nextRetryAt is exposed while waiting', async () => {
  let subscribes = 0;
  const client = {
    event: {
      subscribe: () => {
        subscribes += 1;
        throw new Error('ECONNREFUSED');
      },
    },
  } as unknown as OpenCodeClient;

  const states: SessionSyncState[] = [];
  const sync = createSessionSync(client, {
    sessionID: 's1',
    backoff: { initialDelayMs: 60_000, maxDelayMs: 60_000, jitter: 0 },
  });
  sync.subscribe((state) => states.push(state));
  sync.start();
  await new Promise((r) => setTimeout(r, 5));

  assert.equal(subscribes, 1);
  const waiting = sync.getState();
  assert.equal(waiting.connectionPhase, 'reconnecting');
  assert.equal(waiting.reconnectAttempt, 1);
  assert.ok(waiting.nextRetryAt !== undefined && waiting.nextRetryAt > Date.now() + 50_000);

  sync.retryNow();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(subscribes, 2, 'reconnected without waiting 60s');
  assert.equal(sync.getState().reconnectAttempt, 2);

  await sync.stop();
  assert.equal(sync.getState().nextRetryAt, undefined);
  assert.ok(states.some((s) => s.nextRetryAt !== undefined));
});
