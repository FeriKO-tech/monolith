import { describe, expect, it, vi } from 'vitest';
import {
  evaluateJamSkipVotes,
  generateReadableRoomCode,
  JAM_ACTIVE_THRESHOLD_MS,
  normalizeJamRoomCode,
} from '@/lib/jamEngine';
import { generateCollabPlaylistId } from '@/lib/collabPlaylists';

describe('social security helpers (crypto IDs and Jam vote-skip evaluation)', () => {
  it('generates 8-character cryptographic Jam room codes and accepts both legacy 4-char and new 8-char codes', () => {
    const generated = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const code = generateReadableRoomCode();
      expect(code).toMatch(/^MNL-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/);
      generated.add(code);
    }
    expect(generated.size).toBe(20);

    // Backward-compatible legacy 4-char codes + new 8-char codes
    expect(normalizeJamRoomCode('4k9a')).toBe('MNL-4K9A');
    expect(normalizeJamRoomCode('mnl-4k9a')).toBe('MNL-4K9A');
    expect(normalizeJamRoomCode('MNL-4K9A7B2C')).toBe('MNL-4K9A7B2C');
    expect(normalizeJamRoomCode('4k9a7b2c')).toBe('MNL-4K9A7B2C');
    expect(normalizeJamRoomCode('MNL-')).toBe('');
    expect(normalizeJamRoomCode('ab')).toBe('');
  });

  it('generates UUIDv4 collab playlist IDs via randomUUID and via getRandomValues fallback', () => {
    const uuidRe = /^cpl_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const id1 = generateCollabPlaylistId();
    const id2 = generateCollabPlaylistId();
    expect(id1).toMatch(uuidRe);
    expect(id2).toMatch(uuidRe);
    expect(id1).not.toBe(id2);

    // Verify crypto.getRandomValues fallback when randomUUID is unavailable
    const origCrypto = globalThis.crypto;
    vi.stubGlobal('crypto', {
      getRandomValues: origCrypto.getRandomValues.bind(origCrypto),
    });
    try {
      const fallbackId = generateCollabPlaylistId();
      expect(fallbackId).toMatch(uuidRe);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('evaluates Jam skipVotes threshold accurately and ignores stale participants or duplicates', () => {
    const now = 1_700_000_100_000;
    const baseRoom = {
      active: true,
      currentTrack: {
        id: 'yt-abc12345678',
        title: 'Song',
        artist: 'Artist',
        album: '',
        genre: 'Electronic',
        bpm: 120,
        duration: 180,
        mood: { x: 0.5, y: 0.5 },
        tags: ['electronic'],
        coverSeed: 42,
        source: 'youtube' as const,
        streamUrl: '/api/music/stream?provider=youtube&id=abc12345678',
        addedByUid: 'host',
        addedByName: 'Host',
        addedAt: now - 10_000,
      },
      participants: {
        host: { name: 'Host', joinedAt: now - 5000, lastSeenAt: now - 5000 },
        guest1: { name: 'Guest 1', joinedAt: now - 5000, lastSeenAt: now - 5000 },
        guest2: { name: 'Guest 2', joinedAt: now - 5000, lastSeenAt: now - 5000 },
        stale: {
          name: 'Stale',
          joinedAt: now - JAM_ACTIVE_THRESHOLD_MS - 10_000,
          lastSeenAt: now - JAM_ACTIVE_THRESHOLD_MS - 10_000,
        },
      },
    };

    // 3 active participants (stale excluded) -> threshold = max(2, ceil(3/2)) = 2
    const belowThreshold = evaluateJamSkipVotes(
      {
        ...baseRoom,
        skipVotes: { trackId: 'yt-abc12345678', uids: ['guest1', 'guest1', 'stale'] },
      },
      now,
      'host'
    );
    expect(belowThreshold.activeParticipantsCount).toBe(3);
    expect(belowThreshold.threshold).toBe(2);
    expect(belowThreshold.validVoteUids).toEqual(['guest1']);
    expect(belowThreshold.thresholdReached).toBe(false);

    const atThreshold = evaluateJamSkipVotes(
      {
        ...baseRoom,
        skipVotes: { trackId: 'yt-abc12345678', uids: ['guest1', 'guest2'] },
      },
      now,
      'host'
    );
    expect(atThreshold.validVoteUids).toEqual(['guest1', 'guest2']);
    expect(atThreshold.thresholdReached).toBe(true);

    // Votes for a different track do not trigger skip
    const mismatchedTrack = evaluateJamSkipVotes(
      {
        ...baseRoom,
        skipVotes: { trackId: 'yt-othertrack1', uids: ['guest1', 'guest2'] },
      },
      now,
      'host'
    );
    expect(mismatchedTrack.thresholdReached).toBe(false);
  });
});
