import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';

const MAX_AUDIO_BYTES = Math.floor(2.5 * 1024 * 1024); // 2.5 MB strict cap
const MAX_FORM_CONTENT_LENGTH = Math.floor(2.8 * 1024 * 1024);
const FFMPEG_TRIM_TIMEOUT_MS = 3_500;
const RECOGNIZE_TIMEOUT_MS = 8_000;

interface RecognizeSuccess {
  matched: true;
  engine: 'audd' | 'shazamio';
  title: string;
  artist: string;
  album?: string;
  coverUrl?: string;
}

interface RecognizeMiss {
  matched: false;
  reason: 'not_found' | 'engine_unavailable' | 'busy' | 'invalid_input';
}

type RecognizeResult = RecognizeSuccess | RecognizeMiss;

const globalRecognizeLock = globalThis as typeof globalThis & {
  __monolithRecognizeActive?: number;
};

function sanitizeAudioExtension(fileName: string, mimeType: string): string {
  const lowerName = (fileName || '').toLowerCase();
  const extMatch = lowerName.match(/\.(ogg|opus|m4a|mp4|mp3|wav|webm|aac|flac)$/);
  if (extMatch?.[1]) return `.${extMatch[1]}`;

  const mime = (mimeType || '').toLowerCase();
  if (mime.includes('ogg') || mime.includes('opus')) return '.ogg';
  if (mime.includes('mp4') || mime.includes('m4a') || mime.includes('aac')) return '.m4a';
  if (mime.includes('mpeg') || mime.includes('mp3')) return '.mp3';
  if (mime.includes('wav')) return '.wav';
  if (mime.includes('webm')) return '.webm';
  return '.audio';
}

function runSubprocessWithTimeout(
  command: string,
  args: string[],
  timeoutMs: number
): Promise<{ ok: boolean; code: number | null; stdout: string; stderr: string; enoent: boolean }> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let enoent = false;

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch {
      resolve({ ok: false, code: null, stdout: '', stderr: '', enoent: true });
      return;
    }

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill('SIGKILL');
      } catch {}
      resolve({ ok: false, code: null, stdout, stderr: 'timeout', enoent: false });
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < 32_768) stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 16_384) stderr += chunk.toString('utf8');
    });

    child.on('error', (err: NodeJS.ErrnoException) => {
      if (err?.code === 'ENOENT') enoent = true;
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, code: null, stdout, stderr: err?.message || '', enoent });
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: code === 0, code, stdout, stderr, enoent });
    });
  });
}

async function trimAudioSnippetIfPossible(
  inputPath: string,
  outputPath: string
): Promise<string> {
  const res = await runSubprocessWithTimeout(
    'ffmpeg',
    [
      '-y',
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-t',
      '12',
      '-i',
      inputPath,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '22050',
      '-b:a',
      '64k',
      outputPath,
    ],
    FFMPEG_TRIM_TIMEOUT_MS
  );

  if (res.ok) {
    try {
      const stat = await fs.promises.stat(outputPath);
      if (stat.size > 512) {
        return outputPath;
      }
    } catch {}
  }

  return inputPath;
}

async function recognizeViaAudd(
  filePath: string,
  apiKey: string
): Promise<RecognizeResult | null> {
  const fileBuf = await fs.promises.readFile(filePath);
  const form = new FormData();
  form.append('api_token', apiKey);
  form.append('return', 'apple_music,spotify');
  form.append(
    'file',
    new Blob([fileBuf], { type: 'audio/mpeg' }),
    path.basename(filePath)
  );

  const res = await fetch('https://api.audd.io/', {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(RECOGNIZE_TIMEOUT_MS),
  });
  if (!res.ok) return null;

  const data = (await res.json()) as {
    status?: string;
    result?: {
      title?: string;
      artist?: string;
      album?: string;
      spotify?: { album?: { images?: Array<{ url?: string }> } };
      apple_music?: { artwork?: { url?: string } };
    } | null;
  };

  if (data?.status === 'success' && data.result?.title) {
    const spotifyCover = data.result.spotify?.album?.images?.[0]?.url;
    const appleArtworkRaw = data.result.apple_music?.artwork?.url;
    const appleCover = appleArtworkRaw
      ? appleArtworkRaw.replace('{w}', '500').replace('{h}', '500')
      : undefined;

    return {
      matched: true,
      engine: 'audd',
      title: String(data.result.title).trim(),
      artist: String(data.result.artist || 'Unknown Artist').trim(),
      album: data.result.album ? String(data.result.album).trim() : undefined,
      coverUrl: spotifyCover || appleCover,
    };
  }

  return { matched: false, reason: 'not_found' };
}

function resolvePythonBinaries(): string[] {
  const candidates: string[] = [];
  if (fs.existsSync('/opt/ytdlp/bin/python3')) {
    candidates.push('/opt/ytdlp/bin/python3');
  }
  candidates.push('python3', 'python');
  return candidates;
}

async function recognizeViaShazamio(filePath: string): Promise<RecognizeResult> {
  const scriptPath = path.join(process.cwd(), 'scripts', 'recognize_audio.py');
  if (!fs.existsSync(scriptPath)) {
    return { matched: false, reason: 'engine_unavailable' };
  }

  for (const bin of resolvePythonBinaries()) {
    const res = await runSubprocessWithTimeout(
      bin,
      [scriptPath, filePath],
      RECOGNIZE_TIMEOUT_MS
    );

    if (res.enoent) continue;

    const lines = res.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const lastLine = lines[lines.length - 1];
    if (lastLine) {
      try {
        const parsed = JSON.parse(lastLine) as {
          matched?: boolean;
          title?: string;
          artist?: string;
          album?: string;
          coverUrl?: string;
          reason?: string;
        };
        if (parsed.matched && parsed.title) {
          return {
            matched: true,
            engine: 'shazamio',
            title: String(parsed.title).trim(),
            artist: String(parsed.artist || 'Unknown Artist').trim(),
            album: parsed.album ? String(parsed.album).trim() : undefined,
            coverUrl: parsed.coverUrl ? String(parsed.coverUrl).trim() : undefined,
          };
        }
        if (parsed.reason === 'engine_unavailable') {
          return { matched: false, reason: 'engine_unavailable' };
        }
        return { matched: false, reason: 'not_found' };
      } catch {
        return { matched: false, reason: 'not_found' };
      }
    }

    return { matched: false, reason: 'engine_unavailable' };
  }

  return { matched: false, reason: 'engine_unavailable' };
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function POST(req: NextRequest) {
  const blocked = guardApiRequest(req, 'recognize', RATE_LIMITS.recognize);
  if (blocked) return blocked;

  const contentLengthHeader = Number(req.headers.get('content-length') || 0);
  if (Number.isFinite(contentLengthHeader) && contentLengthHeader > MAX_FORM_CONTENT_LENGTH) {
    return corsJson(
      { matched: false, reason: 'invalid_input', error: 'Audio snippet exceeds 2.5 MB limit.' },
      { status: 413, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  // Strict single-process concurrency guard for 1 GB RAM Oracle VPS
  const currentActive = globalRecognizeLock.__monolithRecognizeActive ?? 0;
  if (currentActive >= 1) {
    return corsJson(
      { matched: false, reason: 'busy' } satisfies RecognizeMiss,
      { status: 200, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  globalRecognizeLock.__monolithRecognizeActive = currentActive + 1;

  const token = crypto.randomUUID();
  const tempFiles: string[] = [];

  try {
    let formData: FormData;
    try {
      formData = await req.formData();
    } catch {
      return corsJson(
        { matched: false, reason: 'invalid_input', error: 'Expected multipart/form-data with audio field.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
        req
      );
    }

    const rawAudio = formData.get('audio');
    if (!rawAudio || typeof rawAudio === 'string') {
      return corsJson(
        { matched: false, reason: 'invalid_input', error: 'Missing audio file.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
        req
      );
    }

    const audioFile = rawAudio as File;
    if (audioFile.size <= 0) {
      return corsJson(
        { matched: false, reason: 'invalid_input', error: 'Audio file is empty.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
        req
      );
    }

    if (audioFile.size > MAX_AUDIO_BYTES) {
      return corsJson(
        { matched: false, reason: 'invalid_input', error: 'Audio snippet exceeds 2.5 MB limit.' },
        { status: 413, headers: { 'Cache-Control': 'no-store' } },
        req
      );
    }

    const ext = sanitizeAudioExtension(audioFile.name || '', audioFile.type || '');
    const rawPath = path.join(os.tmpdir(), `monolith-rec-${token}${ext}`);
    const trimmedPath = path.join(os.tmpdir(), `monolith-rec-${token}-12s.mp3`);
    tempFiles.push(rawPath, trimmedPath);

    const buf = Buffer.from(await audioFile.arrayBuffer());
    await fs.promises.writeFile(rawPath, buf);

    const preparedPath = await trimAudioSnippetIfPossible(rawPath, trimmedPath);

    const auddKey = (process.env.AUDD_API_KEY || '').trim();
    if (auddKey) {
      try {
        const auddResult = await recognizeViaAudd(preparedPath, auddKey);
        if (auddResult?.matched) {
          return corsJson(auddResult, { status: 200, headers: { 'Cache-Control': 'no-store' } }, req);
        }
        // If AudD found nothing, still fall through to free shazamio if available; if unavailable return not_found
        const shazamFallback = await recognizeViaShazamio(preparedPath);
        if (shazamFallback.matched) {
          return corsJson(
            shazamFallback,
            { status: 200, headers: { 'Cache-Control': 'no-store' } },
            req
          );
        }
        return corsJson(
          { matched: false, reason: 'not_found' } satisfies RecognizeMiss,
          { status: 200, headers: { 'Cache-Control': 'no-store' } },
          req
        );
      } catch {
        // Fall back to shazamio on AudD network errors
      }
    }

    const shazamResult = await recognizeViaShazamio(preparedPath);
    return corsJson(shazamResult, { status: 200, headers: { 'Cache-Control': 'no-store' } }, req);
  } catch {
    return corsJson(
      { matched: false, reason: 'not_found' } satisfies RecognizeMiss,
      { status: 200, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  } finally {
    globalRecognizeLock.__monolithRecognizeActive = Math.max(
      0,
      (globalRecognizeLock.__monolithRecognizeActive ?? 1) - 1
    );
    await Promise.allSettled(
      tempFiles.map(async (f) => {
        try {
          await fs.promises.unlink(f);
        } catch {}
      })
    );
  }
}
