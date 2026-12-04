import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SessionInfo } from '@opencode/client';
import { createDefaultGuiState, getGuiKeyContext, renderGuiFrame } from '../renderer.ts';
import { GUI_THEME } from '../types.ts';
import { buildKeySheet, formatKeycapLabel } from './help.ts';
import { groupProjectsByFolder, projectRowLayout, visibleProjects } from './projects.ts';
import {
  compactDirectory,
  orderSessionItems,
  sessionStateLine,
  SESSIONS_VISIBLE_ROWS,
} from './sessions.ts';

function session(id: string, title: string): SessionInfo {
  return {
    id,
    projectID: 'p',
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1, updated: 2 },
    title,
    location: { directory: '/x' },
  } as SessionInfo;
}

test('waiting sessions sort first and the filter matches titles case-insensitively', () => {
  const items = [
    { session: session('a', 'Alpha') },
    { session: session('b', 'Beta'), running: true },
    { session: session('c', 'Gamma'), pendingKind: 'form' as const, pendingLabel: 'pick db' },
  ];
  assert.deepEqual(orderSessionItems(items).map((i) => i.session.id), ['c', 'a', 'b']);
  assert.deepEqual(orderSessionItems(items, 'ALP').map((i) => i.session.id), ['a']);
  assert.equal(sessionStateLine(items[2]!).text, '▲ waiting on you · answer pick db');
  assert.equal(
    sessionStateLine({ session: session('d', 'D'), pendingPermissions: 1, pendingLabel: 'bash' }).text,
    '▲ waiting on you · approve bash',
  );
  assert.equal(sessionStateLine({ ...items[1]!, runningDetail: 'edit a.ts' }).text, '● running · edit a.ts');
  assert.equal(sessionStateLine({ ...items[0]!, messageCount: 1 }).text, 'idle · 1 message');
  assert.equal(compactDirectory('/home/me/dev/x', '/home/me'), '~/dev/x');
  assert.equal(SESSIONS_VISIBLE_ROWS, 5);
});

test('sessions view draws amber state line, no header chips, and filter routes to picker keys', () => {
  const base = createDefaultGuiState({ activeView: 'sessions', connection: 'connected' });
  const state = {
    ...base,
    sessions: {
      ...base.sessions,
      directory: '~/dev/opencard',
      items: [{ session: session('a', 'Add pairing flow'), pendingPermissions: 1, pendingLabel: 'bash' }],
    },
  };
  const canvas = renderGuiFrame(state);
  // Selected first row: accent bar on the left edge of the 22px row at y=29.
  assert.equal(canvas.getPixel(0, 30), GUI_THEME.accent);
  let amber = 0;
  for (let x = 17; x < 200; x++) {
    for (let y = 41; y < 50; y++) if (canvas.getPixel(x, y) === GUI_THEME.yellow) amber++;
  }
  assert.ok(amber > 20, 'waiting line renders amber');
  assert.equal(getGuiKeyContext({ ...state, sessions: { ...state.sessions, filtering: true } }), 'picker');
});

test('keys overlay sheet comes from keymap labels', () => {
  assert.equal(formatKeycapLabel('Alt+Enter'), 'Alt⏎');
  assert.equal(formatKeycapLabel('Ctrl+N'), 'Ctrl n');
  assert.equal(formatKeycapLabel('Enter'), '⏎');
  const [left, right] = buildKeySheet('chat');
  const keys = Object.fromEntries(left[0]!.rows.map((r) => [r.label, r.key]));
  assert.deepEqual(keys, {
    send: '⏎',
    'new line': 'Alt⏎',
    'stop run': 'Esc',
    scroll: 'Alt jk',
    'next agent': 'Tab',
    model: 'Alt m',
    'show thinking': 'Alt t',
  });
  assert.deepEqual(right.map((s) => s.title), ['GO TO', 'WHEN ASKED']);
  assert.equal(right[1]!.rows[0]!.tone, 'warn');
  const [sessionsLeft] = buildKeySheet('sessions');
  assert.equal(sessionsLeft[0]!.rows.find((r) => r.label === 'filter')?.key, '/');
  const [connectLeft] = buildKeySheet('connect');
  assert.equal(connectLeft[0]!.rows.find((r) => r.label === 'paste from device')?.key, 'Alt p');
  assert.equal(connectLeft[0]!.rows.find((r) => r.label === 'ask server')?.key, 'Alt r');
  const [pasteLeft] = buildKeySheet('paste');
  assert.equal(pasteLeft[0]!.rows.find((r) => r.label === 'new address')?.key, 'Alt n');
});

test('projects group by folder: one row per folder, every record id kept, newest first', () => {
  const t = (active: number, archived?: number) => ({ created: 1, updated: 1, active, ...(archived ? { archived } : {}) });
  const rows = groupProjectsByFolder([
    { id: 'git-new', canonical: '/home/me/dev/OpenCard', time: t(300) },
    { id: 'rplay', canonical: '/home/me/dev/RPlay', time: t(200) },
    { id: 'git-old', canonical: '/home/me/dev/OpenCard', time: t(250) },
    { id: 'pre-git', name: 'OpenCard app', canonical: '/home/me/dev/OpenCard', time: t(100) },
    { id: 'gone', canonical: '/home/me/dev/Gone', time: t(999, 5) },
  ]);
  assert.deepEqual(rows.map((r) => [r.name, r.id, r.ids, r.activeAt]), [
    ['OpenCard app', 'git-new', ['git-new', 'git-old', 'pre-git'], 300],
    ['RPlay', 'rplay', ['rplay'], 200],
  ]);
});

test('Projects show recent ones (and any waiting); older ones sit behind a toggle; / searches all', () => {
  const day = 24 * 60 * 60 * 1000;
  const now = 100 * day;
  const p = (name: string, ageDays: number, waiting = 0) => ({
    id: name, ids: [name], name, directory: `/home/me/${name}`, activeAt: now - ageDays * day, waiting,
  });
  const all = [p('fresh', 1), p('month', 29), p('stale', 45), p('stale-but-waiting', 90, 1), p('ancient', 400)];
  const recent = visibleProjects(all, { nowMs: now, showOlder: false, filter: '' });
  assert.deepEqual(recent.items.map((r) => r.name), ['fresh', 'month', 'stale-but-waiting']);
  assert.equal(recent.olderCount, 2);
  assert.deepEqual(projectRowLayout(3, 2), { toggleRow: 3, allRow: 4, rowCount: 5 });
  assert.equal(visibleProjects(all, { nowMs: now, showOlder: true, filter: '' }).items.length, 5);
  const found = visibleProjects(all, { nowMs: now, showOlder: false, filter: 'ANC' });
  assert.deepEqual([found.items.map((r) => r.name), found.olderCount], [['ancient'], 0], 'filter searches old ones too');
  assert.deepEqual(visibleProjects(all, { nowMs: now, showOlder: false, filter: 'me/sta' }).items.map((r) => r.name), ['stale', 'stale-but-waiting']);
  const allOld = visibleProjects([p('a', 50), p('b', 60)], { nowMs: now, showOlder: false, filter: '' });
  assert.deepEqual([allOld.items.length, allOld.olderCount], [2, 0], 'nothing recent: list everything, no toggle');
  assert.deepEqual(projectRowLayout(2, 0), { toggleRow: -1, allRow: 2, rowCount: 3 });
});
