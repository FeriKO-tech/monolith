import { describe, expect, it, vi } from 'vitest';
import {
  classifyNativeSpeechError,
  classifyVoiceTranscript,
  getSpeechRecognitionLocale,
  normalizeSttLanguageSelection,
  resolveNativeSpeechLocale,
  selectSpeakSttEngine,
  type SpeakEngineContext,
} from '@/lib/voiceSearchHeuristic';
import {
  buildCloudflareWhisperPayload,
  CLOUDFLARE_WHISPER_MODEL,
  tryCloudflareWhisperTranscribe,
} from '@/lib/sttProviders';
import {
  buildGroqWhisperFormData,
  GROQ_WHISPER_ENDPOINT,
  GROQ_WHISPER_MODEL,
  transcribeAudioWithGroqWhisper,
} from '@/lib/groqTranscribe';

function makeContext(overrides: Partial<SpeakEngineContext> = {}): SpeakEngineContext {
  return {
    hasNativeCapacitorSpeech: false,
    nativeCapacitorFailed: false,
    isNativeShell: false,
    hasWebSpeechApi: false,
    webSpeechBroken: false,
    preference: 'on_device',
    deviceMemoryGb: 8,
    isMobileDevice: false,
    browserWhisperFailed: false,
    ...overrides,
  };
}

describe('STT routing priority matrix and locale mapping', () => {
  it('follows deterministic priority: Native Capacitor -> Web Speech -> Browser Whisper -> Server', () => {
    // 1. Native Capacitor wins over Web Speech and even server preference unless it failed
    expect(
      selectSpeakSttEngine(
        makeContext({
          hasNativeCapacitorSpeech: true,
          hasWebSpeechApi: true,
          preference: 'server',
        })
      )
    ).toBe('native_capacitor');

    // If Native Capacitor failed, falls through to next viable engine
    expect(
      selectSpeakSttEngine(
        makeContext({
          hasNativeCapacitorSpeech: true,
          nativeCapacitorFailed: true,
          isNativeShell: true,
          deviceMemoryGb: 4,
        })
      )
    ).toBe('browser_whisper');

    // 2. Web Speech API on standard desktop/mobile browser
    expect(
      selectSpeakSttEngine(
        makeContext({
          hasWebSpeechApi: true,
          isNativeShell: false,
          webSpeechBroken: false,
        })
      )
    ).toBe('web_speech');

    // Native shells (Electron/Capacitor) bypass unreliable Web Speech -> Browser Whisper
    expect(
      selectSpeakSttEngine(
        makeContext({
          hasWebSpeechApi: true,
          isNativeShell: true,
          deviceMemoryGb: 8,
        })
      )
    ).toBe('browser_whisper');

    // Broken Web Speech -> Browser Whisper when RAM > 3 GB
    expect(
      selectSpeakSttEngine(
        makeContext({
          hasWebSpeechApi: true,
          webSpeechBroken: true,
          deviceMemoryGb: 4,
        })
      )
    ).toBe('browser_whisper');

    // 3. RAM guard: deviceMemory <= 3 GB routes directly to Server STT
    expect(selectSpeakSttEngine(makeContext({ deviceMemoryGb: 3 }))).toBe('server_stt');
    expect(selectSpeakSttEngine(makeContext({ deviceMemoryGb: 2 }))).toBe('server_stt');
    expect(selectSpeakSttEngine(makeContext({ deviceMemoryGb: 3.5 }))).toBe('browser_whisper');

    // Unknown deviceMemory: desktop allows browser Whisper, mobile uses server STT
    expect(
      selectSpeakSttEngine(makeContext({ deviceMemoryGb: undefined, isMobileDevice: false }))
    ).toBe('browser_whisper');
    expect(
      selectSpeakSttEngine(makeContext({ deviceMemoryGb: null, isMobileDevice: true }))
    ).toBe('server_stt');

    // Explicit user server preference or failed browser Whisper -> Server STT
    expect(selectSpeakSttEngine(makeContext({ preference: 'server', hasWebSpeechApi: true }))).toBe(
      'server_stt'
    );
    expect(selectSpeakSttEngine(makeContext({ browserWhisperFailed: true }))).toBe('server_stt');
  });

  it('maps explicit and auto locales to exact BCP-47 tags', () => {
    expect(getSpeechRecognitionLocale('ru')).toBe('ru-RU');
    expect(getSpeechRecognitionLocale('uk')).toBe('uk-UA');
    expect(getSpeechRecognitionLocale('ua-UA')).toBe('uk-UA');
    expect(getSpeechRecognitionLocale('en-GB')).toBe('en-US');

    expect(normalizeSttLanguageSelection('auto')).toBe('auto');
    expect(normalizeSttLanguageSelection('ua')).toBe('uk');
    expect(normalizeSttLanguageSelection('de-DE')).toBe('auto');

    expect(resolveNativeSpeechLocale('ru', 'en', 'en-US')).toBe('ru-RU');
    expect(resolveNativeSpeechLocale('uk', 'ru', 'en-US')).toBe('uk-UA');
    expect(resolveNativeSpeechLocale('en', 'ru', 'ru-RU')).toBe('en-US');
    expect(resolveNativeSpeechLocale('auto', 'uk', 'en-US')).toBe('uk-UA');
    expect(resolveNativeSpeechLocale('auto', 'de', 'en-GB')).toBe('en-US');
    expect(resolveNativeSpeechLocale('auto', 'fr', 'ja-JP')).toBe('ru-RU');
  });

  it('routes spoken voice transcripts and classifies Web Speech errors accurately', () => {
    expect(classifyVoiceTranscript('включи Пошлая Молли Контракт')).toEqual({
      mode: 'search',
      normalizedQuery: 'Пошлая Молли Контракт',
      wordCount: 3,
      reason: 'short_query',
    });

    expect(classifyVoiceTranscript('по тексту мне так хочется вернуться обратно домой')).toMatchObject({
      mode: 'lyrics',
      reason: 'explicit_lyric_cue',
    });

    expect(classifyVoiceTranscript('i always knew that you would know')).toMatchObject({
      mode: 'lyrics',
      wordCount: 7,
      reason: 'long_lyric_phrase',
    });

    expect(classifyNativeSpeechError('network')).toEqual({
      action: 'fallback_server',
      markNativeBroken: true,
    });
    expect(classifyNativeSpeechError('service-not-allowed')).toEqual({
      action: 'fallback_server',
      markNativeBroken: true,
    });
    expect(classifyNativeSpeechError('not-allowed')).toEqual({
      action: 'permission_denied',
      markNativeBroken: false,
    });
    expect(classifyNativeSpeechError('aborted')).toEqual({
      action: 'ignore',
      markNativeBroken: false,
    });
  });
});

describe('Cloudflare & Groq Whisper providers', () => {
  const sampleBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46]);

  it('builds Cloudflare payload omitting language on auto and setting it when explicit', () => {
    const autoPayload = buildCloudflareWhisperPayload(sampleBytes, 'auto');
    expect(autoPayload).toEqual({
      audio: Buffer.from(sampleBytes).toString('base64'),
      task: 'transcribe',
    });
    expect('language' in autoPayload).toBe(false);

    const ruPayload = buildCloudflareWhisperPayload(sampleBytes, 'ru');
    expect(ruPayload.language).toBe('ru');
  });

  it('falls back softly on Cloudflare 401/429 without leaking accountId or API token', async () => {
    const secretAccount = 'cf-account-secret-99999';
    const secretToken = 'cf-token-super-secret-xyz';

    // Skips network call when credentials are missing
    const unusedFetch = vi.fn();
    expect(
      await tryCloudflareWhisperTranscribe(sampleBytes, 'auto', '', secretToken, undefined, {
        fetchImpl: unusedFetch as unknown as typeof fetch,
      })
    ).toBeNull();
    expect(unusedFetch).not.toHaveBeenCalled();

    for (const status of [401, 429]) {
      const warnings: string[] = [];
      const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        expect(String(url)).toContain(CLOUDFLARE_WHISPER_MODEL);
        expect((init?.headers as Record<string, string>)?.Authorization).toBe(
          `Bearer ${secretToken}`
        );
        return new Response('unauthorized or rate limited', { status });
      });

      const res = await tryCloudflareWhisperTranscribe(
        sampleBytes,
        'auto',
        secretAccount,
        secretToken,
        undefined,
        {
          fetchImpl: mockFetch as unknown as typeof fetch,
          onWarn: (msg) => warnings.push(msg),
        }
      );

      expect(res).toBeNull();
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(`HTTP ${status}`);
      expect(warnings[0]).not.toContain(secretToken);
      expect(warnings[0]).not.toContain(secretAccount);
    }

    // Successful transcription
    const okFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ success: true, result: { text: '  After   Dark  ' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
    );
    const okRes = await tryCloudflareWhisperTranscribe(
      sampleBytes,
      'en',
      secretAccount,
      secretToken,
      undefined,
      { fetchImpl: okFetch as unknown as typeof fetch }
    );
    expect(okRes).toEqual({ ok: true, text: 'After Dark', engine: 'cloudflare-whisper' });
  });

  it('builds Groq FormData accurately and falls back softly on 401/429 without leaking API key', async () => {
    const autoForm = buildGroqWhisperFormData(sampleBytes, 'clip.flac', true, 'auto');
    expect(autoForm.get('model')).toBe(GROQ_WHISPER_MODEL);
    expect(autoForm.get('response_format')).toBe('json');
    expect(autoForm.get('language')).toBeNull();
    const flacFile = autoForm.get('file') as File;
    expect(flacFile.type).toBe('audio/flac');

    const ukForm = buildGroqWhisperFormData(sampleBytes, 'clip.wav', false, 'uk');
    expect(ukForm.get('language')).toBe('uk');

    const secretGroqKey = 'gsk_super_secret_groq_token_12345';

    // Empty key skips network
    const skippedFetch = vi.fn();
    expect(
      await transcribeAudioWithGroqWhisper({
        fileBuf: sampleBytes,
        fileName: 'clip.flac',
        isFlac: true,
        lang: 'auto',
        apiKey: '   ',
        fetchImpl: skippedFetch as unknown as typeof fetch,
      })
    ).toBeNull();
    expect(skippedFetch).not.toHaveBeenCalled();

    for (const status of [401, 429]) {
      const warnings: string[] = [];
      const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        expect(String(url)).toBe(GROQ_WHISPER_ENDPOINT);
        expect((init?.headers as Record<string, string>)?.Authorization).toBe(
          `Bearer ${secretGroqKey}`
        );
        return new Response('error', { status });
      });

      const res = await transcribeAudioWithGroqWhisper({
        fileBuf: sampleBytes,
        fileName: 'clip.flac',
        isFlac: true,
        lang: 'auto',
        apiKey: secretGroqKey,
        fetchImpl: mockFetch as unknown as typeof fetch,
        onWarn: (msg) => warnings.push(msg),
      });

      expect(res).toBeNull();
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(`HTTP ${status}`);
      expect(warnings[0]).not.toContain(secretGroqKey);
    }

    const okFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ text: '  Пошлая Молли  ' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
    );
    const okRes = await transcribeAudioWithGroqWhisper({
      fileBuf: sampleBytes,
      fileName: 'clip.flac',
      isFlac: true,
      lang: 'ru',
      apiKey: secretGroqKey,
      fetchImpl: okFetch as unknown as typeof fetch,
    });
    expect(okRes).toEqual({ ok: true, text: 'Пошлая Молли', engine: 'groq-whisper' });
  });
});
