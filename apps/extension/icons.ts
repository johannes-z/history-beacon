import { deflateSync } from "node:zlib";

const BRAND = [15, 108, 189] as const;
const SAMPLES = 4;

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, Bun.hash.crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function png(size: number, rgba: Uint8Array): Uint8Array {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, size);
  view.setUint32(4, size);
  header.set([8, 6, 0, 0, 0], 8);
  const raw = new Uint8Array(size * (size * 4 + 1));
  for (let y = 0; y < size; y++)
    raw.set(rgba.subarray(y * size * 4, (y + 1) * size * 4), y * (size * 4 + 1) + 1);
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", new Uint8Array()),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/** Coverage of the icon shape at a point in unit coordinates: 0 outside, 1 = brand, 2 = white mark. */
function shape(x: number, y: number): 0 | 1 | 2 {
  const radius = 0.22;
  const dx = Math.max(Math.abs(x - 0.5) - (0.5 - radius), 0);
  const dy = Math.max(Math.abs(y - 0.5) - (0.5 - radius), 0);
  if (dx * dx + dy * dy > radius * radius) return 0;
  const r = Math.hypot(x - 0.5, y - 0.5);
  if (r > 0.27 && r < 0.35) return 2;
  const hourHand = Math.abs(x - 0.5) < 0.04 && y > 0.3 && y < 0.52;
  const minuteHand = Math.abs(y - 0.5) < 0.04 && x > 0.48 && x < 0.66;
  return hourHand || minuteHand ? 2 : 1;
}

/** A clock in a rounded square, supersampled for anti-aliasing. */
export function icon(size: number): Uint8Array {
  const rgba = new Uint8Array(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let brand = 0;
      let white = 0;
      for (let sy = 0; sy < SAMPLES; sy++) {
        for (let sx = 0; sx < SAMPLES; sx++) {
          const s = shape((px + (sx + 0.5) / SAMPLES) / size, (py + (sy + 0.5) / SAMPLES) / size);
          if (s === 1) brand++;
          else if (s === 2) white++;
        }
      }
      const total = SAMPLES * SAMPLES;
      const alpha = (brand + white) / total;
      const i = (py * size + px) * 4;
      if (alpha === 0) continue;
      const w = white / (brand + white);
      rgba[i] = Math.round(BRAND[0] + (255 - BRAND[0]) * w);
      rgba[i + 1] = Math.round(BRAND[1] + (255 - BRAND[1]) * w);
      rgba[i + 2] = Math.round(BRAND[2] + (255 - BRAND[2]) * w);
      rgba[i + 3] = Math.round(alpha * 255);
    }
  }
  return png(size, rgba);
}
