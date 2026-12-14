'use client';

import React, { useCallback, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  ListMusic,
  ArrowUp,
  ArrowDown,
  X,
  Save,
  History,
  Check,
  Radio,
  Trash2,
  GripVertical,
  Sparkles,
} from 'lucide-react';
import { useMonolithStore, TrackItem } from '@/lib/store';
import { CoverArt } from '@/components/ui/CoverArt';
import { MiniEqualizer } from '@/components/ui/MiniEqualizer';
import { formatTime } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n';

interface QueueRowProps {
  track: TrackItem;
  idx: number;
  isFirst: boolean;
  isLast: boolean;
  isCurrent: boolean;
  isPlaying: boolean;
  isDropTarget: boolean;
  dragToReorderTitle: string;
  moveUpTitle: string;
  moveDownTitle: string;
  removeTitle: string;
  onPlay: (track: TrackItem, idx: number) => void;
  onMove: (from: number, to: number) => void;
  onRemove: (idx: number) => void;
  onDragStartRow: (idx: number, e: React.DragEvent<HTMLDivElement>) => void;
  onDragOverRow: (idx: number, e: React.DragEvent<HTMLDivElement>) => void;
  onDropRow: (idx: number, e: React.DragEvent<HTMLDivElement>) => void;
  onDragEndRow: () => void;
}

const QUEUE_ROW_STYLE: React.CSSProperties = {
  contain: 'layout style paint',
  contentVisibility: 'auto',
  containIntrinsicSize: 'auto 58px',
};

const QueueRow = React.memo<QueueRowProps>(
  ({
    track,
    idx,
    isFirst,
    isLast,
    isCurrent,
    isPlaying,
    isDropTarget,
    dragToReorderTitle,
    moveUpTitle,
    moveDownTitle,
    removeTitle,
    onPlay,
    onMove,
    onRemove,
    onDragStartRow,
    onDragOverRow,
    onDropRow,
    onDragEndRow,
  }) => {
    return (
      <div
        draggable
        style={QUEUE_ROW_STYLE}
        onDragStart={(e) => onDragStartRow(idx, e)}
        onDragOver={(e) => onDragOverRow(idx, e)}
        onDrop={(e) => onDropRow(idx, e)}
        onDragEnd={onDragEndRow}
        onClick={() => onPlay(track, idx)}
        className={`group flex items-center gap-2 p-2 rounded-[var(--radius-md)] border cursor-pointer transition-colors duration-150 ${
          isDropTarget
            ? 'border-[var(--accent)] bg-[var(--accent)]/10 scale-[1.01]'
            : isCurrent
            ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)] shadow-[var(--glow-shadow)]'
            : 'bg-white/[0.02] border-[var(--border-subtle)] hover:bg-white/[0.06] hover:border-[var(--border-active)] text-white'
        }`}
      >
        {/* Drag Handle */}
        <span
          className={`cursor-grab active:cursor-grabbing shrink-0 ${
            isCurrent ? 'opacity-65' : 'text-white/25 group-hover:text-white/60'
          }`}
          onClick={(e) => e.stopPropagation()}
          title={dragToReorderTitle}
        >
          <GripVertical className="w-3.5 h-3.5" />
        </span>

        {/* Cover */}
        <div className="relative shrink-0">
          <CoverArt
            seed={track.coverSeed}
            coverUrl={track.coverUrl}
            coverFallbacks={track.coverFallbacks}
            size={36}
            className="rounded-[var(--radius-sm)]"
          />
          {isCurrent && (
            <div className="absolute inset-0 bg-black/45 rounded-[var(--radius-sm)] flex items-center justify-center">
              <MiniEqualizer isPlaying={isPlaying} />
            </div>
          )}
        </div>

        {/* Title & Artist */}
        <div className="min-w-0 flex-1">
          <div className="text-xs font-semibold truncate">{track.title}</div>
          <div
            className={`text-[10px] truncate flex items-center gap-1.5 ${
              isCurrent ? 'opacity-75' : 'text-white/45'
            }`}
          >
            <span className="truncate">{track.artist}</span>
            {track.duration > 0 && (
              <span className="font-mono shrink-0">• {formatTime(track.duration)}</span>
            )}
          </div>
        </div>

        {/* Accessible Up / Down / Remove Controls */}
        <div
          className="flex items-center gap-0.5 shrink-0"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            disabled={isFirst}
            onClick={() => onMove(idx, idx - 1)}
            className={`p-1.5 rounded transition-colors disabled:opacity-20 ${
              isCurrent
                ? 'hover:bg-black/15'
                : 'text-white/45 hover:text-white hover:bg-white/[0.08]'
            }`}
            title={moveUpTitle}
            aria-label={moveUpTitle}
          >
            <ArrowUp className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={isLast}
            onClick={() => onMove(idx, idx + 1)}
            className={`p-1.5 rounded transition-colors disabled:opacity-20 ${
              isCurrent
                ? 'hover:bg-black/15'
                : 'text-white/45 hover:text-white hover:bg-white/[0.08]'
            }`}
            title={moveDownTitle}
            aria-label={moveDownTitle}
          >
            <ArrowDown className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onRemove(idx)}
            className={`p-1.5 rounded transition-colors ${
              isCurrent
                ? 'hover:bg-black/15'
                : 'text-white/45 hover:text-rose-300 hover:bg-white/[0.08]'
            }`}
            title={removeTitle}
            aria-label={removeTitle}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  }
);

QueueRow.displayName = 'QueueRow';

export interface QueuePanelProps {
  compact?: boolean;
}

export const QueuePanel: React.FC<QueuePanelProps> = ({ compact = false }) => {
  const {
    queue,
    queueIndex,
    history,
    currentTrackId,
    isPlaying,
    playTrack,
    removeFromQueue,
    moveInQueue,
    arrangeQueueByBpmFlow,
    clearQueue,
    saveQueueAsPlaylist,
    showPlaylistToast,
    autoRadio,
    toggleAutoRadio,
  } = useMonolithStore(
    useShallow((s) => ({
      queue: s.queue,
      queueIndex: s.queueIndex,
      history: s.history,
      currentTrackId: s.currentTrack?.id ?? null,
      isPlaying: s.isPlaying,
      playTrack: s.playTrack,
      removeFromQueue: s.removeFromQueue,
      moveInQueue: s.moveInQueue,
      arrangeQueueByBpmFlow: s.arrangeQueueByBpmFlow,
      clearQueue: s.clearQueue,
      saveQueueAsPlaylist: s.saveQueueAsPlaylist,
      showPlaylistToast: s.showPlaylistToast,
      autoRadio: s.autoRadio,
      toggleAutoRadio: s.toggleAutoRadio,
    }))
  );
  const { t } = useTranslation();

  const [saveName, setSaveName] = useState('');
  const [showSaveForm, setShowSaveForm] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  // Drag-and-drop state (kept in ref + minimal drop-target state so memoized rows stay hot)
  const dragIndexRef = useRef<number | null>(null);
  const [dropTargetIndex, setDropTargetIndex] = useState<number | null>(null);

  const handleSaveSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = saveName.trim();
    if (!cleanName || queue.length === 0) return;
    saveQueueAsPlaylist(cleanName);
    setSaveName('');
    setShowSaveForm(false);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 2000);
  };

  const upcomingCount = Math.max(0, queue.length - Math.max(0, queueIndex + 1));

  const handleArrangeBpmFlow = () => {
    if (upcomingCount < 3) return;
    const arranged = arrangeQueueByBpmFlow();
    if (arranged > 0) {
      showPlaylistToast(t('queue.bpmFlowToast', { count: arranged }));
    } else {
      showPlaylistToast(t('queue.bpmFlowNoData'));
    }
  };

  const handlePlayRow = useCallback(
    (track: TrackItem, idx: number) => {
      void playTrack(track, idx);
    },
    [playTrack]
  );

  const handleMoveRow = useCallback(
    (from: number, to: number) => {
      moveInQueue(from, to);
    },
    [moveInQueue]
  );

  const handleRemoveRow = useCallback(
    (idx: number) => {
      removeFromQueue(idx);
    },
    [removeFromQueue]
  );

  const handleDragStartRow = useCallback((idx: number, e: React.DragEvent<HTMLDivElement>) => {
    dragIndexRef.current = idx;
    e.dataTransfer.effectAllowed = 'move';
    try {
      e.dataTransfer.setData('text/plain', String(idx));
    } catch {}
  }, []);

  const handleDragOverRow = useCallback((idx: number, e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDropTargetIndex((prev) => (prev === idx ? prev : idx));
  }, []);

  const handleDropRow = useCallback(
    (idx: number, e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      const from = dragIndexRef.current;
      if (from !== null && from !== idx) {
        moveInQueue(from, idx);
      }
      dragIndexRef.current = null;
      setDropTargetIndex(null);
    },
    [moveInQueue]
  );

  const handleDragEndRow = useCallback(() => {
    dragIndexRef.current = null;
    setDropTargetIndex(null);
  }, []);

  const dragToReorderTitle = t('queue.dragToReorder');
  const moveUpTitle = t('queue.moveUp');
  const moveDownTitle = t('queue.moveDown');
  const removeTitle = t('queue.removeFromQueue');

  return (
    <div className="flex flex-col h-full select-none">
      {/* Header Toolbar */}
      <div
        className={`${
          compact ? 'p-3 space-y-2.5' : 'p-3.5 sm:p-4 space-y-3'
        } border-b border-[var(--border-subtle)] shrink-0`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <ListMusic className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <h3 className="font-display font-bold text-sm text-white truncate">
              {t('queue.playQueue')}
            </h3>
            <span className="font-mono text-[11px] text-white/40 shrink-0">
              ({queue.length})
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            {upcomingCount >= 3 && (
              <button
                type="button"
                onClick={handleArrangeBpmFlow}
                className="flex items-center gap-1 px-2 py-1.5 min-h-[30px] rounded-[var(--radius-sm)] bg-[var(--accent)]/15 hover:bg-[var(--accent)] text-[var(--accent)] hover:text-[var(--accent-foreground)] border border-[var(--border-active)] text-[10px] font-mono font-semibold transition-colors shrink-0"
                title={t('queue.bpmFlowTooltip')}
              >
                <Sparkles className="w-3 h-3 shrink-0" />
                <span>{t('queue.bpmFlowBtn')}</span>
              </button>
            )}

            {queue.length > 0 && (
              <button
                type="button"
                onClick={() => setShowSaveForm((v) => !v)}
                className="flex items-center gap-1 px-2 py-1.5 min-h-[30px] rounded-[var(--radius-sm)] bg-[var(--surface-2)] hover:bg-white/[0.1] border border-[var(--border-subtle)] text-[10px] font-mono text-white/80 transition-colors shrink-0"
                title={t('queue.saveTooltip')}
              >
                {savedNotice ? (
                  <>
                    <Check className="w-3 h-3 text-[var(--accent)]" />
                    <span>{t('common.saved')}</span>
                  </>
                ) : (
                  <>
                    <Save className="w-3 h-3" />
                    <span>{t('common.save')}</span>
                  </>
                )}
              </button>
            )}

            {upcomingCount > 0 && (
              <button
                type="button"
                onClick={clearQueue}
                className="flex items-center gap-1 px-2 py-1.5 min-h-[30px] rounded-[var(--radius-sm)] bg-[var(--surface-2)] hover:bg-rose-500/20 border border-[var(--border-subtle)] hover:border-rose-400/40 text-[10px] font-mono text-white/60 hover:text-rose-200 transition-colors shrink-0"
                title={t('queue.clearTooltip')}
              >
                <Trash2 className="w-3 h-3" />
                <span>{t('common.clear')}</span>
              </button>
            )}
          </div>
        </div>

        {/* Save Queue Inline Form */}
        <AnimatePresence>
          {showSaveForm && (
            <motion.form
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              onSubmit={handleSaveSubmit}
              className="flex items-center gap-2 overflow-hidden min-w-0"
            >
              <input
                type="text"
                value={saveName}
                onChange={(e) => setSaveName(e.target.value)}
                placeholder={t('queue.playlistNamePlaceholder')}
                autoFocus
                className="min-w-0 flex-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs text-white placeholder-white/30 focus:outline-none font-mono"
              />
              <button
                type="submit"
                disabled={!saveName.trim()}
                className="px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold text-xs hover:opacity-90 disabled:opacity-40 shrink-0"
              >
                {t('common.save')}
              </button>
            </motion.form>
          )}
        </AnimatePresence>

        {/* Infinite Auto-Radio Toggle */}
        <div className="flex items-center justify-between px-2.5 py-2 rounded-[var(--radius-md)] bg-[var(--surface-2)] border border-[var(--border-subtle)]">
          <div className="flex items-center gap-2 min-w-0">
            <Radio
              className={`w-3.5 h-3.5 shrink-0 ${autoRadio ? 'text-[var(--accent)]' : 'text-white/40'}`}
            />
            <div className="min-w-0">
              <div className="text-[11px] font-semibold text-white truncate">
                {t('queue.autoRadioTitle')}
              </div>
              <div className="text-[9px] font-mono text-white/40 truncate">
                {t('queue.autoRadioDesc')}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={toggleAutoRadio}
            className={`w-9 h-5 rounded-full transition-colors p-0.5 shrink-0 ${
              autoRadio ? 'bg-[var(--accent)]' : 'bg-white/15'
            }`}
            aria-label={t('queue.autoRadioTitle')}
          >
            <div
              className={`w-4 h-4 rounded-full transition-transform ${
                autoRadio
                  ? 'translate-x-4 bg-[var(--accent-foreground)]'
                  : 'translate-x-0 bg-white'
              }`}
            />
          </button>
        </div>
      </div>

      {/* Scrollable Queue List */}
      <div
        className={`flex-1 overflow-y-auto overscroll-contain ${
          compact ? 'p-2.5 space-y-1.5' : 'p-3 space-y-1.5'
        }`}
      >
        {queue.length === 0 ? (
          <div className="py-12 text-center space-y-2">
            <ListMusic className="w-7 h-7 text-white/20 mx-auto" />
            <p className="text-xs font-mono text-white/40">
              {t('queue.emptyQueue')}
            </p>
          </div>
        ) : (
          queue.map((track, idx) => {
            const isCurrent = Boolean(
              currentTrackId && idx === queueIndex && track.id === currentTrackId
            );
            const isDropTarget =
              dropTargetIndex === idx && dragIndexRef.current !== null && dragIndexRef.current !== idx;

            return (
              <QueueRow
                key={`${track.id}-${idx}`}
                track={track}
                idx={idx}
                isFirst={idx === 0}
                isLast={idx === queue.length - 1}
                isCurrent={isCurrent}
                isPlaying={isCurrent ? isPlaying : false}
                isDropTarget={isDropTarget}
                dragToReorderTitle={dragToReorderTitle}
                moveUpTitle={moveUpTitle}
                moveDownTitle={moveDownTitle}
                removeTitle={removeTitle}
                onPlay={handlePlayRow}
                onMove={handleMoveRow}
                onRemove={handleRemoveRow}
                onDragStartRow={handleDragStartRow}
                onDragOverRow={handleDragOverRow}
                onDropRow={handleDropRow}
                onDragEndRow={handleDragEndRow}
              />
            );
          })
        )}

        {/* Collapsible History Drawer */}
        {history.length > 0 && (
          <div className="pt-3 mt-2 border-t border-[var(--border-subtle)]">
            <button
              type="button"
              onClick={() => setShowHistory((v) => !v)}
              className="w-full flex items-center justify-between px-2 py-1.5 text-[11px] font-mono text-white/50 hover:text-white transition-colors"
            >
              <span className="flex items-center gap-1.5">
                <History className="w-3.5 h-3.5" />
                <span>{t('queue.recentlyPlayed')} ({history.length})</span>
              </span>
              <span>{showHistory ? t('common.hide') : t('common.show')}</span>
            </button>

            <AnimatePresence>
              {showHistory && (
                <motion.div
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  exit={{ opacity: 0, height: 0 }}
                  className="space-y-1 pt-1 overflow-hidden"
                >
                  {history.slice(0, 15).map((item, idx) => (
                    <button
                      key={`hist-${item.id}-${idx}`}
                      type="button"
                      onClick={() => playTrack(item)}
                      className="w-full flex items-center gap-2.5 p-1.5 rounded-[var(--radius-sm)] hover:bg-white/[0.04] text-left transition-colors"
                    >
                      <CoverArt
                        seed={item.coverSeed}
                        coverUrl={item.coverUrl}
                        size={28}
                        className="rounded-[var(--radius-sm)] shrink-0 opacity-75"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-[11px] font-medium text-white/75 truncate">
                          {item.title}
                        </div>
                        <div className="text-[10px] text-white/40 truncate">{item.artist}</div>
                      </div>
                    </button>
                  ))}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        )}
      </div>
    </div>
  );
};

export default QueuePanel;
