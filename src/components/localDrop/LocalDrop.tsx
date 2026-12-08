'use client';

import React, { useState, useRef, useEffect } from 'react';
import { motion } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  UploadCloud,
  FileAudio,
  Play,
  Pause,
  CheckCircle2,
  AlertCircle,
  Trash2,
  Sparkles,
  HardDriveDownload,
} from 'lucide-react';
import { useMonolithStore, TrackItem } from '@/lib/store';
import audioEngine from '@/lib/audioEngine';
import { importAudioFile } from '@/lib/audioImporter';
import { CoverArt } from '@/components/ui/CoverArt';
import { formatDuration } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n';
import { MonolitikHelpButton } from '@/components/onboarding/MonolitikHelpButton';

export const LocalDrop: React.FC = () => {
  const { t } = useTranslation();
  const {
    library,
    addToLibrary,
    addToQueue,
    queue,
    queueIndex,
    currentTrack,
    isPlaying,
    setIsPlaying,
    playTrack,
    deleteTrack,
  } = useMonolithStore(
    useShallow((s) => ({
      library: s.library,
      addToLibrary: s.addToLibrary,
      addToQueue: s.addToQueue,
      queue: s.queue,
      queueIndex: s.queueIndex,
      currentTrack: s.currentTrack,
      isPlaying: s.isPlaying,
      setIsPlaying: s.setIsPlaying,
      playTrack: s.playTrack,
      deleteTrack: s.deleteTrack,
    }))
  );

  const [isDragOver, setIsDragOver] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [statusKind, setStatusKind] = useState<'success' | 'error'>('success');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (statusTimerRef.current) {
        clearTimeout(statusTimerRef.current);
      }
    };
  }, []);

  // Local tracks filtered from library
  const localTracks = library.filter((t) => t.isLocal);

  const scheduleStatusClear = () => {
    if (statusTimerRef.current) {
      clearTimeout(statusTimerRef.current);
    }
    statusTimerRef.current = setTimeout(() => {
      setStatusMessage(null);
      statusTimerRef.current = null;
    }, 3500);
  };

  const processAudioFiles = async (files: FileList | File[]) => {
    if (statusTimerRef.current) {
      clearTimeout(statusTimerRef.current);
      statusTimerRef.current = null;
    }
    setProcessing(true);
    setStatusKind('success');
    setStatusMessage(t('localDrop.parsingStatus'));

    let importedCount = 0;

    try {
      if (!audioEngine.isInitialized) {
        await audioEngine.init();
      }

      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (!file.type.includes('audio') && !file.name.match(/\.(mp3|wav|ogg|flac|m4a)$/i)) {
          continue;
        }

        try {
          const newTrack = await importAudioFile(file);
          addToLibrary(newTrack);
          addToQueue(newTrack);
          importedCount += 1;
        } catch (err) {
          console.error(`Failed to import file: ${file.name}`, err);
        }
      }

      if (importedCount > 0) {
        setStatusKind('success');
        setStatusMessage(t('localDrop.mountedStatus'));
      } else {
        setStatusKind('error');
        setStatusMessage(t('localDrop.errorStatus'));
      }
      scheduleStatusClear();
    } catch (err) {
      console.error(err);
      setStatusKind('error');
      setStatusMessage(t('localDrop.errorStatus'));
      scheduleStatusClear();
    } finally {
      setProcessing(false);
    }
  };

  // Drag handlers
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);

    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      await processAudioFiles(e.dataTransfer.files);
    }
  };

  const handleFileInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      await processAudioFiles(e.target.files);
    }
    e.target.value = '';
  };

  const handlePlayLocal = async (track: TrackItem) => {
    const idx = localTracks.findIndex((t) => t.id === track.id);
    const isSameContextPrefix =
      idx >= 0 &&
      localTracks.length > 0 &&
      queueIndex === idx &&
      queue[idx]?.id === track.id &&
      queue.length >= localTracks.length &&
      localTracks.every((t, i) => queue[i]?.id === t.id);

    if (currentTrack?.id === track.id && isSameContextPrefix) {
      if (isPlaying) {
        audioEngine.pause();
        setIsPlaying(false);
      } else {
        if (!audioEngine.isInitialized) await audioEngine.init();
        await audioEngine.resume(track.buffer, useMonolithStore.getState().currentTime);
        setIsPlaying(true);
      }
    } else {
      playTrack(track, idx >= 0 ? idx : 0, localTracks.length > 0 ? localTracks : [track]);
    }
  };

  return (
    <div className="p-6 max-w-5xl mx-auto space-y-8 select-none">
      {/* Header Info */}
      <div>
        <div className="flex items-center gap-2 mb-1">
          <span className="p-1 rounded bg-white text-black font-bold text-xs">
            <HardDriveDownload className="w-3.5 h-3.5" />
          </span>
          <h2 className="font-display font-black text-2xl tracking-tight text-white">
            {t('localDrop.title')}
          </h2>
          <MonolitikHelpButton topicId="local-drop" />
        </div>
        <p className="text-xs text-white/50 max-w-xl">
          {t('localDrop.subtitle')}
        </p>
      </div>

      {/* Main Drag-and-Drop Zone */}
      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onClick={() => fileInputRef.current?.click()}
        className={`relative w-full h-72 rounded-3xl border-2 border-dashed flex flex-col items-center justify-center p-8 cursor-pointer transition-all ${
          isDragOver
            ? 'bg-white/[0.08] border-white scale-[1.01] shadow-2xl shadow-white/10'
            : 'bg-white/[0.015] border-white/[0.15] hover:border-white/[0.35] hover:bg-white/[0.03]'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".mp3,.wav,.ogg,.flac,audio/*"
          onClick={(e) => e.stopPropagation()}
          onChange={handleFileInputChange}
          className="hidden"
        />

        <div className="w-16 h-16 rounded-2xl bg-white/[0.06] border border-white/[0.1] flex items-center justify-center mb-4 text-white">
          <UploadCloud className="w-8 h-8 stroke-[1.5]" />
        </div>

        <h3 className="font-display font-bold text-lg text-white mb-1">
          {t('localDrop.dropHeading')}
        </h3>

        <p className="text-xs text-white/40 font-mono mb-4 text-center">
          {t('localDrop.formatsSupport')}
        </p>

        <button
          type="button"
          className="px-4 py-2 rounded-xl bg-white text-black font-semibold text-xs hover:bg-white/90 transition-all shadow-md"
        >
          {t('localDrop.browseBtn')}
        </button>

        {processing && (
          <div className="absolute inset-0 bg-black/80 backdrop-blur-md rounded-3xl flex flex-col items-center justify-center gap-3">
            <div className="w-8 h-8 border-2 border-white border-t-transparent rounded-full animate-spin" />
            <span className="font-mono text-xs text-white">
              {statusMessage || t('localDrop.processingStatus')}
            </span>
          </div>
        )}
      </div>

      {statusMessage && !processing && (
        <div
          className={`flex items-center gap-2 p-3 rounded-xl text-xs font-mono border ${
            statusKind === 'error'
              ? 'bg-rose-500/10 border-rose-500/35 text-rose-200'
              : 'bg-white/[0.05] border-white/[0.1] text-white'
          }`}
        >
          {statusKind === 'error' ? (
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-white drop-shadow-[0_0_6px_rgba(255,255,255,0.8)] shrink-0" />
          )}
          <span>{statusMessage}</span>
        </div>
      )}

      {/* Imported Local Files Master List */}
      <div className="space-y-3 pt-4 border-t border-white/[0.08]">
        <div className="flex items-center justify-between pb-2">
          <span className="font-mono text-xs uppercase tracking-wider text-white/60 font-semibold">
            {t('localDrop.listHeader', { count: localTracks.length })}
          </span>
          <span className="text-[10px] font-mono text-white/40">
            {t('localDrop.runtimeHint')}
          </span>
        </div>

        {localTracks.length === 0 ? (
          <div className="py-12 text-center text-xs text-white/30 font-mono border border-white/[0.04] rounded-2xl">
            {t('localDrop.emptyList')}
          </div>
        ) : (
          <div className="space-y-2">
            {localTracks.map((track) => {
              const isCurrent = currentTrack?.id === track.id;

              return (
                <div
                  key={track.id}
                  onClick={() => handlePlayLocal(track)}
                  className={`flex items-center justify-between p-3 rounded-xl cursor-pointer transition-colors duration-150 border ${
                    isCurrent
                      ? 'bg-white text-black border-white shadow-md'
                      : 'bg-white/[0.02] border-white/[0.06] hover:bg-white/[0.05] hover:border-white/[0.15] text-white'
                  }`}
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <CoverArt
                      seed={track.coverSeed}
                      coverUrl={track.coverUrl}
                      coverFallbacks={track.coverFallbacks}
                      size={42}
                      className="rounded-lg shrink-0"
                    />

                    <div className="min-w-0">
                      <div className="font-display text-sm font-semibold truncate">
                        {track.title}
                      </div>
                      <div
                        className={`text-xs font-mono ${
                          isCurrent ? 'text-black/70' : 'text-white/50'
                        }`}
                      >
                        {track.artist} • {track.sampleRate}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5">
                    <span
                      className={`font-mono text-xs ${
                        isCurrent ? 'text-black font-semibold' : 'text-white/60'
                      }`}
                    >
                      {formatDuration(track.duration)}
                    </span>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteTrack(track.id);
                      }}
                      className={`p-1.5 rounded-lg transition-colors ${
                        isCurrent
                          ? 'text-black/50 hover:text-black hover:bg-black/10'
                          : 'text-white/40 hover:text-white hover:bg-white/[0.08]'
                      }`}
                      title={t('localDrop.deleteTooltip')}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handlePlayLocal(track);
                      }}
                      className={`w-8 h-8 rounded-full flex items-center justify-center transition-transform ${
                        isCurrent
                          ? 'bg-black text-white'
                          : 'bg-white/10 hover:bg-white hover:text-black text-white'
                      }`}
                    >
                      {isCurrent && isPlaying ? (
                        <Pause className="w-3.5 h-3.5 fill-current" />
                      ) : (
                        <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

export default LocalDrop;
