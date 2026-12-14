import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const SOURCE_ICON_PATH = path.join(ROOT_DIR, 'public', 'icons', 'icon-512.png');
const OUTPUT_DIR = path.join(ROOT_DIR, 'public', 'icons', 'splash');

const SPLASH_TARGETS = [
  { name: 'apple-splash-750-1334.png', width: 750, height: 1334, label: 'iPhone SE / 8' },
  { name: 'apple-splash-1170-2532.png', width: 1170, height: 2532, label: 'iPhone 12 / 13 / 14' },
  { name: 'apple-splash-1179-2556.png', width: 1179, height: 2556, label: 'iPhone 14 Pro / 15 / 15 Pro / 16' },
  { name: 'apple-splash-1284-2778.png', width: 1284, height: 2778, label: 'iPhone 12/13 Pro Max / 14 Plus' },
  { name: 'apple-splash-1290-2796.png', width: 1290, height: 2796, label: 'iPhone 14/15 Pro Max / 15/16 Plus' },
  { name: 'apple-splash-1206-2622.png', width: 1206, height: 2622, label: 'iPhone 16 Pro' },
  { name: 'apple-splash-1320-2868.png', width: 1320, height: 2868, label: 'iPhone 16 Pro Max' },
];

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

// Precompute CRC-32 table for PNG chunk encoding
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Minimal zero-dependency PNG decoder supporting 8-bit grayscale, RGB, indexed,
 * grayscale+alpha, and RGBA images with all 5 standard PNG scanline filters.
 */
function decodePngToRgba(pngBuffer) {
  if (pngBuffer.length < 24 || !pngBuffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG signature');
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let palette = null;
  let trns = null;
  const idatChunks = [];

  while (offset + 8 <= pngBuffer.length) {
    const length = pngBuffer.readUInt32BE(offset);
    const type = pngBuffer.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > pngBuffer.length) break;
    const chunkData = pngBuffer.subarray(dataStart, dataEnd);

    if (type === 'IHDR') {
      width = chunkData.readUInt32BE(0);
      height = chunkData.readUInt32BE(4);
      bitDepth = chunkData[8];
      colorType = chunkData[9];
      const interlace = chunkData[12];
      if (bitDepth !== 8 || interlace !== 0) {
        throw new Error(`Unsupported PNG format (bitDepth=${bitDepth}, interlace=${interlace})`);
      }
    } else if (type === 'PLTE') {
      palette = chunkData;
    } else if (type === 'tRNS') {
      trns = chunkData;
    } else if (type === 'IDAT') {
      idatChunks.push(chunkData);
    } else if (type === 'IEND') {
      break;
    }

    offset = dataEnd + 4;
  }

  if (!width || !height || idatChunks.length === 0) {
    throw new Error('Malformed PNG: missing IHDR or IDAT');
  }

  const channelsByType = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const bpp = channelsByType[colorType];
  if (!bpp) {
    throw new Error(`Unsupported PNG colorType=${colorType}`);
  }

  const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = width * bpp;
  const reconstructed = new Uint8Array(height * stride);

  let srcPos = 0;
  for (let y = 0; y < height; y++) {
    const filter = inflated[srcPos++];
    const rowStart = y * stride;
    const prevRowStart = (y - 1) * stride;

    for (let x = 0; x < stride; x++) {
      const raw = inflated[srcPos++];
      const a = x >= bpp ? reconstructed[rowStart + x - bpp] : 0;
      const b = y > 0 ? reconstructed[prevRowStart + x] : 0;
      const c = x >= bpp && y > 0 ? reconstructed[prevRowStart + x - bpp] : 0;

      let val = raw;
      if (filter === 1) {
        val = (raw + a) & 0xff;
      } else if (filter === 2) {
        val = (raw + b) & 0xff;
      } else if (filter === 3) {
        val = (raw + ((a + b) >> 1)) & 0xff;
      } else if (filter === 4) {
        val = (raw + paethPredictor(a, b, c)) & 0xff;
      }
      reconstructed[rowStart + x] = val;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dst = (y * width + x) * 4;
      const src = y * stride + x * bpp;
      if (colorType === 6) {
        rgba[dst] = reconstructed[src];
        rgba[dst + 1] = reconstructed[src + 1];
        rgba[dst + 2] = reconstructed[src + 2];
        rgba[dst + 3] = reconstructed[src + 3];
      } else if (colorType === 2) {
        rgba[dst] = reconstructed[src];
        rgba[dst + 1] = reconstructed[src + 1];
        rgba[dst + 2] = reconstructed[src + 2];
        rgba[dst + 3] = 255;
      } else if (colorType === 0) {
        const g = reconstructed[src];
        rgba[dst] = g;
        rgba[dst + 1] = g;
        rgba[dst + 2] = g;
        rgba[dst + 3] = 255;
      } else if (colorType === 4) {
        const g = reconstructed[src];
        rgba[dst] = g;
        rgba[dst + 1] = g;
        rgba[dst + 2] = g;
        rgba[dst + 3] = reconstructed[src + 1];
      } else if (colorType === 3) {
        const idx = reconstructed[src];
        rgba[dst] = palette ? palette[idx * 3] ?? 0 : 0;
        rgba[dst + 1] = palette ? palette[idx * 3 + 1] ?? 0 : 0;
        rgba[dst + 2] = palette ? palette[idx * 3 + 2] ?? 0 : 0;
        rgba[dst + 3] = trns && idx < trns.length ? trns[idx] : 255;
      }
    }
  }

  return { width, height, rgba };
}

/**
 * Encodes an 8-bit RGB buffer into a valid PNG using Sub row filtering.
 */
function encodeRgbToPng(width, height, rgb) {
  const rowBytes = width * 3;
  const filtered = Buffer.allocUnsafe((rowBytes + 1) * height);

  for (let y = 0; y < height; y++) {
    const outRow = y * (rowBytes + 1);
    const inRow = y * rowBytes;
    filtered[outRow] = 1; // Filter type 1: Sub (compresses smooth gradients & flat obsidian tightly)
    filtered[outRow + 1] = rgb[inRow];
    filtered[outRow + 2] = rgb[inRow + 1];
    filtered[outRow + 3] = rgb[inRow + 2];

    for (let i = 3; i < rowBytes; i++) {
      filtered[outRow + 1 + i] = (rgb[inRow + i] - rgb[inRow + i - 3]) & 0xff;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(filtered, { level: 9 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function sampleMarkAlphaBilinear(icon, u, v) {
  const fx = u * (icon.width - 1);
  const fy = v * (icon.height - 1);
  const x0 = Math.max(0, Math.min(icon.width - 1, Math.floor(fx)));
  const y0 = Math.max(0, Math.min(icon.height - 1, Math.floor(fy)));
  const x1 = Math.min(icon.width - 1, x0 + 1);
  const y1 = Math.min(icon.height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;

  const sample = (x, y) => {
    const idx = (y * icon.width + x) * 4;
    const r = icon.rgba[idx];
    const g = icon.rgba[idx + 1];
    const b = icon.rgba[idx + 2];
    const a = icon.rgba[idx + 3] / 255;
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    // Extract the bright white ECHOLITH mark cleanly from the solid #09090d source icon
    const normalized = Math.max(0, Math.min(1, (luma - 18) / (242 - 18)));
    return normalized * a;
  };

  const c00 = sample(x0, y0);
  const c10 = sample(x1, y0);
  const c01 = sample(x0, y1);
  const c11 = sample(x1, y1);

  const top = c00 + (c10 - c00) * tx;
  const bot = c01 + (c11 - c01) * tx;
  return top + (bot - top) * ty;
}

// 4x4 Bayer matrix normalized to [-0.5, +0.5] to prevent dark gradient banding
const BAYER_4X4 = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
].map((v) => (v + 0.5) / 16 - 0.5);

function renderSplashPng(width, height, icon) {
  const rgb = new Uint8Array(width * height * 3);

  // Base OLED obsidian background #09090d
  const baseR = 9;
  const baseG = 9;
  const baseB = 13;

  // Soft purple ambient aura (#8B5CF6) positioned right under/behind the centered logo
  const glowCx = width * 0.5;
  const glowCy = height * 0.505;
  const glowRx = width * 0.44;
  const glowRy = width * 0.36;
  const invRx2 = 1 / (glowRx * glowRx);
  const invRy2 = 1 / (glowRy * glowRy);

  // Subtle secondary tight core glow directly under the logo
  const coreCy = height * 0.525;
  const coreRx = width * 0.21;
  const coreRy = width * 0.12;
  const invCoreRx2 = 1 / (coreRx * coreRx);
  const invCoreRy2 = 1 / (coreRy * coreRy);

  // Centered logo bounds (scaled proportionally from public/icons/icon-512.png)
  const logoSize = Math.round(Math.min(width, height) * 0.25);
  const logoLeft = Math.round((width - logoSize) * 0.5);
  const logoTop = Math.round(height * 0.48 - logoSize * 0.5);
  const logoRight = logoLeft + logoSize;
  const logoBottom = logoTop + logoSize;

  for (let y = 0; y < height; y++) {
    const dyGlow = y - glowCy;
    const dyGlowSq = dyGlow * dyGlow * invRy2;
    const dyCore = y - coreCy;
    const dyCoreSq = dyCore * dyCore * invCoreRy2;
    const inLogoY = y >= logoTop && y < logoBottom;
    const vLogo = inLogoY ? (y - logoTop) / (logoSize - 1) : 0;
    const bayerRow = (y & 3) << 2;

    for (let x = 0; x < width; x++) {
      const dxGlow = x - glowCx;
      const dist2 = dxGlow * dxGlow * invRx2 + dyGlowSq;

      let r = baseR;
      let g = baseG;
      let b = baseB;

      if (dist2 < 1.0) {
        const falloff = 1.0 - dist2;
        const glowAlpha = 0.20 * falloff * falloff * Math.sqrt(falloff);
        r += (139 - baseR) * glowAlpha;
        g += (92 - baseG) * glowAlpha;
        b += (246 - baseB) * glowAlpha;
      }

      const coreDist2 = dxGlow * dxGlow * invCoreRx2 + dyCoreSq;
      if (coreDist2 < 1.0) {
        const coreFalloff = 1.0 - coreDist2;
        const coreAlpha = 0.14 * coreFalloff * coreFalloff;
        r += (167 - r) * coreAlpha;
        g += (139 - g) * coreAlpha;
        b += (250 - b) * coreAlpha;
      }

      if (inLogoY && x >= logoLeft && x < logoRight) {
        const uLogo = (x - logoLeft) / (logoSize - 1);
        const markAlpha = sampleMarkAlphaBilinear(icon, uLogo, vLogo);
        if (markAlpha > 0.002) {
          r += (255 - r) * markAlpha;
          g += (255 - g) * markAlpha;
          b += (255 - b) * markAlpha;
        }
      }

      const dither = BAYER_4X4[bayerRow | (x & 3)] * 0.8;
      const idx = (y * width + x) * 3;
      rgb[idx] = Math.max(0, Math.min(255, Math.round(r + dither)));
      rgb[idx + 1] = Math.max(0, Math.min(255, Math.round(g + dither)));
      rgb[idx + 2] = Math.max(0, Math.min(255, Math.round(b + dither)));
    }
  }

  return encodeRgbToPng(width, height, rgb);
}

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error(`Invalid PNG written: ${filePath}`);
  }
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    bytes: buf.length,
  };
}

function main() {
  if (!fs.existsSync(SOURCE_ICON_PATH)) {
    throw new Error(`Missing source logo: ${SOURCE_ICON_PATH}`);
  }

  const icon = decodePngToRgba(fs.readFileSync(SOURCE_ICON_PATH));
  console.log(`[ios-splash] Decoded source logo: ${icon.width}x${icon.height}`);

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  for (const target of SPLASH_TARGETS) {
    const outPath = path.join(OUTPUT_DIR, target.name);
    const pngBuffer = renderSplashPng(target.width, target.height, icon);
    fs.writeFileSync(outPath, pngBuffer);

    const verified = readPngDimensions(outPath);
    if (verified.width !== target.width || verified.height !== target.height) {
      throw new Error(
        `Dimension mismatch for ${target.name}: expected ${target.width}x${target.height}, got ${verified.width}x${verified.height}`
      );
    }
    console.log(
      `[ios-splash] Generated ${target.name} (${verified.width}x${verified.height}, ${(verified.bytes / 1024).toFixed(1)} KB) - ${target.label}`
    );
  }

  console.log(`[ios-splash] Done: ${SPLASH_TARGETS.length} splash screens written to public/icons/splash/`);
}

main();
