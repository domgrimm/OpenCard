/**
 * Gh0st OS integration (https://github.com/therezor/CardPuterZeroOS): the
 * shell link that pauses/resumes the app, and notice files for alerts while
 * OpenCard runs in the background. Absent on the stock launcher. Zero deps.
 */
import fs from 'node:fs';
import path from 'node:path';

export interface ShellLinkHandlers {
  /** Stop drawing and reading keys; the link answers `paused` after this returns. */
  onPause(): void;
  /** In front again: reopen the keyboard and redraw everything. */
  onResume(): void;
}

export interface ShellLink {
  /** One-line message shown briefly over whatever is in front. */
  toast(text: string): void;
  close(): void;
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/[\t\r\n]+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * Speak the shell link on the inherited `GH0ST_SHELL_FD` socket (SOCK_SEQPACKET:
 * one tab-separated message per packet). Returns undefined off Gh0st OS.
 */
export function connectShellLink(
  env: Record<string, string | undefined>,
  handlers: ShellLinkHandlers,
): ShellLink | undefined {
  const raw = env.GH0ST_SHELL_FD?.trim();
  const fd = raw && /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(fd)) return undefined;

  let closed = false;
  const send = (...parts: string[]) => {
    if (closed) return;
    try {
      fs.writeSync(fd, Buffer.from(parts.join('\t')));
    } catch {
      // The shell went away; keep running as a plain app.
    }
  };
  const stream = fs.createReadStream('', { fd, highWaterMark: 8192, autoClose: false });
  stream.on('data', (chunk) => {
    const [verb] = chunk.toString().split('\t');
    if (verb === 'pause') {
      handlers.onPause();
      // The shell waits up to 100 ms for this before freezing the app.
      send('paused');
    } else if (verb === 'resume') {
      handlers.onResume();
    }
  });
  stream.on('error', () => {
    closed = true;
  });
  send('hello', '5');

  return {
    toast: (text) => send('toast', oneLine(text, 60)),
    close() {
      closed = true;
      stream.destroy();
    },
  };
}

/** Where apps drop notices: `$XDG_STATE_HOME/gh0st/notify` (default `~/.local/state`). */
export function gh0stNoticeDir(env: Record<string, string | undefined>, homeDir: string): string {
  const state = env.XDG_STATE_HOME?.trim() || path.join(homeDir, '.local', 'state');
  return path.join(state, 'gh0st', 'notify');
}

/** Notice names allow lowercase letters, digits, - and _ only. */
export function noticeTag(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'notice';
}

export interface Notice {
  readonly title: string;
  readonly body?: string;
  readonly tone?: 'info' | 'ok' | 'warning' | 'critical';
  /** Tile badge count. */
  readonly count?: number;
}

/** Post (or replace) the notice `opencard.<tag>`; Enter on it opens OpenCard. */
export function writeNotice(dir: string, tag: string, notice: Notice): void {
  const name = `opencard.${noticeTag(tag)}`;
  const lines = [
    `title=${oneLine(notice.title, 60)}`,
    ...(notice.body ? [`body=${oneLine(notice.body, 120)}`] : []),
    `tone=${notice.tone ?? 'warning'}`,
    `time=${Math.floor(Date.now() / 1000)}`,
    'open=opencard',
    ...(notice.count !== undefined ? [`count=${notice.count}`] : []),
  ];
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Write hidden, then rename, so the shell never reads half a notice.
  const tmp = path.join(dir, `.${name}`);
  fs.writeFileSync(tmp, `${lines.join('\n')}\n`, { mode: 0o600 });
  fs.renameSync(tmp, path.join(dir, name));
}

export function removeNotice(dir: string, tag: string): void {
  try {
    fs.unlinkSync(path.join(dir, `opencard.${noticeTag(tag)}`));
  } catch {
    // Already cleared by the user or never posted.
  }
}
