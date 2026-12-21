import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import {
  normalizeSttLanguage,
  normalizeSttLanguageSelection,
  parseTranscribeApiResponse,
  type ParsedTranscribeResponse,
  type SttLanguage,
  type SttLanguageSelection,
} from '@/lib/voiceSearchHeuristic';
import { convertMonoPcm16WavToFlac } from '@/lib/wavToFlac';
import { transcribeAudioWithGroqWhisper } from '@/lib/groqTranscribe';
import { tryCloudflareWhisperTranscribe } from '@/lib/sttProviders';
import { observeSttTranscribeMs, recordSttProviderUsed } from '@/lib/observability/metrics';

const MAX_AUDIO_BYTES = 2 * 1024 * 1024; // 2 MB strict cap
const MAX_FORM_CONTENT_LENGTH = Math.floor(2.3 * 1024 * 1024);
const FFMPEG_CONVERT_TIMEOUT_MS = 12_000;
const STT_PROVIDER_TIMEOUT_MS = 15_000;

const globalSttLock = globalThis as typeof globalThis & {
  __monolithSttActive?: number;
};

function sanitizeAudioExtension(fileName: string, mimeType: string): string {
  const lowerName = (fileName || '').toLowerCase();
  const extMatch = lowerName.match(/\.(webm|ogg|opus|m4a|mp4|mp3|wav|flac|aac)$/);
  if (extMatch?.[1]) return `.${extMatch[1]}`;

  const mime = (mimeType || '').toLowerCase();
  if (mime.includes('webm')) return '.webm';
  if (mime.includes('ogg') || mime.includes('opus')) return '.ogg';
  if (mime.includes('mp4') || mime.includes('m4a') || mime.includes('aac')) return '.m4a';
  if (mime.includes('wav')) return '.wav';
  if (mime.includes('flac')) return '.flac';
  if (mime.includes('mpeg') || mime.includes('mp3')) return '.mp3';
  return '.audio';
}

function runSubprocessWithTimeout(
  command: string,
  args: string[],
  timeoutMs: number
): Promise<{
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
  enoent: boolean;
  timedOut: boolean;
}> {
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
      resolve({ ok: false, code: null, stdout: '', stderr: '', enoent: true, timedOut: false });
      return;
    }

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill('SIGKILL');
      } catch {}
      resolve({ ok: false, code: null, stdout, stderr: 'timeout', enoent: false, timedOut: true });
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
      resolve({
        ok: false,
        code: null,
        stdout,
        stderr: err?.message || '',
        enoent,
        timedOut: false,
      });
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: code === 0, code, stdout, stderr, enoent, timedOut: false });
    });
  });
}

async function convertTo16kMonoFlacIfPossible(
  inputPath: string,
  outputPath: string
): Promise<{ path: string; isFlac: boolean }> {
  const res = await runSubprocessWithTimeout(
    'ffmpeg',
    [
      '-y',
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-t',
      '10',
      '-i',
      inputPath,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-sample_fmt',
      's16',
      '-compression_level',
      '0',
      '-threads',
      '1',
      '-f',
      'flac',
      outputPath,
    ],
    FFMPEG_CONVERT_TIMEOUT_MS
  );

  if (res.ok) {
    try {
      const stat = await fs.promises.stat(outputPath);
      if (stat.size > 128) {
        return { path: outputPath, isFlac: true };
      }
    } catch {}
  }

  return {
    path: inputPath,
    isFlac: inputPath.toLowerCase().endsWith('.flac'),
  };
}

async function transcribeViaGroqWhisper(
  fileBuf: Buffer,
  filePath: string,
  lang: SttLanguageSelection,
  apiKey: string
): Promise<ParsedTranscribeResponse | null> {
  const isFlac = filePath.toLowerCase().endsWith('.flac');
  return transcribeAudioWithGroqWhisper({
    fileBuf,
    fileName: path.basename(filePath),
    isFlac,
    lang,
    apiKey,
    timeoutMs: STT_PROVIDER_TIMEOUT_MS,
  });
}

function resolvePythonBinaries(): string[] {
  const candidates: string[] = [];
  if (fs.existsSync('/opt/ytdlp/bin/python3')) {
    candidates.push('/opt/ytdlp/bin/python3');
  }
  candidates.push('python3', 'python');
  return candidates;
}

async function transcribeViaPythonHelper(
  filePath: string,
  lang: SttLanguageSelection,
  hintLang: SttLanguage
): Promise<ParsedTranscribeResponse> {
  const scriptPath = path.join(process.cwd(), 'scripts', 'transcribe_audio.py');
  if (!fs.existsSync(scriptPath)) {
    return { ok: false, reason: 'engine_unavailable' };
  }

  for (const bin of resolvePythonBinaries()) {
    const res = await runSubprocessWithTimeout(
      bin,
      [scriptPath, filePath, lang, hintLang],
      STT_PROVIDER_TIMEOUT_MS
    );

    if (res.enoent) continue;
    if (res.timedOut) {
      return { ok: false, reason: 'timeout' };
    }

    const lines = res.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const lastLine = lines[lines.length - 1];
    if (lastLine) {
      try {
        return parseTranscribeApiResponse(JSON.parse(lastLine));
      } catch {
        return { ok: false, reason: 'error' };
      }
    }

    return { ok: false, reason: 'engine_unavailable' };
  }

  return { ok: false, reason: 'engine_unavailable' };
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function POST(req: NextRequest) {
  const blocked = guardApiRequest(req, 'transcribe', RATE_LIMITS.transcribe);
  if (blocked) return blocked;

  const contentLengthHeader = Number(req.headers.get('content-length') || 0);
  if (Number.isFinite(contentLengthHeader) && contentLengthHeader > MAX_FORM_CONTENT_LENGTH) {
    return corsJson(
      { ok: false, reason: 'error', error: 'Audio clip exceeds 2 MB limit.' },
      { status: 413, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  // Strict single-process concurrency guard for 1 GB RAM Oracle VPS
  const currentActive = globalSttLock.__monolithSttActive ?? 0;
  if (currentActive >= 1) {
    return corsJson(
      { ok: false, reason: 'timeout' } satisfies ParsedTranscribeResponse,
      { status: 200, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  }

  globalSttLock.__monolithSttActive = currentActive + 1;

  const sttStartedAt = Date.now();
  const token = crypto.randomUUID();
  const tempFiles: string[] = [];

  try {
    let formData: FormData;
    try {
      formData = await req.formData();
    } catch {
      return corsJson(
        { ok: false, reason: 'error', error: 'Expected multipart/form-data with audio field.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
        req
      );
    }

    const rawAudio = formData.get('audio');
    if (!rawAudio || typeof rawAudio === 'string') {
      return corsJson(
        { ok: false, reason: 'error', error: 'Missing audio file.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
        req
      );
    }

    const audioFile = rawAudio as File;
    if (audioFile.size <= 0) {
      return corsJson(
        { ok: false, reason: 'empty' } satisfies ParsedTranscribeResponse,
        { status: 200, headers: { 'Cache-Control': 'no-store' } },
        req
      );
    }

    if (audioFile.size > MAX_AUDIO_BYTES) {
      return corsJson(
        { ok: false, reason: 'error', error: 'Audio clip exceeds 2 MB limit.' },
        { status: 413, headers: { 'Cache-Control': 'no-store' } },
        req
      );
    }

    const lang = normalizeSttLanguageSelection(
      typeof formData.get('lang') === 'string' ? (formData.get('lang') as string) : 'auto'
    );
    const rawHint =
      typeof formData.get('hintLang') === 'string'
        ? (formData.get('hintLang') as string)
        : req.headers.get('accept-language') || 'ru';
    const hintLang: SttLanguage = lang !== 'auto' ? lang : normalizeSttLanguage(rawHint);

    const ext = sanitizeAudioExtension(audioFile.name || '', audioFile.type || '');
    const rawPath = path.join(os.tmpdir(), `monolith-stt-${token}${ext}`);
    const flacPath = path.join(os.tmpdir(), `monolith-stt-${token}-16k.flac`);
    tempFiles.push(rawPath, flacPath);

    const buf = Buffer.from(await audioFile.arrayBuffer());

    let prepared: { path: string; isFlac: boolean; bytes?: Buffer };
    if (buf.length >= 4 && buf.toString('ascii', 0, 4) === 'fLaC') {
      await fs.promises.writeFile(flacPath, buf);
      prepared = { path: flacPath, isFlac: true, bytes: buf };
    } else {
      const fastFlac = convertMonoPcm16WavToFlac(buf, 10);
      if (fastFlac) {
        // Zero-ffmpeg fast path (~1 ms in pure Node.js for client-recorded 16 kHz mono WAV)
        await fs.promises.writeFile(flacPath, fastFlac.flac);
        prepared = { path: flacPath, isFlac: true, bytes: fastFlac.flac };
      } else {
        await fs.promises.writeFile(rawPath, buf);
        prepared = await convertTo16kMonoFlacIfPossible(rawPath, flacPath);
      }
    }

    const cfAccountId = (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
    const cfApiToken = (process.env.CLOUDFLARE_API_TOKEN || '').trim();
    const groqKey = (process.env.GROQ_API_KEY || '').trim();

    let preparedBuf: Buffer | null = null;
    if ((cfAccountId && cfApiToken) || groqKey) {
      preparedBuf =
        prepared.bytes ?? (await fs.promises.readFile(/*turbopackIgnore: true*/ prepared.path));
    }

    // Priority 1: Cloudflare Workers AI Whisper v3 Turbo (free daily tier, 0 MB RAM on Oracle VPS)
    if (cfAccountId && cfApiToken && preparedBuf) {
      try {
        const cfResult = await tryCloudflareWhisperTranscribe(
          preparedBuf,
          lang,
          cfAccountId,
          cfApiToken
        );
        if (cfResult?.ok || cfResult?.reason === 'empty') {
          recordSttProviderUsed('cloudflare');
          observeSttTranscribeMs(Date.now() - sttStartedAt);
          return corsJson(cfResult, { status: 200, headers: { 'Cache-Control': 'no-store' } }, req);
        }
      } catch {
        // Fall through cleanly to Groq Whisper
      }
    }

    // Priority 2: Groq Whisper API (0 MB RAM on Oracle VPS, best RU/UK/EN accuracy)
    if (groqKey && preparedBuf) {
      try {
        const groqResult = await transcribeViaGroqWhisper(
          preparedBuf,
          prepared.path,
          lang,
          groqKey
        );
        if (groqResult?.ok || groqResult?.reason === 'empty') {
          recordSttProviderUsed('groq');
          observeSttTranscribeMs(Date.now() - sttStartedAt);
          return corsJson(groqResult, { status: 200, headers: { 'Cache-Control': 'no-store' } }, req);
        }
      } catch {
        // Fall through to free SpeechRecognition helper on Groq timeout/error
      }
    }

    // Priority 3: Free Python SpeechRecognition helper (no PyAudio, no flac CLI needed)
    const pyResult = await transcribeViaPythonHelper(prepared.path, lang, hintLang);
    recordSttProviderUsed('python');
    observeSttTranscribeMs(Date.now() - sttStartedAt);
    return corsJson(pyResult, { status: 200, headers: { 'Cache-Control': 'no-store' } }, req);
  } catch {
    return corsJson(
      { ok: false, reason: 'error' } satisfies ParsedTranscribeResponse,
      { status: 200, headers: { 'Cache-Control': 'no-store' } },
      req
    );
  } finally {
    globalSttLock.__monolithSttActive = Math.max(
      0,
      (globalSttLock.__monolithSttActive ?? 1) - 1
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
