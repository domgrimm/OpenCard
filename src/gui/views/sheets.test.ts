import assert from 'node:assert/strict';
import test from 'node:test';
import type { FormInfo, PermissionRequest } from '@opencode/client';
import { createDefaultGuiState, createFormPromptState, renderGuiFrame } from '../renderer.ts';
import { GUI_LAYOUT, GUI_THEME, type GuiState } from '../types.ts';
import { PERMISSION_SHEET_H } from './permission.ts';

const base = createDefaultGuiState({ activeView: 'chat', connection: 'connected' });

function rowHas(canvas: ReturnType<typeof renderGuiFrame>, y: number, color: number): boolean {
  for (let x = 0; x < canvas.width; x++) {
    if (canvas.getPixel(x, y) === color) return true;
  }
  return false;
}

test('permission sheet sits at the bottom with an amber top edge and hint bar, leaving context above', () => {
  const request: PermissionRequest = {
    id: 'perm-1',
    sessionID: 'sess-1',
    action: 'bash',
    resources: ['bun test src/client.test.ts'],
    save: ['bun test *'],
    message: 'Run in ~/dev/opencard:',
  };
  const state: GuiState = { ...base, permission: { request, pendingCount: 2, selectedOption: 1 } };
  const canvas = renderGuiFrame(state);
  const top = canvas.height - PERMISSION_SHEET_H;
  assert.ok(rowHas(canvas, top, GUI_THEME.yellow), 'amber edge on the sheet top');
  assert.ok(!rowHas(canvas, top - 2, GUI_THEME.yellow), 'nothing amber above the sheet');
  assert.ok(rowHas(canvas, canvas.height - GUI_LAYOUT.hintBarH + 3, GUI_THEME.bgHeader), 'hint bar');
  assert.ok(rowHas(canvas, top + 60, GUI_THEME.yellowBg), 'selected option row is highlighted');

  const sending = renderGuiFrame({ ...state, permission: { request, submitting: true } });
  assert.ok(!rowHas(sending, top + 60, GUI_THEME.yellowBg), 'options hidden while sending');
});

test('question sheet renders select, boolean and text fields with errors inside the sheet', () => {
  const form: FormInfo = {
    id: 'form-1',
    sessionID: 'sess-1',
    title: 'Open a pull request',
    fields: [
      {
        key: 'branch',
        type: 'string',
        title: 'Which branch should the PR target?',
        options: Array.from({ length: 12 }, (_, i) => ({ value: `b${i}`, label: `branch-${i}` })),
      },
      { key: 'draft', type: 'boolean', title: 'Open as draft?' },
      { key: 'note', type: 'string', title: 'Anything to add?' },
    ],
  } as FormInfo;
  let prompt = createFormPromptState(form);
  for (const fieldIndex of [0, 1, 2]) {
    prompt = { ...prompt, fieldIndex, error: fieldIndex === 2 ? 'Required' : undefined };
    const canvas = renderGuiFrame({ ...base, form: prompt });
    const top = canvas.height - 124;
    assert.ok(rowHas(canvas, top, GUI_THEME.magenta), `magenta edge for field ${fieldIndex}`);
    for (let y = 0; y < top - 1; y++) {
      assert.ok(!rowHas(canvas, y, GUI_THEME.magenta), `no sheet content above top at y=${y}`);
    }
  }
});

test('permission sheet flags commands too long to show in full', () => {
  const long = Array.from({ length: 12 }, (_, i) => `step${i}`).join(' && ') + ' | sh -s -- --force';
  const request: PermissionRequest = { id: 'p', sessionID: 's', action: 'bash', resources: [long], message: 'Run:' };
  const canvas = renderGuiFrame({ ...base, permission: { request, selectedOption: 0 } });
  const top = canvas.height - PERMISSION_SHEET_H;
  let amberBorder = false;
  for (let y = top + 15; y < top + 40; y++) {
    if (canvas.getPixel(5, y) === GUI_THEME.yellow) amberBorder = true;
  }
  assert.ok(amberBorder, 'truncated resource box gets an amber border');
});
