/**
 * Render README screenshots through the real pixel renderer with fixed sample
 * data: `bun run scripts/screenshots.ts [outDir] [scale]` (default docs/screenshots, 2x).
 */
import fs from 'node:fs';
import path from 'node:path';
import type { PermissionRequest, SessionInfo } from '@opencode/client';
import { createDefaultGuiState, renderGuiFrame } from '../src/gui/renderer.ts';
import type { GuiState } from '../src/gui/types.ts';
import { beginAddWizard, createConnectViewState } from '../src/gui/views/connect.ts';
import type { ProfileSummary } from '../src/profiles.ts';
import { encodePng } from './png.ts';

const NOW = Date.UTC(2026, 11, 2, 15, 30);
const MIN = 60_000;
const outDir = process.argv[2] ?? 'docs/screenshots';
// README shots are 2x; the Store wants native 320x170 (`… deploy/store/screenshots 1`).
const SCALE = Number(process.argv[3] ?? 2);

function session(id: string, title: string, updatedAgo: number): SessionInfo {
  return {
    id,
    projectID: 'proj-fw',
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: NOW - updatedAgo - 30 * MIN, updated: NOW - updatedAgo },
    title,
    location: { directory: '/home/dev/cardputer-fw' },
  } as SessionInfo;
}

const profiles: ProfileSummary[] = [
  {
    name: 'devbox',
    profile: {
      kind: 'tailscale',
      baseUrl: 'http://100.84.12.7:4096',
      tokenRef: { kind: 'basic', username: 'opencode', file: '~/.config/opencard/tokens/devbox.token' },
      lastUsedAt: new Date(NOW - 12 * MIN).toISOString(),
    },
    isDefault: true,
  },
  {
    name: 'studio-mac',
    profile: {
      kind: 'opentunnel',
      baseUrl: 'https://studio.opentunnel.xyz',
      tokenRef: { kind: 'basic', username: 'opencode', file: '~/.config/opencard/tokens/studio-mac.token' },
      lastUsedAt: new Date(NOW - 26 * 60 * MIN).toISOString(),
    },
    isDefault: false,
  },
];

const base = createDefaultGuiState({ profiles, profileName: 'devbox' });
const connected: GuiState = {
  ...base,
  connection: 'connected',
  serverInfoLabel: 'v2.4.2',
  sessions: { ...base.sessions, profileName: 'devbox', modelLabel: 'anthropic/claude-opus-5-5', agentLabel: 'build' },
};

const chatBase: GuiState['chat'] = {
  ...base.chat,
  sessionId: 's1',
  sessionTitle: 'Fix reconnect dedupe',
  modelLabel: 'anthropic/claude-opus-5-5',
  agentLabel: 'build',
  tokens: { input: 15_200, output: 3_000, reasoning: 0, cache: { read: 0, write: 0 } } as never,
  messages: [
    { id: 'u1', role: 'user', text: 'deltas show up twice after a reconnect' },
    {
      id: 'a1',
      role: 'assistant',
      text: '',
      parts: [
        { type: 'tool', tool: { id: 't1', name: 'read', status: 'completed', detail: 'src/client.ts' } },
        { type: 'reasoning', text: 'marker\nordering\ncheck' },
        {
          type: 'text',
          text: 'Deltas that arrive before the resync marker get applied twice: once live, once from the history re-fetch. Dedupe by message id fixes it.',
        },
      ],
    },
  ],
};

const permission: PermissionRequest = {
  id: 'perm-1',
  sessionID: 's1',
  action: 'bash',
  resources: ['bun test src/client.test.ts'],
  save: ['bun test *'],
} as unknown as PermissionRequest;

const pairStep = {
  ...beginAddWizard(createConnectViewState(profiles, 'devbox')),
  step: 2 as const,
  method: 'pair' as const,
  baseUrl: 'http://100.84.12.7:49374',
  baseUrlCursor: 24,
  secret: 'q8ZtRw3KvN7pLx2Mc9FhYa4EjB6sUk1DgT5nHr0WeQi',
  secretCursor: 43,
  focus: 'secret' as const,
};

const shots: Record<string, GuiState> = {
  '1-servers': { ...base, activeView: 'servers' },
  '2-pairing': { ...base, activeView: 'connect', connect: pairStep },
  '3-paste': {
    ...base,
    activeView: 'connect',
    connect: pairStep,
    paste: {
      phase: 'waiting',
      url: 'http://192.168.1.42:8731/k7q2-m9xz',
      // The paste view counts down against the real clock.
      expiresAt: Date.now() + 2 * MIN + 41_000,
      encrypted: false,
    },
  },
  '4-projects': {
    ...connected,
    activeView: 'projects',
    projects: {
      items: [
        { id: 'proj-fw', ids: ['proj-fw'], name: 'cardputer-fw', directory: '/home/dev/cardputer-fw', activeAt: NOW - 3 * MIN, waiting: 1 },
        { id: 'proj-web', ids: ['proj-web'], name: 'web-dashboard', directory: '/home/dev/web-dashboard', activeAt: NOW - 2 * 60 * MIN, waiting: 0 },
        { id: 'proj-gb', ids: ['proj-gb'], name: 'garden-bot', directory: '/home/dev/side/garden-bot', activeAt: NOW - 3 * 24 * 60 * MIN, waiting: 0 },
      ],
      selectedIndex: 0,
      scrollOffset: 0,
    },
  },
  '5-sessions': {
    ...connected,
    activeView: 'sessions',
    sessions: {
      ...connected.sessions,
      directory: 'cardputer-fw',
      totalCount: 4,
      selectedIndex: 1,
      items: [
        { session: session('s2', 'Add retry to the paste bridge', 4 * MIN), pendingPermissions: 1, pendingKind: 'permission', pendingLabel: 'bash' },
        { session: session('s1', 'Fix reconnect dedupe', 1 * MIN), running: true, runningDetail: 'edit src/client.ts' },
        { session: session('s3', 'Keymap: letter arrows', 50 * MIN), messageCount: 12 },
        { session: session('s4', 'Profiles 0600 audit', 26 * 60 * MIN), messageCount: 7 },
      ],
    },
  },
  '6-chat': {
    ...connected,
    activeView: 'chat',
    chat: {
      ...chatBase,
      status: { type: 'busy' } as never,
      runStartedAt: NOW - 42_000,
      input: { text: 'also check the 2nd delta', cursor: 24 },
    },
  },
  '7-permission': {
    ...connected,
    activeView: 'chat',
    chat: { ...chatBase, status: { type: 'busy' } as never, runStartedAt: NOW - 61_000 },
    permission: { request: permission, pendingCount: 1, selectedOption: 0 },
  },
  '8-keys': { ...connected, activeView: 'chat', chat: chatBase, helpOpen: true },
};

fs.mkdirSync(outDir, { recursive: true });
for (const [name, state] of Object.entries(shots)) {
  const canvas = renderGuiFrame(state, undefined, NOW);
  const file = path.join(outDir, `${name}.png`);
  fs.writeFileSync(file, encodePng(canvas.pixels, canvas.width, canvas.height, SCALE));
  console.log(file);
}
