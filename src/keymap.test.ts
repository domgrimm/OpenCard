import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_ESC_TIMEOUT_MS,
  KEY_BINDINGS,
  KeyParser,
  getBindingLabels,
  resolveKeySequence,
} from './keymap.ts';

test('coalesces printable input and resolves Enter vs newline sequences', () => {
  const parser = new KeyParser('chat');
  assert.deepEqual(parser.feed('hello world'), [{ type: 'input', text: 'hello world' }]);
  assert.equal(parser.hasPending(), false);

  assert.deepEqual(parser.feed('\r'), [{ type: 'submit' }]);
  assert.deepEqual(parser.feed('\n'), [{ type: 'submit' }]);
  assert.deepEqual(parser.feed('\r\n'), [{ type: 'submit' }]);

  assert.deepEqual(parser.feed('\x1b\r'), [{ type: 'newline' }]);
  assert.deepEqual(parser.feed('\x1b\n'), [{ type: 'newline' }]);
  assert.deepEqual(parser.feed('\x1b[13;2u'), [{ type: 'newline' }]);
  assert.deepEqual(parser.feed('\x1b[27;2;13~'), [{ type: 'newline' }]);
  assert.deepEqual(parser.feed('\x0f'), [{ type: 'newline' }]);
});

test('handles editing and cursor movement sequences', () => {
  const parser = new KeyParser('chat');
  assert.deepEqual(parser.feed('\x7f\x08\x1b[3~\x17\x1b\x7f\x15'), [
    { type: 'backspace' },
    { type: 'backspace' },
    { type: 'delete' },
    { type: 'delete_word' },
    { type: 'delete_word' },
    { type: 'clear_line' },
  ]);
  assert.deepEqual(parser.feed('\x1b[D\x1b[C\x1b[H\x1b[F\x05'), [
    { type: 'cursor_left' },
    { type: 'cursor_right' },
    { type: 'cursor_home' },
    { type: 'cursor_end' },
    { type: 'cursor_end' },
  ]);
});

test('buffers chunked ANSI escape sequences across stdin events', () => {
  const parser = new KeyParser('chat');

  assert.deepEqual(parser.feed('\x1b'), []);
  assert.equal(parser.hasPending(), true);
  assert.deepEqual(parser.feed('['), []);
  assert.equal(parser.hasPending(), true);
  assert.deepEqual(parser.feed('A'), [{ type: 'scroll_up' }]);
  assert.equal(parser.hasPending(), false);

  assert.deepEqual(parser.feed('\x1b[5'), []);
  assert.deepEqual(parser.feed('~'), [{ type: 'scroll_up' }]);
  assert.deepEqual(parser.feed('\x1b[6~'), [{ type: 'scroll_down' }]);
  assert.deepEqual(parser.feed('\x1bk\x1bj'), [
    { type: 'scroll_up' },
    { type: 'scroll_down' },
  ]);
});

test('separates standalone Esc flush from escape prefixes and truncated CSI', () => {
  assert.equal(DEFAULT_ESC_TIMEOUT_MS, 50);

  const parser = new KeyParser('chat');
  assert.deepEqual(parser.feed('\x1b'), []);
  assert.deepEqual(parser.flush(), [{ type: 'interrupt' }]);
  assert.equal(parser.hasPending(), false);

  parser.setContext('sessions');
  assert.deepEqual(parser.feed('\x1b'), []);
  assert.deepEqual(parser.flush(), [{ type: 'back' }]);

  parser.setContext('chat');
  assert.deepEqual(parser.feed('\x1b['), []);
  assert.deepEqual(parser.flush(), [{ type: 'unknown', sequence: '\x1b[' }]);

  // Double ESC emits first immediately, keeps second pending for prefix/flush.
  assert.deepEqual(parser.feed('\x1b\x1b'), [{ type: 'interrupt' }]);
  assert.equal(parser.hasPending(), true);
  assert.deepEqual(parser.flush(), [{ type: 'interrupt' }]);

  // Ctrl+C interrupts even immediately after a malformed CSI prefix.
  assert.deepEqual(parser.feed('\x1b[1;\x03'), [
    { type: 'unknown', sequence: '\x1b[1;' },
    { type: 'interrupt' },
  ]);
});

test('resolves context-dependent permission, form, and session bindings', () => {
  const parser = new KeyParser('permission');
  assert.deepEqual(parser.feed('y'), [{ type: 'approve' }]);
  assert.deepEqual(parser.feed('n'), [{ type: 'reject' }]);
  assert.deepEqual(parser.feed('a'), [{ type: 'approve_always' }]);
  assert.deepEqual(parser.feed('19'), [
    { type: 'select_option', index: 0 },
    { type: 'select_option', index: 8 },
  ]);
  assert.deepEqual(parser.feed('\t\x1b[Z'), [
    { type: 'cycle_option', direction: 1 },
    { type: 'cycle_option', direction: -1 },
  ]);
  assert.deepEqual(parser.feed('\x1b[A\x1b[B'), [
    { type: 'nav_up' },
    { type: 'nav_down' },
  ]);

  parser.setContext('chat');
  assert.deepEqual(parser.feed('yna1'), [{ type: 'input', text: 'yna1' }]);
  assert.deepEqual(parser.feed('\x1by\x1bn\x1b3'), [
    { type: 'approve' },
    { type: 'reject' },
    { type: 'select_option', index: 2 },
  ]);

  assert.deepEqual(parser.feed('\x02\x1bs\x0e\x1bm\x1ba\x04\x1bq'), [
    { type: 'session_list' },
    { type: 'session_list' },
    { type: 'new_session' },
    { type: 'pick_model' },
    { type: 'pick_agent' },
    { type: 'quit' },
    { type: 'quit' },
  ]);
});

test('handles split UTF-8 bytes, OSC sequences, and unbound Alt keys safely', () => {
  const parser = new KeyParser('chat');

  assert.deepEqual(parser.feed(Uint8Array.from([0xf0, 0x9f])), []);
  assert.equal(parser.hasPending(), true);
  assert.deepEqual(parser.feed(Uint8Array.from([0x98, 0x80])), [
    { type: 'input', text: '😀' },
  ]);
  assert.equal(parser.hasPending(), false);

  assert.deepEqual(parser.feed('\x1b]11;rgb:0000/0000/0000\x07ok'), [
    { type: 'unknown', sequence: '\x1b]11;rgb:0000/0000/0000\x07' },
    { type: 'input', text: 'ok' },
  ]);

  assert.deepEqual(parser.feed('\x1bz'), [{ type: 'unknown', sequence: '\x1bz' }]);
  assert.deepEqual(resolveKeySequence('\x1bOA', 'chat'), { type: 'scroll_up' });
  assert.deepEqual(resolveKeySequence('\x1bOA', 'picker'), { type: 'nav_up' });
  assert.ok(KEY_BINDINGS.length > 0);
  assert.ok(getBindingLabels('newline').includes('Alt+Enter'));
});

test('resolves switch_server globally and keeps connect input free of option/list collisions', () => {
  const parser = new KeyParser('chat');
  assert.deepEqual(parser.feed('\x1bg\x07'), [
    { type: 'switch_server' },
    { type: 'switch_server' },
  ]);
  assert.deepEqual(getBindingLabels('switch_server'), ['Alt+g', 'Ctrl+G']);

  parser.setContext('connect');
  assert.deepEqual(parser.feed('http://100.64.0.10:49374'), [
    { type: 'input', text: 'http://100.64.0.10:49374' },
  ]);
  assert.deepEqual(parser.feed('0123456789ynajkq'), [
    { type: 'input', text: '0123456789ynajkq' },
  ]);

  assert.deepEqual(parser.feed('\t\x1b[Z\x1b[A\x1bOA\x1b[B\x1bOB\r\n'), [
    { type: 'cycle_option', direction: 1 },
    { type: 'cycle_option', direction: -1 },
    { type: 'nav_up' },
    { type: 'nav_up' },
    { type: 'nav_down' },
    { type: 'nav_down' },
    { type: 'submit' },
  ]);

  assert.deepEqual(parser.feed('\x1b'), []);
  assert.deepEqual(parser.flush(), [{ type: 'back' }]);
  assert.deepEqual(resolveKeySequence('\x1b', 'connect'), { type: 'back' });
  assert.deepEqual(resolveKeySequence('\x1b1', 'connect'), {
    type: 'select_option',
    index: 0,
  });
  assert.deepEqual(resolveKeySequence('\x1bg', 'connect'), {
    type: 'switch_server',
  });
});
