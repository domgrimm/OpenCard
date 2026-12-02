/**
 * Draw the launcher icon at 256/100/80 px (the APPLaunch set) with 4x4
 * supersampling: `bun run scripts/icons.ts [outDir]` (default deploy/applaunch/images).
 */
import fs from 'node:fs';
import path from 'node:path';
import { encodePng } from './png.ts';

type Rgb = readonly [number, number, number];
type Inside = (x: number, y: number) => boolean;

const BG: Rgb = [20, 26, 38];
const SCREEN: Rgb = [11, 14, 20];
const ACCENT: Rgb = [56, 189, 248];
const TEXT: Rgb = [241, 245, 249];
const KEY: Rgb = [42, 54, 74];

function roundedRect(x0: number, y0: number, x1: number, y1: number, r: number): Inside {
  return (x, y) => {
    if (x < x0 || x > x1 || y < y0 || y > y1) return false;
    const dx = Math.max(x0 + r - x, 0, x - (x1 - r));
    const dy = Math.max(y0 + r - y, 0, y - (y1 - r));
    return dx * dx + dy * dy <= r * r;
  };
}

/** Thick polyline with round joins and caps. */
function stroke(points: readonly [number, number][], width: number): Inside {
  const half = width / 2;
  return (x, y) => {
    for (let i = 0; i < points.length - 1; i++) {
      const [ax, ay] = points[i]!;
      const [bx, by] = points[i + 1]!;
      const vx = bx - ax;
      const vy = by - ay;
      const t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / (vx * vx + vy * vy)));
      const dx = x - (ax + t * vx);
      const dy = y - (ay + t * vy);
      if (dx * dx + dy * dy <= half * half) return true;
    }
    return false;
  };
}

// Painter's order, in a 0..1 square.
const SHAPES: readonly [Inside, Rgb][] = [
  [roundedRect(0.02, 0.02, 0.98, 0.98, 0.2), BG],
  [roundedRect(0.12, 0.14, 0.88, 0.7, 0.08), ACCENT],
  [roundedRect(0.15, 0.17, 0.85, 0.67, 0.055), SCREEN],
  [stroke([[0.27, 0.3], [0.41, 0.42], [0.27, 0.54]], 0.075), ACCENT],
  [roundedRect(0.47, 0.49, 0.71, 0.56, 0.012), TEXT],
  ...[0, 1, 2, 3, 4].map((i): [Inside, Rgb] => [
    roundedRect(0.14 + i * 0.148, 0.77, 0.26 + i * 0.148, 0.84, 0.02),
    KEY,
  ]),
  [roundedRect(0.3, 0.87, 0.7, 0.92, 0.02), KEY],
];

function render(size: number): Uint32Array {
  const ss = 4;
  const out = new Uint32Array(size * size);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const x = (px + (sx + 0.5) / ss) / size;
          const y = (py + (sy + 0.5) / ss) / size;
          let color: Rgb | undefined;
          for (const [inside, c] of SHAPES) if (inside(x, y)) color = c;
          if (color) {
            r += color[0];
            g += color[1];
            b += color[2];
            a += 1;
          }
        }
      }
      if (a === 0) continue;
      const alpha = Math.round((a / (ss * ss)) * 255);
      out[py * size + px] =
        ((Math.round(r / a) << 24) | (Math.round(g / a) << 16) | (Math.round(b / a) << 8) | alpha) >>> 0;
    }
  }
  return out;
}

const outDir = process.argv[2] ?? 'deploy/applaunch/images';
fs.mkdirSync(outDir, { recursive: true });
for (const [size, suffix] of [[256, ''], [100, '_100'], [80, '_80']] as const) {
  const file = path.join(outDir, `opencard${suffix}.png`);
  fs.writeFileSync(file, encodePng(render(size), size, size));
  console.log(file);
}
