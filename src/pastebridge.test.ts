import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PASTE_BRIDGE_MAX_BODY,
  generateBridgeToken,
  parsePairingInput,
  selectBridgeAddress,
  startPasteBridge,
  type PasteBridgeCloseReason,
  type PasteBridgeReceived,
} from './pastebridge.ts';

const CODE = 'q8ZtRw3KvN7pLx2Mc9FhYa4EjB6sUk1DgT5nHr0WeQi';

function post(url: string, link: string, extra: Record<string, string> = {}): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...extra },
    body: new URLSearchParams({ link }).toString(),
  });
}

function startTestBridge(overrides: Parameters<typeof startPasteBridge>[0] = {}) {
  const received: PasteBridgeReceived[] = [];
  const visits: string[] = [];
  const closes: PasteBridgeCloseReason[] = [];
  const bridge = startPasteBridge({
    bindAddress: '127.0.0.1',
    onReceive: (r) => received.push(r),
    onVisit: (ip) => visits.push(ip),
    onClose: (reason) => closes.push(reason),
    ...overrides,
  });
  return { bridge, received, visits, closes };
}

test('token is 8 chars from a 32-symbol alphabet with a dash (40 bits)', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 50; i++) {
    const t = generateBridgeToken();
    assert.match(t, /^[a-km-np-z2-9]{4}-[a-km-np-z2-9]{4}$/);
    seen.add(t);
  }
  assert.ok(seen.size > 45);
});

test('address selection prefers Tailscale, then first non-virtual LAN IPv4, skipping internal and link-local', () => {
  const lan = { address: '192.168.1.42', family: 'IPv4', internal: false } as never;
  const lo = { address: '127.0.0.1', family: 'IPv4', internal: true } as never;
  const ll = { address: '169.254.3.3', family: 'IPv4', internal: false } as never;
  const ts = { address: '100.84.12.7', family: 'IPv4', internal: false } as never;
  const dock = { address: '172.17.0.1', family: 'IPv4', internal: false } as never;
  assert.deepEqual(selectBridgeAddress({ lo: [lo], wlan0: [ll, lan], tailscale0: [ts] }), {
    address: '100.84.12.7',
    encrypted: true,
  });
  // CGNAT handed out by Wi-Fi (not a tunnel interface) is plain LAN, not encrypted.
  assert.deepEqual(selectBridgeAddress({ wlan0: [ts] }), { address: '100.84.12.7', encrypted: false });
  assert.deepEqual(selectBridgeAddress({ docker0: [dock], wlan0: [lan] }), {
    address: '192.168.1.42',
    encrypted: false,
  });
  assert.deepEqual(selectBridgeAddress({ docker0: [dock] }), { address: '172.17.0.1', encrypted: false });
  assert.equal(selectBridgeAddress({ lo: [lo], eth0: [ll] }), null);
});

test('parses full links, scheme-less links, path prefixes and bare codes; rejects junk', () => {
  assert.deepEqual(parsePairingInput(`  http://127.0.0.1:49374/auth/connect/${CODE}\n`), {
    code: CODE,
    origin: 'http://127.0.0.1:49374',
    host: '127.0.0.1',
    loopback: true,
  });
  assert.deepEqual(parsePairingInput(`https://oc.example.com/team/auth/connect/${CODE}/`), {
    code: CODE,
    origin: 'https://oc.example.com/team',
    host: 'oc.example.com',
    loopback: false,
  });
  assert.equal(parsePairingInput(`100.84.12.7:49374/auth/connect/${CODE}`)?.origin, 'http://100.84.12.7:49374');
  assert.equal(parsePairingInput(`http://localhost:4096/auth/connect/${CODE}`)?.loopback, true);
  assert.equal(parsePairingInput(`http://[::1]:4096/auth/connect/${CODE}`)?.loopback, true);
  assert.equal(parsePairingInput(`http://[::ffff:127.0.0.1]:4096/auth/connect/${CODE}`)?.loopback, true);
  assert.equal(parsePairingInput(`http://localhost.:4096/auth/connect/${CODE}`)?.loopback, true);
  assert.deepEqual(parsePairingInput(CODE), { code: CODE, loopback: false });
  assert.equal(parsePairingInput(''), null);
  assert.equal(parsePairingInput('short'), null);
  assert.equal(parsePairingInput('has spaces in it here'), null);
  assert.equal(parsePairingInput(`javascript://x/auth/connect/${CODE}`), null);
  assert.equal(parsePairingInput(`http://u:p@host/auth/connect/${CODE}`), null);
  assert.equal(parsePairingInput('http://host/auth/connect/<script>alert(1)</script>'), null);
  assert.equal(parsePairingInput(`http://host/other/${CODE}`), null);
});

test('wrong paths 404, the token path serves the form and records the visitor', async () => {
  const { bridge, visits } = startTestBridge();
  try {
    assert.match(bridge.url, /^http:\/\/127\.0\.0\.1:\d+\/[a-z2-9]{4}-[a-z2-9]{4}$/);
    assert.equal(bridge.encrypted, false);
    const base = `http://127.0.0.1:${bridge.port}`;
    assert.equal((await fetch(`${base}/`)).status, 404);
    assert.equal((await fetch(`${base}/${bridge.token}x`)).status, 404);
    assert.equal((await fetch(`${base}/abcd-efgh`)).status, 404);
    const page = await fetch(bridge.url);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'none'/);
    const html = await page.text();
    assert.match(html, /Send a pairing link to your Cardputer/);
    assert.match(html, /plain HTTP/);
    assert.doesNotMatch(html, /<script|https?:\/\/(?!127\.0\.0\.1:49374\/auth\/connect\/\.\.\.)/);
    assert.deepEqual(visits, ['127.0.0.1']);
  } finally {
    bridge.stop();
  }
});

test('first valid POST wins and the bridge closes (single use)', async () => {
  const { bridge, received, closes } = startTestBridge();
  try {
    const bad = await post(bridge.url, 'not a link');
    assert.equal(bad.status, 400);
    assert.equal(received.length, 0);
    const ok = await post(bridge.url, `http://127.0.0.1:49374/auth/connect/${CODE}`);
    assert.equal(ok.status, 200);
    assert.doesNotMatch(await ok.text(), new RegExp(CODE));
    assert.equal(received.length, 1);
    assert.equal(received[0]!.code, CODE);
    assert.equal(received[0]!.sender, '127.0.0.1');
    assert.equal(received[0]!.loopback, true);
    assert.equal(bridge.closed, true);
    assert.deepEqual(closes, ['received']);
    const again = await post(bridge.url, CODE).catch(() => null);
    assert.ok(again === null || again.status === 410);
    assert.equal(received.length, 1);
  } finally {
    bridge.stop();
  }
});

test('body cap, content type, origin and host checks reject without receiving', async () => {
  const { bridge, received } = startTestBridge();
  try {
    const big = await fetch(bridge.url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `link=${'a'.repeat(PASTE_BRIDGE_MAX_BODY + 10)}`,
    }).catch(() => null);
    assert.ok(big === null || big.status === 413);
    const json = await fetch(bridge.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ link: CODE }),
    });
    assert.equal(json.status, 415);
    assert.equal((await post(bridge.url, CODE, { origin: 'http://evil.example' })).status, 403);
    assert.equal((await fetch(bridge.url, { headers: { host: 'evil.example' } })).status, 421);
    assert.equal((await fetch(bridge.url, { method: 'PUT' })).status, 405);
    assert.equal(received.length, 0);
    assert.equal(bridge.closed, false);
  } finally {
    bridge.stop();
  }
});

test('bridge stops after too many bad requests', async () => {
  const { bridge, closes } = startTestBridge({ maxBadRequests: 3 });
  const base = `http://127.0.0.1:${bridge.port}`;
  for (let i = 0; i < 3; i++) {
    await fetch(`${base}/guess-${i}`).catch(() => null);
  }
  assert.equal(bridge.closed, true);
  assert.deepEqual(closes, ['abuse']);
});

test('TTL expiry closes the bridge and refuses late posts', async () => {
  let clock = 1_000;
  const { bridge, received, closes } = startTestBridge({ ttlMs: 60_000, now: () => clock });
  try {
    assert.equal(bridge.expiresAt, 61_000);
    clock = 61_000;
    const late = await post(bridge.url, CODE).catch(() => null);
    assert.ok(late === null || late.status === 410);
    assert.equal(received.length, 0);
    assert.deepEqual(closes, ['expired']);
  } finally {
    bridge.stop();
  }
  const timed = startTestBridge({ ttlMs: 20 });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(timed.bridge.closed, true);
  assert.deepEqual(timed.closes, ['expired']);
});

test('start throws when there is no usable network address', () => {
  assert.throws(() => startPasteBridge({ interfaces: () => ({}) }), /No network address/);
});
