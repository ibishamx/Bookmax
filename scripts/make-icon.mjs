// Draws build/icon.png (256x256): the BookMax orange rounded square with a white "B", same as the web favicon.
// No image libraries needed. Run: node scripts/make-icon.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const S = 256, SS = 4; // size, supersampling per axis
const ORANGE = [0xf2, 0x65, 0x22];

function inRoundRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r), cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}
// a "D" shape: rectangle from x0 to cx, then a half-disc of radius (y1-y0)/2 centred at (cx, mid)
function inBowl(x, y, x0, cx, y0, y1) {
  if (y < y0 || y > y1 || x < x0) return false;
  const r = (y1 - y0) / 2, my = (y0 + y1) / 2;
  return x <= cx || (x - cx) ** 2 + (y - my) ** 2 <= r * r;
}
function inB(x, y) {
  if (x >= 78 && x <= 112 && y >= 48 && y <= 208) return true;            // stem
  if (inBowl(x, y, 78, 146, 48, 128) && !inBowl(x, y, 100, 146, 76, 100)) return true;   // upper bowl
  if (inBowl(x, y, 78, 142, 120, 208) && !inBowl(x, y, 100, 142, 148, 180)) return true; // lower bowl
  return false;
}

const raw = Buffer.alloc(S * (S * 4 + 1));
for (let y = 0; y < S; y++) {
  raw[y * (S * 4 + 1)] = 0; // filter: none
  for (let x = 0; x < S; x++) {
    let bg = 0, fg = 0;
    for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
      const px = x + (sx + 0.5) / SS, py = y + (sy + 0.5) / SS;
      if (inRoundRect(px, py, 0, 0, S, S, 56)) { bg++; if (inB(px, py)) fg++; }
    }
    const n = SS * SS, a = bg / n, t = bg ? fg / bg : 0;
    const o = y * (S * 4 + 1) + 1 + x * 4;
    for (let c = 0; c < 3; c++) raw[o + c] = Math.round(ORANGE[c] + (255 - ORANGE[c]) * t);
    raw[o + 3] = Math.round(a * 255);
  }
}

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = buf => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
]);
fs.mkdirSync(path.join(root, 'build'), { recursive: true });
fs.writeFileSync(path.join(root, 'build', 'icon.png'), png);
console.log('Wrote build/icon.png');
