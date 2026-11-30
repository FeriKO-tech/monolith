#!/usr/bin/env node
/**
 * MONOLITH — Autonomous 30-Second Full HD 60 FPS Promo Video Generator
 *
 * Usage:
 *   node scripts/generate-promo-video.mjs --format=16x9
 *   node scripts/generate-promo-video.mjs --format=9x16
 *   node scripts/generate-promo-video.mjs --format=16x9 --audio=./my-track.mp3
 *   node scripts/generate-promo-video.mjs --format=16x9 --url=http://127.0.0.1:3000
 */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import ffmpegPath from 'ffmpeg-static';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(PROJECT_ROOT, 'out');
const PROMO_DIR = path.join(PROJECT_ROOT, 'promo');

const DURATION_SEC = 30.0;

/* ========================================================================= */
/*                              CLI Parsing                                  */
/* ========================================================================= */

function parseArgs(argv) {
  const opts = {
    format: '16x9',
    audio: '',
    url: '',
    captureFps: 30,
  };
  for (const arg of argv.slice(2)) {
    if (arg.startsWith('--format=')) {
      const val = arg.slice('--format='.length).trim().toLowerCase();
      opts.format = val === '9x16' ? '9x16' : '16x9';
    } else if (arg.startsWith('--audio=')) {
      opts.audio = arg.slice('--audio='.length).trim();
    } else if (arg.startsWith('--url=')) {
      opts.url = arg.slice('--url='.length).trim();
    } else if (arg.startsWith('--fps=')) {
      const n = Number(arg.slice('--fps='.length).trim());
      if (Number.isFinite(n) && n >= 15 && n <= 60) {
        opts.captureFps = Math.round(n);
      }
    }
  }
  return opts;
}

/* ========================================================================= */
/*                    Lightweight Static Server for out/                     */
/* ========================================================================= */

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon',
};

function startStaticOutServer(dir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      let filePath = path.join(dir, urlPath === '/' ? 'index.html' : urlPath);
      if (!filePath.startsWith(dir)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(dir, 'index.html');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_MAP[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      fs.createReadStream(filePath).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        url: `http://127.0.0.1:${addr.port}`,
      });
    });
  });
}

/* ========================================================================= */
/*          Procedural Dark-Phonk / Electronic Studio Beat (WAV PCM)         */
/* ========================================================================= */

function synthesizeStudioBeatWav(outWavPath, totalSeconds = 32) {
  const sampleRate = 44100;
  const totalSamples = Math.floor(sampleRate * totalSeconds);
  const left = new Float32Array(totalSamples);
  const right = new Float32Array(totalSamples);

  const bpm = 130;
  const beatSec = 60 / bpm;
  const stepSec = beatSec / 4; // 16th note

  // Deterministic pseudo-random for crisp hi-hats & snare noise
  let rng = 0x1337c0de;
  const nextRand = () => {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    return (rng / 0xffffffff) * 2 - 1;
  };

  // Dark F-minor progression (Hz): F1, Db1, Eb1, C1
  const bassNotes = [43.65, 34.65, 38.89, 32.7];
  // Phonk cowbell melody scale notes (F4, Ab4, Bb4, C5, Db5, C5, Ab4, G4)
  const melodyPattern = [
    349.23, 0, 415.3, 0, 466.16, 0, 523.25, 0,
    554.37, 0, 523.25, 466.16, 415.3, 0, 392.0, 0,
  ];
  const kickSteps = new Set([0, 3, 6, 8, 11, 14]);
  const snareSteps = new Set([4, 12]);

  let lpBass = 0;
  let hpHat = 0;
  let prevNoise = 0;

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const stepIdx = Math.floor(t / stepSec);
    const stepPos = (t % stepSec) / stepSec;
    const stepInBar = stepIdx % 16;
    const barIdx = Math.floor(stepIdx / 16);
    const chordIdx = barIdx % bassNotes.length;
    const bassFreq = bassNotes[chordIdx];

    // 1. Punchy 808 Kick + Sub Glide
    let kick = 0;
    if (kickSteps.has(stepInBar)) {
      const kTime = t - stepIdx * stepSec;
      const pitch = 44 + 115 * Math.exp(-kTime * 32);
      const env = Math.exp(-kTime * 8.5);
      kick = Math.tanh(Math.sin(2 * Math.PI * pitch * kTime) * 2.4) * env * 0.72;
    }

    // 2. Dark Phonk Sub + Reese Bass
    const saw1 = ((t * bassFreq) % 1) * 2 - 1;
    const saw2 = ((t * bassFreq * 1.006) % 1) * 2 - 1;
    const subSine = Math.sin(2 * Math.PI * bassFreq * t);
    const rawBass = (saw1 + saw2) * 0.25 + subSine * 0.65;
    lpBass += 0.08 * (rawBass - lpBass);
    const sidechain = kickSteps.has(stepInBar) ? Math.min(1, stepPos * 2.2) : 1;
    const bass = Math.tanh(lpBass * 1.8) * 0.42 * sidechain;

    // 3. Snare / Clap on 2 & 4
    let snare = 0;
    const noise = nextRand();
    if (snareSteps.has(stepInBar)) {
      const sTime = t - stepIdx * stepSec;
      const body = Math.sin(2 * Math.PI * 195 * sTime) * Math.exp(-sTime * 28);
      const snap = noise * Math.exp(-sTime * 19);
      snare = (body * 0.45 + snap * 0.55) * 0.52;
    }

    // 4. Rolling 16th Trap Hi-Hats
    hpHat = noise - prevNoise + 0.88 * hpHat;
    prevNoise = noise;
    const hatEnv = Math.exp(-stepPos * (stepInBar % 2 === 0 ? 11 : 18));
    const hatVel = stepInBar % 4 === 0 ? 0.16 : 0.1;
    const hat = hpHat * hatEnv * hatVel;

    // 5. Signature Dark Cowbell / Synth Pluck
    let lead = 0;
    const melFreq = melodyPattern[stepInBar];
    if (melFreq > 0) {
      const mTime = t - stepIdx * stepSec;
      const mEnv = Math.exp(-mTime * 9.5);
      const sq1 = Math.sin(2 * Math.PI * melFreq * t) >= 0 ? 1 : -1;
      const sq2 = Math.sin(2 * Math.PI * melFreq * 1.498 * t) >= 0 ? 1 : -1;
      lead = (sq1 * 0.55 + sq2 * 0.3) * mEnv * 0.14;
    }

    // 6. Dark Wide Atmospheric Pad (F minor chord)
    const padL =
      (Math.sin(2 * Math.PI * 174.61 * t) +
        Math.sin(2 * Math.PI * 207.65 * t) +
        Math.sin(2 * Math.PI * 261.63 * t)) *
      0.045;
    const padR =
      (Math.sin(2 * Math.PI * 175.1 * t) +
        Math.sin(2 * Math.PI * 208.1 * t) +
        Math.sin(2 * Math.PI * 311.13 * t)) *
      0.045;

    // 7. Accented Sub-Bass Impact right at Logo Reveal (~26.5s)
    let impact = 0;
    if (t >= 26.45 && t <= 29.8) {
      const it = t - 26.45;
      const iPitch = 36 + 90 * Math.exp(-it * 14);
      impact = Math.tanh(Math.sin(2 * Math.PI * iPitch * it) * 2.8) * Math.exp(-it * 1.4) * 0.65;
    }

    const mixL = Math.tanh((kick + bass + snare + hat * 0.9 + lead * 1.15 + padL + impact) * 0.92);
    const mixR = Math.tanh((kick + bass + snare + hat * 1.1 + lead * 0.85 + padR + impact) * 0.92);
    left[i] = mixL;
    right[i] = mixR;
  }

  // Write 16-bit PCM Stereo WAV
  const numChannels = 2;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = totalSamples * blockAlign;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < totalSamples; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    buffer.writeInt16LE(Math.round(l * 32767), offset);
    buffer.writeInt16LE(Math.round(r * 32767), offset + 2);
    offset += 4;
  }

  fs.writeFileSync(outWavPath, buffer);
}

/* ========================================================================= */
/*         FFmpeg Audio Mastering with Real Slowed + Reverb at 0:02.6        */
/* ========================================================================= */

function runProcess(cmd, args, label) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve(stderr);
      } else {
        reject(new Error(`${label} exited with code ${code}:\n${stderr.slice(-1500)}`));
      }
    });
  });
}

async function buildMasteredAudio(sourceAudioPath, outMasterWav) {
  // Timeline:
  // 0:00.0 - 0:02.6 -> original punchy beat
  // 0:02.6 - 0:09.0 -> real Slowed + Reverb (asetrate=44100*0.84,aresample=44100 + aecho)
  // 0:09.0 - 0:26.5 -> clean dynamic studio mix
  // 0:26.5 - 0:30.0 -> sub-bass boost + smooth afade=out
  const filterComplex = [
    '[0:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,aloop=loop=-1:size=1411200,atrim=0:34,asetpts=PTS-STARTPTS[src]',
    '[src]asplit=4[s1][s2][s3][s4]',
    '[s1]atrim=start=0:end=2.70,asetpts=PTS-STARTPTS[p1]',
    '[s2]atrim=start=2.60:end=8.20,asetpts=PTS-STARTPTS,asetrate=44100*0.84,aresample=44100,aecho=0.8:0.88:60|120:0.4|0.25,atrim=0:6.50,asetpts=PTS-STARTPTS[p2]',
    '[s3]atrim=start=9.00:end=26.60,asetpts=PTS-STARTPTS[p3]',
    '[s4]atrim=start=26.50:end=30.30,asetpts=PTS-STARTPTS,bass=g=5:f=65:w=0.6,afade=t=out:st=1.4:d=2.1[p4]',
    '[p1][p2]acrossfade=d=0.10:c1=tri:c2=tri[m12]',
    '[m12][p3]acrossfade=d=0.10:c1=tri:c2=tri[m123]',
    '[m123][p4]acrossfade=d=0.10:c1=tri:c2=tri,atrim=0:30.0,asetpts=PTS-STARTPTS[outa]',
  ].join(';');

  await runProcess(
    ffmpegPath,
    [
      '-y',
      '-i',
      sourceAudioPath,
      '-filter_complex',
      filterComplex,
      '-map',
      '[outa]',
      '-ar',
      '44100',
      '-ac',
      '2',
      '-c:a',
      'pcm_s16le',
      outMasterWav,
    ],
    'FFmpeg Audio Master'
  );
}

/* ========================================================================= */
/*                    Demo Artwork SVG Data-URI Generator                    */
/* ========================================================================= */

function makeSvgCover(c1, c2, title, glyph) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400">
    <defs>
      <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${c1}"/>
        <stop offset="100%" stop-color="${c2}"/>
      </linearGradient>
    </defs>
    <rect width="400" height="400" fill="#09090d"/>
    <rect width="400" height="400" fill="url(#g)" opacity="0.88"/>
    <circle cx="200" cy="185" r="95" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="2"/>
    <circle cx="200" cy="185" r="58" fill="rgba(0,0,0,0.35)" stroke="rgba(255,255,255,0.45)" stroke-width="2"/>
    <text x="200" y="202" text-anchor="middle" fill="#ffffff" font-family="sans-serif" font-weight="900" font-size="48">${glyph}</text>
    <text x="200" y="346" text-anchor="middle" fill="rgba(255,255,255,0.8)" font-family="monospace" font-weight="700" font-size="16" letter-spacing="4">${title}</text>
  </svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

const DEMO_TRACKS = [
  {
    id: 'yt-promo000001',
    title: 'Murder In My Mind',
    artist: 'Kordhell',
    album: 'Phonk Lab',
    genre: 'Phonk',
    bpm: 130,
    duration: 145,
    mood: { x: 0.84, y: 0.28 },
    tags: ['dark', 'aggressive', 'energetic'],
    coverSeed: 101,
    coverUrl: makeSvgCover('#1e1b4b', '#dc2626', 'KORDHELL', 'M'),
    streamUrl: '/api/music/stream?provider=youtube&id=promo000001',
    source: 'youtube',
    bitrate: '320 kbps',
    sampleRate: '48.0 kHz',
    savedAt: Date.now() - 10000,
  },
  {
    id: 'yt-promo000002',
    title: 'After Dark',
    artist: 'Mr.Kitty',
    album: 'Time',
    genre: 'Dark Synthwave',
    bpm: 140,
    duration: 257,
    mood: { x: 0.62, y: 0.42 },
    tags: ['dark', 'melancholic', 'atmospheric'],
    coverSeed: 202,
    coverUrl: makeSvgCover('#7c2d12', '#f59e0b', 'AFTER DARK', 'A'),
    streamUrl: '/api/music/stream?provider=youtube&id=promo000002',
    source: 'youtube',
    bitrate: '320 kbps',
    sampleRate: '48.0 kHz',
    savedAt: Date.now() - 20000,
  },
  {
    id: 'yt-promo000003',
    title: 'Memory Reboot',
    artist: 'VØJ & Narvent',
    album: 'Neon Horizon',
    genre: 'Retrowave',
    bpm: 96,
    duration: 209,
    mood: { x: 0.32, y: 0.48 },
    tags: ['chill', 'atmospheric', 'melancholic'],
    coverSeed: 303,
    coverUrl: makeSvgCover('#1e3a8a', '#06b6d4', 'REBOOT', 'V'),
    streamUrl: '/api/music/stream?provider=youtube&id=promo000003',
    source: 'youtube',
    bitrate: '320 kbps',
    sampleRate: '48.0 kHz',
    savedAt: Date.now() - 30000,
  },
  {
    id: 'yt-promo000004',
    title: 'Turbo Killer',
    artist: 'Carpenter Brut',
    album: 'Trilogy',
    genre: 'Darksynth',
    bpm: 148,
    duration: 208,
    mood: { x: 0.92, y: 0.24 },
    tags: ['aggressive', 'intense', 'dark'],
    coverSeed: 404,
    coverUrl: makeSvgCover('#7f1d1d', '#ef4444', 'TURBO', 'C'),
    streamUrl: '/api/music/stream?provider=youtube&id=promo000004',
    source: 'youtube',
    bitrate: '320 kbps',
    sampleRate: '48.0 kHz',
    savedAt: Date.now() - 40000,
  },
  {
    id: 'yt-promo000005',
    title: 'Resonance',
    artist: 'HOME',
    album: 'Odyssey',
    genre: 'Chillwave',
    bpm: 100,
    duration: 212,
    mood: { x: 0.22, y: 0.78 },
    tags: ['ambient', 'chill', 'euphoric'],
    coverSeed: 505,
    coverUrl: makeSvgCover('#064e3b', '#10b981', 'RESONANCE', 'H'),
    streamUrl: '/api/music/stream?provider=youtube&id=promo000005',
    source: 'youtube',
    bitrate: '320 kbps',
    sampleRate: '48.0 kHz',
    savedAt: Date.now() - 50000,
  },
  {
    id: 'yt-promo000006',
    title: 'Nightcall',
    artist: 'Kavinsky',
    album: 'OutRun',
    genre: 'Synthwave',
    bpm: 91,
    duration: 258,
    mood: { x: 0.45, y: 0.36 },
    tags: ['dark', 'atmospheric', 'chill'],
    coverSeed: 606,
    coverUrl: makeSvgCover('#4c1d95', '#ec4899', 'NIGHTCALL', 'K'),
    streamUrl: '/api/music/stream?provider=youtube&id=promo000006',
    source: 'youtube',
    bitrate: '320 kbps',
    sampleRate: '48.0 kHz',
    savedAt: Date.now() - 60000,
  },
  {
    id: 'yt-promo000007',
    title: 'Blinding Lights',
    artist: 'The Weeknd',
    album: 'After Hours',
    genre: 'Synthpop',
    bpm: 171,
    duration: 200,
    mood: { x: 0.88, y: 0.72 },
    tags: ['energetic', 'euphoric', 'intense'],
    coverSeed: 707,
    coverUrl: makeSvgCover('#991b1b', '#f97316', 'AFTER HOURS', 'W'),
    streamUrl: '/api/music/stream?provider=youtube&id=promo000007',
    source: 'youtube',
    bitrate: '320 kbps',
    sampleRate: '48.0 kHz',
    savedAt: Date.now() - 70000,
  },
  {
    id: 'yt-promo000008',
    title: 'Snowfall',
    artist: 'Øneheart & Reidenshi',
    album: 'Midnight Drift',
    genre: 'Ambient',
    bpm: 84,
    duration: 124,
    mood: { x: 0.14, y: 0.32 },
    tags: ['ambient', 'melancholic', 'chill'],
    coverSeed: 808,
    coverUrl: makeSvgCover('#0f172a', '#38bdf8', 'SNOWFALL', 'Ø'),
    streamUrl: '/api/music/stream?provider=youtube&id=promo000008',
    source: 'youtube',
    bitrate: '320 kbps',
    sampleRate: '48.0 kHz',
    savedAt: Date.now() - 80000,
  },
];

/* ========================================================================= */
/*          Browser Director Overlay (HTML/CSS Captions, Cursor, VFX)        */
/* ========================================================================= */

function buildDirectorOverlayScript(isVertical) {
  return `
  (() => {
    const IS_VERT = ${isVertical ? 'true' : 'false'};
    if (document.getElementById('monolith-promo-director')) return;

    const style = document.createElement('style');
    style.textContent = \`
      #monolith-promo-director {
        position: fixed;
        inset: 0;
        z-index: 999999;
        pointer-events: none;
        overflow: hidden;
        font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      }
      #promo-fade-curtain {
        position: absolute;
        inset: 0;
        background: #000000;
        opacity: 1;
        z-index: 40;
      }
      #promo-caption-wrap {
        position: absolute;
        left: 50%;
        bottom: \${IS_VERT ? '120px' : '86px'};
        transform: translateX(-50%);
        z-index: 35;
        width: \${IS_VERT ? '88%' : 'auto'};
        max-width: \${IS_VERT ? '960px' : '1180px'};
        text-align: center;
      }
      #promo-caption-box {
        display: inline-block;
        padding: \${IS_VERT ? '20px 30px' : '16px 34px'};
        border-radius: 18px;
        background: rgba(6, 6, 10, 0.84);
        border: 1px solid rgba(255, 255, 255, 0.16);
        box-shadow: 0 20px 60px rgba(0, 0, 0, 0.72), 0 0 28px rgba(255, 45, 85, 0.14);
        backdrop-filter: blur(18px);
        -webkit-backdrop-filter: blur(18px);
        color: #ffffff;
        font-weight: 800;
        font-size: \${IS_VERT ? '34px' : '30px'};
        line-height: 1.25;
        letter-spacing: -0.02em;
        opacity: 0;
        transform: translateY(18px);
      }
      #promo-cursor {
        position: absolute;
        top: 0;
        left: 0;
        width: 30px;
        height: 30px;
        z-index: 50;
        filter: drop-shadow(0 6px 14px rgba(0,0,0,0.7));
        opacity: 0;
      }
      #promo-ripple {
        position: absolute;
        top: 0;
        left: 0;
        width: 84px;
        height: 84px;
        margin-left: -42px;
        margin-top: -42px;
        border-radius: 999px;
        border: 3px solid var(--accent, #ff2d55);
        box-shadow: 0 0 24px var(--accent, #ff2d55);
        z-index: 49;
        opacity: 0;
        transform: scale(0.2);
      }
      #promo-viz-strip {
        position: absolute;
        left: \${IS_VERT ? '24px' : '270px'};
        right: \${IS_VERT ? '24px' : '360px'};
        bottom: \${IS_VERT ? '240px' : '110px'};
        height: 74px;
        display: flex;
        align-items: flex-end;
        gap: 5px;
        z-index: 10;
        opacity: 0;
      }
      .promo-viz-bar {
        flex: 1;
        border-radius: 4px 4px 0 0;
        background: linear-gradient(to top, rgba(255,255,255,0.12), var(--accent, #f43f5e));
        box-shadow: 0 0 12px rgba(244,63,94,0.35);
      }
      /* Scene 4 Split Stage (Jam + Blend + Smartphone Share Card) */
      #promo-scene4 {
        position: absolute;
        inset: 0;
        background: radial-gradient(circle at 30% 35%, rgba(255,45,85,0.16), rgba(5,5,9,0.92) 68%);
        backdrop-filter: blur(14px);
        display: flex;
        flex-direction: \${IS_VERT ? 'column' : 'row'};
        align-items: center;
        justify-content: center;
        gap: \${IS_VERT ? '34px' : '56px'};
        padding: \${IS_VERT ? '90px 44px 230px' : '60px 90px 150px'};
        z-index: 25;
        opacity: 0;
      }
      .p4-card {
        background: rgba(14, 14, 20, 0.94);
        border: 1px solid rgba(255,255,255,0.14);
        border-radius: 24px;
        padding: 28px;
        box-shadow: 0 30px 80px rgba(0,0,0,0.75);
        color: #fff;
      }
      .p4-phone {
        width: \${IS_VERT ? '440px' : '390px'};
        border-radius: 42px;
        padding: 16px;
        background: linear-gradient(145deg, #27272f, #0d0d12);
        border: 2px solid rgba(255,255,255,0.18);
        box-shadow: 0 35px 90px rgba(0,0,0,0.85), 0 0 40px rgba(255,45,85,0.18);
      }
      .p4-phone-screen {
        border-radius: 30px;
        background: #09090d;
        padding: 20px;
        overflow: hidden;
      }
      /* Scene 5 Native Everywhere (Windows Tray -> Android Offline Lockscreen) */
      #promo-scene5 {
        position: absolute;
        inset: 0;
        background: radial-gradient(circle at 50% 45%, rgba(16,185,129,0.14), rgba(4,4,8,0.95) 68%);
        backdrop-filter: blur(12px);
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 26;
        opacity: 0;
      }
      /* Scene 6 Obsidian Finale */
      #promo-scene6 {
        position: absolute;
        inset: 0;
        background: #000000;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 24px;
        z-index: 38;
        opacity: 0;
      }
    \`;
    document.head.appendChild(style);

    const root = document.createElement('div');
    root.id = 'monolith-promo-director';

    // Build 40 visualizer bars
    let vizHtml = '';
    for (let i = 0; i < 40; i++) {
      vizHtml += '<div class="promo-viz-bar" style="height:18%"></div>';
    }

    root.innerHTML = \`
      <div id="promo-viz-strip">\${vizHtml}</div>

      <!-- Scene 4: Jam + Blend + Phone Share Card Studio -->
      <div id="promo-scene4">
        <div style="display:flex;flex-direction:column;gap:22px;width:\${IS_VERT ? '100%' : '540px'};">
          <div class="p4-card">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;">
              <div style="display:flex;align-items:center;gap:10px;">
                <span style="width:10px;height:10px;border-radius:99px;background:#ef4444;box-shadow:0 0 12px #ef4444;display:inline-block;"></span>
                <span style="font-family:monospace;font-size:13px;letter-spacing:0.16em;color:#f87171;font-weight:700;">MONOLITH ДЖЕМ • LIVE</span>
              </div>
              <span style="font-family:monospace;font-size:12px;color:rgba(255,255,255,0.55);background:rgba(255,255,255,0.06);padding:4px 10px;border-radius:8px;">2 слушателя</span>
            </div>
            <div style="font-size:24px;font-weight:900;margin-bottom:6px;">After Dark — Mr.Kitty</div>
            <div style="font-family:monospace;font-size:13px;color:rgba(255,255,255,0.55);margin-bottom:18px;">Синхронное воспроизведение • 140 BPM • 01:42 / 04:17</div>
            <div style="display:flex;align-items:center;gap:12px;">
              <div style="display:flex;align-items:center;gap:8px;padding:8px 14px;border-radius:99px;background:rgba(255,45,85,0.16);border:1px solid rgba(255,45,85,0.4);font-size:13px;font-weight:700;">
                <span style="width:24px;height:24px;border-radius:99px;background:#ff2d55;display:inline-flex;align-items:center;justify-content:center;font-size:11px;">А</span>
                <span>Алексей (Хост)</span>
              </div>
              <div style="display:flex;align-items:center;gap:8px;padding:8px 14px;border-radius:99px;background:rgba(245,158,11,0.16);border:1px solid rgba(245,158,11,0.4);font-size:13px;font-weight:700;">
                <span style="width:24px;height:24px;border-radius:99px;background:#f59e0b;color:#000;display:inline-flex;align-items:center;justify-content:center;font-size:11px;font-weight:900;">М</span>
                <span>Мария • В потоке</span>
              </div>
            </div>
          </div>

          <div id="p4-blend-card" class="p4-card" style="border-color:rgba(245,158,11,0.5);background:linear-gradient(135deg,rgba(245,158,11,0.14),rgba(14,14,20,0.95));transform:translateY(14px);opacity:0;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:16px;">
              <div>
                <div style="font-family:monospace;font-size:12px;letter-spacing:0.15em;color:#fbbf24;font-weight:700;margin-bottom:6px;">ДРУЗЬЯ И BLEND</div>
                <div style="font-size:24px;font-weight:900;">Совместимость вкусов 89%</div>
                <div style="font-size:13px;color:rgba(255,255,255,0.6);margin-top:4px;">Kordhell • Mr.Kitty • Carpenter Brut • Kavinsky</div>
              </div>
              <div id="p4-blend-btn" style="padding:12px 20px;border-radius:12px;background:#f59e0b;color:#09090d;font-weight:900;font-size:14px;white-space:nowrap;box-shadow:0 0 24px rgba(245,158,11,0.45);">
                Создать Blend
              </div>
            </div>
          </div>
        </div>

        <!-- Smartphone: Share Card Studio -->
        <div class="p4-phone">
          <div class="p4-phone-screen">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;">
              <span style="font-family:monospace;font-size:11px;letter-spacing:0.18em;color:#f59e0b;font-weight:700;">SHARE CARD STUDIO</span>
              <span style="font-family:monospace;font-size:11px;color:rgba(255,255,255,0.45);">PNG 1080×1080</span>
            </div>
            <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:14px;">
              <div id="p4-line-1" style="padding:10px 12px;border-radius:10px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);font-size:13px;color:rgba(255,255,255,0.75);">
                «Ночь растворяет шум города в чистом басе»
              </div>
              <div id="p4-line-2" style="padding:10px 12px;border-radius:10px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);font-size:13px;color:rgba(255,255,255,0.75);">
                «Остаётся только ритм и наш общий сигнал»
              </div>
            </div>
            <div id="p4-card-preview" style="border-radius:16px;padding:20px;background:linear-gradient(145deg,#2a0a16,#0d0d14);border:1px solid rgba(255,45,85,0.45);box-shadow:0 16px 40px rgba(0,0,0,0.65);opacity:0.45;transform:scale(0.96);">
              <div style="font-size:11px;font-family:monospace;color:#fb7185;letter-spacing:0.18em;margin-bottom:10px;">AFTER DARK • MR.KITTY</div>
              <div id="p4-preview-quote" style="font-size:17px;font-weight:800;line-height:1.35;color:#fff;margin-bottom:14px;">
                Выберите строки цитаты...
              </div>
              <div style="display:flex;align-items:center;justify-content:space-between;font-family:monospace;font-size:10px;color:rgba(255,255,255,0.5);">
                <span>MONOLITH // АУДИОЛАБ</span>
                <span style="color:#34d399;font-weight:700;">PNG ГОТОВ ✓</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Scene 5: Windows Tray -> Android Offline Notification -->
      <div id="promo-scene5">
        <div id="p5-windows" style="position:absolute;display:flex;flex-direction:column;align-items:center;gap:22px;opacity:0;">
          <div style="width:\${IS_VERT ? '680px' : '780px'};padding:28px;border-radius:22px;background:rgba(12,12,18,0.95);border:1px solid rgba(255,255,255,0.16);box-shadow:0 35px 90px rgba(0,0,0,0.85);">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:18px;">
              <div style="display:flex;align-items:center;gap:10px;">
                <span style="width:28px;height:28px;border-radius:7px;background:#fff;color:#000;display:inline-flex;align-items:center;justify-content:center;font-weight:900;font-size:15px;">M</span>
                <span style="font-weight:900;font-size:18px;letter-spacing:0.06em;color:#fff;">MONOLITH DESKTOP • WINDOWS</span>
              </div>
              <span style="font-family:monospace;font-size:12px;color:#34d399;padding:4px 10px;border-radius:8px;background:rgba(16,185,129,0.14);border:1px solid rgba(16,185,129,0.35);">Свёрнуто в системный трей</span>
            </div>
            <div style="display:flex;justify-content:flex-end;">
              <div style="width:280px;border-radius:14px;background:#16161f;border:1px solid rgba(255,255,255,0.18);padding:10px;font-size:13px;color:#fff;box-shadow:0 20px 50px rgba(0,0,0,0.75);">
                <div style="padding:8px 12px;border-radius:8px;background:rgba(255,255,255,0.08);font-weight:700;">Открыть MONOLITH</div>
                <div style="padding:8px 12px;color:rgba(255,255,255,0.85);">Пауза / Воспроизведение</div>
                <div style="padding:8px 12px;color:rgba(255,255,255,0.85);">Следующий трек</div>
                <div style="height:1px;background:rgba(255,255,255,0.1);margin:6px 0;"></div>
                <div style="padding:8px 12px;color:rgba(255,255,255,0.5);">Выход</div>
              </div>
            </div>
          </div>
        </div>

        <div id="p5-android" style="position:absolute;opacity:0;transform:scale(0.92);">
          <div style="width:\${IS_VERT ? '480px' : '420px'};border-radius:46px;padding:18px;background:linear-gradient(155deg,#262630,#0a0a0f);border:2px solid rgba(255,255,255,0.18);box-shadow:0 40px 100px rgba(0,0,0,0.9),0 0 50px rgba(16,185,129,0.18);">
            <div style="border-radius:32px;background:linear-gradient(180deg,#0c0d14,#06070a);padding:24px;color:#fff;">
              <div style="display:flex;align-items:center;justify-content:space-between;font-family:monospace;font-size:12px;color:rgba(255,255,255,0.55);margin-bottom:24px;">
                <span>03:14</span>
                <span style="display:inline-flex;align-items:center;gap:6px;padding:4px 12px;border-radius:99px;background:rgba(16,185,129,0.2);border:1px solid #10b981;color:#34d399;font-weight:800;box-shadow:0 0 18px rgba(16,185,129,0.4);">
                  <span style="width:7px;height:7px;border-radius:99px;background:#34d399;display:inline-block;"></span>
                  OFFLINE
                </span>
              </div>
              <div style="text-align:center;font-size:52px;font-weight:900;letter-spacing:-0.04em;margin-bottom:26px;">03:14</div>
              <div style="border-radius:22px;padding:18px;background:rgba(22,24,34,0.95);border:1px solid rgba(255,255,255,0.14);box-shadow:0 16px 38px rgba(0,0,0,0.65);">
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">
                  <span style="font-family:monospace;font-size:10px;letter-spacing:0.18em;color:#34d399;font-weight:700;">MONOLITH • КЭШ ОФЛАЙН</span>
                  <span style="font-family:monospace;font-size:10px;color:rgba(255,255,255,0.45);">130 BPM</span>
                </div>
                <div style="font-size:18px;font-weight:900;">Murder In My Mind</div>
                <div style="font-size:13px;color:rgba(255,255,255,0.6);margin-bottom:16px;">Kordhell • Phonk Lab</div>
                <div style="height:4px;border-radius:99px;background:rgba(255,255,255,0.14);overflow:hidden;margin-bottom:16px;">
                  <div id="p5-progress" style="height:100%;width:45%;background:#34d399;box-shadow:0 0 10px #34d399;"></div>
                </div>
                <div style="display:flex;align-items:center;justify-content:space-around;font-size:20px;font-weight:900;">
                  <span style="opacity:0.65;">⏮</span>
                  <span style="width:42px;height:42px;border-radius:99px;background:#fff;color:#000;display:inline-flex;align-items:center;justify-content:center;font-size:16px;">❚❚</span>
                  <span style="opacity:0.65;">⏭</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Scene 6: Pure Obsidian Black Finale -->
      <div id="promo-scene6">
        <div id="p6-glow" style="position:absolute;width:620px;height:620px;border-radius:999px;background:radial-gradient(circle,rgba(255,45,85,0.22),transparent 70%);filter:blur(40px);"></div>
        <div id="p6-logo" style="position:relative;display:flex;flex-direction:column;align-items:center;gap:18px;transform:scale(0.92);">
          <div style="width:88px;height:88px;border-radius:22px;background:#ffffff;color:#050508;display:flex;align-items:center;justify-content:center;font-size:48px;font-weight:900;box-shadow:0 0 60px rgba(255,255,255,0.28);">M</div>
          <div style="font-size:\${IS_VERT ? '48px' : '58px'};font-weight:900;letter-spacing:0.14em;color:#ffffff;text-align:center;">
            MONOLITH <span style="color:#ff2d55;font-weight:400;">//</span> АУДИОЛАБ
          </div>
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;justify-content:center;margin-top:4px;">
            <span style="padding:8px 18px;border-radius:999px;background:rgba(255,255,255,0.07);border:1px solid rgba(255,255,255,0.16);font-family:monospace;font-size:14px;color:#fff;">Windows</span>
            <span style="padding:8px 18px;border-radius:999px;background:rgba(255,255,255,0.07);border:1px solid rgba(255,255,255,0.16);font-family:monospace;font-size:14px;color:#fff;">Android</span>
            <span style="padding:8px 18px;border-radius:999px;background:rgba(255,255,255,0.07);border:1px solid rgba(255,255,255,0.16);font-family:monospace;font-size:14px;color:#fff;">Web</span>
          </div>
          <div style="margin-top:12px;font-family:monospace;font-size:\${IS_VERT ? '24px' : '26px'};letter-spacing:0.12em;color:#f59e0b;font-weight:800;text-shadow:0 0 24px rgba(245,158,11,0.45);">
            monolith-audio.web.app
          </div>
        </div>
      </div>

      <div id="promo-caption-wrap">
        <div id="promo-caption-box"></div>
      </div>

      <div id="promo-ripple"></div>
      <div id="promo-cursor">
        <svg viewBox="0 0 28 28" width="28" height="28" fill="none">
          <path d="M5 3L23 14.5L14.5 16.5L11 24.5L5 3Z" fill="#ffffff" stroke="#09090d" stroke-width="2" stroke-linejoin="round"/>
        </svg>
      </div>
      <div id="promo-fade-curtain"></div>
    \`;

    document.body.appendChild(root);

    window.__PROMO_API__ = {
      setCurtain(opacity) {
        const el = document.getElementById('promo-fade-curtain');
        if (el) el.style.opacity = String(opacity);
      },
      setCaption(text, opacity, offsetY = 0) {
        const el = document.getElementById('promo-caption-box');
        if (!el) return;
        if (text !== null) el.textContent = text;
        el.style.opacity = String(opacity);
        el.style.transform = \`translateY(\${offsetY}px)\`;
      },
      setCursor(x, y, opacity = 1, scale = 1) {
        const el = document.getElementById('promo-cursor');
        if (!el) return;
        el.style.opacity = String(opacity);
        el.style.transform = \`translate3d(\${x}px, \${y}px, 0) scale(\${scale})\`;
      },
      setRipple(x, y, progress) {
        const el = document.getElementById('promo-ripple');
        if (!el) return;
        if (progress <= 0 || progress >= 1) {
          el.style.opacity = '0';
          return;
        }
        el.style.left = \`\${x}px\`;
        el.style.top = \`\${y}px\`;
        el.style.opacity = String(1 - progress);
        el.style.transform = \`scale(\${0.2 + progress * 1.4})\`;
      },
      updateVisualizer(t, opacity) {
        const strip = document.getElementById('promo-viz-strip');
        if (!strip) return;
        strip.style.opacity = String(opacity);
        if (opacity <= 0.01) return;
        const bars = strip.children;
        for (let i = 0; i < bars.length; i++) {
          const wave =
            0.25 +
            0.55 * Math.abs(Math.sin(t * 7.5 + i * 0.42)) +
            0.2 * Math.abs(Math.cos(t * 13.0 - i * 0.25));
          bars[i].style.height = \`\${Math.round(Math.min(1, wave) * 100)}%\`;
        }
      },
      updateScene4(localT) {
        const s4 = document.getElementById('promo-scene4');
        if (!s4) return;
        if (localT < 0) {
          s4.style.opacity = '0';
          return;
        }
        const alpha = localT < 0.35 ? localT / 0.35 : localT > 5.65 ? Math.max(0, (6.0 - localT) / 0.35) : 1;
        s4.style.opacity = String(alpha);

        const blend = document.getElementById('p4-blend-card');
        if (blend) {
          const bp = Math.max(0, Math.min(1, (localT - 0.6) / 0.45));
          blend.style.opacity = String(bp);
          blend.style.transform = \`translateY(\${(1 - bp) * 16}px)\`;
        }

        const l1 = document.getElementById('p4-line-1');
        const l2 = document.getElementById('p4-line-2');
        const prev = document.getElementById('p4-card-preview');
        const quote = document.getElementById('p4-preview-quote');
        const picked1 = localT >= 2.1;
        const picked2 = localT >= 3.3;

        if (l1) {
          l1.style.background = picked1 ? 'rgba(255,45,85,0.22)' : 'rgba(255,255,255,0.05)';
          l1.style.borderColor = picked1 ? '#ff2d55' : 'rgba(255,255,255,0.1)';
          l1.style.color = picked1 ? '#ffffff' : 'rgba(255,255,255,0.75)';
        }
        if (l2) {
          l2.style.background = picked2 ? 'rgba(245,158,11,0.22)' : 'rgba(255,255,255,0.05)';
          l2.style.borderColor = picked2 ? '#f59e0b' : 'rgba(255,255,255,0.1)';
          l2.style.color = picked2 ? '#ffffff' : 'rgba(255,255,255,0.75)';
        }
        if (prev && quote) {
          if (picked2) {
            prev.style.opacity = '1';
            prev.style.transform = 'scale(1)';
            quote.innerHTML = '«Ночь растворяет шум города в чистом басе<br/>Остаётся только ритм и наш общий сигнал»';
          } else if (picked1) {
            prev.style.opacity = '0.85';
            prev.style.transform = 'scale(0.985)';
            quote.textContent = '«Ночь растворяет шум города в чистом басе»';
          } else {
            prev.style.opacity = '0.45';
            prev.style.transform = 'scale(0.96)';
            quote.textContent = 'Выберите строки цитаты...';
          }
        }
      },
      updateScene5(localT) {
        const s5 = document.getElementById('promo-scene5');
        const win = document.getElementById('p5-windows');
        const and = document.getElementById('p5-android');
        const prog = document.getElementById('p5-progress');
        if (!s5 || !win || !and) return;
        if (localT < 0) {
          s5.style.opacity = '0';
          return;
        }
        const alpha = localT < 0.3 ? localT / 0.3 : localT > 4.6 ? Math.max(0, (5.0 - localT) / 0.4) : 1;
        s5.style.opacity = String(alpha);

        if (localT < 2.15) {
          const p = Math.min(1, localT / 0.35);
          const shrink = localT > 1.55 ? (localT - 1.55) / 0.6 : 0;
          win.style.opacity = String(p * (1 - shrink));
          win.style.transform = \`translate(\${shrink * 220}px, \${shrink * 160}px) scale(\${1 - shrink * 0.45})\`;
          and.style.opacity = '0';
        } else {
          win.style.opacity = '0';
          const ap = Math.min(1, (localT - 2.15) / 0.45);
          and.style.opacity = String(ap);
          and.style.transform = \`scale(\${0.92 + ap * 0.08})\`;
          if (prog) {
            prog.style.width = \`\${Math.min(92, 42 + (localT - 2.15) * 14)}%\`;
          }
        }
      },
      updateScene6(localT) {
        const s6 = document.getElementById('promo-scene6');
        const logo = document.getElementById('p6-logo');
        const glow = document.getElementById('p6-glow');
        if (!s6 || !logo || !glow) return;
        if (localT < 0) {
          s6.style.opacity = '0';
          return;
        }
        const alpha = Math.min(1, localT / 0.45);
        s6.style.opacity = String(alpha);
        const scale = 0.92 + Math.min(1, localT / 0.6) * 0.08 + Math.sin(localT * 3) * 0.008;
        logo.style.transform = \`scale(\${scale})\`;
        glow.style.opacity = String(0.65 + Math.sin(localT * 4) * 0.2);
      },
    };
  })();
  `;
}

/* ========================================================================= */
/*                           Helper Easing & Lerp                            */
/* ========================================================================= */

function easeInOutCubic(x) {
  const t = Math.max(0, Math.min(1, x));
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

/* ========================================================================= */
/*                              Main Generator                               */
/* ========================================================================= */

async function main() {
  const opts = parseArgs(process.argv);
  const isVertical = opts.format === '9x16';
  const width = isVertical ? 1080 : 1920;
  const height = isVertical ? 1920 : 1080;
  const captureFps = opts.captureFps;
  const totalFrames = Math.round(DURATION_SEC * captureFps);

  if (!ffmpegPath) {
    throw new Error('ffmpeg-static binary not found. Run npm install first.');
  }

  fs.mkdirSync(PROMO_DIR, { recursive: true });
  const outputMp4 = path.join(PROMO_DIR, `monolith-promo-${opts.format}.mp4`);
  const tmpRawBeat = path.join(PROMO_DIR, `_tmp-raw-beat-${opts.format}.wav`);
  const tmpMasterAudio = path.join(PROMO_DIR, `_tmp-master-audio-${opts.format}.wav`);

  console.log(`[PROMO] Target: ${outputMp4} (${width}x${height} @ 60 FPS output, ${captureFps} FPS capture)`);

  // 1. Ensure out/ exists if no custom --url
  let staticServer = null;
  let targetUrl = opts.url;
  if (!targetUrl) {
    if (!fs.existsSync(path.join(OUT_DIR, 'index.html'))) {
      console.log('[PROMO] out/index.html not found -> running npm run build:static...');
      execSync('npm run build:static', { cwd: PROJECT_ROOT, stdio: 'inherit' });
    }
    const started = await startStaticOutServer(OUT_DIR);
    staticServer = started.server;
    targetUrl = started.url;
    console.log(`[PROMO] Local static server running at ${targetUrl}`);
  }

  // 2. Build 30s mastered audio track with real Slowed + Reverb at 0:02.6
  const audioSourcePath = opts.audio
    ? path.resolve(PROJECT_ROOT, opts.audio)
    : tmpRawBeat;
  if (!opts.audio) {
    console.log('[PROMO] Synthesizing 30s studio dark-phonk electronic beat...');
    synthesizeStudioBeatWav(tmpRawBeat, 33);
  } else if (!fs.existsSync(audioSourcePath)) {
    throw new Error(`Custom audio file not found: ${audioSourcePath}`);
  }
  console.log('[PROMO] Mastering audio track (Slowed + Reverb drop at 0:02.6)...');
  await buildMasteredAudio(audioSourcePath, tmpMasterAudio);

  // 3. Launch Chromium + Seed Live MONOLITH Demo Session
  console.log('[PROMO] Launching headless Chromium...');
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-gpu-sandbox', '--autoplay-policy=no-user-gesture-required'],
  });

  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    locale: 'ru-RU',
  });

  // Pre-seed clean Russian demo session without touching production code
  await context.addInitScript((tracks) => {
    try {
      localStorage.setItem(
        'monolith_settings',
        JSON.stringify({
          locale: 'ru',
          dspPreset: 'original',
          eqGains: [2, 1.5, 0, -1, 0, 1, 2, 1.5, 1, 0.5],
          playbackRate: 1,
          reverbWet: 0,
          is8D: false,
          volume: 0.85,
          visualizerMode: 'bars',
          isMonochromeCover: false,
          autoRadio: true,
          crossfadeDuration: 2,
          autoGain: true,
          preservesPitch: true,
          audioQuality: 'high',
          tasteOnboardingDone: true,
          shareActivityPublicly: true,
        })
      );
      localStorage.setItem(
        'monolith_theme_config',
        JSON.stringify({
          presetId: 'noir',
          accent: '#f4f4f6',
          accentGlow: '#ffffff',
          bgBase: '#050507',
          bgSurface: '#0d0d12',
          radius: 'balanced',
          glassBlur: 12,
          surfaceOpacity: 78,
          borderGlow: 28,
          ambientBg: 'radial',
          adaptiveCover: true,
          compactTable: false,
        })
      );
      localStorage.setItem('monolith_saved_online_tracks', JSON.stringify(tracks));
      localStorage.setItem(
        'monolith_liked_vault',
        JSON.stringify({
          [tracks[0].id]: true,
          [tracks[1].id]: true,
          [tracks[2].id]: true,
          [tracks[3].id]: true,
        })
      );
      localStorage.setItem(
        'monolith_playlists',
        JSON.stringify([
          {
            id: 'pl-promo-1',
            name: 'Ночной Драйв // Phonk',
            description: 'Импортировано из Spotify • 130–148 BPM',
            coverUrl: tracks[0].coverUrl,
            trackIds: tracks.slice(0, 5).map((t) => t.id),
            cachedTracks: tracks.slice(0, 5),
            createdAt: Date.now() - 50000,
          },
          {
            id: 'pl-promo-2',
            name: 'Киберпанк Фокус',
            description: 'Атмосферный синтвейв для глубокой работы',
            coverUrl: tracks[1].coverUrl,
            trackIds: tracks.slice(2, 7).map((t) => t.id),
            cachedTracks: tracks.slice(2, 7),
            createdAt: Date.now() - 40000,
          },
        ])
      );
      localStorage.setItem(
        'monolith_followed_artists',
        JSON.stringify([
          { name: 'Kordhell', thumbnail: tracks[0].coverUrl, followedAt: Date.now() },
          { name: 'Mr.Kitty', thumbnail: tracks[1].coverUrl, followedAt: Date.now() },
          { name: 'Carpenter Brut', thumbnail: tracks[3].coverUrl, followedAt: Date.now() },
        ])
      );
      localStorage.setItem(
        'monolith_playback_session_guest',
        JSON.stringify({
          track: tracks[0],
          queue: tracks,
          queueIds: tracks.map((t) => t.id),
          queueIndex: 0,
          currentTime: 42.5,
          savedAt: Date.now(),
        })
      );
    } catch {}
  }, DEMO_TRACKS);

  const page = await context.newPage();

  // Mock all backend API endpoints so playback/search/import never hit YouTube timeouts
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/api/music/for-you')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          tracks: DEMO_TRACKS,
          basedOn: ['Kordhell', 'Mr.Kitty', 'Carpenter Brut'],
          coldStart: false,
        }),
      });
    }
    if (url.includes('/api/music/import-spotify')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          title: 'Cyberpunk Night Drive',
          kind: 'playlist',
          ownerOrArtist: 'Spotify Curated',
          coverUrl: DEMO_TRACKS[1].coverUrl,
          totalTracks: DEMO_TRACKS.length,
          tracks: DEMO_TRACKS.map((t) => ({
            title: t.title,
            artist: t.artist,
            durationSec: t.duration,
            coverUrl: t.coverUrl,
          })),
        }),
      });
    }
    if (url.includes('/api/music/search') || url.includes('/api/music/recommend')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          tracks: DEMO_TRACKS,
          artists: [
            { id: 'art-1', name: 'Kordhell', avatarUrl: DEMO_TRACKS[0].coverUrl },
            { id: 'art-2', name: 'Mr.Kitty', avatarUrl: DEMO_TRACKS[1].coverUrl },
          ],
          playlists: [],
        }),
      });
    }
    if (url.includes('/api/music/metadata/batch')) {
      const items = {};
      for (const tr of DEMO_TRACKS) {
        items[tr.id] = { bpm: tr.bpm, duration: tr.duration };
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items, pending: [] }),
      });
    }
    if (url.includes('/api/lyrics')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          syncedLyrics: [
            { time: 10, text: 'Ночь растворяет шум города в чистом басе' },
            { time: 16, text: 'Остаётся только ритм и наш общий сигнал' },
            { time: 22, text: 'Неон отражается в матовом стекле' },
          ],
          plainLyrics:
            'Ночь растворяет шум города в чистом басе\nОстаётся только ритм и наш общий сигнал\nНеон отражается в матовом стекле',
        }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true }),
    });
  });

  await page.goto(targetUrl, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1200);

  // Inject our Russian typography, cursor, ripple & cinematic scene director overlay
  await page.evaluate(buildDirectorOverlayScript(isVertical));

  // Open DSP / FX panel right away for Scene 1 so "Замедление + Реверб" is visible
  const openDspButton = page.locator('button[title*="DSP"], button[title*="Эффект"], button:has-text("DSP"), button:has-text("Эффекты")').first();
  if (await openDspButton.count()) {
    await openDspButton.click({ force: true }).catch(() => {});
    await page.waitForTimeout(350);
  }

  // Locate target coordinates dynamically where possible
  const getBoxCenter = async (selector, fallbackX, fallbackY) => {
    try {
      const loc = page.locator(selector).first();
      if ((await loc.count()) > 0 && (await loc.isVisible())) {
        const box = await loc.boundingBox();
        if (box) return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      }
    } catch {}
    return { x: fallbackX, y: fallbackY };
  };

  const slowedBtnPos = await getBoxCenter(
    'button:has-text("Замедление"), button:has-text("Slowed")',
    isVertical ? width * 0.5 : width - 175,
    isVertical ? height * 0.45 : 340
  );

  // 4. Spawn FFmpeg encoder receiving MJPEG frames via stdin + mastered audio file
  console.log(`[PROMO] Rendering ${totalFrames} frames and encoding H.264 60 FPS MP4...`);
  const ffmpegProc = spawn(
    ffmpegPath,
    [
      '-y',
      '-f',
      'image2pipe',
      '-vcodec',
      'mjpeg',
      '-framerate',
      String(captureFps),
      '-i',
      'pipe:0',
      '-i',
      tmpMasterAudio,
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-c:v',
      'libx264',
      '-preset',
      'medium',
      '-crf',
      '18',
      '-r',
      '60',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-movflags',
      '+faststart',
      '-shortest',
      outputMp4,
    ],
    { stdio: ['pipe', 'ignore', 'pipe'] }
  );

  let ffmpegStderr = '';
  ffmpegProc.stderr.on('data', (chunk) => {
    ffmpegStderr += chunk.toString();
  });

  const cdp = await context.newCDPSession(page);

  // State triggers so real UI clicks fire once at exact storyboard timestamps
  const triggered = {
    slowedClick: false,
    openTheme: false,
    themeSurfaces: false,
    openSpotify: false,
    openRadar: false,
  };

  let rippleStart = -10;
  let rippleX = width / 2;
  let rippleY = height / 2;

  const triggerRipple = (t, x, y) => {
    rippleStart = t;
    rippleX = x;
    rippleY = y;
  };

  for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
    const t = frameIdx / captureFps;

    // --- Real UI State Transitions at exact storyboard beats ---
    if (!triggered.slowedClick && t >= 2.6) {
      triggered.slowedClick = true;
      triggerRipple(t, slowedBtnPos.x, slowedBtnPos.y);
      const btn = page.locator('button:has-text("Замедление"), button:has-text("Slowed")').first();
      if (await btn.count()) {
        await btn.click({ force: true }).catch(() => {});
      }
    }

    if (!triggered.openTheme && t >= 4.0) {
      triggered.openTheme = true;
      // Open Theme Studio + shift adaptive accent to neon crimson/amber
      await page.evaluate(() => {
        document.documentElement.style.setProperty('--accent', '#ff2d55');
        document.documentElement.style.setProperty('--accent-glow', '#f59e0b');
        document.documentElement.style.setProperty('--border-active', 'rgba(255, 45, 85, 0.55)');
        document.documentElement.style.setProperty('--glow-shadow', '0 0 28px rgba(255, 45, 85, 0.35)');
      });
      // Click profile button or Theme Studio trigger if present
      const themeBtn = page.locator('button[title*="Theme"], button[title*="Студия тем"], button:has-text("Студия тем")').first();
      if (await themeBtn.count()) {
        await themeBtn.click({ force: true }).catch(() => {});
      }
    }

    if (!triggered.openSpotify && t >= 9.0) {
      triggered.openSpotify = true;
      await page.keyboard.press('Escape').catch(() => {});
      const plNav = page.locator('button:has-text("Плейлисты"), button:has-text("Playlists")').first();
      if (await plNav.count()) {
        await plNav.click({ force: true }).catch(() => {});
      }
      await page.waitForTimeout(120);
      const importBtn = page.locator('button:has-text("Импорт"), button:has-text("Import")').first();
      if (await importBtn.count()) {
        await importBtn.click({ force: true }).catch(() => {});
      }
      await page.waitForTimeout(100);
      const spTab = page.locator('button:has-text("Spotify")').first();
      if (await spTab.count()) {
        await spTab.click({ force: true }).catch(() => {});
      }
      triggerRipple(t, width * 0.5, height * 0.45);
    }

    if (!triggered.openRadar && t >= 11.7) {
      triggered.openRadar = true;
      await page.keyboard.press('Escape').catch(() => {});
      const radarNav = page.locator('button:has-text("Звуковой радар"), button:has-text("Радар"), button:has-text("Sonic Radar")').first();
      if (await radarNav.count()) {
        await radarNav.click({ force: true }).catch(() => {});
      }
    }

    // --- Compute Per-Frame Director Animation State ---
    let curtain = 0;
    let caption = '';
    let captionOpacity = 0;
    let captionY = 0;
    let cursorX = width * 0.5;
    let cursorY = height * 0.5;
    let cursorOpacity = 0;
    let cursorScale = 1;
    let vizOpacity = 0;
    let scene4T = -1;
    let scene5T = -1;
    let scene6T = -1;

    if (t < 4.0) {
      // SCENE 1 (0:00 - 0:04): Fade in from black + cursor clicks "Замедление + Реверб" at 2.6s
      curtain = t < 0.7 ? 1 - easeInOutCubic(t / 0.7) : 0;
      vizOpacity = t < 0.7 ? easeInOutCubic(t / 0.7) * 0.85 : 0.85;
      caption = 'Не просто стриминг. Твоя аудиолаборатория.';
      captionOpacity = t < 0.8 ? 0 : t < 1.25 ? (t - 0.8) / 0.45 : t > 3.6 ? (4.0 - t) / 0.4 : 1;
      captionY = (1 - captionOpacity) * 14;

      const moveP = easeInOutCubic(Math.max(0, Math.min(1, (t - 0.9) / 1.65)));
      cursorX = lerp(width * 0.42, slowedBtnPos.x, moveP);
      cursorY = lerp(height * 0.55, slowedBtnPos.y, moveP);
      cursorOpacity = t >= 0.7 ? 1 : 0;
      cursorScale = t >= 2.55 && t <= 2.75 ? 0.82 : 1;
    } else if (t < 9.0) {
      // SCENE 2 (0:04 - 0:09): Adaptive Neon Accent + Live Glass Blur 0px -> 24px
      const lt = t - 4.0;
      vizOpacity = 0.55;
      caption = 'Интерфейс, который подстраивается под каждый трек.';
      captionOpacity = lt < 0.4 ? lt / 0.4 : lt > 4.6 ? (5.0 - lt) / 0.4 : 1;
      captionY = (1 - captionOpacity) * 14;

      const blurProgress = easeInOutCubic(Math.max(0, Math.min(1, (lt - 0.8) / 3.4)));
      const blurPx = Math.round(blurProgress * 24);
      const r = Math.round(lerp(255, 245, blurProgress));
      const g = Math.round(lerp(45, 158, blurProgress));
      const b = Math.round(lerp(85, 11, blurProgress));
      await page.evaluate(
        ({ blurPx: bp, r: rr, g: gg, b: bb }) => {
          document.documentElement.style.setProperty('--glass-blur', `${bp}px`);
          document.documentElement.style.setProperty('--accent', `rgb(${rr}, ${gg}, ${bb})`);
          document.documentElement.style.setProperty(
            '--glow-shadow',
            `0 0 32px rgba(${rr}, ${gg}, ${bb}, 0.42)`
          );
        },
        { blurPx, r, g, b }
      );

      cursorOpacity = 1;
      cursorX = lerp(width * 0.36, width * 0.64, blurProgress);
      cursorY = height * 0.54;
    } else if (t < 15.0) {
      // SCENE 3 (0:09 - 0:15): Spotify Import -> Sonic Radar Drag
      const lt = t - 9.0;
      caption = 'Перенеси плейлисты из Spotify в 1 клик. Находи музыку по вайбу.';
      captionOpacity = lt < 0.35 ? lt / 0.35 : lt > 5.6 ? (6.0 - lt) / 0.4 : 1;
      captionY = (1 - captionOpacity) * 14;
      cursorOpacity = 1;

      if (lt < 2.7) {
        const spP = easeInOutCubic(Math.min(1, lt / 1.5));
        cursorX = lerp(width * 0.44, width * 0.56, spP);
        cursorY = height * 0.46;
      } else {
        // Drag Sonic Radar mood matrix point
        const radP = easeInOutCubic(Math.min(1, (lt - 2.7) / 2.8));
        cursorX = lerp(width * 0.28, width * 0.48, radP);
        cursorY = lerp(height * 0.62, height * 0.36, radP);
        // Also dispatch pointer move on matrix if visible
        if (frameIdx % 4 === 0) {
          await page.mouse.move(cursorX, cursorY).catch(() => {});
        }
      }
    } else if (t < 21.0) {
      // SCENE 4 (0:15 - 0:21): Split Scene Jam + Blend + Smartphone Share Card Studio
      scene4T = t - 15.0;
      caption = 'Слушай синхронно с друзьями. Делись цитатами красиво.';
      captionOpacity = scene4T < 0.35 ? scene4T / 0.35 : scene4T > 5.6 ? (6.0 - scene4T) / 0.4 : 1;
      captionY = (1 - captionOpacity) * 14;

      const phoneCenterX = isVertical ? width * 0.5 : width * 0.68;
      const line1Y = isVertical ? height * 0.62 : height * 0.43;
      const line2Y = isVertical ? height * 0.66 : height * 0.48;

      cursorOpacity = 1;
      if (scene4T < 2.1) {
        const p = easeInOutCubic(scene4T / 2.1);
        cursorX = lerp(width * 0.35, phoneCenterX, p);
        cursorY = lerp(height * 0.5, line1Y, p);
      } else if (scene4T < 3.3) {
        if (Math.abs(scene4T - 2.1) < 1 / captureFps) triggerRipple(t, phoneCenterX, line1Y);
        const p = easeInOutCubic((scene4T - 2.1) / 1.2);
        cursorX = phoneCenterX;
        cursorY = lerp(line1Y, line2Y, p);
      } else {
        if (Math.abs(scene4T - 3.3) < 1 / captureFps) triggerRipple(t, phoneCenterX, line2Y);
        cursorX = phoneCenterX + 18;
        cursorY = line2Y + 80;
      }
      cursorScale =
        (scene4T >= 2.05 && scene4T <= 2.22) || (scene4T >= 3.25 && scene4T <= 3.42) ? 0.82 : 1;
    } else if (t < 26.0) {
      // SCENE 5 (0:21 - 0:26): Windows Tray -> Android Offline Lockscreen
      scene5T = t - 21.0;
      caption = 'Windows • Android • Web. Работает даже без сети.';
      captionOpacity = scene5T < 0.35 ? scene5T / 0.35 : scene5T > 4.6 ? (5.0 - scene5T) / 0.4 : 1;
      captionY = (1 - captionOpacity) * 14;
      cursorOpacity = 0;
    } else {
      // SCENE 6 (0:26 - 0:30): Pure Obsidian Black Finale
      scene6T = t - 26.0;
      captionOpacity = 0;
      cursorOpacity = 0;
    }

    const rippleProgress = (t - rippleStart) / 0.55;

    await page.evaluate(
      (st) => {
        const api = window.__PROMO_API__;
        if (!api) return;
        api.setCurtain(st.curtain);
        api.setCaption(st.caption, st.captionOpacity, st.captionY);
        api.setCursor(st.cursorX, st.cursorY, st.cursorOpacity, st.cursorScale);
        api.setRipple(st.rippleX, st.rippleY, st.rippleProgress);
        api.updateVisualizer(st.t, st.vizOpacity);
        api.updateScene4(st.scene4T);
        api.updateScene5(st.scene5T);
        api.updateScene6(st.scene6T);
      },
      {
        t,
        curtain,
        caption,
        captionOpacity,
        captionY,
        cursorX,
        cursorY,
        cursorOpacity,
        cursorScale,
        rippleX,
        rippleY,
        rippleProgress,
        vizOpacity,
        scene4T,
        scene5T,
        scene6T,
      }
    );

    // Fast CDP JPEG capture directly into FFmpeg pipe (zero temporary frame files!)
    const { data } = await cdp.send('Page.captureScreenshot', {
      format: 'jpeg',
      quality: 90,
    });
    const jpgBuf = Buffer.from(data, 'base64');
    if (!ffmpegProc.stdin.write(jpgBuf)) {
      await new Promise((res) => ffmpegProc.stdin.once('drain', res));
    }

    if ((frameIdx + 1) % (captureFps * 5) === 0 || frameIdx === totalFrames - 1) {
      const pct = Math.round(((frameIdx + 1) / totalFrames) * 100);
      console.log(`[PROMO] Progress: ${pct}% (${frameIdx + 1}/${totalFrames} frames)`);
    }
  }

  ffmpegProc.stdin.end();
  await new Promise((resolve, reject) => {
    ffmpegProc.on('error', reject);
    ffmpegProc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg MP4 encode failed (${code}):\n${ffmpegStderr.slice(-1500)}`));
    });
  });

  await browser.close();
  if (staticServer) {
    staticServer.close();
  }

  // Clean up temporary WAV intermediates
  for (const tmp of [tmpRawBeat, tmpMasterAudio]) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {}
  }

  const stat = fs.statSync(outputMp4);
  const sizeMB = (stat.size / (1024 * 1024)).toFixed(2);
  console.log(`[PROMO] Done! Saved ${outputMp4} (${sizeMB} MB)`);
}

main().catch((err) => {
  console.error('[PROMO ERROR]', err);
  process.exit(1);
});
