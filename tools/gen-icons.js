// PWA用アイコン(野球ボール)をPNGで生成する。外部ライブラリ不使用。
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      table[n] = c;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function pngEncode(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

// 0..1 のなめらか境界(アンチエイリアス用)
const smooth = (edge, width, v) => Math.max(0, Math.min(1, (edge + width - v) / width));

function drawIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const cx = size / 2, cy = size / 2;
  const r = size * 0.34;          // ボール半径
  const seamOff = r * 1.35;       // 縫い目円の中心オフセット
  const seamR = r * 1.15;         // 縫い目円の半径
  const seamW = size * 0.022;     // 縫い目の太さ
  const aa = Math.max(1, size / 128);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      // 背景: 上下グラデーションの青
      const t = y / size;
      let R = Math.round(13 + (25 - 13) * t);
      let G = Math.round(71 + (118 - 71) * t);
      let B = Math.round(161 + (210 - 161) * t);

      const d = Math.hypot(x - cx, y - cy);
      const ballA = smooth(r, aa, d);
      if (ballA > 0) {
        // ボール本体(白、ふちを少し灰色に)
        const shade = 255 - Math.round(18 * (d / r));
        let bR = shade, bG = shade, bB = shade;
        // 縫い目(左右の円弧)
        for (const sx of [cx - seamOff, cx + seamOff]) {
          const sd = Math.abs(Math.hypot(x - sx, y - cy) - seamR);
          const seamA = smooth(seamW, aa, sd);
          if (seamA > 0) {
            bR = Math.round(bR + (214 - bR) * seamA);
            bG = Math.round(bG + (59 - bG) * seamA);
            bB = Math.round(bB + (59 - bB) * seamA);
          }
        }
        R = Math.round(R + (bR - R) * ballA);
        G = Math.round(G + (bG - G) * ballA);
        B = Math.round(B + (bB - B) * ballA);
      }
      buf[i] = R; buf[i + 1] = G; buf[i + 2] = B; buf[i + 3] = 255;
    }
  }
  return pngEncode(size, size, buf);
}

const outDir = path.join(__dirname, '..', 'app');
fs.writeFileSync(path.join(outDir, 'icon-192.png'), drawIcon(192));
fs.writeFileSync(path.join(outDir, 'icon-512.png'), drawIcon(512));
fs.writeFileSync(path.join(outDir, 'apple-touch-icon.png'), drawIcon(180));
console.log('icons generated');
