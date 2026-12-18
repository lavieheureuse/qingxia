'use strict';

// 纯 Node.js（仅用内置 zlib）生成 256x256 正方形 PNG 插件图标，零外部依赖。
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const SIZE = 256;
const TOP_COLOR = [61, 110, 82];
const BOTTOM_COLOR = [31, 61, 44];
const FG_COLOR = [246, 249, 242];
const ACCENT_MINT = [194, 224, 198];

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function roundedRectAlpha(x, y, size, radius) {
  const cx = Math.max(radius, Math.min(size - 1 - radius, x));
  const cy = Math.max(radius, Math.min(size - 1 - radius, y));
  const dist = Math.hypot(x - cx, y - cy);
  if (dist <= radius - 0.5) return 1;
  if (dist >= radius + 0.5) return 0;
  return radius + 0.5 - dist;
}

function roundedBoxSdf(px, py, x1, y1, x2, y2, r) {
  const cx = (x1 + x2) / 2;
  const cy = (y1 + y2) / 2;
  const hx = (x2 - x1) / 2 - r;
  const hy = (y2 - y1) / 2 - r;
  const dx = Math.max(Math.abs(px - cx) - hx, 0);
  const dy = Math.max(Math.abs(py - cy) - hy, 0);
  return Math.hypot(dx, dy) - r;
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function coverageFromSdf(sdf) {
  if (sdf <= -0.6) return 1;
  if (sdf >= 0.6) return 0;
  return (0.6 - sdf) / 1.2;
}

function generatePngBuffer(size = SIZE) {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  const cornerRadius = size * 0.22;
  const strokeHalf = size * 0.022;

  // 双重叠远程桌面窗口 + 双向远控连接符号
  const backWin = { x1: size * 0.2, y1: size * 0.24, x2: size * 0.66, y2: size * 0.58, r: size * 0.055 };
  const frontWin = { x1: size * 0.34, y1: size * 0.42, x2: size * 0.8, y2: size * 0.76, r: size * 0.055 };

  const segments = [
    // 右上往左下链路箭头（简洁双端连接线）
    [size * 0.48, size * 0.59, size * 0.66, size * 0.59],
    [size * 0.60, size * 0.53, size * 0.66, size * 0.59],
    [size * 0.60, size * 0.65, size * 0.66, size * 0.59],
    // 左下指回标识
    [size * 0.48, size * 0.59, size * 0.54, size * 0.53],
    [size * 0.48, size * 0.59, size * 0.54, size * 0.65],
  ];

  for (let y = 0; y < size; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0;
    const t = y / (size - 1);
    const bgR = Math.round(TOP_COLOR[0] + (BOTTOM_COLOR[0] - TOP_COLOR[0]) * t);
    const bgG = Math.round(TOP_COLOR[1] + (BOTTOM_COLOR[1] - TOP_COLOR[1]) * t);
    const bgB = Math.round(TOP_COLOR[2] + (BOTTOM_COLOR[2] - TOP_COLOR[2]) * t);

    for (let x = 0; x < size; x += 1) {
      const bgAlpha = roundedRectAlpha(x, y, size, cornerRadius);
      let fgAlpha = 0;
      let fgColor = FG_COLOR;

      // 后景屏幕框（较柔和透明填充 + 描边）
      const backSdf = roundedBoxSdf(x, y, backWin.x1, backWin.y1, backWin.x2, backWin.y2, backWin.r);
      const frontOuterSdf = roundedBoxSdf(
        x,
        y,
        frontWin.x1 - strokeHalf * 1.1,
        frontWin.y1 - strokeHalf * 1.1,
        frontWin.x2 + strokeHalf * 1.1,
        frontWin.y2 + strokeHalf * 1.1,
        frontWin.r + strokeHalf,
      );
      if (frontOuterSdf > 0) {
        const backBorder = Math.abs(backSdf) - strokeHalf;
        const covBorder = coverageFromSdf(backBorder) * 0.72;
        const covFill = coverageFromSdf(backSdf) * 0.14;
        if (covBorder > fgAlpha) {
          fgAlpha = covBorder;
          fgColor = ACCENT_MINT;
        } else if (covFill > fgAlpha) {
          fgAlpha = covFill;
          fgColor = ACCENT_MINT;
        }
      }

      // 前景屏幕框（实底半透明 + 明亮描边）
      const frontSdf = roundedBoxSdf(x, y, frontWin.x1, frontWin.y1, frontWin.x2, frontWin.y2, frontWin.r);
      const frontBorder = Math.abs(frontSdf) - strokeHalf;
      const frontBorderCov = coverageFromSdf(frontBorder);
      const frontFillCov = coverageFromSdf(frontSdf) * 0.16;
      if (frontFillCov > fgAlpha) {
        fgAlpha = frontFillCov;
        fgColor = FG_COLOR;
      }
      if (frontBorderCov > fgAlpha) {
        fgAlpha = frontBorderCov;
        fgColor = FG_COLOR;
      }

      // 居中连接箭头
      const lineHalf = size * 0.018;
      for (const [x1, y1, x2, y2] of segments) {
        const d = distToSegment(x, y, x1, y1, x2, y2);
        const cov = coverageFromSdf(d - lineHalf);
        if (cov > fgAlpha) {
          fgAlpha = cov;
          fgColor = FG_COLOR;
        }
      }

      const r = Math.round(bgR * (1 - fgAlpha) + fgColor[0] * fgAlpha);
      const g = Math.round(bgG * (1 - fgAlpha) + fgColor[1] * fgAlpha);
      const b = Math.round(bgB * (1 - fgAlpha) + fgColor[2] * fgAlpha);
      const a = Math.round(bgAlpha * 255);

      const px = rowStart + 1 + x * 4;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = a;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

if (require.main === module) {
  const out = path.resolve(__dirname, '..', 'logo.png');
  const buf = generatePngBuffer(SIZE);
  fs.writeFileSync(out, buf);
  console.log(`wrote ${out} (${SIZE}x${SIZE}, ${buf.length} bytes)`);
}

module.exports = { generatePngBuffer };
