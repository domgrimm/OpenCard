import {
  CELL_HEIGHT,
  CELL_WIDTH,
  FONT_HEIGHT,
  FONT_WIDTH,
  getGlyphBitmap,
  getPixelIcon,
  type PixelIconName,
} from './font.ts';

export const DEFAULT_CANVAS_WIDTH = 320;
export const DEFAULT_CANVAS_HEIGHT = 170;

export interface ClipRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface TextMetrics {
  readonly width: number;
  readonly height: number;
  readonly advanceWidth: number;
}

export interface DrawTextOptions {
  readonly scale?: number;
  readonly maxWidth?: number;
  readonly ellipsis?: boolean;
  readonly align?: 'left' | 'center' | 'right';
}

/** Pack 8-bit R, G, B, A channels into an unsigned 32-bit RGBA8888 integer. */
export function rgba(r: number, g: number, b: number, a = 255): number {
  return (
    (((r & 0xff) << 24) |
      ((g & 0xff) << 16) |
      ((b & 0xff) << 8) |
      (a & 0xff)) >>>
    0
  );
}

/** Pack opaque 8-bit R, G, B channels into an unsigned 32-bit RGBA8888 integer. */
export function rgb(r: number, g: number, b: number): number {
  return rgba(r, g, b, 255);
}

export function unpackRgba(color: number): {
  r: number;
  g: number;
  b: number;
  a: number;
} {
  return {
    r: (color >>> 24) & 0xff,
    g: (color >>> 16) & 0xff,
    b: (color >>> 8) & 0xff,
    a: color & 0xff,
  };
}

function blendPixel(dst: number, src: number): number {
  const a = src & 0xff;
  if (a === 0) {
    return dst;
  }
  if (a === 255) {
    return src >>> 0;
  }
  const invA = 255 - a;
  const sr = (src >>> 24) & 0xff;
  const sg = (src >>> 16) & 0xff;
  const sb = (src >>> 8) & 0xff;

  const dr = (dst >>> 24) & 0xff;
  const dg = (dst >>> 16) & 0xff;
  const db = (dst >>> 8) & 0xff;

  const r = Math.round((sr * a + dr * invA) / 255);
  const g = Math.round((sg * a + dg * invA) / 255);
  const b = Math.round((sb * a + db * invA) / 255);
  return rgba(r, g, b, 255);
}

function roundedCornerInset(dy: number, radius: number): number {
  if (radius <= 0 || dy >= radius) {
    return 0;
  }
  if (radius === 1) {
    return 1;
  }
  const yDist = radius - 0.5 - dy;
  const span = Math.sqrt(Math.max(0, radius * radius - yDist * yDist));
  return Math.max(0, Math.min(radius, Math.round(radius - span)));
}

/**
 * Software framebuffer canvas backed by packed RGBA8888 `Uint32Array` pixels.
 * Designed for 320x170 CardputerZero rendering with zero external dependencies.
 */
export class PixelCanvas {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint32Array;

  private clipMinX: number;
  private clipMinY: number;
  private clipMaxX: number;
  private clipMaxY: number;

  constructor(
    width: number = DEFAULT_CANVAS_WIDTH,
    height: number = DEFAULT_CANVAS_HEIGHT,
  ) {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    this.width = w;
    this.height = h;
    this.pixels = new Uint32Array(w * h);
    this.clipMinX = 0;
    this.clipMinY = 0;
    this.clipMaxX = w;
    this.clipMaxY = h;
  }

  /** Clear the entire canvas to `color` (default opaque black). */
  clear(color = 0x000000ff): void {
    this.pixels.fill(color >>> 0);
  }

  /** Restrict drawing operations to the intersection of the canvas and rect. */
  setClip(x: number, y: number, w: number, h: number): void {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.floor(x + w));
    const y1 = Math.min(this.height, Math.floor(y + h));
    this.clipMinX = x0;
    this.clipMinY = y0;
    this.clipMaxX = Math.max(x0, x1);
    this.clipMaxY = Math.max(y0, y1);
  }

  /** Reset the clipping region to the full canvas bounds. */
  clearClip(): void {
    this.clipMinX = 0;
    this.clipMinY = 0;
    this.clipMaxX = this.width;
    this.clipMaxY = this.height;
  }

  getClip(): ClipRect {
    return {
      x: this.clipMinX,
      y: this.clipMinY,
      w: this.clipMaxX - this.clipMinX,
      h: this.clipMaxY - this.clipMinY,
    };
  }

  getPixel(x: number, y: number): number {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    if (ix < 0 || ix >= this.width || iy < 0 || iy >= this.height) {
      return 0;
    }
    return this.pixels[iy * this.width + ix] ?? 0;
  }

  setPixel(x: number, y: number, color: number): void {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    if (
      ix < this.clipMinX ||
      ix >= this.clipMaxX ||
      iy < this.clipMinY ||
      iy >= this.clipMaxY
    ) {
      return;
    }
    const idx = iy * this.width + ix;
    const alpha = color & 0xff;
    if (alpha === 255) {
      this.pixels[idx] = color >>> 0;
    } else if (alpha > 0) {
      this.pixels[idx] = blendPixel(this.pixels[idx] ?? 0, color);
    }
  }

  private fillSpanUnchecked(
    y: number,
    xStart: number,
    xEnd: number,
    color: number,
  ): void {
    if (y < this.clipMinY || y >= this.clipMaxY) {
      return;
    }
    const minX = Math.max(this.clipMinX, xStart);
    const maxX = Math.min(this.clipMaxX, xEnd);
    if (minX >= maxX) {
      return;
    }
    const rowOffset = y * this.width;
    const alpha = color & 0xff;
    if (alpha === 255) {
      this.pixels.fill(color >>> 0, rowOffset + minX, rowOffset + maxX);
      return;
    }
    if (alpha === 0) {
      return;
    }
    for (let x = minX; x < maxX; x++) {
      const idx = rowOffset + x;
      this.pixels[idx] = blendPixel(this.pixels[idx] ?? 0, color);
    }
  }

  fillRect(x: number, y: number, w: number, h: number, color: number): void {
    if (w <= 0 || h <= 0 || (color & 0xff) === 0) {
      return;
    }
    const x0 = Math.max(this.clipMinX, Math.floor(x));
    const y0 = Math.max(this.clipMinY, Math.floor(y));
    const x1 = Math.min(this.clipMaxX, Math.floor(x + w));
    const y1 = Math.min(this.clipMaxY, Math.floor(y + h));
    if (x0 >= x1 || y0 >= y1) {
      return;
    }
    for (let py = y0; py < y1; py++) {
      this.fillSpanUnchecked(py, x0, x1, color);
    }
  }

  strokeRect(
    x: number,
    y: number,
    w: number,
    h: number,
    color: number,
    thickness = 1,
  ): void {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const iw = Math.floor(w);
    const ih = Math.floor(h);
    const t = Math.max(1, Math.floor(thickness));
    if (iw <= 0 || ih <= 0) {
      return;
    }
    if (t * 2 >= iw || t * 2 >= ih) {
      this.fillRect(ix, iy, iw, ih, color);
      return;
    }
    this.fillRect(ix, iy, iw, t, color);
    this.fillRect(ix, iy + ih - t, iw, t, color);
    this.fillRect(ix, iy + t, t, ih - 2 * t, color);
    this.fillRect(ix + iw - t, iy + t, t, ih - 2 * t, color);
  }

  fillRoundedRect(
    x: number,
    y: number,
    w: number,
    h: number,
    radius: number,
    color: number,
  ): void {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const iw = Math.floor(w);
    const ih = Math.floor(h);
    if (iw <= 0 || ih <= 0 || (color & 0xff) === 0) {
      return;
    }
    const r = Math.max(0, Math.min(Math.floor(radius), Math.floor(iw / 2), Math.floor(ih / 2)));
    if (r === 0) {
      this.fillRect(ix, iy, iw, ih, color);
      return;
    }
    for (let row = 0; row < ih; row++) {
      let inset = 0;
      if (row < r) {
        inset = roundedCornerInset(row, r);
      } else if (row >= ih - r) {
        inset = roundedCornerInset(ih - 1 - row, r);
      }
      this.fillSpanUnchecked(iy + row, ix + inset, ix + iw - inset, color);
    }
  }

  strokeRoundedRect(
    x: number,
    y: number,
    w: number,
    h: number,
    radius: number,
    color: number,
  ): void {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const iw = Math.floor(w);
    const ih = Math.floor(h);
    if (iw <= 0 || ih <= 0 || (color & 0xff) === 0) {
      return;
    }
    const r = Math.max(0, Math.min(Math.floor(radius), Math.floor(iw / 2), Math.floor(ih / 2)));
    if (r === 0) {
      this.strokeRect(ix, iy, iw, ih, color, 1);
      return;
    }

    for (let row = 0; row < ih; row++) {
      const py = iy + row;
      if (row === 0 || row === ih - 1) {
        const inset = roundedCornerInset(0, r);
        this.fillSpanUnchecked(py, ix + inset, ix + iw - inset, color);
        continue;
      }
      let inset = 0;
      let prevInset = 0;
      if (row < r) {
        inset = roundedCornerInset(row, r);
        prevInset = roundedCornerInset(row - 1, r);
      } else if (row >= ih - r) {
        const dy = ih - 1 - row;
        inset = roundedCornerInset(dy, r);
        prevInset = roundedCornerInset(dy - 1, r);
      }
      const span = Math.max(1, prevInset - inset);
      this.fillSpanUnchecked(py, ix + inset, ix + inset + span, color);
      this.fillSpanUnchecked(py, ix + iw - inset - span, ix + iw - inset, color);
    }
  }

  drawLine(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    color: number,
  ): void {
    let cx = Math.floor(x0);
    let cy = Math.floor(y0);
    const tx = Math.floor(x1);
    const ty = Math.floor(y1);

    const dx = Math.abs(tx - cx);
    const sx = cx < tx ? 1 : -1;
    const dy = -Math.abs(ty - cy);
    const sy = cy < ty ? 1 : -1;
    let err = dx + dy;

    while (true) {
      this.setPixel(cx, cy, color);
      if (cx === tx && cy === ty) {
        break;
      }
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        cx += sx;
      }
      if (e2 <= dx) {
        err += dx;
        cy += sy;
      }
    }
  }

  drawIcon(
    name: PixelIconName,
    x: number,
    y: number,
    color: number,
    scale = 1,
  ): void {
    const icon = getPixelIcon(name);
    const s = Math.max(1, Math.floor(scale));
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    for (let row = 0; row < icon.height; row++) {
      const mask = icon.rows[row] ?? 0;
      for (let col = 0; col < icon.width; col++) {
        if ((mask >> (icon.width - 1 - col)) & 1) {
          if (s === 1) {
            this.setPixel(ix + col, iy + row, color);
          } else {
            this.fillRect(ix + col * s, iy + row * s, s, s, color);
          }
        }
      }
    }
  }

  measureText(text: string, scale = 1): TextMetrics {
    const s = Math.max(1, Math.floor(scale));
    const chars = Array.from(text);
    if (chars.length === 0) {
      return { width: 0, height: FONT_HEIGHT * s, advanceWidth: 0 };
    }
    return {
      width: (chars.length * CELL_WIDTH - 1) * s,
      height: FONT_HEIGHT * s,
      advanceWidth: chars.length * CELL_WIDTH * s,
    };
  }

  /**
   * Draw single-line text at `(x, y)` using the embedded 5x7 bitmap font.
   * Returns the rendered pixel width.
   */
  drawText(
    text: string,
    x: number,
    y: number,
    color: number,
    scaleOrOptions?: number | DrawTextOptions,
  ): number {
    const opts: DrawTextOptions =
      typeof scaleOrOptions === 'number'
        ? { scale: scaleOrOptions }
        : (scaleOrOptions ?? {});
    const s = Math.max(1, Math.floor(opts.scale ?? 1));
    const stepX = CELL_WIDTH * s;

    let display = text.replace(/\r?\n/g, ' ');
    if (opts.maxWidth !== undefined && opts.maxWidth >= 0) {
      display = this.truncateTextToWidth(
        display,
        opts.maxWidth,
        s,
        opts.ellipsis !== false,
      );
    }

    const chars = Array.from(display);
    if (chars.length === 0) {
      return 0;
    }

    const metrics = this.measureText(display, s);
    let drawX = Math.floor(x);
    if (opts.align === 'center' && opts.maxWidth !== undefined) {
      drawX += Math.floor((opts.maxWidth - metrics.width) / 2);
    } else if (opts.align === 'right' && opts.maxWidth !== undefined) {
      drawX += Math.floor(opts.maxWidth - metrics.width);
    }
    const drawY = Math.floor(y);

    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i] ?? ' ';
      const glyph = getGlyphBitmap(ch);
      const gx = drawX + i * stepX;
      for (let row = 0; row < FONT_HEIGHT; row++) {
        const bits = glyph[row] ?? 0;
        if (bits === 0) {
          continue;
        }
        for (let col = 0; col < FONT_WIDTH; col++) {
          if ((bits >> (FONT_WIDTH - 1 - col)) & 1) {
            if (s === 1) {
              this.setPixel(gx + col, drawY + row, color);
            } else {
              this.fillRect(gx + col * s, drawY + row * s, s, s, color);
            }
          }
        }
      }
    }

    return metrics.width;
  }

  /** Truncate `text` so `measureText(result, scale).width <= maxWidth`. */
  truncateTextToWidth(
    text: string,
    maxWidth: number,
    scale = 1,
    ellipsis = true,
  ): string {
    const s = Math.max(1, Math.floor(scale));
    if (maxWidth < FONT_WIDTH * s) {
      return '';
    }
    if (this.measureText(text, s).width <= maxWidth) {
      return text;
    }
    const maxChars = Math.max(
      1,
      Math.floor((maxWidth + s) / (CELL_WIDTH * s)),
    );
    const chars = Array.from(text);
    if (chars.length <= maxChars) {
      return text;
    }
    if (ellipsis && maxChars > 1) {
      return `${chars.slice(0, maxChars - 1).join('')}…`;
    }
    return chars.slice(0, maxChars).join('');
  }

  /** Word-wrap `text` (with hard-wrap fallback) to fit within `maxWidth` pixels. */
  wrapTextToWidth(text: string, maxWidth: number, scale = 1): string[] {
    const s = Math.max(1, Math.floor(scale));
    if (maxWidth <= 0) {
      return [];
    }
    const maxCols = Math.max(
      1,
      Math.floor((maxWidth + s) / (CELL_WIDTH * s)),
    );

    const rawLines = text.replace(/\r\n?/g, '\n').split('\n');
    const out: string[] = [];

    for (const rawLine of rawLines) {
      const chars = Array.from(rawLine);
      if (chars.length === 0) {
        out.push('');
        continue;
      }

      let start = 0;
      while (start < chars.length) {
        const remaining = chars.length - start;
        if (remaining <= maxCols) {
          out.push(chars.slice(start).join(''));
          break;
        }
        let breakAt = -1;
        for (let idx = start + maxCols; idx > start; idx--) {
          if (chars[idx] === ' ') {
            breakAt = idx;
            break;
          }
        }
        if (breakAt > start) {
          out.push(chars.slice(start, breakAt).join(''));
          start = breakAt + 1;
        } else {
          out.push(chars.slice(start, start + maxCols).join(''));
          start += maxCols;
        }
      }
    }

    return out;
  }

  /**
   * Convert the canvas to little-endian 16bpp RGB565 bytes, optionally scaling
   * via nearest-neighbor to `dstWidth x dstHeight` with `strideBytes` row pitch.
   */
  toRgb565Buffer(
    dstWidth: number = this.width,
    dstHeight: number = this.height,
    strideBytes?: number,
  ): Uint8Array {
    const w = Math.max(1, Math.floor(dstWidth));
    const h = Math.max(1, Math.floor(dstHeight));
    const minStride = w * 2;
    const stride = Math.max(minStride, Math.floor(strideBytes ?? minStride));
    const out = new Uint8Array(stride * h);
    const sameSize = w === this.width && h === this.height;

    for (let dy = 0; dy < h; dy++) {
      const sy = sameSize ? dy : Math.floor((dy * this.height) / h);
      const srcRow = sy * this.width;
      const dstRow = dy * stride;
      for (let dx = 0; dx < w; dx++) {
        const sx = sameSize ? dx : Math.floor((dx * this.width) / w);
        const c = this.pixels[srcRow + sx] ?? 0;
        const r = (c >>> 24) & 0xff;
        const g = (c >>> 16) & 0xff;
        const b = (c >>> 8) & 0xff;
        const rgb565 = ((r & 0xf8) << 8) | ((g & 0xfc) << 3) | (b >> 3);
        const off = dstRow + dx * 2;
        out[off] = rgb565 & 0xff;
        out[off + 1] = (rgb565 >> 8) & 0xff;
      }
    }

    return out;
  }

  /**
   * Convert the canvas to little-endian 32bpp BGRA8888 bytes (matches Linux
   * 32bpp fbdev and little-endian SDL_PIXELFORMAT_ARGB8888).
   */
  toBgra32Buffer(
    dstWidth: number = this.width,
    dstHeight: number = this.height,
    strideBytes?: number,
  ): Uint8Array {
    const w = Math.max(1, Math.floor(dstWidth));
    const h = Math.max(1, Math.floor(dstHeight));
    const minStride = w * 4;
    const stride = Math.max(minStride, Math.floor(strideBytes ?? minStride));
    const out = new Uint8Array(stride * h);
    const sameSize = w === this.width && h === this.height;

    for (let dy = 0; dy < h; dy++) {
      const sy = sameSize ? dy : Math.floor((dy * this.height) / h);
      const srcRow = sy * this.width;
      const dstRow = dy * stride;
      for (let dx = 0; dx < w; dx++) {
        const sx = sameSize ? dx : Math.floor((dx * this.width) / w);
        const c = this.pixels[srcRow + sx] ?? 0;
        const off = dstRow + dx * 4;
        out[off] = (c >>> 8) & 0xff; // B
        out[off + 1] = (c >>> 16) & 0xff; // G
        out[off + 2] = (c >>> 24) & 0xff; // R
        out[off + 3] = c & 0xff; // A
      }
    }

    return out;
  }

  /** Encode the canvas as a binary PPM (P6) image buffer for inspection/tests. */
  toPpmBuffer(): Uint8Array {
    const header = new TextEncoder().encode(
      `P6\n${this.width} ${this.height}\n255\n`,
    );
    const bodyLen = this.width * this.height * 3;
    const out = new Uint8Array(header.length + bodyLen);
    out.set(header, 0);
    let off = header.length;
    for (let i = 0; i < this.pixels.length; i++) {
      const c = this.pixels[i] ?? 0;
      out[off] = (c >>> 24) & 0xff;
      out[off + 1] = (c >>> 16) & 0xff;
      out[off + 2] = (c >>> 8) & 0xff;
      off += 3;
    }
    return out;
  }
}

export const TEXT_CELL_WIDTH = CELL_WIDTH;
export const TEXT_CELL_HEIGHT = CELL_HEIGHT;

export interface PixelRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface PannedInputSlice {
  readonly visibleText: string;
  readonly cursorCharIndex: number;
  readonly hasLeftOverflow: boolean;
  readonly hasRightOverflow: boolean;
}

/** Compute a horizontally panned single-line viewport keeping `cursor` visible. */
export function computeHorizontalPan(
  text: string,
  cursor: number,
  maxChars: number,
  maskChar?: string,
): PannedInputSlice {
  const cap = Math.max(1, Math.floor(maxChars));
  const rawChars = Array.from(text.replace(/\r\n?/g, '\n')).map((ch) =>
    ch === '\n' ? '↵' : ch === '\t' ? ' ' : maskChar ?? ch,
  );

  // Map UTF-16 offset to codepoint index.
  const clampedUtf16 = Math.max(0, Math.min(cursor, text.length));
  let cursorCp = 0;
  let u = 0;
  while (u < clampedUtf16) {
    const cp = text.codePointAt(u);
    if (cp === undefined) break;
    u += cp > 0xffff ? 2 : 1;
    cursorCp += 1;
  }
  cursorCp = Math.max(0, Math.min(cursorCp, rawChars.length));

  const maxOffset = Math.max(0, cap - 1);
  let start = cursorCp > maxOffset ? cursorCp - maxOffset : 0;

  let slice = rawChars.slice(start, start + cap);
  let hasLeft = start > 0 && cap >= 3;
  let hasRight = start + cap < rawChars.length && cap >= 3;

  if (hasRight && cursorCp - start >= cap - 1 && cap >= 3) {
    start += 1;
    slice = rawChars.slice(start, start + cap);
    hasLeft = start > 0;
    hasRight = start + cap < rawChars.length;
  }

  if (hasLeft && slice.length > 0) {
    slice[0] = '‹';
  }
  if (hasRight && slice.length > 0) {
    slice[slice.length - 1] = '›';
  }

  return {
    visibleText: slice.join(''),
    cursorCharIndex: Math.max(0, Math.min(cap - 1, cursorCp - start)),
    hasLeftOverflow: hasLeft,
    hasRightOverflow: hasRight,
  };
}

export interface TextInputBoxOptions {
  readonly text: string;
  readonly cursor: number;
  readonly focused: boolean;
  readonly fillColor: number;
  readonly borderColor: number;
  readonly focusBorderColor: number;
  readonly textColor: number;
  readonly placeholderColor: number;
  readonly cursorColor: number;
  readonly prefix?: string;
  readonly prefixColor?: number;
  readonly placeholder?: string;
  readonly maskChar?: string;
  readonly radius?: number;
}

/** Render a bordered pixel text input box with horizontal pan and pixel cursor. */
export function drawTextInputBox(
  canvas: PixelCanvas,
  rect: PixelRect,
  opts: TextInputBoxOptions,
): void {
  const radius = opts.radius ?? 2;
  const border = opts.focused ? opts.focusBorderColor : opts.borderColor;
  canvas.fillRoundedRect(rect.x, rect.y, rect.w, rect.h, radius, opts.fillColor);
  canvas.strokeRoundedRect(rect.x, rect.y, rect.w, rect.h, radius, border);

  const textY = rect.y + Math.floor((rect.h - FONT_HEIGHT) / 2);
  let bodyX = rect.x + 4;
  if (opts.prefix) {
    canvas.drawText(opts.prefix, bodyX, textY, opts.prefixColor ?? opts.textColor);
    bodyX += Array.from(opts.prefix).length * CELL_WIDTH;
  }

  const innerW = Math.max(CELL_WIDTH, rect.x + rect.w - 4 - bodyX);
  const maxChars = Math.max(1, Math.floor(innerW / CELL_WIDTH));

  canvas.setClip(bodyX, rect.y + 1, innerW + 2, rect.h - 2);
  if (opts.text.length === 0 && opts.placeholder) {
    canvas.drawText(opts.placeholder, bodyX, textY, opts.placeholderColor, {
      maxWidth: innerW,
    });
    if (opts.focused) {
      canvas.fillRect(bodyX, textY - 1, 2, FONT_HEIGHT + 2, opts.cursorColor);
    }
  } else {
    const panned = computeHorizontalPan(
      opts.text,
      opts.cursor,
      maxChars,
      opts.maskChar,
    );
    canvas.drawText(panned.visibleText, bodyX, textY, opts.textColor);
    if (opts.focused) {
      const cursorX = bodyX + panned.cursorCharIndex * CELL_WIDTH;
      canvas.fillRect(cursorX, textY - 1, 2, FONT_HEIGHT + 2, opts.cursorColor);
    }
  }
  canvas.clearClip();
}

/** Render a vertical pixel scrollbar when `total > visible`. */
export function drawPixelScrollbar(
  canvas: PixelCanvas,
  x: number,
  y: number,
  height: number,
  total: number,
  visible: number,
  offset: number,
  trackColor: number,
  thumbColor: number,
  width = 3,
): void {
  if (total <= visible || visible <= 0 || height < 6) {
    return;
  }
  canvas.fillRect(x, y, width, height, trackColor);
  const thumbH = Math.max(6, Math.round((visible / total) * height));
  const maxOffset = Math.max(1, total - visible);
  const clamped = Math.max(0, Math.min(offset, maxOffset));
  const thumbY = y + Math.round((clamped / maxOffset) * (height - thumbH));
  canvas.fillRect(x, thumbY, width, thumbH, thumbColor);
}

export interface ButtonChipOptions {
  readonly fillColor: number;
  readonly borderColor: number;
  readonly textColor: number;
  readonly radius?: number;
}

export function drawButtonChip(
  canvas: PixelCanvas,
  rect: PixelRect,
  label: string,
  opts: ButtonChipOptions,
): void {
  const radius = opts.radius ?? 2;
  canvas.fillRoundedRect(rect.x, rect.y, rect.w, rect.h, radius, opts.fillColor);
  canvas.strokeRoundedRect(rect.x, rect.y, rect.w, rect.h, radius, opts.borderColor);
  const textY = rect.y + Math.floor((rect.h - FONT_HEIGHT) / 2);
  canvas.drawText(label, rect.x + 2, textY, opts.textColor, {
    maxWidth: Math.max(0, rect.w - 4),
    align: 'center',
  });
}

export interface ModalShellOptions {
  readonly title: string;
  readonly overlayColor: number;
  readonly bgColor: number;
  readonly headerColor: number;
  readonly borderColor: number;
  readonly titleColor: number;
  readonly rightLabel?: string;
  readonly rightLabelColor?: number;
  readonly headerHeight?: number;
}

/** Render a translucent backdrop + centered bordered modal shell with header. */
export function drawModalShell(
  canvas: PixelCanvas,
  rect: PixelRect,
  opts: ModalShellOptions,
): number {
  canvas.fillRect(0, 0, canvas.width, canvas.height, opts.overlayColor);
  canvas.fillRoundedRect(rect.x, rect.y, rect.w, rect.h, 3, opts.bgColor);
  const headerH = opts.headerHeight ?? 16;
  canvas.fillRect(rect.x + 1, rect.y + 1, rect.w - 2, headerH - 1, opts.headerColor);
  canvas.drawLine(
    rect.x + 1,
    rect.y + headerH,
    rect.x + rect.w - 2,
    rect.y + headerH,
    opts.borderColor,
  );
  canvas.strokeRoundedRect(rect.x, rect.y, rect.w, rect.h, 3, opts.borderColor);

  const textY = rect.y + Math.floor((headerH - FONT_HEIGHT) / 2) + 1;
  let titleMaxW = rect.w - 10;
  if (opts.rightLabel) {
    const rw = canvas.measureText(opts.rightLabel).width;
    canvas.drawText(
      opts.rightLabel,
      rect.x + rect.w - 5 - rw,
      textY,
      opts.rightLabelColor ?? opts.titleColor,
    );
    titleMaxW = Math.max(12, rect.w - 14 - rw);
  }
  canvas.drawText(opts.title, rect.x + 5, textY, opts.titleColor, {
    maxWidth: titleMaxW,
  });

  return rect.y + headerH + 1;
}
