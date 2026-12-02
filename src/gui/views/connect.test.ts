import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { KeyAction } from '../../keymap.ts';
import { DEFAULT_LOCAL_PROFILE, type ProfileSummary } from '../../profiles.ts';
import { PixelCanvas } from '../canvas.ts';
import { createDefaultGuiState, renderGuiFrame } from '../renderer.ts';
import { GUI_THEME, type ConnectViewState } from '../types.ts';
import {
  applyConnectKeyAction,
  beginAddWizard,
  beginEditWizard,
  buildProfileFromConnectState,
  createConnectViewState,
  enterTestStep,
  formatPairCodeRows,
  kindForPairUrl,
  normalizePairInput,
  normalizeServerUrl,
} from './connect.ts';
import { applyServersKeyAction, formatAge, formatServerDetails } from './servers.ts';

const NOW = Date.parse('2026-06-01T12:00:00.000Z');

function profiles(): ProfileSummary[] {
  return [
    {
      name: 'devbox',
      profile: {
        kind: 'tailscale',
        baseUrl: 'http://100.84.12.7:4096',
        tokenRef: { kind: 'bearer', file: 'tokens/devbox.token' },
        lastUsedAt: new Date(NOW - 2 * 3600_000).toISOString(),
      },
      isDefault: false,
      openOnBoot: true,
    },
    { name: 'local', profile: { ...DEFAULT_LOCAL_PROFILE }, isDefault: true },
    {
      name: 'laptop',
      profile: {
        kind: 'ssh-tunnel',
        baseUrl: 'http://127.0.0.1:4097',
        tokenRef: { kind: 'bearer', env: 'TOK' },
        sshTunnel: { host: 'me@laptop' },
      },
      isDefault: false,
    },
  ];
}

function run(state: ConnectViewState, ...actions: KeyAction[]): ConnectViewState {
  return actions.reduce((s, a) => applyConnectKeyAction(s, a).state, state);
}

describe('connect wizard helpers', () => {
  it('normalizes pairing input: spaces, whole links and their server', () => {
    assert.deepEqual(normalizePairInput('q8Zt Rw3K vN7p'), { code: 'q8ZtRw3KvN7p' });
    assert.deepEqual(normalizePairInput('http://100.84.12.7:49374/auth/connect/abcd1234?x=1'), {
      code: 'abcd1234',
      server: 'http://100.84.12.7:49374',
    });
    assert.deepEqual(normalizePairInput('/auth/connect/zz'), { code: 'zz' });
    assert.equal(normalizeServerUrl('100.84.12.7:49374/'), 'http://100.84.12.7:49374');
    assert.equal(normalizeServerUrl('https://x.test'), 'https://x.test');
    assert.equal(kindForPairUrl('https://abc.opentunnel.xyz'), 'opentunnel');
    assert.equal(kindForPairUrl('http://100.84.12.7:49374'), 'tailscale');
    assert.equal(kindForPairUrl('http://127.0.0.1:4096'), 'local');
  });

  it('lays out codes in groups of 4, 8 groups per row, scrolled to the cursor', () => {
    const code = 'q8ZtRw3KvN7pLx2Mc9FhYa4EjB6sUk1DgT5nHr0WeQi';
    assert.equal(code.length, 43);
    const layout = formatPairCodeRows(code, code.length);
    assert.deepEqual(layout.rows, [
      'q8Zt Rw3K vN7p Lx2M c9Fh Ya4E jB6s Uk1D',
      'gT5n Hr0W eQi',
    ]);
    assert.equal(layout.cursorRow, 1);
    assert.equal(layout.cursorCol, 13);
    const long = formatPairCodeRows('a'.repeat(70), 70);
    assert.equal(long.rows.length, 2);
    assert.equal(long.cursorRow, 1);
  });
});

describe('connect wizard reducer', () => {
  it('step 1 jumps with digits / j k and maps methods to step-2 defaults', () => {
    let s = beginAddWizard(createConnectViewState(profiles()));
    assert.equal(s.step, 1);
    s = run(s, { type: 'input', text: '3' });
    assert.equal(s.method, 'ssh');
    s = run(s, { type: 'input', text: 'j' }, { type: 'input', text: 'k' }, { type: 'input', text: 'k' });
    assert.equal(s.method, 'url');
    s = run(s, { type: 'input', text: '5' }, { type: 'submit' });
    assert.equal(s.step, 2);
    assert.equal(s.kind, 'local');
    assert.equal(s.focus, 'port');
    s = run(s, { type: 'input', text: 'x' }, { type: 'backspace' }, { type: 'input', text: '7' });
    assert.equal(s.port, '4097');
    assert.equal(s.baseUrl, 'http://127.0.0.1:4097');
    assert.equal(applyConnectKeyAction(s, { type: 'back' }).state.step, 1);
    assert.equal(applyConnectKeyAction(beginAddWizard(s), { type: 'back' }).command, 'cancel');
  });

  it('step 2 cycles fields, skips the secret for no-auth, and only pairs on the pair method', () => {
    let s = run(beginAddWizard(createConnectViewState(profiles())), { type: 'input', text: '2' }, {
      type: 'submit',
    });
    assert.deepEqual(
      [s.focus, run(s, { type: 'cycle_option', direction: 1 }).focus],
      ['baseUrl', 'authMethod'],
    );
    s = run(s, { type: 'cycle_option', direction: 1 }, { type: 'cursor_left' });
    assert.equal(s.authMethod, 'none');
    assert.equal(run(s, { type: 'cycle_option', direction: 1 }).focus, 'baseUrl');
    assert.equal(applyConnectKeyAction(s, { type: 'request_pair_code' }).command, undefined);
    assert.equal(applyConnectKeyAction(s, { type: 'submit' }).command, 'probe');

    const pair = run(beginAddWizard(createConnectViewState(profiles())), { type: 'submit' });
    assert.equal(applyConnectKeyAction(pair, { type: 'request_pair_code' }).command, 'request_pair');
    assert.equal(applyConnectKeyAction(pair, { type: 'paste_remote' }).command, undefined);
  });

  it('step 3 toggles boot with Space, edits the name and saves; e opens step 2 prefilled', () => {
    let s = beginEditWizard(createConnectViewState(profiles()), 2);
    assert.equal(s.step, 2);
    assert.equal(s.method, 'ssh');
    assert.equal(s.port, '4097');
    assert.equal(s.editingName, 'laptop');
    s = enterTestStep(s, { credential: 'saved', serverVersion: 'v2', sessionsFound: 3 });
    assert.equal(s.profileName, 'laptop');
    s = run(s, { type: 'input', text: ' ' }, { type: 'input', text: '2' });
    assert.equal(s.openOnBoot, true);
    assert.equal(s.profileName, 'laptop2');
    assert.equal(applyConnectKeyAction(s, { type: 'submit' }).command, 'save');
    const named = (baseUrl: string) =>
      enterTestStep({ ...beginAddWizard(createConnectViewState(profiles())), method: 'url', baseUrl }, {
        credential: 'none',
      }).profileName;
    assert.equal(named('http://100.84.12.7:4096'), 'server');
    assert.equal(named('devbox.tail1234.ts.net:4096'), 'devbox-2');
    const back = applyConnectKeyAction(s, { type: 'back' }).state;
    assert.equal(back.step, 2);
    assert.equal(back.focus, 'port');
    // Going back to step 1 and re-choosing the same method keeps the edit's fields.
    const edited = run(back, { type: 'backspace' }, { type: 'input', text: '9' });
    assert.equal(edited.port, '4099');
    const again = run(edited, { type: 'back' }, { type: 'submit' });
    assert.equal(again.port, '4099');
  });

  it('re-saving a paired server without a new code keeps its existing (basic) auth', () => {
    const tunnel: ProfileSummary = {
      name: 'tunnel',
      profile: {
        kind: 'opentunnel',
        baseUrl: 'https://x.opentunnel.xyz',
        tokenRef: { kind: 'basic', env: 'OPENCODE_PASSWORD', username: 'opencode' },
      },
      isDefault: true,
    };
    const s = beginEditWizard(createConnectViewState([tunnel]), 0);
    assert.equal(s.method, 'pair');
    assert.deepEqual(buildProfileFromConnectState(s).profile.tokenRef, tunnel.profile.tokenRef);
    assert.deepEqual(buildProfileFromConnectState(s, '/t/tunnel.token').profile.tokenRef, {
      kind: 'basic',
      username: 'opencode',
      file: '/t/tunnel.token',
    });
  });
});

describe('servers list', () => {
  it('reducer: navigation, add row, edit/delete with confirmation', () => {
    let s = createConnectViewState(profiles(), 'devbox');
    assert.equal(s.selectedProfileIndex, 0);
    assert.equal(applyServersKeyAction(s, { type: 'submit' }).command, 'connect');
    s = [1, 2, 3, 4].reduce((acc) => applyServersKeyAction(acc, { type: 'nav_down' }).state, s);
    assert.equal(s.selectedProfileIndex, 3); // "+ Add server" row, clamped
    assert.equal(applyServersKeyAction(s, { type: 'submit' }).command, 'add');
    assert.equal(applyServersKeyAction(s, { type: 'edit_item' }).command, undefined);
    s = applyServersKeyAction(s, { type: 'nav_up' }).state;
    assert.equal(applyServersKeyAction(s, { type: 'edit_item' }).command, 'edit');
    s = applyServersKeyAction(s, { type: 'delete_item' }).state;
    assert.equal(s.confirmDelete, true);
    const enter = applyServersKeyAction(s, { type: 'submit' });
    assert.equal(enter.command, undefined);
    assert.equal(enter.state.confirmDelete, false);
    const kept = applyServersKeyAction(s, { type: 'back' });
    assert.equal(kept.command, undefined);
    assert.equal(kept.state.confirmDelete, false);
    assert.equal(applyServersKeyAction(s, { type: 'input', text: 'y' }).command, 'delete');
    assert.equal(applyServersKeyAction(s, { type: 'add_item' }).command, undefined);
  });

  it('details line shows where, auth kind and last use', () => {
    const [devbox, local, laptop] = profiles();
    assert.equal(formatServerDetails(devbox!, NOW), '100.84.12.7:4096 · token · used 2h ago');
    assert.equal(formatServerDetails(local!, NOW), '127.0.0.1:4096 · password · not used yet');
    assert.equal(formatServerDetails(laptop!, NOW), 'tunnel :4097 → laptop · token · not used yet');
    assert.equal(formatAge(new Date(NOW - 3 * 86_400_000).toISOString(), NOW), '3d ago');
    assert.equal(formatAge('nope', NOW), '');
  });

  it('renders list, boot banner with draining bar, delete sheet and each wizard step at 320x170', () => {
    const connect = createConnectViewState(profiles(), 'devbox');
    const base = createDefaultGuiState({ profiles: profiles(), activeView: 'servers', connect });
    const list = renderGuiFrame(base, undefined, NOW);
    assert.equal(list.width, 320);
    assert.equal(list.height, 170);

    const withBanner = (startedAt: number) =>
      renderGuiFrame(
        { ...base, connect: { ...connect, autoOpen: { name: 'devbox', startedAt, durationMs: 3000 } } },
        new PixelCanvas(320, 170),
        NOW,
      );
    const barY = 170 - 13 - 4 - 17 + 13;
    const accentOnBar = (c: PixelCanvas) =>
      Array.from({ length: 320 }, (_, x) => c.getPixel(x, barY)).filter((p) => p === GUI_THEME.accent)
        .length;
    const full = accentOnBar(withBanner(NOW));
    const half = accentOnBar(withBanner(NOW - 1500));
    assert.ok(full > 250, `full bar ${full}`);
    assert.ok(Math.abs(half - full / 2) < 5, `half bar ${half}`);

    const sheet = renderGuiFrame({ ...base, connect: { ...connect, confirmDelete: true } }, undefined, NOW);
    assert.notDeepEqual(sheet.pixels, list.pixels);

    let wizard = beginAddWizard(connect);
    const frames = [1, 2, 3].map((step) => {
      if (step === 2) wizard = run(wizard, { type: 'submit' }, { type: 'cycle_option', direction: 1 }, {
        type: 'input',
        text: 'q8ZtRw3KvN7pLx2Mc9FhYa4EjB6sUk1DgT5nHr0WeQi',
      });
      if (step === 3) wizard = enterTestStep(wizard, { credential: 'paired', serverVersion: 'v2', sessionsFound: 5 });
      return renderGuiFrame({ ...base, activeView: 'connect', connect: wizard }, undefined, NOW);
    });
    assert.notDeepEqual(frames[0]!.pixels, frames[1]!.pixels);
    assert.notDeepEqual(frames[1]!.pixels, frames[2]!.pixels);
  });
});
