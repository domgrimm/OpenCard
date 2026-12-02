import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { FormInfo, PermissionRequest, SessionInfo } from '@opencode/client';
import { DEFAULT_LOCAL_PROFILE, type ProfileSummary } from '../profiles.ts';
import {
  createFbdevBackend,
  createMemoryBackend,
  createSdl2Backend,
  decodeSdlEventBuffer,
  detectDisplayKind,
  mapSdlKeyDownToAction,
  SDL_EVENT_KEYDOWN,
  SDL_EVENT_QUIT,
  SDL_EVENT_TEXTINPUT,
} from './backend.ts';
import {
  computeHorizontalPan,
  DEFAULT_CANVAS_HEIGHT,
  DEFAULT_CANVAS_WIDTH,
  PixelCanvas,
  rgb,
  rgba,
} from './canvas.ts';
import {
  ASCII_GLYPH_COUNT,
  getGlyphBitmap,
  getPixelIcon,
  getSpinnerIconName,
} from './font.ts';
import {
  applyConnectKeyAction,
  applyFormKeyAction,
  buildProfileFromConnectState,
  createConnectViewState,
  createDefaultGuiState,
  createFormPromptState,
  getGuiKeyContext,
  renderGuiFrame,
} from './renderer.ts';
import type { GuiState } from './types.ts';
import { beginAddWizard } from './views/connect.ts';

function countNonBgPixels(canvas: PixelCanvas, bgColor: number): number {
  let count = 0;
  for (let i = 0; i < canvas.pixels.length; i++) {
    if (canvas.pixels[i] !== bgColor) {
      count += 1;
    }
  }
  return count;
}

function countDistinctColors(canvas: PixelCanvas): number {
  const seen = new Set<number>();
  for (let i = 0; i < canvas.pixels.length; i++) {
    seen.add(canvas.pixels[i] ?? 0);
  }
  return seen.size;
}

function makeSession(
  id: string,
  title: string,
  updated: number,
  directory = '/home/dom/dev/OpenCard',
): SessionInfo {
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
    location: { directory },
  };
}

function makeProfiles(): ProfileSummary[] {
  return [
    {
      name: 'local',
      profile: { ...DEFAULT_LOCAL_PROFILE },
      isDefault: true,
    },
    {
      name: 'workstation',
      profile: {
        kind: 'ssh-tunnel',
        baseUrl: 'http://127.0.0.1:49374',
        tokenRef: { kind: 'bearer', env: 'OPENCODE_TOKEN' },
      },
      isDefault: false,
    },
  ];
}

describe('gui/font & canvas primitives', () => {
  it('embeds all 95 printable ASCII glyphs (0x20..0x7E) and compact UI icons', () => {
    assert.equal(ASCII_GLYPH_COUNT, 95);
    for (let code = 0x20; code <= 0x7e; code++) {
      const ch = String.fromCharCode(code);
      const glyph = getGlyphBitmap(ch);
      assert.equal(glyph.length, 7);
      for (const row of glyph) {
        assert.ok(row >= 0 && row <= 0x1f, `glyph row out of 5-bit range for ${ch}`);
      }
      if (code > 0x20) {
        assert.ok(
          glyph.some((r) => r > 0),
          `printable glyph ${ch} should have lit pixels`,
        );
      }
    }

    for (const iconName of ['dot', 'lock', 'check', 'cross', 'arrow', 'spinner'] as const) {
      const icon = getPixelIcon(iconName);
      assert.ok(icon.width > 0 && icon.height > 0);
      assert.equal(icon.rows.length, icon.height);
    }
    assert.equal(getSpinnerIconName(0), 'spinner_0');
    assert.equal(getSpinnerIconName(5), 'spinner_1');
  });

  it('draws primitives, respects clip rect, and wraps/measures bitmap text', () => {
    const canvas = new PixelCanvas();
    assert.equal(canvas.width, DEFAULT_CANVAS_WIDTH);
    assert.equal(canvas.height, DEFAULT_CANVAS_HEIGHT);

    const black = rgb(0, 0, 0);
    const red = rgb(255, 0, 0);
    const green = rgb(0, 255, 0);
    const blue = rgb(0, 128, 255);
    canvas.clear(black);

    // fillRect + strokeRect + clipping
    canvas.setClip(10, 10, 20, 20);
    canvas.fillRect(0, 0, 50, 50, red);
    assert.equal(canvas.getPixel(5, 5), black);
    assert.equal(canvas.getPixel(15, 15), red);
    assert.equal(canvas.getPixel(30, 15), black);
    canvas.clearClip();

    canvas.strokeRect(40, 10, 12, 10, green);
    assert.equal(canvas.getPixel(40, 10), green);
    assert.equal(canvas.getPixel(51, 19), green);
    assert.equal(canvas.getPixel(45, 15), black);

    // fillRoundedRect skips corner pixels at radius >= 1
    canvas.fillRoundedRect(60, 10, 16, 12, 2, blue);
    assert.equal(canvas.getPixel(60, 10), black);
    assert.equal(canvas.getPixel(68, 16), blue);

    canvas.strokeRoundedRect(80, 10, 16, 12, 2, green);
    assert.equal(canvas.getPixel(80, 10), black);
    assert.equal(canvas.getPixel(85, 10), green);

    // drawLine diagonal
    canvas.drawLine(100, 10, 110, 20, red);
    assert.equal(canvas.getPixel(100, 10), red);
    assert.equal(canvas.getPixel(105, 15), red);
    assert.equal(canvas.getPixel(110, 20), red);

    // Alpha blend
    canvas.fillRect(120, 10, 10, 10, rgb(0, 0, 0));
    canvas.fillRect(120, 10, 10, 10, rgba(200, 100, 0, 128));
    const blended = canvas.getPixel(125, 15);
    const rCh = (blended >>> 24) & 0xff;
    assert.ok(rCh >= 95 && rCh <= 105, `expected blended R ~100, got ${rCh}`);

    // Text metrics, drawText, wrapTextToWidth, horizontal pan
    const m = canvas.measureText('OpenCard');
    assert.equal(m.width, 8 * 6 - 1);
    assert.equal(m.height, 7);

    const renderedW = canvas.drawText('OpenCard', 10, 40, rgb(255, 255, 255));
    assert.equal(renderedW, m.width);
    assert.ok(countNonBgPixels(canvas, black) > 100);

    const wrapped = canvas.wrapTextToWidth('hello world from cardputer', 60);
    assert.ok(wrapped.length >= 2);
    for (const line of wrapped) {
      assert.ok(canvas.measureText(line).width <= 60);
    }

    const pan = computeHorizontalPan('http://127.0.0.1:49374/api/session', 30, 14);
    assert.equal(pan.hasLeftOverflow, true);
    assert.ok(pan.visibleText.startsWith('‹'));
  });

  it('converts canvas to RGB565, BGRA32, and PPM buffers accurately', () => {
    const canvas = new PixelCanvas(4, 2);
    canvas.clear(rgb(0, 0, 0));
    canvas.setPixel(0, 0, rgb(255, 0, 0)); // pure red -> RGB565 0xF800
    canvas.setPixel(1, 0, rgb(0, 255, 0)); // pure green -> RGB565 0x07E0
    canvas.setPixel(2, 0, rgb(0, 0, 255)); // pure blue -> RGB565 0x001F
    canvas.setPixel(3, 1, rgb(255, 255, 255));

    // RGB565 with stride padding (12 bytes/row instead of 8)
    const rgb565 = canvas.toRgb565Buffer(4, 2, 12);
    assert.equal(rgb565.length, 24);
    assert.equal((rgb565[0]! | (rgb565[1]! << 8)) >>> 0, 0xf800);
    assert.equal((rgb565[2]! | (rgb565[3]! << 8)) >>> 0, 0x07e0);
    assert.equal((rgb565[4]! | (rgb565[5]! << 8)) >>> 0, 0x001f);
    assert.equal((rgb565[12 + 6]! | (rgb565[12 + 7]! << 8)) >>> 0, 0xffff);

    // BGRA32 with 2x nearest-neighbor scaling (8x4)
    const bgra = canvas.toBgra32Buffer(8, 4);
    assert.equal(bgra.length, 8 * 4 * 4);
    // Top-left 2x2 block is red: B=0, G=0, R=255, A=255
    assert.deepEqual(Array.from(bgra.subarray(0, 4)), [0, 0, 255, 255]);
    assert.deepEqual(Array.from(bgra.subarray(4, 8)), [0, 0, 255, 255]);

    // PPM P6 header + RGB bytes
    const ppm = canvas.toPpmBuffer();
    const header = new TextDecoder().decode(ppm.subarray(0, 11));
    assert.equal(header, 'P6\n4 2\n255\n');
    assert.equal(ppm.length, 11 + 4 * 2 * 3);
    assert.deepEqual(Array.from(ppm.subarray(11, 14)), [255, 0, 0]);
  });
});

describe('gui/backend (fbdev, sdl2, memory, detectDisplayKind)', () => {
  it('writes 16bpp RGB565 and centered/scaled 32bpp BGRA8888 to mock fbdev + sysfs', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencard-fb-'));
    try {
      // Case 1: exact 320x170 @ 16bpp via OPENCARD_FBDEV
      const fb0Path = path.join(tmpDir, 'fb0');
      const sysfsRoot = path.join(tmpDir, 'sysfs');
      fs.mkdirSync(path.join(sysfsRoot, 'fb0'), { recursive: true });
      fs.writeFileSync(path.join(sysfsRoot, 'fb0', 'virtual_size'), '320,170\n');
      fs.writeFileSync(path.join(sysfsRoot, 'fb0', 'bits_per_pixel'), '16\n');
      fs.writeFileSync(path.join(sysfsRoot, 'fb0', 'stride'), '640\n');
      fs.writeFileSync(fb0Path, Buffer.alloc(640 * 170));

      // Launchers pass an alias (Gh0st OS: /dev/fb_lcd -> fb0); sysfs is looked up by the real name.
      const aliasPath = path.join(tmpDir, 'fb_lcd');
      fs.symlinkSync(fb0Path, aliasPath);
      const ttyWrites: string[] = [];
      const fb16 = createFbdevBackend({
        sysfsRoot,
        env: { APPLAUNCH_LINUX_FBDEV_DEVICE: aliasPath },
        ttyStream: { write: (chunk) => ttyWrites.push(chunk) },
      });
      assert.equal(fb16.kind, 'fbdev');
      assert.equal(fb16.width, 320);
      assert.equal(fb16.height, 170);
      assert.deepEqual(ttyWrites, ['\x1b[?25l']);

      const canvas = new PixelCanvas(320, 170);
      canvas.clear(rgb(0, 255, 0));
      fb16.present(canvas);
      fb16.close();
      assert.deepEqual(ttyWrites, ['\x1b[?25l', '\x1b[?25h']);

      const raw16 = fs.readFileSync(fb0Path);
      assert.equal(raw16.length, 640 * 170);
      assert.equal((raw16[0]! | (raw16[1]! << 8)) >>> 0, 0x07e0);

      // Case 2: larger 800x480 @ 32bpp BGRA8888 -> 2x integer scale (640x340) centered at (80, 70)
      const fb1Path = path.join(tmpDir, 'fb1');
      fs.mkdirSync(path.join(sysfsRoot, 'fb1'), { recursive: true });
      fs.writeFileSync(path.join(sysfsRoot, 'fb1', 'virtual_size'), '800,480\n');
      fs.writeFileSync(path.join(sysfsRoot, 'fb1', 'bits_per_pixel'), '32\n');
      fs.writeFileSync(path.join(sysfsRoot, 'fb1', 'stride'), '3200\n');
      fs.writeFileSync(fb1Path, Buffer.alloc(3200 * 480));

      const fb32 = createFbdevBackend({ devicePath: fb1Path, sysfsRoot });
      const redCanvas = new PixelCanvas(320, 170);
      redCanvas.clear(rgb(255, 0, 0));
      fb32.present(redCanvas);
      fb32.close();

      const raw32 = fs.readFileSync(fb1Path);
      // Border pixel (0, 0) stays black (letterbox)
      assert.deepEqual(Array.from(raw32.subarray(0, 4)), [0, 0, 0, 0]);
      // Centered scaled top-left pixel at (80, 70) is red BGRA [0, 0, 255, 255]
      const off = 70 * 3200 + 80 * 4;
      assert.deepEqual(Array.from(raw32.subarray(off, off + 4)), [0, 0, 255, 255]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('provides memory backend, SDL2 event mapping, clean SDL2 errors, and display detection', async () => {
    const mem = createMemoryBackend();
    const canvas = new PixelCanvas();
    canvas.clear(rgb(12, 34, 56));
    mem.present(canvas);
    assert.equal(mem.framesPresented, 1);
    assert.ok(mem.lastPixels !== null);
    assert.ok(mem.lastPpm !== null);
    mem.pushEvents({ type: 'submit' });
    assert.deepEqual(mem.pollEvents?.(), [{ type: 'submit' }]);
    assert.deepEqual(mem.pollEvents?.(), []);
    mem.close();
    assert.equal(mem.closed, true);

    const runningInBun =
      typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined';
    if (runningInBun) {
      await assert.rejects(
        () => createSdl2Backend({ env: {} }),
        /DISPLAY or WAYLAND_DISPLAY/i,
      );
      await assert.rejects(
        () =>
          createSdl2Backend({
            env: { DISPLAY: ':0' },
            sdlLibPath: '/nonexistent/libSDL2-2.0.so.0',
          }),
        /libSDL2|Failed to load/i,
      );
    } else {
      await assert.rejects(
        () => createSdl2Backend({ env: {} }),
        /Bun runtime/i,
      );
    }

    // SDL_Event decoding (quit, keydown, textinput)
    const quitBuf = new Uint8Array(64);
    new DataView(quitBuf.buffer).setUint32(0, SDL_EVENT_QUIT, true);
    assert.deepEqual(decodeSdlEventBuffer(quitBuf), { type: 'quit' });

    const keyBuf = new Uint8Array(64);
    const kv = new DataView(keyBuf.buffer);
    kv.setUint32(0, SDL_EVENT_KEYDOWN, true);
    kv.setInt32(20, 13, true); // SDLK_RETURN
    kv.setUint16(24, 0x0001, true); // KMOD_LSHIFT
    assert.deepEqual(decodeSdlEventBuffer(keyBuf), { type: 'newline' });
    assert.deepEqual(mapSdlKeyDownToAction(0x63, 0x0040), { type: 'interrupt' });
    assert.deepEqual(mapSdlKeyDownToAction(0x67, 0x0040), { type: 'switch_server' });
    assert.deepEqual(mapSdlKeyDownToAction(0x67, 0x0100), { type: 'switch_server' });

    const txtBuf = new Uint8Array(64);
    new DataView(txtBuf.buffer).setUint32(0, SDL_EVENT_TEXTINPUT, true);
    txtBuf.set(new TextEncoder().encode('hi'), 12);
    assert.deepEqual(decodeSdlEventBuffer(txtBuf, 'chat'), {
      type: 'input',
      text: 'hi',
    });

    assert.equal(
      detectDisplayKind({
        isBun: true,
        env: { DISPLAY: ':0' },
        existsSync: () => false,
        isTTY: true,
      }),
      'sdl',
    );
    // The stock CardputerZero launcher passes the HDMI desktop's variables along with the panel.
    assert.equal(
      detectDisplayKind({
        isBun: true,
        env: { DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-1', APPLAUNCH_LINUX_FBDEV_DEVICE: '/dev/fb_lcd' },
        existsSync: () => true,
        isTTY: false,
      }),
      'fb',
    );
    assert.equal(
      detectDisplayKind({
        isBun: false,
        env: {},
        existsSync: (p) => p === '/dev/fb1',
        isTTY: true,
      }),
      'fb',
    );
    assert.equal(
      detectDisplayKind({
        isBun: false,
        env: {},
        existsSync: () => false,
        isTTY: true,
      }),
      'tui',
    );
    assert.equal(
      detectDisplayKind({
        isBun: false,
        env: {},
        existsSync: () => false,
        isTTY: false,
      }),
      'headless',
    );
  });
});

describe('gui/views & renderer at 320x170', () => {
  it('renders Connect wizard and builds a secret-free profile from the pairing step', () => {
    const profiles = makeProfiles();
    let connect = createConnectViewState(profiles, 'local');
    assert.equal(connect.profileName, 'local');
    assert.equal(connect.authMethod, 'basic');

    // Wizard: + add -> step 1 (pairing link) -> step 2, type server + code
    connect = beginAddWizard(connect);
    assert.equal(connect.isNewProfile, true);
    connect = applyConnectKeyAction(connect, { type: 'submit' }).state;
    assert.equal(connect.step, 2);
    assert.equal(connect.authMethod, 'pair-code');
    connect = applyConnectKeyAction(connect, { type: 'input', text: 'tunnel.example.test' }).state;
    connect = applyConnectKeyAction(connect, { type: 'cycle_option', direction: 1 }).state;
    assert.equal(connect.focus, 'secret');
    connect = applyConnectKeyAction(connect, { type: 'input', text: 'PAIR-1234' }).state;
    connect = { ...connect, profileName: 'tunnel2' };
    const built = buildProfileFromConnectState(connect, '~/.config/opencard/tunnel2.token');
    assert.equal(built.name, 'tunnel2');
    assert.equal(built.isPairCode, true);
    assert.equal(built.secret, 'PAIR-1234');
    assert.equal(built.profile.baseUrl, 'http://tunnel.example.test');
    assert.equal(built.profile.tokenRef?.kind, 'basic');
    assert.equal(built.profile.tokenRef?.file, '~/.config/opencard/tunnel2.token');

    // Editing an existing file-backed profile with blank secret preserves existing tokenRef.file
    const fileBackedState = createConnectViewState(
      [
        {
          name: 'file-prof',
          profile: {
            kind: 'reverse-proxy',
            baseUrl: 'https://opencode.example.com',
            tokenRef: { kind: 'bearer', file: 'tokens/file-prof.token' },
          },
          isDefault: true,
        },
      ],
      'file-prof',
    );
    const preserved = buildProfileFromConnectState(fileBackedState);
    assert.deepEqual(preserved.profile.tokenRef, {
      kind: 'bearer',
      file: 'tokens/file-prof.token',
    });

    const guiState = createDefaultGuiState({
      profiles,
      activeView: 'connect',
      connect: {
        ...connect,
        statusMessage: 'Ready to pair with server',
      },
    });
    assert.equal(getGuiKeyContext(guiState), 'connect');

    const canvas = renderGuiFrame(guiState);
    assert.equal(canvas.width, 320);
    assert.equal(canvas.height, 170);
    assert.ok(countDistinctColors(canvas) >= 6);

    // Error banner state renders differently
    const errCanvas = renderGuiFrame({
      ...guiState,
      connect: {
        ...connect,
        errorMessage: 'Connection refused on 127.0.0.1:49374',
      },
    });
    assert.notDeepEqual(errCanvas.pixels, canvas.pixels);
  });

  it('renders Sessions view with header buttons, session cards, and scrollbar', () => {
    const now = 1_750_000_000_000;
    const state = createDefaultGuiState({
      activeView: 'sessions',
      connection: 'connected',
      profileName: 'workstation',
      sessions: {
        profileName: 'workstation',
        selectedIndex: 1,
        scrollOffset: 0,
        items: [
          { session: makeSession('s1', 'Debug Wi-Fi reconnect', now - 20_000), active: true },
          {
            session: makeSession('s2', 'Implement pixel GUI', now - 180_000),
            running: true,
            pendingPermissions: 1,
          },
          { session: makeSession('s3', 'Update deploy script', now - 7_200_000) },
          { session: makeSession('s4', 'Refactor keymap', now - 86_400_000) },
          { session: makeSession('s5', 'Extra scrolled item', now - 172_800_000) },
        ],
      },
    });
    assert.equal(getGuiKeyContext(state), 'sessions');

    const canvas = renderGuiFrame(state, undefined, now);
    assert.equal(canvas.width, 320);
    assert.equal(canvas.height, 170);
    assert.ok(countDistinctColors(canvas) >= 7);
    assert.ok(countNonBgPixels(canvas, canvas.getPixel(0, 169)) > 5000);
  });

  it('renders Chat view (messages, reasoning, tool strip, input, picker modal)', () => {
    const baseChatState = createDefaultGuiState({
      activeView: 'chat',
      connection: 'connected',
      chat: {
        sessionId: 'sess-1',
        sessionTitle: 'CardputerZero Pixel GUI',
        modelLabel: 'anthropic/claude-sonnet-4',
        agentLabel: 'build',
        status: { type: 'busy' },
        tokens: {
          input: 1200,
          output: 450,
          reasoning: 100,
          cache: { read: 0, write: 0 },
        },
        messages: [
          { id: 'm1', role: 'user', text: 'Add a 320x170 framebuffer GUI' },
          {
            id: 'm2',
            role: 'assistant',
            text: '',
            parts: [
              { type: 'reasoning', text: 'Designing crisp 5x7 font & canvas' },
              {
                type: 'tool',
                tool: {
                  id: 't1',
                  name: 'write_file',
                  status: 'completed',
                  detail: 'src/gui/canvas.ts',
                },
              },
              {
                type: 'text',
                text: 'Implemented PixelCanvas and fbdev backend.',
              },
            ],
          },
        ],
        streamingText: 'Rendering chat cards...',
        activeTools: [
          {
            id: 't2',
            name: 'test',
            status: 'running',
            detail: 'node --test src/gui/gui.test.ts',
          },
        ],
        scrollOffset: 0,
        input: { text: 'line1\nline2', cursor: 11 },
      },
    });

    const chatCanvas = renderGuiFrame(baseChatState);
    assert.ok(countDistinctColors(chatCanvas) >= 8);

    // Model/Agent picker modal overlay
    const pickerState: GuiState = {
      ...baseChatState,
      picker: {
        kind: 'model',
        selectedIndex: 1,
        scrollOffset: 0,
        items: [
          { id: 'm1', label: 'claude-haiku-4', detail: 'fast' },
          { id: 'm2', label: 'claude-sonnet-4', detail: 'balanced', active: true },
          { id: 'm3', label: 'gpt-5-codex', detail: 'deep' },
        ],
      },
    };
    assert.equal(getGuiKeyContext(pickerState), 'picker');
    const pickerCanvas = renderGuiFrame(pickerState);
    assert.notDeepEqual(pickerCanvas.pixels, chatCanvas.pixels);
    assert.ok(countDistinctColors(pickerCanvas) >= 6);
  });

  it('renders Permission and Form modal overlays (text, boolean, select, number)', () => {
    const base = createDefaultGuiState({ activeView: 'chat', connection: 'connected' });
    const baseCanvas = renderGuiFrame(base);

    const req: PermissionRequest = {
      id: 'perm-1',
      sessionID: 'sess-1',
      action: 'bash',
      resources: ['bun test src/gui/gui.test.ts'],
      message: 'Execute OpenCard GUI test suite',
    };
    const permState: GuiState = {
      ...base,
      permission: { request: req, pendingCount: 2, selectedOption: 0 },
    };
    assert.equal(getGuiKeyContext(permState), 'permission');
    const permCanvas = renderGuiFrame(permState);
    assert.notDeepEqual(permCanvas.pixels, baseCanvas.pixels);
    assert.ok(countDistinctColors(permCanvas) >= 7);

    const form: FormInfo = {
      id: 'form-1',
      sessionID: 'sess-1',
      title: 'Device Setup',
      fields: [
        {
          key: 'hostname',
          type: 'string',
          title: 'Hostname',
          placeholder: 'cardputer-zero',
          required: true,
        },
        {
          key: 'enableFb',
          type: 'boolean',
          title: 'Enable framebuffer?',
          default: true,
        },
        {
          key: 'mode',
          type: 'string',
          title: 'Tunnel Mode',
          options: [
            { value: 'ssh', label: 'SSH Tunnel' },
            { value: 'ts', label: 'Tailscale' },
          ],
        },
        {
          key: 'port',
          type: 'integer',
          title: 'Port',
          minimum: 1024,
          maximum: 65535,
          default: 4096,
        },
      ],
    };

    let formPrompt = createFormPromptState(form);
    const renders: Uint32Array[] = [];

    // 1. Text field
    const textState: GuiState = { ...base, form: formPrompt };
    assert.equal(getGuiKeyContext(textState), 'form');
    renders.push(new Uint32Array(renderGuiFrame(textState).pixels));

    // Advance to boolean field
    formPrompt = applyFormKeyAction(formPrompt, { type: 'input', text: 'cz-1' }).state;
    formPrompt = applyFormKeyAction(formPrompt, { type: 'submit' }).state;
    renders.push(new Uint32Array(renderGuiFrame({ ...base, form: formPrompt }).pixels));

    // Advance to select list field
    formPrompt = applyFormKeyAction(formPrompt, { type: 'submit' }).state;
    renders.push(new Uint32Array(renderGuiFrame({ ...base, form: formPrompt }).pixels));

    // Advance to number field
    formPrompt = applyFormKeyAction(formPrompt, { type: 'submit' }).state;
    renders.push(new Uint32Array(renderGuiFrame({ ...base, form: formPrompt }).pixels));

    for (let i = 0; i < renders.length; i++) {
      assert.notDeepEqual(renders[i], baseCanvas.pixels);
      if (i > 0) {
        assert.notDeepEqual(renders[i], renders[i - 1]);
      }
    }
  });
});
