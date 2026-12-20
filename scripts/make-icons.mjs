// Renders the PNG app icons (same drawing as public/icons/icon.svg) with no image libraries:
// signed-distance anti-aliasing, written as PNG with node:zlib.
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const BG = [14, 14, 15], RING = [35, 35, 36], BLUE = [51, 140, 237], INK = [239, 239, 239];

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function render(size, { rounded }) {
  const s = size / 512;
  const px = new Uint8Array(size * size * 4);
  const pulse = [[136, 268], [198, 268], [228, 194], [276, 342], [310, 246], [376, 246]];
  // arc from angle -90° (top) clockwise to ~ -150° (i.e. 300° of sweep)
  const arcStart = -Math.PI / 2, arcSweep = (300 / 360) * 2 * Math.PI;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const X = (x + 0.5) / s, Y = (y + 0.5) / s;
      let c = [...BG];
      let a = 1;
      if (rounded) {
        const r = 112, qx = Math.max(Math.abs(X - 256) - (256 - r), 0), qy = Math.max(Math.abs(Y - 256) - (256 - r), 0);
        a = Math.max(0, Math.min(1, (r - Math.hypot(qx, qy)) * s + 0.5));
      }
      const mix = (col, cov) => { if (cov > 0) c = c.map((v, i) => v + (col[i] - v) * Math.min(1, cov)); };
      const dR = Math.abs(Math.hypot(X - 256, Y - 256) - 170);
      mix(RING, (14 - dR) * s + 0.5);
      let ang = Math.atan2(Y - 256, X - 256) - arcStart;
      while (ang < 0) ang += 2 * Math.PI;
      let dArc;
      if (ang <= arcSweep) dArc = dR;
      else {
        const e1 = [256 + 170 * Math.cos(arcStart), 256 + 170 * Math.sin(arcStart)];
        const e2 = [256 + 170 * Math.cos(arcStart + arcSweep), 256 + 170 * Math.sin(arcStart + arcSweep)];
        dArc = Math.min(Math.hypot(X - e1[0], Y - e1[1]), Math.hypot(X - e2[0], Y - e2[1]));
      }
      mix(BLUE, (14 - dArc) * s + 0.5);
      let dP = Infinity;
      for (let i = 0; i < pulse.length - 1; i++) dP = Math.min(dP, segDist(X, Y, ...pulse[i], ...pulse[i + 1]));
      mix(INK, (13 - dP) * s + 0.5);
      const o = (y * size + x) * 4;
      px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2]; px[o + 3] = Math.round(a * 255);
    }
  }
  return png(size, px);
}

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; Buffer.from(rgba.buffer, y * size * 4, size * 4).copy(raw, y * (size * 4 + 1) + 1); }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

writeFileSync('public/icons/icon-192.png', render(192, { rounded: false }));
writeFileSync('public/icons/icon-512.png', render(512, { rounded: false }));
writeFileSync('public/icons/apple-touch-icon.png', render(180, { rounded: false }));
console.log('icons written');
