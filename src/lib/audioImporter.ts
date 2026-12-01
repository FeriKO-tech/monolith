// MONOLITH — Audio File Importer with ID3 Parsing & IndexedDB Vault Storage
'use client';

import audioEngine from './audioEngine';
import { detectBpmFromAudioBuffer, setCachedBpm } from './bpmDetector';
import { generateWaveformPeaks } from './demoTrackGenerator';
import { saveLocalTrack, StoredLocalTrack } from './storage';
import type { TrackItem } from './store';

function blobToDataURL(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Failed to convert blob to data URL'));
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

/**
 * Universal importer for local audio files (.mp3, .wav, .flac, .ogg, .m4a).
 * Extracts real ID3 tags and embedded album covers via music-metadata,
 * computes 120-peak waveform via Web Audio, and commits to IndexedDB.
 */
export async function importAudioFile(file: File): Promise<TrackItem> {
  let title = '';
  let artist = 'LOCAL IMPORT';
  let album = 'Vault Master';
  let genre = 'Master';
  let bpm = 0;
  let coverUrl: string | undefined = undefined;

  // 1. Try parsing real ID3 tags and embedded album artwork (lazy-loaded)
  try {
    const { parseBlob } = await import('music-metadata');
    const metadata = await parseBlob(file);
    if (metadata.common) {
      if (metadata.common.title) title = metadata.common.title.trim();
      if (metadata.common.artist) artist = metadata.common.artist.trim();
      if (metadata.common.album) album = metadata.common.album.trim();
      if (metadata.common.genre && metadata.common.genre.length > 0) {
        genre = metadata.common.genre[0].trim();
      }
      if (metadata.common.bpm) bpm = Math.round(metadata.common.bpm);

      // Embedded cover art (APIC/ID3v2 or FLAC picture)
      if (metadata.common.picture && metadata.common.picture.length > 0) {
        const pic = metadata.common.picture[0];
        const picBlob = new Blob([pic.data as BlobPart], { type: pic.format });
        coverUrl = await blobToDataURL(picBlob);
      }
    }
  } catch (err) {
    console.warn('ID3 metadata extraction fallback for file:', file.name, err);
  }

  // 2. Safe Fallback for title from filename
  if (!title) {
    title = file.name
      .replace(/\.[^/.]+$/, '')
      .replace(/^[0-9\s._-]+/, '')
      .trim()
      .toUpperCase();
    if (!title) title = 'UNTITLED AUDIO';
  }

  // 3. Decode audio buffer using Web Audio Engine & compute waveform / real BPM
  const arrayBuffer = await file.arrayBuffer();
  const audioBuffer = await audioEngine.decodeAudioData(arrayBuffer.slice(0));
  const waveform = generateWaveformPeaks(audioBuffer, 120);
  const id = `local-vault-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const seed = Math.floor(Math.random() * 99999);

  if (!bpm || bpm <= 0) {
    bpm = (await detectBpmFromAudioBuffer(audioBuffer)) || 0;
  }
  if (bpm > 0) {
    bpm = setCachedBpm(id, bpm) || bpm;
  }

  const extMatch = file.name.match(/\.([a-z0-9]+)$/i);
  const extLabel = extMatch ? extMatch[1].toUpperCase() : 'AUDIO';
  const sizeMB = `${(file.size / (1024 * 1024)).toFixed(1)} MB`;

  // 4. Save to IndexedDB
  const storedTrack: StoredLocalTrack = {
    id,
    title,
    artist,
    album,
    genre,
    bpm,
    duration: audioBuffer.duration,
    mood: {
      x: Math.round(((Math.random() * 1.6) - 0.8) * 100) / 100,
      y: Math.round(((Math.random() * 1.6) - 0.8) * 100) / 100,
    },
    tags: ['chill', 'vault'],
    coverSeed: seed,
    coverUrl,
    waveform,
    bitrate: `${extLabel} • ${sizeMB}`,
    sampleRate: `${(audioBuffer.sampleRate / 1000).toFixed(1)} kHz`,
    fileBlob: file,
    addedAt: Date.now(),
  };

  await saveLocalTrack(storedTrack);

  // 5. Construct runtime TrackItem
  const trackItem: TrackItem = {
    id: storedTrack.id,
    title: storedTrack.title,
    artist: storedTrack.artist,
    album: storedTrack.album,
    genre: storedTrack.genre,
    bpm: storedTrack.bpm,
    duration: storedTrack.duration,
    mood: storedTrack.mood,
    tags: storedTrack.tags as any,
    coverSeed: storedTrack.coverSeed,
    coverUrl: storedTrack.coverUrl,
    waveform: storedTrack.waveform,
    buffer: audioBuffer,
    isLocal: true,
    hasStoredAudio: true,
    localFile: file,
    bitrate: storedTrack.bitrate,
    sampleRate: storedTrack.sampleRate,
  };

  return trackItem;
}
