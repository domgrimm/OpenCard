import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { FormInfo, PermissionRequest, SessionInfo } from '@opencode/client';
import { KeyParser } from '../keymap.ts';
import {
  ANSI,
  ScreenRenderer,
  formatSingleLineInput,
  getActiveKeyContext,
  getCursorPosition,
  renderFrame,
  stripAnsi,
  truncateAnsi,
  visibleLength,
  wrapAnsiText,
} from './renderer.ts';
import type { TerminalSize, UiState } from './types.ts';
import { formatTokenCount } from './views/chat.ts';
import {
  applyFormKeyAction,
  createFormPromptState,
  getVisibleFormFields,
} from './views/form.ts';
import { getPermissionDecisionForAction } from './views/permission.ts';
import { formatCompactTimestamp } from './views/sessions.ts';

const SIZE_40X13: TerminalSize = { cols: 40, rows: 13 };

function makeSession(id: string, title: string, updated: number): SessionInfo {
  return {
    id,
    projectID: 'proj-1',
    cost: 0,
    tokens: {
      input: 100,
      output: 50,
      reasoning: 0,
      cache: { read: 0, write: 0 },
    },
    time: { created: updated - 60_000, updated },
    title,
    location: {
      directory: '/home/dom/dev/OpenCard',
    },
  };
}

function makeBaseState(overrides?: Partial<UiState>): UiState {
  return {
    view: 'chat',
    connection: 'connected',
    profileName: 'ssh-tunnel',
    sessions: {
      profileName: 'ssh-tunnel',
      items: [],
      selectedIndex: 0,
      scrollOffset: 0,
    },
    chat: {
      sessionId: 'sess-1',
      sessionTitle: 'Fix CardputerZero renderer',
      messages: [],
      streamingText: '',
      activeTools: [],
      scrollOffset: 0,
      input: { text: '', cursor: 0 },
      status: { type: 'idle' },
      modelLabel: 'anthropic/claude-sonnet-4',
      agentLabel: 'build',
      tokens: {
        input: 900,
        output: 350,
        reasoning: 0,
        cache: { read: 0, write: 0 },
      },
    },
    picker: null,
    permission: null,
    form: null,
    ...overrides,
  };
}

function assertFrameBounds(lines: readonly string[], size: TerminalSize): void {
  assert.ok(
    lines.length <= size.rows,
    `expected <= ${size.rows} rows, got ${lines.length}`,
  );
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const width = visibleLength(line);
    assert.ok(
      width <= size.cols,
      `row ${i} exceeded ${size.cols} cols (got ${width}): ${JSON.stringify(stripAnsi(line))}`,
    );
  }
}

describe('ui/renderer and views', () => {
  it('wraps and truncates ANSI text without splitting escape sequences', () => {
    const colored = `${ANSI.green}hello world from opencard${ANSI.reset}`;
    const wrapped = wrapAnsiText(colored, 10);
    assert.ok(wrapped.length >= 3);
    for (const line of wrapped) {
      assert.ok(visibleLength(line) <= 10);
      assert.ok(!line.endsWith('\x1b'));
      assert.ok(!line.includes('\x1b[32') || line.includes('\x1b[32m'));
    }

    const longWord = `${ANSI.cyan}https://opencode.ai/docs/openapi.json/very/long/path${ANSI.reset}`;
    const hardWrapped = wrapAnsiText(longWord, 16);
    assert.ok(hardWrapped.length >= 3);
    for (const line of hardWrapped) {
      assert.ok(visibleLength(line) <= 16);
      assert.ok(line.endsWith(ANSI.reset));
    }

    const truncated = truncateAnsi(`${ANSI.yellow}abcdefghij${ANSI.reset}`, 6);
    assert.equal(visibleLength(truncated), 6);
    assert.equal(stripAnsi(truncated), 'abcde…');
    assert.ok(truncated.endsWith(ANSI.reset));
  });

  it('enforces 40x13 bounds and renders chat history, streaming deltas, and tool status', () => {
    const state = makeBaseState({
      chat: {
        ...makeBaseState().chat,
        messages: [
          {
            id: 'm1',
            role: 'user',
            text: 'Inspect src/keymap.ts and summarize the CardputerZero Fn bindings.',
          },
          {
            id: 'm2',
            role: 'assistant',
            text: 'Checking keymap bindings now.',
            parts: [
              { type: 'text', text: 'Checking keymap bindings now.' },
              {
                type: 'tool',
                tool: { id: 't1', name: 'read_file', status: 'completed' },
              },
            ],
          },
        ],
        streamingText:
          'Found centralized KEY_BINDINGS table with Alt+Enter for newline and Ctrl+B for sessions.',
        activeTools: [{ id: 't2', name: 'bash', status: 'running', detail: 'node --test' }],
        status: { type: 'busy' },
      },
    });

    const lines = renderFrame(state, SIZE_40X13);
    assertFrameBounds(lines, SIZE_40X13);
    const plain = lines.map(stripAnsi).join('\n');
    assert.match(plain, /KEY_BINDINGS/);
    assert.match(plain, /bash/);
    assert.match(plain, /claude-sonnet-4/);
    assert.match(plain, /run/);
    assert.equal(formatTokenCount(state.chat.tokens), '1.3k');
  });

  it('supports chat scrollOffset without jumping back to bottom during streaming', () => {
    const longLines = Array.from({ length: 18 }, (_, i) => `Line-${String(i + 1).padStart(2, '0')}`);
    const baseChat = makeBaseState().chat;
    const atBottom = makeBaseState({
      chat: {
        ...baseChat,
        messages: [{ id: 'm1', role: 'assistant', text: longLines.join('\n') }],
        streamingText: 'Line-19-streaming',
        scrollOffset: 0,
      },
    });
    const scrolledUp = makeBaseState({
      chat: {
        ...atBottom.chat,
        scrollOffset: 8,
      },
    });

    const bottomPlain = renderFrame(atBottom, SIZE_40X13).map(stripAnsi).join('\n');
    const scrolledPlain = renderFrame(scrolledUp, SIZE_40X13).map(stripAnsi).join('\n');

    assert.match(bottomPlain, /Line-19-streaming/);
    assert.doesNotMatch(scrolledPlain, /Line-19-streaming/);
    assert.match(scrolledPlain, /Line-0[5-9]|Line-10/);
    assert.match(scrolledPlain, /↑8/);
  });

  it('scrolls single-line bottom input horizontally and marks Fn+Enter newlines', () => {
    const longText = 'first line\nsecond line with a very long prompt exceeding forty columns easily';
    const formatted = formatSingleLineInput(longText, longText.length, 40);
    assert.equal(formatted.lineCount, 2);
    assert.ok(visibleLength(formatted.line) <= 40);
    assert.match(formatted.line, /^2↵ ‹/);
    assert.ok(formatted.cursorCol >= 0 && formatted.cursorCol < 40);

    const state = makeBaseState({
      chat: {
        ...makeBaseState().chat,
        input: { text: longText, cursor: longText.length },
      },
    });
    const frame = renderFrame(state, SIZE_40X13);
    assertFrameBounds(frame, SIZE_40X13);
    assert.match(stripAnsi(frame[11]!), /2↵ ‹/);
    assert.match(stripAnsi(frame[12]!), /2L/);

    const cursorPos = getCursorPosition(state, SIZE_40X13);
    assert.ok(cursorPos !== null);
    assert.equal(cursorPos.row, 11);
    assert.ok(cursorPos.col < 40);
  });

  it('renders sessions list with profile indicator, selection highlight, and compact timestamps', () => {
    const now = 1_700_000_000_000;
    assert.equal(formatCompactTimestamp(now - 20_000, now), 'now');
    assert.equal(formatCompactTimestamp(now - 5 * 60_000, now), '5m');
    assert.equal(formatCompactTimestamp(now - 3 * 3600_000, now), '3h');

    const state = makeBaseState({
      view: 'sessions',
      connection: 'reconnecting',
      sessions: {
        profileName: 'tailscale',
        selectedIndex: 1,
        scrollOffset: 0,
        items: [
          {
            session: makeSession('s1', 'Bootstrap client', now - 120_000),
            running: true,
          },
          {
            session: makeSession(
              's2',
              'Very long session title that needs clean truncation at 40 columns',
              now - 30_000,
            ),
            pendingPermissions: 1,
          },
        ],
      },
    });

    assert.equal(getActiveKeyContext(state), 'sessions');
    const lines = renderFrame(state, SIZE_40X13);
    assertFrameBounds(lines, SIZE_40X13);
    const plain = lines.map(stripAnsi).join('\n');
    assert.match(plain, /OpenCard \[tailscale\]/);
    assert.match(plain, /reconn/);
    assert.match(plain, />2!Very long session/);
    assert.ok(lines[2]!.includes(ANSI.inverse));
  });

  it('renders single-column model/agent picker overlay within 40x13', () => {
    const state = makeBaseState({
      picker: {
        kind: 'model',
        selectedIndex: 2,
        scrollOffset: 0,
        items: [
          { id: 'm1', label: 'claude-haiku-4', detail: 'fast' },
          { id: 'm2', label: 'claude-sonnet-4', detail: 'balanced', active: true },
          { id: 'm3', label: 'gpt-5-codex', detail: 'reasoning' },
        ],
      },
    });
    assert.equal(getActiveKeyContext(state), 'picker');
    const lines = renderFrame(state, SIZE_40X13);
    assertFrameBounds(lines, SIZE_40X13);
    const plain = lines.map(stripAnsi).join('\n');
    assert.match(plain, /Select Model \(3\)/);
    assert.match(plain, />3 gpt-5-codex/);
  });

  it('renders inline permission prompt reusing footer rows and maps y/a/n', () => {
    const req: PermissionRequest = {
      id: 'perm-1',
      sessionID: 'sess-1',
      action: 'bash',
      resources: ['rm -rf /tmp/opencard-cache'],
      message: 'Clean temporary build cache directory',
    };
    const state = makeBaseState({
      permission: { request: req, pendingCount: 2, selectedOption: 0 },
    });

    assert.equal(getActiveKeyContext(state), 'permission');
    assert.equal(getPermissionDecisionForAction({ type: 'approve' }), 'once');
    assert.equal(
      getPermissionDecisionForAction({ type: 'approve_always' }),
      'always',
    );
    assert.equal(getPermissionDecisionForAction({ type: 'reject' }), 'reject');

    const lines = renderFrame(state, SIZE_40X13);
    assertFrameBounds(lines, SIZE_40X13);
    const plain = lines.map(stripAnsi).join('\n');
    assert.match(plain, /PERM\(2\): bash/);
    assert.match(plain, /\[y\]Once \[a\]Always \[n\]Reject/);
  });

  it('supports inline form prompts for text, boolean, select, multiselect, number, and when()', () => {
    const form: FormInfo = {
      id: 'form-1',
      sessionID: 'sess-1',
      title: 'Deploy target',
      fields: [
        {
          key: 'enableZram',
          type: 'boolean',
          title: 'Enable zram swap?',
          default: false,
        },
        {
          key: 'port',
          type: 'integer',
          title: 'Listen port',
          minimum: 1024,
          maximum: 65535,
          required: true,
          when: [{ key: 'enableZram', op: 'eq', value: true }],
        },
        {
          key: 'mode',
          type: 'string',
          title: 'Connection mode',
          required: true,
          options: [
            { value: 'ssh', label: 'SSH Tunnel' },
            { value: 'tailscale', label: 'Tailscale' },
          ],
        },
        {
          key: 'features',
          type: 'multiselect',
          title: 'Features',
          options: [
            { value: 'autostart', label: 'Autostart service' },
            { value: 'logging', label: 'Verbose logs' },
          ],
        },
      ],
    };

    let formState = createFormPromptState(form);
    assert.equal(getVisibleFormFields(form, formState.values).length, 3);

    // Toggle boolean -> true, unlocking conditional `port` integer field.
    formState = applyFormKeyAction(formState, { type: 'approve' }).state;
    assert.equal(getVisibleFormFields(form, formState.values).length, 4);

    // Render boolean step at 40x13.
    const boolFrame = renderFrame(makeBaseState({ form: formState }), SIZE_40X13);
    assertFrameBounds(boolFrame, SIZE_40X13);
    assert.match(boolFrame.map(stripAnsi).join('\n'), /\[Yes\]/);

    // Submit boolean -> advances to `port` integer field.
    formState = applyFormKeyAction(formState, { type: 'submit' }).state;
    // Reject invalid non-numeric input.
    formState = applyFormKeyAction(formState, { type: 'input', text: 'abc' }).state;
    formState = applyFormKeyAction(formState, { type: 'submit' }).state;
    assert.equal(formState.error, 'Invalid number');

    // Replace with valid port 4096 via KeyParser('form') (digits 1..9 arrive as select_option).
    formState = applyFormKeyAction(formState, { type: 'clear_line' }).state;
    const parser = new KeyParser('form');
    for (const act of parser.feed('4096')) {
      formState = applyFormKeyAction(formState, act).state;
    }
    assert.equal(formState.editingText, '4096');
    const formCursor = getCursorPosition(makeBaseState({ form: formState }), SIZE_40X13);
    assert.ok(formCursor !== null);
    formState = applyFormKeyAction(formState, { type: 'submit' }).state;

    // Select option 2 ('tailscale') on `mode` and submit.
    formState = applyFormKeyAction(formState, { type: 'select_option', index: 1 }).state;
    const selectFrame = renderFrame(makeBaseState({ form: formState }), SIZE_40X13);
    assertFrameBounds(selectFrame, SIZE_40X13);
    assert.match(selectFrame.map(stripAnsi).join('\n'), /Tailscale/);
    formState = applyFormKeyAction(formState, { type: 'submit' }).state;

    // Toggle option 1 on multiselect `features` and submit form.
    formState = applyFormKeyAction(formState, { type: 'select_option', index: 0 }).state;
    const multiFrame = renderFrame(makeBaseState({ form: formState }), SIZE_40X13);
    assertFrameBounds(multiFrame, SIZE_40X13);
    assert.match(multiFrame.map(stripAnsi).join('\n'), /\[x\] 1\.Autostart/);

    const finalRes = applyFormKeyAction(formState, { type: 'submit' });
    assert.deepEqual(finalRes.submitted, {
      enableZram: true,
      port: 4096,
      mode: 'tailscale',
      features: ['autostart'],
    });
  });

  it('degrades gracefully at tiny terminal sizes and diffs frames in ScreenRenderer', () => {
    const state = makeBaseState({
      chat: {
        ...makeBaseState().chat,
        messages: [{ id: '1', role: 'user', text: 'hello' }],
      },
    });
    for (const size of [
      { cols: 16, rows: 3 },
      { cols: 24, rows: 6 },
      { cols: 80, rows: 24 },
    ]) {
      assertFrameBounds(renderFrame(state, size), size);
    }

    const writes: string[] = [];
    const renderer = new ScreenRenderer({
      columns: 40,
      rows: 13,
      write(chunk: string) {
        writes.push(chunk);
      },
    });
    renderer.enter();
    renderer.render(state);
    const afterFirst = writes.length;
    renderer.render(state); // identical frame -> zero diff writes
    assert.equal(writes.length, afterFirst);
    renderer.exit();
  });
});
