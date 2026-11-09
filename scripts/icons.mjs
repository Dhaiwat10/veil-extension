// Renders the extension icon (an eye on a near-black rounded square) to PNG at 16/32/48/128 px.
// Dependency-free: a signed-distance rasteriser with 4x4 supersampling and a tiny PNG encoder.
// Run with `npm run icons`; the output in icons/ is committed.

import { deflateSync, crc32 } from 'node:zlib';
import { mkdir, writeFile } from 'node:fs/promises';

const SIZES = [16, 32, 48, 128];
const BG_TOP = [0x1d, 0x1e, 0x22];
const BG_BOTTOM = [0x0b, 0x0c, 0x0e];
const STROKE = [0xf7, 0xf8, 0xf8];
const ACCENT = [0x7c, 0x83, 0xfd];

// Geometry in a 24-unit box, matching the inline SVG glyph in popup/options.
const EYE = { left: 3, right: 21, cy: 12, sag: 6.4 }; // half-height of the almond
const chord = EYE.right - EYE.left;
const R = (chord * chord) / 4 / (2 * EYE.sag) + EYE.sag / 2; // radius of each arc
const upperCenter = EYE.cy + (R - EYE.sag); // circle whose top arc is the upper lid
const lowerCenter = EYE.cy - (R - EYE.sag);

function sdRoundRect(x, y, half, r) {
  const qx = Math.abs(x - 12) - (half - r);
  const qy = Math.abs(y - 12) - (half - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdAlmond(x, y) {
  const d1 = Math.hypot(x - 12, y - upperCenter) - R;
  const d2 = Math.hypot(x - 12, y - lowerCenter) - R;
  return Math.max(d1, d2);
}

/** Per-size tuning so the glyph stays legible at 16 px. */
function style(size) {
  if (size <= 16) return { inset: 0, radius: 5, stroke: 2.6, pupil: 3.6, scale: 1.08 };
  if (size <= 32) return { inset: 0.25, radius: 5.5, stroke: 2.2, pupil: 3.0, scale: 1.04 };
  return { inset: 0.5, radius: 5.5, stroke: 1.9, pupil: 2.7, scale: 1 };
}

function shade(px, py, size, s) {
  // Map pixel to the 24-unit box, then scale the glyph around the centre.
  const x = (px / size) * 24;
  const y = (py / size) * 24;
  const gx = 12 + (x - 12) / s.scale;
  const gy = 12 + (y - 12) / s.scale;

  if (sdRoundRect(x, y, 12 - s.inset, s.radius) > 0) return null;

  const t = y / 24;
  let color = BG_TOP.map((c, i) => c + (BG_BOTTOM[i] - c) * t);
  if (Math.abs(sdAlmond(gx, gy)) <= s.stroke / 2) color = STROKE;
  if (Math.hypot(gx - 12, gy - 12) <= s.pupil) color = ACCENT;
  return color;
}

function render(size) {
  const s = style(size);
  const N = 4;
  const rgba = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < N; sy++) {
        for (let sx = 0; sx < N; sx++) {
          const c = shade(px + (sx + 0.5) / N, py + (sy + 0.5) / N, size, s);
          if (!c) continue;
          r += c[0]; g += c[1]; b += c[2]; a++;
        }
      }
      const o = (py * size + px) * 4;
      if (a) {
        rgba[o] = Math.round(r / a);
        rgba[o + 1] = Math.round(g / a);
        rgba[o + 2] = Math.round(b / a);
        rgba[o + 3] = Math.round((a / (N * N)) * 255);
      }
    }
  }
  return encodePng(size, size, rgba);
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

await mkdir('icons', { recursive: true });
for (const size of SIZES) {
  await writeFile(`icons/icon-${size}.png`, render(size));
  console.log(`icons/icon-${size}.png`);
}
