# ADR 003: Zero-Cost Tiered Speech-to-Text Architecture

- Status: Accepted
- Scope: `src/lib/voiceSearchHeuristic.ts`, `src/lib/nativeSpeech.ts`, `src/lib/browserWhisper.ts`, `src/components/discover/VoiceSearchModal.tsx`, `src/app/api/music/transcribe/route.ts`, `src/lib/sttProviders.ts`, `src/lib/groqTranscribe.ts`, `scripts/transcribe_audio.py`

## Context

Voice search accepts short artist/track queries (1-4 words -> unified search) or spoken lyric lines (5+ words or explicit cues -> search by lyrics) in Russian, Ukrainian, and English. Relying on a single browser or server STT engine failed across supported clients:

1. Browser Web Speech API fails with `network` or `service-not-allowed` in Brave, Opera, Firefox, Windows Electron, and Android WebView.
2. Hosting local Whisper or Vosk models on the Oracle VPS is not viable within the 1 GB RAM / 1/8 OCPU budget.
3. Routing all speech traffic to paid cloud STT APIs violates zero-cost scaling, while eagerly bundling ONNX Runtime Web would inflate the initial JS payload for users who never open voice search.

## Decision

Implement a deterministic 4-tier client-first STT cascade (`selectSpeakSttEngine` in `src/lib/voiceSearchHeuristic.ts`):

### Tier 1: Native Capacitor STT (`src/lib/nativeSpeech.ts`)
- On Android and iOS builds that bundle `@capgo/capacitor-speech-recognition` (verified at runtime via `Capacitor.isPluginAvailable('SpeechRecognition')`), invoke OS speech recognition with `useOnDeviceRecognition: true` when supported.
- Zero extra model downloads and zero server traffic; older APKs without the plugin fall through cleanly.

### Tier 2: Browser Web Speech API
- Primary path in web browsers outside native shells (Chrome, Safari, Edge).
- `classifyNativeSpeechError` flags `network` and `service-not-allowed` errors so unsupported or blocked browsers immediately drop to Tier 3 or Tier 4.

### Tier 3: Lazy On-Device Browser Whisper (`src/lib/browserWhisper.ts`)
- Fallback for Brave, Opera, Firefox, and Windows Electron via dynamic `import('@huggingface/transformers')` inside `loadWhisperPipeline`, keeping ONNX Runtime Web and model weights completely out of the initial JS bundle.
- Downloads multilingual `onnx-community/whisper-tiny` (~45 MB q8) or `whisper-base` (~80 MB q8) on demand into Cache API, preferring WebGPU with automatic fallback to WASM on init or shader errors.
- Gated on `deviceMemory > 3 GB` (or desktop when `deviceMemory` is not exposed) to protect low-RAM phones.

### Tier 4: Lightweight Server Fallback (`src/app/api/music/transcribe/route.ts`)
- Handles low-RAM mobile browsers, failed client engines, or explicit server preference.
- Enforces a 2 MB clip limit (`MAX_AUDIO_BYTES`), a single-process concurrency guard (`__monolithSttActive`), pure-JS WAV-to-FLAC encoding (`src/lib/wavToFlac.ts`), and cascades Cloudflare Workers AI (`@cf/openai/whisper-large-v3-turbo`, 8s timeout, `src/lib/sttProviders.ts`) -> Groq Whisper (`whisper-large-v3-turbo`, 15s timeout, `src/lib/groqTranscribe.ts`) -> free Python `SpeechRecognition` (`scripts/transcribe_audio.py`).

## Consequences

- **Positive**: Most voice searches run on-device with zero VPS CPU/RAM usage and zero API cost; the initial web bundle pays no ML runtime penalty; mixed RU/UK/EN artist and lyric queries route accurately via `classifyVoiceTranscript`.
- **Negative**: First-time Browser Whisper users wait for a one-time 45-80 MB download from Hugging Face CDN before local transcription runs.
- **Operational note**: Server Tier 4 processes at most one request at a time and deletes temporary audio files in `finally` to protect VPS memory and `/tmp` disk space.
- **Verification**: Engine selection, query routing, and provider payload builders are unit-tested in `tests/voice/sttRouting.test.ts` and `tests/voice/wavToFlac.test.ts`.
