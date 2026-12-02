import fs from 'node:fs';
import path from 'node:path';
import {
  resolveKeySequence,
  type KeyAction,
  type KeyContext,
} from '../keymap.ts';
import {
  DEFAULT_CANVAS_HEIGHT,
  DEFAULT_CANVAS_WIDTH,
  type PixelCanvas,
} from './canvas.ts';

export type DisplayKind = 'fbdev' | 'sdl2' | 'memory';
export type DisplayMode = 'auto' | 'fb' | 'sdl' | 'tui' | 'headless';
export type ResolvedDisplayMode = 'fb' | 'sdl' | 'tui' | 'headless';

export interface TtyStreamLike {
  readonly isTTY?: boolean;
  write(chunk: string): unknown;
}

export interface DisplayBackend {
  readonly kind: DisplayKind;
  readonly width: number;
  readonly height: number;
  present(canvas: PixelCanvas): void;
  pollEvents?(context?: KeyContext): KeyAction[];
  close(): void;
}

export interface FbdevBackendOptions {
  readonly devicePath?: string;
  readonly sysfsRoot?: string;
  readonly ttyStream?: TtyStreamLike;
  readonly env?: Record<string, string | undefined>;
}

export interface Sdl2BackendOptions {
  readonly scale?: number;
  readonly title?: string;
  readonly width?: number;
  readonly height?: number;
  readonly sdlLibPath?: string;
  readonly env?: Record<string, string | undefined>;
}

export interface MemoryBackendOptions {
  readonly width?: number;
  readonly height?: number;
}

export interface MemoryDisplayBackend extends DisplayBackend {
  readonly kind: 'memory';
  framesPresented: number;
  lastPixels: Uint32Array | null;
  lastPpm: Uint8Array | null;
  closed: boolean;
  pushEvents(...actions: KeyAction[]): void;
}

export interface DetectDisplayOptions {
  readonly mode?: DisplayMode;
  readonly env?: Record<string, string | undefined>;
  readonly isBun?: boolean;
  readonly isTTY?: boolean;
  readonly existsSync?: (filePath: string) => boolean;
}

const VALID_DISPLAY_MODES = new Set<DisplayMode>([
  'auto',
  'fb',
  'sdl',
  'tui',
  'headless',
]);

function isBunRuntime(): boolean {
  return typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined';
}

/**
 * Detect which display mode OpenCard should open (`fb`, `sdl`, `tui`, `headless`),
 * honoring explicit override or `OPENCARD_DISPLAY`.
 */
export function detectDisplayKind(
  modeOrOptions?: DisplayMode | DetectDisplayOptions,
): ResolvedDisplayMode {
  const opts: DetectDisplayOptions =
    typeof modeOrOptions === 'string'
      ? { mode: modeOrOptions }
      : (modeOrOptions ?? {});
  const env = opts.env ?? process.env;
  const existsSync = opts.existsSync ?? fs.existsSync;
  const bunRuntime = opts.isBun ?? isBunRuntime();
  const tty = opts.isTTY ?? Boolean(process.stdout?.isTTY);

  const envMode = env.OPENCARD_DISPLAY?.trim().toLowerCase();
  const requested =
    opts.mode && opts.mode !== 'auto'
      ? opts.mode
      : envMode && VALID_DISPLAY_MODES.has(envMode as DisplayMode)
        ? (envMode as DisplayMode)
        : 'auto';

  if (requested !== 'auto') {
    return requested;
  }

  // A launcher naming the panel wins: the stock CardputerZero launcher also passes the HDMI desktop's DISPLAY/WAYLAND_DISPLAY.
  if (FBDEV_ENV_VARS.some((key) => Boolean(env[key]?.trim()))) {
    return 'fb';
  }

  if (
    bunRuntime &&
    (Boolean(env.DISPLAY?.trim()) || Boolean(env.WAYLAND_DISPLAY?.trim()))
  ) {
    return 'sdl';
  }

  if (
    existsSync('/dev/fb0') ||
    existsSync('/dev/fb1')
  ) {
    return 'fb';
  }

  if (tty) {
    return 'tui';
  }

  return 'headless';
}

function readSysfsText(
  sysfsRoot: string,
  fbName: string,
  leaf: string,
): string | undefined {
  const nested = path.join(sysfsRoot, fbName, leaf);
  if (fs.existsSync(nested)) {
    return fs.readFileSync(nested, 'utf8').trim();
  }
  const direct = path.join(sysfsRoot, leaf);
  if (fs.existsSync(direct)) {
    return fs.readFileSync(direct, 'utf8').trim();
  }
  return undefined;
}

/** Env vars naming the framebuffer, in priority order (ours, then the launcher's and LVGL's). */
const FBDEV_ENV_VARS = ['OPENCARD_FBDEV', 'APPLAUNCH_LINUX_FBDEV_DEVICE', 'LV_LINUX_FBDEV_DEVICE'] as const;

/** The LCD panel's node from `/proc/fb` lines like `1 fb_st7789v`, as other launcher apps find it. */
export function findPanelFramebuffer(procFb: string): string | undefined {
  for (const line of procFb.split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m && /st7789|panel|lcd/i.test(m[2]!)) return `/dev/fb${m[1]}`;
  }
  return undefined;
}

function resolveFbdevDevicePath(
  explicitPath: string | undefined,
  env: Record<string, string | undefined>,
): string {
  const fromOpt = explicitPath?.trim();
  if (fromOpt) {
    return fromOpt;
  }
  for (const key of FBDEV_ENV_VARS) {
    const fromEnv = env[key]?.trim();
    if (fromEnv) {
      return fromEnv;
    }
  }
  let procFb: string | undefined;
  try {
    procFb = fs.readFileSync('/proc/fb', 'utf8');
  } catch {
    procFb = undefined;
  }
  const panel = procFb ? findPanelFramebuffer(procFb) : undefined;
  if (panel && fs.existsSync(panel)) {
    return panel;
  }
  if (fs.existsSync('/dev/fb0')) {
    return '/dev/fb0';
  }
  if (fs.existsSync('/dev/fb1')) {
    return '/dev/fb1';
  }
  throw new Error(
    'No framebuffer device found (checked OPENCARD_FBDEV, APPLAUNCH_LINUX_FBDEV_DEVICE, /proc/fb, /dev/fb0, /dev/fb1)',
  );
}

function parseFbVirtualSize(raw: string | undefined): {
  width: number;
  height: number;
} {
  if (!raw) {
    throw new Error('Framebuffer sysfs virtual_size is missing');
  }
  const match = raw.match(/^\s*(\d+)\s*[,xX]\s*(\d+)\s*$/);
  if (!match) {
    throw new Error(`Invalid framebuffer virtual_size: "${raw}"`);
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error(`Invalid framebuffer dimensions in virtual_size: "${raw}"`);
  }
  return { width, height };
}

function parseFbBpp(raw: string | undefined): 16 | 32 {
  if (!raw) {
    throw new Error('Framebuffer sysfs bits_per_pixel is missing');
  }
  const bpp = Number(raw);
  if (bpp === 16 || bpp === 32) {
    return bpp;
  }
  throw new Error(
    `Unsupported framebuffer bits_per_pixel=${raw} (supported: 16 RGB565, 32 BGRA8888)`,
  );
}

function parseFbStride(
  raw: string | undefined,
  width: number,
  bpp: 16 | 32,
): number {
  const bytesPerPixel = bpp === 16 ? 2 : 4;
  const minStride = width * bytesPerPixel;
  if (!raw) {
    return minStride;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < minStride) {
    throw new Error(
      `Invalid framebuffer stride=${raw} for ${width}px @ ${bpp}bpp (min ${minStride})`,
    );
  }
  return parsed;
}

/**
 * Pure `node:fs` Linux framebuffer display backend (`/dev/fb0`, `/dev/fb1`, or
 * `OPENCARD_FBDEV`). Supports 16bpp RGB565 and 32bpp BGRA8888 and centers /
 * integer-scales 320x170 cleanly when the framebuffer is larger.
 */
export function createFbdevBackend(
  options?: FbdevBackendOptions,
): DisplayBackend {
  const env = options?.env ?? process.env;
  const devicePath = resolveFbdevDevicePath(options?.devicePath, env);
  const sysfsRoot = options?.sysfsRoot ?? '/sys/class/graphics';
  // Launchers pass aliases like /dev/fb_lcd -> fb0; sysfs only knows the real name.
  let fbName = path.basename(devicePath);
  try {
    fbName = path.basename(fs.realpathSync(devicePath));
  } catch {
    // Keep the given name; opening the device below reports the real problem.
  }

  const virtualSize = parseFbVirtualSize(
    readSysfsText(sysfsRoot, fbName, 'virtual_size'),
  );
  const bpp = parseFbBpp(readSysfsText(sysfsRoot, fbName, 'bits_per_pixel'));
  const stride = parseFbStride(
    readSysfsText(sysfsRoot, fbName, 'stride') ??
      readSysfsText(sysfsRoot, fbName, 'line_length'),
    virtualSize.width,
    bpp,
  );

  const fd = fs.openSync(devicePath, 'r+');
  const tty =
    options?.ttyStream ??
    (process.stdout?.isTTY ? (process.stdout as TtyStreamLike) : undefined);

  if (tty) {
    tty.write('\x1b[?25l');
  }

  let closed = false;
  let frameBuffer: Uint8Array | null = null;

  return {
    kind: 'fbdev',
    width: virtualSize.width,
    height: virtualSize.height,
    present(canvas: PixelCanvas): void {
      if (closed) {
        return;
      }
      const fbW = virtualSize.width;
      const fbH = virtualSize.height;
      const bytesPerPixel = bpp === 16 ? 2 : 4;

      if (fbW === canvas.width && fbH === canvas.height) {
        const direct =
          bpp === 16
            ? canvas.toRgb565Buffer(fbW, fbH, stride)
            : canvas.toBgra32Buffer(fbW, fbH, stride);
        fs.writeSync(fd, direct, 0, direct.length, 0);
        return;
      }

      if (fbW < canvas.width || fbH < canvas.height) {
        const scaled =
          bpp === 16
            ? canvas.toRgb565Buffer(fbW, fbH, stride)
            : canvas.toBgra32Buffer(fbW, fbH, stride);
        fs.writeSync(fd, scaled, 0, scaled.length, 0);
        return;
      }

      const scale = Math.max(
        1,
        Math.floor(Math.min(fbW / canvas.width, fbH / canvas.height)),
      );
      const dstW = Math.min(fbW, canvas.width * scale);
      const dstH = Math.min(fbH, canvas.height * scale);
      const offX = Math.floor((fbW - dstW) / 2);
      const offY = Math.floor((fbH - dstH) / 2);

      if (offX === 0 && offY === 0 && dstW === fbW && dstH === fbH) {
        const scaled =
          bpp === 16
            ? canvas.toRgb565Buffer(fbW, fbH, stride)
            : canvas.toBgra32Buffer(fbW, fbH, stride);
        fs.writeSync(fd, scaled, 0, scaled.length, 0);
        return;
      }

      const totalBytes = stride * fbH;
      if (!frameBuffer || frameBuffer.length !== totalBytes) {
        frameBuffer = new Uint8Array(totalBytes);
      } else {
        frameBuffer.fill(0);
      }

      const rowPitch = dstW * bytesPerPixel;
      const srcBuf =
        bpp === 16
          ? canvas.toRgb565Buffer(dstW, dstH, rowPitch)
          : canvas.toBgra32Buffer(dstW, dstH, rowPitch);

      for (let y = 0; y < dstH; y++) {
        const srcStart = y * rowPitch;
        const dstStart = (offY + y) * stride + offX * bytesPerPixel;
        frameBuffer.set(srcBuf.subarray(srcStart, srcStart + rowPitch), dstStart);
      }

      fs.writeSync(fd, frameBuffer, 0, frameBuffer.length, 0);
    },
    close(): void {
      if (closed) {
        return;
      }
      closed = true;
      try {
        fs.closeSync(fd);
      } finally {
        if (tty) {
          tty.write('\x1b[?25h');
        }
      }
    },
  };
}

// SDL2 constants (stable across SDL 2.0 ABI on Linux x86_64/aarch64).
const SDL_INIT_VIDEO = 0x00000020;
const SDL_WINDOWPOS_CENTERED = 0x2fff0000;
const SDL_WINDOW_SHOWN = 0x00000004;
const SDL_WINDOW_RESIZABLE = 0x00000020;
const SDL_RENDERER_ACCELERATED = 0x00000002;
const SDL_RENDERER_PRESENTVSYNC = 0x00000004;
const SDL_PIXELFORMAT_ARGB8888 = 0x16362004;
const SDL_TEXTUREACCESS_STREAMING = 1;

export const SDL_EVENT_QUIT = 0x100;
export const SDL_EVENT_KEYDOWN = 0x300;
export const SDL_EVENT_TEXTINPUT = 0x303;

const KMOD_SHIFT = 0x0003;
const KMOD_CTRL = 0x00c0;
const KMOD_ALT = 0x0300;

const SDLK_RETURN = 13;
const SDLK_KP_ENTER = 0x40000058;
const SDLK_ESCAPE = 27;
const SDLK_BACKSPACE = 8;
const SDLK_TAB = 9;
const SDLK_DELETE = 127;
const SDLK_RIGHT = 0x4000004f;
const SDLK_LEFT = 0x40000050;
const SDLK_DOWN = 0x40000051;
const SDLK_UP = 0x40000052;
const SDLK_HOME = 0x4000004a;
const SDLK_PAGEUP = 0x4000004b;
const SDLK_END = 0x4000004d;
const SDLK_PAGEDOWN = 0x4000004e;

/** Map an SDL_KEYDOWN `(sym, mod)` pair into a semantic `KeyAction`, or null. */
export function mapSdlKeyDownToAction(
  sym: number,
  mod: number,
  context: KeyContext = 'chat',
): KeyAction | null {
  const shift = (mod & KMOD_SHIFT) !== 0;
  const ctrl = (mod & KMOD_CTRL) !== 0;
  const alt = (mod & KMOD_ALT) !== 0;

  if (sym === SDLK_RETURN || sym === SDLK_KP_ENTER) {
    return shift || ctrl || alt ? { type: 'newline' } : { type: 'submit' };
  }
  if (sym === SDLK_ESCAPE) {
    return resolveKeySequence('\x1b', context);
  }
  if (sym === SDLK_BACKSPACE) {
    return ctrl || alt ? { type: 'delete_word' } : { type: 'backspace' };
  }
  if (sym === SDLK_DELETE) {
    return { type: 'delete' };
  }
  if (sym === SDLK_TAB) {
    return resolveKeySequence(shift ? '\x1b[Z' : '\t', context);
  }
  if (sym === SDLK_LEFT) {
    return { type: 'cursor_left' };
  }
  if (sym === SDLK_RIGHT) {
    return { type: 'cursor_right' };
  }
  if (sym === SDLK_HOME) {
    return { type: 'cursor_home' };
  }
  if (sym === SDLK_END) {
    return { type: 'cursor_end' };
  }
  if (sym === SDLK_PAGEUP) {
    return { type: 'scroll_up' };
  }
  if (sym === SDLK_PAGEDOWN) {
    return { type: 'scroll_down' };
  }
  if (sym === SDLK_UP) {
    if (shift || ctrl || alt || context === 'chat') {
      return { type: 'scroll_up' };
    }
    return { type: 'nav_up' };
  }
  if (sym === SDLK_DOWN) {
    if (shift || ctrl || alt || context === 'chat') {
      return { type: 'scroll_down' };
    }
    return { type: 'nav_down' };
  }

  // Chords resolve through keymap.ts so bindings live in one table.
  // Ctrl+I/J/M would alias Tab/Enter, so they stay unbound as before.
  if (ctrl && !alt && sym >= 0x61 && sym <= 0x7a && sym !== 0x69 && sym !== 0x6a && sym !== 0x6d) {
    const action = resolveKeySequence(String.fromCharCode(sym - 0x60), context);
    return action.type === 'unknown' ? null : action;
  }

  if (alt && !ctrl && sym >= 0x21 && sym <= 0x7e) {
    const ch = shift && sym === 0x2f ? '?' : String.fromCharCode(sym);
    const action = resolveKeySequence(`\x1b${ch}`, context);
    return action.type === 'unknown' || action.type === 'input' ? null : action;
  }

  return null;
}

/** Decode a raw 56-byte `SDL_Event` struct buffer into a `KeyAction`, if relevant. */
export function decodeSdlEventBuffer(
  eventBuf: Uint8Array,
  context: KeyContext = 'chat',
): KeyAction | null {
  if (eventBuf.length < 28) {
    return null;
  }
  const view = new DataView(
    eventBuf.buffer,
    eventBuf.byteOffset,
    eventBuf.byteLength,
  );
  const type = view.getUint32(0, true);
  if (type === SDL_EVENT_QUIT) {
    return { type: 'quit' };
  }
  if (type === SDL_EVENT_KEYDOWN) {
    const sym = view.getInt32(20, true);
    const mod = view.getUint16(24, true);
    return mapSdlKeyDownToAction(sym, mod, context);
  }
  if (type === SDL_EVENT_TEXTINPUT) {
    const textBytes = eventBuf.subarray(12, Math.min(eventBuf.length, 44));
    let zeroIdx = textBytes.indexOf(0);
    if (zeroIdx < 0) {
      zeroIdx = textBytes.length;
    }
    const text = new TextDecoder('utf-8', { fatal: false }).decode(
      textBytes.subarray(0, zeroIdx),
    );
    if (text.length === 0) {
      return null;
    }
    return resolveKeySequence(text, context);
  }
  return null;
}

interface BunFfiModule {
  dlopen(
    path: string,
    symbols: Record<string, { args: readonly string[]; returns: string }>,
  ): {
    symbols: Record<string, (...args: unknown[]) => unknown>;
    close(): void;
  };
  ptr(typedArray: Uint8Array | Buffer): unknown;
  CString?: new (ptrVal: unknown) => string;
}

function encodeCString(text: string): Uint8Array {
  const utf8 = new TextEncoder().encode(text);
  const out = new Uint8Array(utf8.length + 1);
  out.set(utf8, 0);
  out[utf8.length] = 0;
  return out;
}

/**
 * SDL2 native desktop window backend using lazy `bun:ffi` bindings to
 * `libSDL2-2.0.so.0` (2x/3x nearest-neighbor scaled 320x170 ARGB8888 window).
 */
export async function createSdl2Backend(
  options?: Sdl2BackendOptions,
): Promise<DisplayBackend> {
  const env = options?.env ?? process.env;
  if (!isBunRuntime()) {
    throw new Error(
      'SDL2 display backend requires the Bun runtime (bun:ffi unavailable in Node)',
    );
  }

  const hasDisplay =
    Boolean(env.DISPLAY?.trim()) ||
    Boolean(env.WAYLAND_DISPLAY?.trim()) ||
    Boolean(env.SDL_VIDEODRIVER?.trim());
  if (!hasDisplay) {
    throw new Error(
      'SDL2 display backend requires DISPLAY or WAYLAND_DISPLAY to be set',
    );
  }

  let ffi: BunFfiModule;
  try {
    const bunFfiSpecifier = 'bun:ffi';
    ffi = (await import(bunFfiSpecifier)) as unknown as BunFfiModule;
  } catch (err) {
    throw new Error(
      `Failed to import bun:ffi for SDL2 backend: ${(err as Error).message}`,
    );
  }

  const libPath = options?.sdlLibPath ?? 'libSDL2-2.0.so.0';
  let lib: ReturnType<BunFfiModule['dlopen']>;
  try {
    lib = ffi.dlopen(libPath, {
      SDL_Init: { args: ['u32'], returns: 'i32' },
      SDL_GetError: { args: [], returns: 'cstring' },
      SDL_SetHint: { args: ['ptr', 'ptr'], returns: 'i32' },
      SDL_CreateWindow: {
        args: ['ptr', 'i32', 'i32', 'i32', 'i32', 'u32'],
        returns: 'ptr',
      },
      SDL_CreateRenderer: { args: ['ptr', 'i32', 'u32'], returns: 'ptr' },
      SDL_RenderSetLogicalSize: { args: ['ptr', 'i32', 'i32'], returns: 'i32' },
      SDL_CreateTexture: {
        args: ['ptr', 'u32', 'i32', 'i32', 'i32'],
        returns: 'ptr',
      },
      SDL_UpdateTexture: {
        args: ['ptr', 'ptr', 'ptr', 'i32'],
        returns: 'i32',
      },
      SDL_RenderClear: { args: ['ptr'], returns: 'i32' },
      SDL_RenderCopy: { args: ['ptr', 'ptr', 'ptr', 'ptr'], returns: 'i32' },
      SDL_RenderPresent: { args: ['ptr'], returns: 'void' },
      SDL_StartTextInput: { args: [], returns: 'void' },
      SDL_StopTextInput: { args: [], returns: 'void' },
      SDL_PollEvent: { args: ['ptr'], returns: 'i32' },
      SDL_DestroyTexture: { args: ['ptr'], returns: 'void' },
      SDL_DestroyRenderer: { args: ['ptr'], returns: 'void' },
      SDL_DestroyWindow: { args: ['ptr'], returns: 'void' },
      SDL_Quit: { args: [], returns: 'void' },
    });
  } catch (err) {
    throw new Error(
      `Failed to load ${libPath} for SDL2 display backend: ${(err as Error).message}`,
    );
  }

  const sym = lib.symbols;
  const width = Math.max(1, Math.floor(options?.width ?? DEFAULT_CANVAS_WIDTH));
  const height = Math.max(1, Math.floor(options?.height ?? DEFAULT_CANVAS_HEIGHT));
  const scale = Math.max(1, Math.floor(options?.scale ?? 3));
  const titleBuf = encodeCString(options?.title ?? 'OpenCard (320x170)');
  const hintKey = encodeCString('SDL_RENDER_SCALE_QUALITY');
  const hintVal = encodeCString('0');

  const getSdlErr = (): string => {
    const raw = sym.SDL_GetError?.();
    return typeof raw === 'string' && raw.length > 0 ? raw : 'unknown SDL2 error';
  };

  if (Number(sym.SDL_Init?.(SDL_INIT_VIDEO)) !== 0) {
    lib.close();
    throw new Error(`SDL_Init failed: ${getSdlErr()}`);
  }

  sym.SDL_SetHint?.(ffi.ptr(hintKey), ffi.ptr(hintVal));

  const window = sym.SDL_CreateWindow?.(
    ffi.ptr(titleBuf),
    SDL_WINDOWPOS_CENTERED,
    SDL_WINDOWPOS_CENTERED,
    width * scale,
    height * scale,
    SDL_WINDOW_SHOWN | SDL_WINDOW_RESIZABLE,
  );
  if (!window) {
    sym.SDL_Quit?.();
    lib.close();
    throw new Error(`SDL_CreateWindow failed: ${getSdlErr()}`);
  }

  let renderer = sym.SDL_CreateRenderer?.(
    window,
    -1,
    SDL_RENDERER_ACCELERATED | SDL_RENDERER_PRESENTVSYNC,
  );
  if (!renderer) {
    renderer = sym.SDL_CreateRenderer?.(window, -1, 0);
  }
  if (!renderer) {
    sym.SDL_DestroyWindow?.(window);
    sym.SDL_Quit?.();
    lib.close();
    throw new Error(`SDL_CreateRenderer failed: ${getSdlErr()}`);
  }

  sym.SDL_RenderSetLogicalSize?.(renderer, width, height);

  const texture = sym.SDL_CreateTexture?.(
    renderer,
    SDL_PIXELFORMAT_ARGB8888,
    SDL_TEXTUREACCESS_STREAMING,
    width,
    height,
  );
  if (!texture) {
    sym.SDL_DestroyRenderer?.(renderer);
    sym.SDL_DestroyWindow?.(window);
    sym.SDL_Quit?.();
    lib.close();
    throw new Error(`SDL_CreateTexture failed: ${getSdlErr()}`);
  }

  sym.SDL_StartTextInput?.();
  const eventBuf = new Uint8Array(64);
  let closed = false;

  return {
    kind: 'sdl2',
    width,
    height,
    present(canvas: PixelCanvas): void {
      if (closed) {
        return;
      }
      const pitch = width * 4;
      const bgra = canvas.toBgra32Buffer(width, height, pitch);
      sym.SDL_UpdateTexture?.(texture, null, ffi.ptr(bgra), pitch);
      sym.SDL_RenderClear?.(renderer);
      sym.SDL_RenderCopy?.(renderer, texture, null, null);
      sym.SDL_RenderPresent?.(renderer);
    },
    pollEvents(context: KeyContext = 'chat'): KeyAction[] {
      if (closed) {
        return [];
      }
      const actions: KeyAction[] = [];
      const eventPtr = ffi.ptr(eventBuf);
      while (Number(sym.SDL_PollEvent?.(eventPtr)) !== 0) {
        const action = decodeSdlEventBuffer(eventBuf, context);
        if (action) {
          actions.push(action);
        }
      }
      return actions;
    },
    close(): void {
      if (closed) {
        return;
      }
      closed = true;
      try {
        sym.SDL_StopTextInput?.();
        sym.SDL_DestroyTexture?.(texture);
        sym.SDL_DestroyRenderer?.(renderer);
        sym.SDL_DestroyWindow?.(window);
        sym.SDL_Quit?.();
      } finally {
        lib.close();
      }
    },
  };
}

/** Headless in-memory display backend for unit tests and CI snapshots. */
export function createMemoryBackend(
  options?: MemoryBackendOptions,
): MemoryDisplayBackend {
  const width = Math.max(1, Math.floor(options?.width ?? DEFAULT_CANVAS_WIDTH));
  const height = Math.max(1, Math.floor(options?.height ?? DEFAULT_CANVAS_HEIGHT));
  const queue: KeyAction[] = [];

  const backend: MemoryDisplayBackend = {
    kind: 'memory',
    width,
    height,
    framesPresented: 0,
    lastPixels: null,
    lastPpm: null,
    closed: false,
    present(canvas: PixelCanvas): void {
      if (backend.closed) {
        return;
      }
      backend.framesPresented += 1;
      backend.lastPixels = new Uint32Array(canvas.pixels);
      backend.lastPpm = canvas.toPpmBuffer();
    },
    pollEvents(): KeyAction[] {
      if (queue.length === 0) {
        return [];
      }
      return queue.splice(0, queue.length);
    },
    pushEvents(...actions: KeyAction[]): void {
      queue.push(...actions);
    },
    close(): void {
      backend.closed = true;
    },
  };

  return backend;
}
