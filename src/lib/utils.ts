// MONOLITH — Utility functions

export const MAX_DISPLAY_DURATION_SEC = 36000;

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_DISPLAY_DURATION_SEC) {
    return '--:--';
  }
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function formatDuration(seconds?: number | null): string {
  if (
    seconds === undefined ||
    seconds === null ||
    !Number.isFinite(seconds) ||
    seconds <= 0 ||
    seconds > MAX_DISPLAY_DURATION_SEC
  ) {
    return '--:--';
  }
  return formatTime(seconds);
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function cn(...classes: (string | boolean | undefined | null)[]): string {
  return classes.filter(Boolean).join(' ');
}

// Procedural SVG cover generator based on seed
export function generateCoverSVG(seed: number, size = 300): string {
  const rng = mulberry32(seed);
  const shapes: string[] = [];

  // Rich graphite/onyx gradient background
  const baseGray1 = 20 + Math.floor(rng() * 18); // 20-38 slate
  const baseGray2 = 8 + Math.floor(rng() * 12);  // 8-20 deep onyx
  const gradId = `cover-grad-${Math.abs(seed)}`;

  shapes.push(
    `<defs>` +
    `<linearGradient id="${gradId}" x1="0%" y1="0%" x2="100%" y2="100%">` +
    `<stop offset="0%" stop-color="rgb(${baseGray1},${baseGray1},${baseGray1})"/>` +
    `<stop offset="100%" stop-color="rgb(${baseGray2},${baseGray2},${baseGray2})"/>` +
    `</linearGradient>` +
    `</defs>` +
    `<rect width="${size}" height="${size}" fill="url(#${gradId})"/>`
  );

  // Pattern type based on seed
  const patternType = Math.floor(rng() * 5);

  switch (patternType) {
    case 0: // Concentric circles
      for (let i = 8; i > 0; i--) {
        const r = (i / 8) * size * 0.45;
        const opacity = 0.2 + rng() * 0.25;
        const sw = 0.75 + rng() * 1.5;
        shapes.push(
          `<circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="white" stroke-width="${sw}" opacity="${opacity.toFixed(2)}"/>`
        );
      }
      shapes.push(
        `<circle cx="${size / 2}" cy="${size / 2}" r="${size * 0.08}" fill="white" opacity="0.35"/>`
      );
      break;

    case 1: // Grid lines & focal accent
      const gridSize = 20 + Math.floor(rng() * 25);
      for (let x = gridSize; x < size; x += gridSize) {
        const opacity = 0.18 + rng() * 0.18;
        shapes.push(`<line x1="${x}" y1="0" x2="${x}" y2="${size}" stroke="white" stroke-width="0.75" opacity="${opacity.toFixed(2)}"/>`);
      }
      for (let y = gridSize; y < size; y += gridSize) {
        const opacity = 0.18 + rng() * 0.18;
        shapes.push(`<line x1="0" y1="${y}" x2="${size}" y2="${y}" stroke="white" stroke-width="0.75" opacity="${opacity.toFixed(2)}"/>`);
      }
      // Accent circle
      shapes.push(
        `<circle cx="${size * (0.35 + rng() * 0.3)}" cy="${size * (0.35 + rng() * 0.3)}" r="${35 + rng() * 50}" fill="none" stroke="white" stroke-width="1.5" opacity="0.45"/>`
      );
      break;

    case 2: // Diagonal stripes
      for (let i = -size; i < size * 2; i += 10 + Math.floor(rng() * 12)) {
        const opacity = 0.18 + rng() * 0.22;
        shapes.push(
          `<line x1="${i}" y1="0" x2="${i + size}" y2="${size}" stroke="white" stroke-width="${0.75 + rng()}" opacity="${opacity.toFixed(2)}"/>`
        );
      }
      break;

    case 3: // Abstract geometric
      for (let i = 0; i < 5; i++) {
        const x = rng() * (size * 0.7);
        const y = rng() * (size * 0.7);
        const w = 30 + rng() * 90;
        const h = 30 + rng() * 90;
        const opacity = 0.2 + rng() * 0.25;
        shapes.push(
          `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="white" stroke-width="1" opacity="${opacity.toFixed(2)}" transform="rotate(${rng() * 45}, ${x + w / 2}, ${y + h / 2})"/>`
        );
      }
      // Bold typography numeral element
      shapes.push(
        `<text x="${size / 2}" y="${size / 2}" fill="white" font-family="monospace" font-size="${60 + rng() * 40}" font-weight="900" text-anchor="middle" dominant-baseline="middle" opacity="0.28">${Math.floor(rng() * 999).toString().padStart(3, '0')}</text>`
      );
      break;

    case 4: // Waveform
      let pathD = `M 0 ${size / 2}`;
      for (let x = 0; x <= size; x += 2) {
        const y = size / 2 + Math.sin(x * 0.03 + seed) * (20 + rng() * 60) * Math.sin(x * 0.01);
        pathD += ` L ${x} ${y}`;
      }
      shapes.push(`<path d="${pathD}" fill="none" stroke="white" stroke-width="1.5" opacity="0.42"/>`);

      // Add reflected waveform
      let pathD2 = `M 0 ${size / 2}`;
      for (let x = 0; x <= size; x += 2) {
        const y = size / 2 - Math.sin(x * 0.03 + seed) * (20 + rng() * 60) * Math.sin(x * 0.01);
        pathD2 += ` L ${x} ${y}`;
      }
      shapes.push(`<path d="${pathD2}" fill="none" stroke="white" stroke-width="1" opacity="0.25"/>`);
      break;
  }

  // Outer technical border
  shapes.push(
    `<rect x="10" y="10" width="${size - 20}" height="${size - 20}" fill="none" stroke="white" stroke-width="0.75" opacity="0.25"/>`
  );

  // Technical metadata typography watermark
  shapes.push(
    `<text x="18" y="${size - 18}" fill="white" font-family="monospace" font-size="9" font-weight="bold" opacity="0.4" letter-spacing="2">MNLTH // NOIR-0${patternType + 1}</text>` +
    `<text x="${size - 18}" y="24" fill="white" font-family="monospace" font-size="8" text-anchor="end" opacity="0.35">#${Math.abs(seed).toString(16).toUpperCase().padStart(4, '0')}</text>`
  );

  // Noise texture overlay
  shapes.push(
    `<filter id="noise-${Math.abs(seed)}"><feTurbulence type="fractalNoise" baseFrequency="0.65" numOctaves="3" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/></filter>` +
    `<rect width="${size}" height="${size}" filter="url(#noise-${Math.abs(seed)})" opacity="0.04"/>`
  );

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}">${shapes.join('')}</svg>`;
}

// Simple seeded random (mulberry32)
function mulberry32(seed: number): () => number {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function isValidImageSrc(src?: string | null): src is string {
  if (!src || typeof src !== 'string') return false;
  const trimmed = src.trim();
  if (!trimmed || trimmed === 'undefined' || trimmed === 'null') return false;
  return /^(\/(?!\/)|https?:\/\/|data:image\/|blob:)/i.test(trimmed);
}

export function formatDisplayTrackTitle(title: string, artist?: string): string {
  const cleanTitle = (title || '').trim();
  if (!cleanTitle) return '';
  const cleanArtist = (artist || '').trim();
  if (!cleanArtist || /^(unknown|various artists)$/i.test(cleanArtist)) {
    return cleanTitle;
  }
  const escaped = cleanArtist.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = cleanTitle.match(new RegExp(`^${escaped}\\s*[-–—]\\s+(.+)$`, 'i'));
  return match && match[1]?.trim() ? match[1].trim() : cleanTitle;
}

export function coverToDataURL(seed: number, size = 300): string {
  const safeSeed = Number.isFinite(seed) ? Math.abs(Math.floor(seed)) || 1 : 1;
  const safeSize = Number.isFinite(size) && size > 0 ? Math.min(Math.round(size), 1024) : 300;
  try {
    const svg = generateCoverSVG(safeSeed, safeSize);
    return `data:image/svg+xml;base64,${btoa(svg)}`;
  } catch {
    return '';
  }
}
