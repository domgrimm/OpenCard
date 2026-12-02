/**
 * One-shot LAN "paste bridge": while the paste screen is open, serve a single
 * form page at a random one-time path so a phone/laptop can send an
 * `opencode pair` link to the Cardputer. Zero deps (`Bun.serve`). The payload
 * is handed to the caller in memory only; it is never logged or persisted.
 */
import os from 'node:os';
import { timingSafeEqual } from 'node:crypto';

export const PASTE_BRIDGE_TTL_MS = 3 * 60_000;
export const PASTE_BRIDGE_MAX_BODY = 4096;
export const PASTE_BRIDGE_MAX_BAD_REQUESTS = 20;
const CONNECT_MARKER = '/auth/connect/';
const CODE_RE = /^[A-Za-z0-9._~-]{8,512}$/;
// 32 symbols (no l/o/0/1) so each random byte & 31 is unbiased: 8 chars = 40 bits.
const TOKEN_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';

export type PasteBridgeCloseReason = 'received' | 'expired' | 'stopped' | 'abuse';

/** A pairing link or bare code, parsed from what the other device sent. */
export interface ParsedPairingInput {
  readonly code: string;
  /** Link origin plus any path prefix before `/auth/connect/` (absent for a bare code). */
  readonly origin?: string;
  /** Link hostname without brackets (absent for a bare code). */
  readonly host?: string;
  /** True when the link points at loopback, i.e. only meaningful on the server itself. */
  readonly loopback: boolean;
}

export interface PasteBridgeReceived extends ParsedPairingInput {
  /** IP address of the device that sent the paste. */
  readonly sender: string;
}

export interface PasteBridgeOptions {
  /** Bind here instead of auto-selecting Tailscale/LAN (tests use 127.0.0.1). */
  readonly bindAddress?: string;
  readonly port?: number;
  readonly ttlMs?: number;
  readonly maxBadRequests?: number;
  readonly interfaces?: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>;
  readonly now?: () => number;
  readonly onVisit?: (ip: string) => void;
  readonly onReceive?: (received: PasteBridgeReceived) => void;
  readonly onClose?: (reason: PasteBridgeCloseReason) => void;
}

export interface PasteBridge {
  readonly url: string;
  readonly host: string;
  readonly port: number;
  readonly token: string;
  readonly expiresAt: number;
  /** True only on the Tailscale (WireGuard) interface; otherwise plain HTTP on the LAN. */
  readonly encrypted: boolean;
  readonly closed: boolean;
  stop(): void;
}

/** Random one-time path token like `k7q2-m9xz` (40 bits from `crypto.getRandomValues`). */
export function generateBridgeToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    if (i === 4) out += '-';
    out += TOKEN_ALPHABET[bytes[i]! & 31];
  }
  return out;
}

function isTailscaleIPv4(address: string): boolean {
  const m = /^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(address);
  return m !== null && Number(m[1]) >= 64 && Number(m[1]) <= 127;
}

// CGNAT space is only trusted as WireGuard-encrypted on a Tailscale/WireGuard interface.
const TUNNEL_IFACE_RE = /^(tailscale|utun|wg)/;
const VIRTUAL_IFACE_RE = /^(docker|br-|virbr|veth|vmnet|vboxnet|lxc|lxd|cni|flannel|podman)/;

/** Prefer the Tailscale address (encrypted), else the first non-virtual LAN IPv4. */
export function selectBridgeAddress(
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]>,
): { address: string; encrypted: boolean } | null {
  const candidates: { name: string; address: string }[] = [];
  for (const [name, list] of Object.entries(interfaces)) {
    for (const info of list ?? []) {
      const family = info.family as string | number;
      if ((family !== 'IPv4' && family !== 4) || info.internal) continue;
      if (info.address.startsWith('169.254.')) continue;
      candidates.push({ name, address: info.address });
    }
  }
  const isTunnel = (c: { name: string; address: string }) =>
    TUNNEL_IFACE_RE.test(c.name) && isTailscaleIPv4(c.address);
  const tailscale = candidates.find(isTunnel);
  if (tailscale) return { address: tailscale.address, encrypted: true };
  const lan = candidates.find((c) => !VIRTUAL_IFACE_RE.test(c.name)) ?? candidates[0];
  return lan ? { address: lan.address, encrypted: false } : null;
}

/** Whether `address` is assigned to a Tailscale/WireGuard interface. */
function isTunnelAddress(
  address: string,
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]>,
): boolean {
  return Object.entries(interfaces).some(
    ([name, list]) =>
      TUNNEL_IFACE_RE.test(name) &&
      isTailscaleIPv4(address) &&
      (list ?? []).some((info) => info.address === address),
  );
}

export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  return (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h === '::1' ||
    h === '::' ||
    h === '0.0.0.0' ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h) ||
    /^::ffff:(127\.\d{1,3}\.\d{1,3}\.\d{1,3}|7f[0-9a-f]{2}:[0-9a-f]{1,4})$/.test(h)
  );
}

/** Accept a full `.../auth/connect/<code>` link (with or without scheme) or a bare code. */
export function parsePairingInput(raw: string): ParsedPairingInput | null {
  const text = raw.trim();
  if (!text || text.length > 2048) return null;
  if (!text.includes(CONNECT_MARKER)) {
    return CODE_RE.test(text) ? { code: text, loopback: false } : null;
  }
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  const idx = url.pathname.indexOf(CONNECT_MARKER);
  if (idx < 0) return null;
  let code: string;
  try {
    code = decodeURIComponent(url.pathname.slice(idx + CONNECT_MARKER.length)).replace(/\/+$/, '');
  } catch {
    return null;
  }
  if (!CODE_RE.test(code)) return null;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  return {
    code,
    origin: `${url.origin}${url.pathname.slice(0, idx)}`,
    host,
    loopback: isLoopbackHost(host),
  };
}

function normalizeIp(ip: string | undefined): string {
  if (!ip) return 'unknown';
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

function tokensEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function formatRemaining(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

const SECURITY_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy':
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};

function textResponse(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' },
  });
}

function htmlResponse(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8' },
  });
}

const PAGE_STYLE = `body{margin:0;background:#0b0e14;color:#f1f5f9;font:16px/1.5 system-ui,sans-serif}
main{max-width:480px;margin:0 auto;padding:40px 24px 32px;display:flex;flex-direction:column;gap:24px}
.brand,code,textarea{font-family:ui-monospace,Menlo,Consolas,monospace}.brand{font-size:14px;color:#38bdf8}
h1{margin:0;font-size:26px;line-height:1.2;font-weight:600}p{margin:0;color:#94a3b8}
code{font-size:14px;color:#f1f5f9;background:#131822;padding:1px 5px;border-radius:4px}
form{display:flex;flex-direction:column;gap:16px}label{font-weight:600;font-size:15px}
textarea{box-sizing:border-box;width:100%;padding:12px 14px;font-size:15px;color:#f1f5f9;background:#0e131c;border:2px solid #38bdf8;border-radius:8px;resize:none}
.hint{font-size:14px;color:#94a3b8}button{height:52px;border:0;border-radius:8px;background:#38bdf8;color:#06131f;font:600 17px system-ui,sans-serif}
.note{display:flex;flex-direction:column;gap:12px;padding:16px;background:#131822;border:1px solid #202938;border-radius:8px;font-size:14px;color:#94a3b8}
.warn{color:#f5c56b}.err{color:#f87171}`;

function renderPage(body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="same-origin"><link rel="icon" href="data:,"><title>OpenCard pairing</title><style>${PAGE_STYLE}</style></head><body><main>${body}</main></body></html>`;
}

function renderFormPage(remainingMs: number, encrypted: boolean, error?: string): string {
  return renderPage(`<div><div class="brand">OpenCard</div><h1>Send a pairing link to your Cardputer</h1>
<p>Run <code>opencode pair</code> on the server, copy the link it prints, and paste it here.</p></div>
<form method="post" autocomplete="off"><label for="pair-link">Pairing link or code</label>
<textarea id="pair-link" name="link" rows="4" maxlength="2048" required autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="http://127.0.0.1:49374/auth/connect/..."></textarea>
${error ? `<span class="hint err">${error}</span>` : ''}<span class="hint">If the link says 127.0.0.1, your Cardputer keeps the server address you already entered.</span>
<button type="submit">Send to Cardputer</button></form>
<div class="note"><span>This page works once and closes in ${formatRemaining(remainingMs)}.</span>
<span>Your Cardputer shows what you sent and asks you to confirm before it pairs.</span>
${encrypted ? '' : '<span class="warn">It\'s sent over plain HTTP on this network. Use it on networks you trust.</span>'}</div>`);
}

const SENT_PAGE = renderPage(`<div><div class="brand">OpenCard</div><h1>Sent</h1></div>
<p>Check your Cardputer and confirm there before it pairs. This page is now closed.</p>`);

/**
 * Start the one-shot bridge. Throws when no usable network address exists.
 * First valid POST wins; the bridge then closes. It also closes on TTL expiry,
 * `stop()`, or after too many bad requests.
 */
export function startPasteBridge(options: PasteBridgeOptions = {}): PasteBridge {
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? PASTE_BRIDGE_TTL_MS;
  const maxBad = options.maxBadRequests ?? PASTE_BRIDGE_MAX_BAD_REQUESTS;
  const interfaces = (options.interfaces ?? os.networkInterfaces)();
  const bind = options.bindAddress
    ? { address: options.bindAddress, encrypted: isTunnelAddress(options.bindAddress, interfaces) }
    : selectBridgeAddress(interfaces);
  if (!bind) {
    throw new Error('No network address. Join Wi-Fi or Tailscale first.');
  }
  const { address, encrypted } = bind;
  const token = generateBridgeToken();
  const tokenPath = `/${token}`;
  const expiresAt = now() + ttlMs;
  let closed = false;
  let badRequests = 0;

  const close = (reason: PasteBridgeCloseReason): void => {
    if (closed) return;
    closed = true;
    clearTimeout(ttlTimer);
    // Stop listening now; give in-flight responses (the "Sent" page) a grace period before force-closing.
    void server.stop(false);
    setTimeout(() => void server.stop(true), 1000).unref?.();
    options.onClose?.(reason);
  };

  const rejectBad = (status: number, body: string): Response => {
    badRequests += 1;
    if (badRequests >= maxBad) close('abuse');
    return textResponse(status, body);
  };

  const server = Bun.serve({
    hostname: address,
    port: options.port ?? 0,
    development: false,
    maxRequestBodySize: PASTE_BRIDGE_MAX_BODY,
    error: () => textResponse(500, 'Error'),
    async fetch(req, srv) {
      if (closed || now() >= expiresAt) {
        if (!closed) close('expired');
        return textResponse(410, 'Closed');
      }
      const url = new URL(req.url);
      // DNS-rebinding guard: only answer for the exact address shown on the device.
      const expectedHost = `${address.includes(':') ? `[${address}]` : address}:${srv.port}`;
      if (req.headers.get('host') !== expectedHost) {
        return rejectBad(421, 'Misdirected request');
      }
      if (!tokensEqual(url.pathname, tokenPath) || url.search !== '') {
        if (url.pathname === '/favicon.ico') return textResponse(404, 'Not found');
        return rejectBad(404, 'Not found');
      }
      const sender = normalizeIp(srv.requestIP(req)?.address);
      if (req.method === 'GET') {
        options.onVisit?.(sender);
        return htmlResponse(200, renderFormPage(expiresAt - now(), encrypted));
      }
      if (req.method !== 'POST') {
        return rejectBad(405, 'Method not allowed');
      }
      const origin = req.headers.get('origin');
      if (origin !== null && origin !== `http://${expectedHost}`) {
        return rejectBad(403, 'Forbidden');
      }
      const type = req.headers.get('content-type') ?? '';
      if (!type.toLowerCase().startsWith('application/x-www-form-urlencoded')) {
        return rejectBad(415, 'Unsupported media type');
      }
      const declared = Number(req.headers.get('content-length') ?? '0');
      if (declared > PASTE_BRIDGE_MAX_BODY) {
        return rejectBad(413, 'Too large');
      }
      const body = await readCappedBody(req, PASTE_BRIDGE_MAX_BODY);
      if (closed) return textResponse(410, 'Closed');
      if (body === null) {
        return rejectBad(413, 'Too large');
      }
      const parsed = parsePairingInput(new URLSearchParams(body).get('link') ?? '');
      if (!parsed) {
        badRequests += 1;
        if (badRequests >= maxBad) {
          close('abuse');
          return textResponse(410, 'Closed');
        }
        return htmlResponse(
          400,
          renderFormPage(expiresAt - now(), encrypted, "That doesn't look like a pairing link or code."),
        );
      }
      close('received');
      options.onReceive?.({ ...parsed, sender });
      return htmlResponse(200, SENT_PAGE);
    },
  });

  const port = server.port ?? 0;
  const urlHost = address.includes(':') ? `[${address}]` : address;
  const ttlTimer = setTimeout(() => close('expired'), Math.max(0, expiresAt - now()));

  return {
    url: `http://${urlHost}:${port}/${token}`,
    host: address,
    port,
    token,
    expiresAt,
    encrypted,
    get closed() {
      return closed;
    },
    stop: () => close('stopped'),
  };
}

async function readCappedBody(req: Request, cap: number): Promise<string | null> {
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
