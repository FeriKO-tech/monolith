import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Firestore,
} from 'firebase/firestore';
import { evaluateJamSkipVotes, type JamRoomDoc } from '../../src/lib/jamEngine';

const PROJECT_ID = 'echolith-rules-test';
const RULES_PATH = path.resolve(process.cwd(), 'firestore.rules');

function parseEmulatorHostPort(): { host: string; port: number } {
  const raw = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').trim();
  const lastColon = raw.lastIndexOf(':');
  if (lastColon <= 0) {
    return { host: '127.0.0.1', port: 8080 };
  }
  const host = raw.slice(0, lastColon).replace(/^\[|\]$/g, '') || '127.0.0.1';
  const port = Number.parseInt(raw.slice(lastColon + 1), 10);
  return {
    host,
    port: Number.isFinite(port) && port > 0 ? port : 8080,
  };
}

function asDb(raw: unknown): Firestore {
  return raw as Firestore;
}

function makeTrack(index: number) {
  return {
    id: `yt-track${String(index).padStart(6, '0')}`,
    title: `Track ${index}`,
    artist: 'Artist',
    album: '',
    genre: 'Electronic',
    duration: 180,
    source: 'youtube',
    streamUrl: `/api/music/stream?provider=youtube&id=track${String(index).padStart(6, '0')}`,
    addedByUid: 'owner',
    addedByName: 'Owner',
    addedAt: 1_700_000_000_000,
  };
}

function makeTracks(count: number) {
  return Array.from({ length: count }, (_, i) => makeTrack(i + 1));
}

function buildJamRoomSeed(overrides: Record<string, unknown> = {}) {
  const now = 1_700_000_000_000;
  return {
    roomId: 'MNL-4K9A7B2C',
    hostUid: 'host',
    hostName: 'Host',
    createdAt: now,
    active: true,
    allowGuestControl: false,
    currentTrack: makeTrack(1),
    isPlaying: true,
    positionSec: 12,
    positionUpdatedAt: now,
    queue: [makeTrack(1), makeTrack(2)],
    participants: {
      host: { name: 'Host', joinedAt: now, lastSeenAt: now },
      member: { name: 'Member', joinedAt: now, lastSeenAt: now },
    },
    messages: [],
    lastReaction: null,
    skipVotes: null,
    updatedByClientId: 'jam-host-1',
    updatedAt: now,
    ...overrides,
  };
}

function buildCollabSeed(overrides: Record<string, unknown> = {}) {
  const now = 1_700_000_000_000;
  return {
    id: 'cpl_test_1',
    name: 'Shared Beats',
    description: 'Collab description',
    ownerUid: 'owner',
    ownerName: 'Owner',
    memberUids: ['owner', 'member'],
    memberNames: {
      owner: 'Owner',
      member: 'Member',
    },
    tracks: [makeTrack(1)],
    active: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('firestore.rules strict security model', () => {
  let testEnv: RulesTestEnvironment;

  beforeAll(async () => {
    const { host, port } = parseEmulatorHostPort();
    const rules = fs.readFileSync(RULES_PATH, 'utf8');
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: { host, port, rules },
    });
  });

  afterAll(async () => {
    if (testEnv) {
      await testEnv.cleanup();
    }
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
  });

  describe('publicProfiles', () => {
    beforeEach(async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const adminDb = asDb(ctx.firestore());
        await setDoc(doc(adminDb, 'publicProfiles', 'alice'), {
          uid: 'alice',
          displayName: 'Alice',
          friendCode: 'MNL-ALICE1',
          shareActivity: true,
          updatedAt: 1_700_000_000_000,
        });
      });
    });

    it('denies guest get and list', async () => {
      const guestDb = asDb(testEnv.unauthenticatedContext().firestore());
      await assertFails(getDoc(doc(guestDb, 'publicProfiles', 'alice')));
      await assertFails(getDocs(collection(guestDb, 'publicProfiles')));
    });

    it('allows signed-in get by uid but denies collection list and query', async () => {
      const bobDb = asDb(testEnv.authenticatedContext('bob').firestore());
      await assertSucceeds(getDoc(doc(bobDb, 'publicProfiles', 'alice')));
      await assertFails(getDocs(collection(bobDb, 'publicProfiles')));
      await assertFails(
        getDocs(query(collection(bobDb, 'publicProfiles'), where('friendCode', '==', 'MNL-ALICE1')))
      );
    });

    it('allows owner write and denies writing another user profile', async () => {
      const aliceDb = asDb(testEnv.authenticatedContext('alice').firestore());
      const bobDb = asDb(testEnv.authenticatedContext('bob').firestore());

      await assertSucceeds(
        setDoc(doc(aliceDb, 'publicProfiles', 'alice'), { displayName: 'Alice Updated' }, { merge: true })
      );
      await assertFails(
        setDoc(doc(bobDb, 'publicProfiles', 'alice'), { displayName: 'Hijacked' }, { merge: true })
      );
    });
  });

  describe('friendCodes', () => {
    beforeEach(async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const adminDb = asDb(ctx.firestore());
        await setDoc(doc(adminDb, 'friendCodes', 'MNL-ALICE1'), {
          uid: 'alice',
          updatedAt: 1_700_000_000_000,
        });
      });
    });

    it('denies guest access and denies listing friendCodes even when signed in', async () => {
      const guestDb = asDb(testEnv.unauthenticatedContext().firestore());
      const bobDb = asDb(testEnv.authenticatedContext('bob').firestore());

      await assertFails(getDoc(doc(guestDb, 'friendCodes', 'MNL-ALICE1')));
      await assertFails(getDocs(collection(guestDb, 'friendCodes')));
      await assertSucceeds(getDoc(doc(bobDb, 'friendCodes', 'MNL-ALICE1')));
      await assertFails(getDocs(collection(bobDb, 'friendCodes')));
    });

    it('allows creating/updating own code and denies overwriting or deleting another user code', async () => {
      const aliceDb = asDb(testEnv.authenticatedContext('alice').firestore());
      const bobDb = asDb(testEnv.authenticatedContext('bob').firestore());

      await assertSucceeds(
        setDoc(doc(bobDb, 'friendCodes', 'MNL-BOB123'), {
          uid: 'bob',
          updatedAt: 1_700_000_000_100,
        })
      );
      await assertSucceeds(
        setDoc(
          doc(aliceDb, 'friendCodes', 'MNL-ALICE1'),
          { uid: 'alice', updatedAt: 1_700_000_000_200 },
          { merge: true }
        )
      );

      // Bob cannot claim Alice's existing code or create a code pointing to Alice
      await assertFails(
        setDoc(doc(bobDb, 'friendCodes', 'MNL-ALICE1'), {
          uid: 'bob',
          updatedAt: 1_700_000_000_300,
        })
      );
      await assertFails(
        setDoc(doc(bobDb, 'friendCodes', 'MNL-FAKE99'), {
          uid: 'alice',
          updatedAt: 1_700_000_000_300,
        })
      );
      await assertFails(deleteDoc(doc(bobDb, 'friendCodes', 'MNL-ALICE1')));
      await assertSucceeds(deleteDoc(doc(aliceDb, 'friendCodes', 'MNL-ALICE1')));
    });
  });

  describe('jamRooms', () => {
    beforeEach(async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const adminDb = asDb(ctx.firestore());
        await setDoc(doc(adminDb, 'jamRooms', 'MNL-4K9A7B2C'), buildJamRoomSeed());
      });
    });

    it('denies list, enforces hostUid on create, blocks hostUid hijack, and restricts delete to host', async () => {
      const hostDb = asDb(testEnv.authenticatedContext('host').firestore());
      const memberDb = asDb(testEnv.authenticatedContext('member').firestore());
      const outsiderDb = asDb(testEnv.authenticatedContext('outsider').firestore());

      await assertFails(getDocs(collection(hostDb, 'jamRooms')));
      await assertSucceeds(getDoc(doc(outsiderDb, 'jamRooms', 'MNL-4K9A7B2C')));

      // Create requires hostUid == auth.uid
      await assertFails(
        setDoc(
          doc(outsiderDb, 'jamRooms', 'MNL-FAKE9999'),
          buildJamRoomSeed({ roomId: 'MNL-FAKE9999', hostUid: 'host' })
        )
      );
      await assertSucceeds(
        setDoc(
          doc(outsiderDb, 'jamRooms', 'MNL-NEWROOM1'),
          buildJamRoomSeed({ roomId: 'MNL-NEWROOM1', hostUid: 'outsider' })
        )
      );

      // Cannot transfer hostUid or delete someone else's room
      await assertFails(updateDoc(doc(memberDb, 'jamRooms', 'MNL-4K9A7B2C'), { hostUid: 'member' }));
      await assertFails(updateDoc(doc(hostDb, 'jamRooms', 'MNL-4K9A7B2C'), { hostUid: 'member' }));
      await assertFails(deleteDoc(doc(memberDb, 'jamRooms', 'MNL-4K9A7B2C')));
      await assertSucceeds(deleteDoc(doc(hostDb, 'jamRooms', 'MNL-4K9A7B2C')));
    });

    it('restricts ownSeat to auth.uid and blocks outsider tampering or playback control when allowGuestControl is false', async () => {
      const outsiderDb = asDb(testEnv.authenticatedContext('outsider').firestore());
      const memberDb = asDb(testEnv.authenticatedContext('member').firestore());

      // Outsider cannot modify another participant seat
      await assertFails(
        updateDoc(doc(outsiderDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          'participants.member': { name: 'Spoofed', joinedAt: 1, lastSeenAt: 1 },
        })
      );
      await assertFails(
        updateDoc(doc(outsiderDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          'participants.host': deleteField(),
        })
      );

      // Outsider cannot vote or edit queue before joining
      await assertFails(
        updateDoc(doc(outsiderDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          skipVotes: { trackId: 'yt-track000001', uids: ['outsider'] },
          updatedAt: 1_700_000_000_500,
        })
      );

      // Outsider CAN take own seat (join), heartbeat own seat, and leave own seat
      await assertSucceeds(
        updateDoc(doc(outsiderDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          'participants.outsider': { name: 'Outsider', joinedAt: 100, lastSeenAt: 100 },
        })
      );
      await assertSucceeds(
        updateDoc(doc(outsiderDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          'participants.outsider.lastSeenAt': 200,
        })
      );
      await assertSucceeds(
        updateDoc(doc(outsiderDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          'participants.outsider': deleteField(),
        })
      );

      // Member CANNOT control playback when allowGuestControl == false
      await assertFails(
        updateDoc(doc(memberDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          isPlaying: false,
          positionSec: 45,
          positionUpdatedAt: 1_700_000_000_600,
          updatedByClientId: 'jam-member-1',
          updatedAt: 1_700_000_000_600,
        })
      );
      await assertFails(
        updateDoc(doc(memberDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          currentTrack: makeTrack(2),
          isPlaying: true,
          positionSec: 0,
          positionUpdatedAt: 1_700_000_000_600,
          skipVotes: null,
          updatedByClientId: 'jam-vote-skip',
          updatedAt: 1_700_000_000_600,
        })
      );
    });

    it('allows member social actions (queue, chat, reaction, skipVotes) and host vote-skip execution', async () => {
      const hostDb = asDb(testEnv.authenticatedContext('host').firestore());
      const memberDb = asDb(testEnv.authenticatedContext('member').firestore());

      await assertSucceeds(
        updateDoc(doc(memberDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          queue: [
            makeTrack(1),
            makeTrack(2),
            { ...makeTrack(3), addedByUid: 'member', addedByName: 'Member' },
          ],
          updatedByClientId: 'jam-member-1',
          updatedAt: 1_700_000_000_700,
        })
      );
      await assertSucceeds(
        updateDoc(doc(memberDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          messages: [{ id: 'm1', uid: 'member', name: 'Member', text: 'nice track', ts: 100 }],
          updatedAt: 1_700_000_000_750,
        })
      );
      await assertSucceeds(
        updateDoc(doc(memberDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          lastReaction: { id: 'r1', emoji: '🔥', uid: 'member', name: 'Member', ts: 101 },
          updatedAt: 1_700_000_000_760,
        })
      );
      await assertSucceeds(
        updateDoc(doc(memberDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          skipVotes: { trackId: 'yt-track000001', uids: ['member'] },
          updatedByClientId: 'jam-member-1',
          updatedAt: 1_700_000_000_800,
        })
      );

      // Host executes the vote-skip transition
      await assertSucceeds(
        updateDoc(doc(hostDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          currentTrack: makeTrack(2),
          isPlaying: true,
          positionSec: 0,
          positionUpdatedAt: 1_700_000_000_900,
          skipVotes: null,
          updatedByClientId: 'jam-vote-skip',
          updatedAt: 1_700_000_000_900,
        })
      );
    });

    it('blocks non-host from clearing or rewriting Jam chat/queue, spoofing uid, or exceeding limits when allowGuestControl is false', async () => {
      const hostMsg = { id: 'm0', uid: 'host', name: 'Host', text: 'welcome', ts: 50 };
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const adminDb = asDb(ctx.firestore());
        await updateDoc(doc(adminDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          messages: [hostMsg],
        });
      });

      const memberDb = asDb(testEnv.authenticatedContext('member').firestore());

      // Positive: append own message preserving hostMsg prefix
      const memberMsg = { id: 'm1', uid: 'member', name: 'Member', text: 'hello', ts: 60 };
      await assertSucceeds(
        updateDoc(doc(memberDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          messages: [hostMsg, memberMsg],
          updatedAt: 1_700_000_000_910,
        })
      );

      // Negative: cannot clear chat, edit hostMsg, spoof uid, or exceed 240 chars
      await assertFails(
        updateDoc(doc(memberDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          messages: [],
          updatedAt: 1_700_000_000_920,
        })
      );
      await assertFails(
        updateDoc(doc(memberDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          messages: [
            { ...hostMsg, text: 'tampered' },
            memberMsg,
            { id: 'm2', uid: 'member', name: 'Member', text: 'extra', ts: 70 },
          ],
          updatedAt: 1_700_000_000_920,
        })
      );
      await assertFails(
        updateDoc(doc(memberDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          messages: [hostMsg, memberMsg, { id: 'm3', uid: 'host', name: 'Host', text: 'spoof', ts: 71 }],
          updatedAt: 1_700_000_000_920,
        })
      );
      await assertFails(
        updateDoc(doc(memberDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          messages: [
            hostMsg,
            memberMsg,
            { id: 'm4', uid: 'member', name: 'Member', text: 'x'.repeat(241), ts: 72 },
          ],
          updatedAt: 1_700_000_000_920,
        })
      );

      // Negative: cannot clear/shrink queue, remove own appended track when allowGuestControl is false,
      // mutate queue[0], spoof addedByUid, or forge reaction uid
      const hostDb = asDb(testEnv.authenticatedContext('host').firestore());
      const memberOwnTrack = { ...makeTrack(3), addedByUid: 'member', addedByName: 'Member' };
      await assertSucceeds(
        updateDoc(doc(memberDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          queue: [makeTrack(1), makeTrack(2), memberOwnTrack],
          updatedAt: 1_700_000_000_925,
        })
      );
      await assertFails(
        updateDoc(doc(memberDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          queue: [makeTrack(1), makeTrack(2)],
          updatedAt: 1_700_000_000_926,
        })
      );
      await assertSucceeds(
        updateDoc(doc(hostDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          queue: [makeTrack(1), makeTrack(2)],
          updatedAt: 1_700_000_000_927,
        })
      );
      await assertFails(
        updateDoc(doc(memberDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          queue: [makeTrack(1)],
          updatedAt: 1_700_000_000_930,
        })
      );
      await assertFails(
        updateDoc(doc(memberDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          queue: [
            { ...makeTrack(1), title: 'Hijacked Track' },
            makeTrack(2),
            { ...makeTrack(3), addedByUid: 'member', addedByName: 'Member' },
          ],
          updatedAt: 1_700_000_000_930,
        })
      );
      await assertFails(
        updateDoc(doc(memberDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          queue: [makeTrack(1), makeTrack(2), makeTrack(3)],
          updatedAt: 1_700_000_000_930,
        })
      );
      await assertFails(
        updateDoc(doc(memberDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          lastReaction: { id: 'r2', emoji: '🔥', uid: 'host', name: 'Host', ts: 102 },
          updatedAt: 1_700_000_000_930,
        })
      );
    });

    it('allows member playback control only when allowGuestControl is true, without permitting room admin changes', async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const adminDb = asDb(ctx.firestore());
        await updateDoc(doc(adminDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          allowGuestControl: true,
        });
      });

      const memberDb = asDb(testEnv.authenticatedContext('member').firestore());
      await assertSucceeds(
        updateDoc(doc(memberDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          currentTrack: makeTrack(2),
          isPlaying: true,
          positionSec: 0,
          positionUpdatedAt: 1_700_000_001_000,
          skipVotes: null,
          updatedByClientId: 'jam-member-1',
          updatedAt: 1_700_000_001_000,
        })
      );

      // Still cannot end the room or toggle allowGuestControl
      await assertFails(
        updateDoc(doc(memberDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          active: false,
          updatedAt: 1_700_000_001_100,
        })
      );
      await assertFails(
        updateDoc(doc(memberDb, 'jamRooms', 'MNL-4K9A7B2C'), {
          allowGuestControl: false,
          updatedAt: 1_700_000_001_100,
        })
      );
    });
  });

  describe('collabPlaylists', () => {
    beforeEach(async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const adminDb = asDb(ctx.firestore());
        await setDoc(doc(adminDb, 'collabPlaylists', 'cpl_test_1'), buildCollabSeed());
      });
    });

    it('allows listing own memberships only and denies listing other users collab playlists', async () => {
      const ownerDb = asDb(testEnv.authenticatedContext('owner').firestore());
      const memberDb = asDb(testEnv.authenticatedContext('member').firestore());
      const outsiderDb = asDb(testEnv.authenticatedContext('outsider').firestore());

      await assertSucceeds(
        getDocs(query(collection(ownerDb, 'collabPlaylists'), where('memberUids', 'array-contains', 'owner')))
      );
      await assertSucceeds(
        getDocs(query(collection(memberDb, 'collabPlaylists'), where('memberUids', 'array-contains', 'member')))
      );
      await assertFails(getDocs(collection(outsiderDb, 'collabPlaylists')));
      await assertFails(
        getDocs(query(collection(outsiderDb, 'collabPlaylists'), where('memberUids', 'array-contains', 'owner')))
      );
    });

    it('enforces create invariants, blocks ownerUid transfer, and restricts delete to owner', async () => {
      const ownerDb = asDb(testEnv.authenticatedContext('owner').firestore());
      const memberDb = asDb(testEnv.authenticatedContext('member').firestore());
      const outsiderDb = asDb(testEnv.authenticatedContext('outsider').firestore());

      // Create must have ownerUid == auth.uid and memberUids == [auth.uid]
      await assertFails(
        setDoc(
          doc(outsiderDb, 'collabPlaylists', 'cpl_bad_members'),
          buildCollabSeed({ id: 'cpl_bad_members', ownerUid: 'outsider', memberUids: ['outsider', 'member'] })
        )
      );
      await assertSucceeds(
        setDoc(
          doc(outsiderDb, 'collabPlaylists', 'cpl_good'),
          buildCollabSeed({
            id: 'cpl_good',
            ownerUid: 'outsider',
            memberUids: ['outsider'],
            memberNames: { outsider: 'Outsider' },
          })
        )
      );

      // Cannot change ownerUid
      await assertFails(updateDoc(doc(ownerDb, 'collabPlaylists', 'cpl_test_1'), { ownerUid: 'member' }));
      await assertFails(updateDoc(doc(memberDb, 'collabPlaylists', 'cpl_test_1'), { ownerUid: 'member' }));

      // Delete restricted to owner
      await assertFails(deleteDoc(doc(memberDb, 'collabPlaylists', 'cpl_test_1')));
      await assertSucceeds(deleteDoc(doc(ownerDb, 'collabPlaylists', 'cpl_test_1')));
    });

    it('restricts legacy tracks array append to +1 own track, blocks middle-item spoofing, and enforces max 200 tracks', async () => {
      const ownerDb = asDb(testEnv.authenticatedContext('owner').firestore());
      const memberDb = asDb(testEnv.authenticatedContext('member').firestore());
      const outsiderDb = asDb(testEnv.authenticatedContext('outsider').firestore());

      // Outsider cannot edit tracks
      await assertFails(
        updateDoc(doc(outsiderDb, 'collabPlaylists', 'cpl_test_1'), {
          tracks: [makeTrack(1), makeTrack(2)],
          updatedAt: 1_700_000_001_000,
        })
      );

      // Member CANNOT append multiple tracks in one legacy array write (closes middle-item spoofing)
      await assertFails(
        updateDoc(doc(memberDb, 'collabPlaylists', 'cpl_test_1'), {
          tracks: [
            makeTrack(1),
            { ...makeTrack(2), addedByUid: 'member', addedByName: 'Member' },
            { ...makeTrack(3), addedByUid: 'owner', addedByName: 'Spoofed Owner' },
            { ...makeTrack(4), addedByUid: 'member', addedByName: 'Member' },
          ],
          updatedAt: 1_700_000_001_000,
        })
      );
      await assertFails(
        updateDoc(doc(memberDb, 'collabPlaylists', 'cpl_test_1'), {
          tracks: [
            makeTrack(1),
            { ...makeTrack(2), addedByUid: 'member', addedByName: 'Member' },
            { ...makeTrack(3), addedByUid: 'member', addedByName: 'Member' },
          ],
          updatedAt: 1_700_000_001_000,
        })
      );

      // Member CAN append strictly +1 own track preserving existing prefix
      await assertSucceeds(
        updateDoc(doc(memberDb, 'collabPlaylists', 'cpl_test_1'), {
          tracks: [
            makeTrack(1),
            { ...makeTrack(2), addedByUid: 'member', addedByName: 'Member' },
          ],
          updatedAt: 1_700_000_001_000,
        })
      );

      // Owner can write up to 200 tracks, and neither member nor owner can exceed 200
      const owner200 = makeTracks(200);
      await assertSucceeds(
        updateDoc(doc(ownerDb, 'collabPlaylists', 'cpl_test_1'), {
          tracks: owner200,
          updatedAt: 1_700_000_001_050,
        })
      );
      await assertFails(
        updateDoc(doc(memberDb, 'collabPlaylists', 'cpl_test_1'), {
          tracks: [
            ...owner200,
            { ...makeTrack(201), addedByUid: 'member', addedByName: 'Member' },
          ],
          updatedAt: 1_700_000_001_100,
        })
      );
      await assertFails(
        updateDoc(doc(memberDb, 'collabPlaylists', 'cpl_test_1'), {
          name: 'Renamed By Member',
          updatedAt: 1_700_000_001_100,
        })
      );

      // Owner also cannot exceed 200 tracks
      await assertFails(
        updateDoc(doc(ownerDb, 'collabPlaylists', 'cpl_test_1'), {
          tracks: makeTracks(201),
          updatedAt: 1_700_000_001_200,
        })
      );
    });

    it('prevents non-owner member from deleting or mutating existing tracks while allowing member append and owner removal', async () => {
      const ownerDb = asDb(testEnv.authenticatedContext('owner').firestore());
      const memberDb = asDb(testEnv.authenticatedContext('member').firestore());
      const memberTrack = { ...makeTrack(2), addedByUid: 'member', addedByName: 'Member' };

      // Member can append their own track preserving owner's track[0]
      await assertSucceeds(
        updateDoc(doc(memberDb, 'collabPlaylists', 'cpl_test_1'), {
          tracks: [makeTrack(1), memberTrack],
          updatedAt: 1_700_000_001_300,
        })
      );

      // Member CANNOT delete owner's track, delete even their own appended track, or clear tracks
      await assertFails(
        updateDoc(doc(memberDb, 'collabPlaylists', 'cpl_test_1'), {
          tracks: [memberTrack],
          updatedAt: 1_700_000_001_310,
        })
      );
      await assertFails(
        updateDoc(doc(memberDb, 'collabPlaylists', 'cpl_test_1'), {
          tracks: [makeTrack(1)],
          updatedAt: 1_700_000_001_310,
        })
      );
      await assertFails(
        updateDoc(doc(memberDb, 'collabPlaylists', 'cpl_test_1'), {
          tracks: [],
          updatedAt: 1_700_000_001_310,
        })
      );

      // Member CANNOT modify existing elements or spoof addedByUid
      await assertFails(
        updateDoc(doc(memberDb, 'collabPlaylists', 'cpl_test_1'), {
          tracks: [
            { ...makeTrack(1), title: 'Overwritten' },
            memberTrack,
            { ...makeTrack(3), addedByUid: 'member', addedByName: 'Member' },
          ],
          updatedAt: 1_700_000_001_320,
        })
      );
      await assertFails(
        updateDoc(doc(memberDb, 'collabPlaylists', 'cpl_test_1'), {
          tracks: [makeTrack(1), memberTrack, makeTrack(3)],
          updatedAt: 1_700_000_001_320,
        })
      );

      // Owner CAN remove tracks or reorder freely
      await assertSucceeds(
        updateDoc(doc(ownerDb, 'collabPlaylists', 'cpl_test_1'), {
          tracks: [makeTrack(1)],
          updatedAt: 1_700_000_001_330,
        })
      );
    });

    it('allows joins to add only own uid and leaves to remove only own uid', async () => {
      const joinerDb = asDb(testEnv.authenticatedContext('joiner').firestore());
      const memberDb = asDb(testEnv.authenticatedContext('member').firestore());

      // Joiner cannot add someone else or add two uids or modify owner's name
      await assertFails(
        updateDoc(doc(joinerDb, 'collabPlaylists', 'cpl_test_1'), {
          memberUids: arrayUnion('someoneElse'),
          updatedAt: 1_700_000_002_000,
        })
      );
      await assertFails(
        updateDoc(doc(joinerDb, 'collabPlaylists', 'cpl_test_1'), {
          memberUids: ['owner', 'member', 'joiner', 'extra'],
          'memberNames.joiner': 'Joiner',
          updatedAt: 1_700_000_002_000,
        })
      );
      await assertFails(
        updateDoc(doc(joinerDb, 'collabPlaylists', 'cpl_test_1'), {
          memberUids: arrayUnion('joiner'),
          'memberNames.owner': 'Hacked Owner',
          updatedAt: 1_700_000_002_000,
        })
      );

      // Valid join adds only own uid and own memberNames key
      await assertSucceeds(
        updateDoc(doc(joinerDb, 'collabPlaylists', 'cpl_test_1'), {
          memberUids: arrayUnion('joiner'),
          'memberNames.joiner': 'Joiner',
          updatedAt: 1_700_000_002_100,
        })
      );

      // Member cannot remove another member on leave
      await assertFails(
        updateDoc(doc(memberDb, 'collabPlaylists', 'cpl_test_1'), {
          memberUids: arrayRemove('joiner'),
          updatedAt: 1_700_000_002_200,
        })
      );
      // Member cannot spoof list length with duplicates while dropping joiner
      await assertFails(
        updateDoc(doc(memberDb, 'collabPlaylists', 'cpl_test_1'), {
          memberUids: ['owner', 'owner'],
          updatedAt: 1_700_000_002_250,
        })
      );

      // Valid leave removes only own uid and own memberNames key
      await assertSucceeds(
        updateDoc(doc(memberDb, 'collabPlaylists', 'cpl_test_1'), {
          memberUids: arrayRemove('member'),
          'memberNames.member': deleteField(),
          updatedAt: 1_700_000_002_300,
        })
      );

      // Valid leave without touching memberNames (backward-compatible client payload)
      await assertSucceeds(
        updateDoc(doc(joinerDb, 'collabPlaylists', 'cpl_test_1'), {
          memberUids: arrayRemove('joiner'),
          updatedAt: 1_700_000_002_400,
        })
      );
    });
  });

  describe('sharedPlaylists', () => {
    beforeEach(async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const adminDb = asDb(ctx.firestore());
        await setDoc(doc(adminDb, 'sharedPlaylists', 'pl_existing_1'), {
          v: 1,
          name: 'Night Drive',
          sharedAt: 1_700_000_000_000,
          tracks: [makeTrack(1)],
        });
      });
    });

    it('allows public get, denies list, denies update/delete, and enforces create bounds', async () => {
      const guestDb = asDb(testEnv.unauthenticatedContext().firestore());
      const aliceDb = asDb(testEnv.authenticatedContext('alice').firestore());

      // Public get works; list is denied for both guest and signed-in
      await assertSucceeds(getDoc(doc(guestDb, 'sharedPlaylists', 'pl_existing_1')));
      await assertFails(getDocs(collection(guestDb, 'sharedPlaylists')));
      await assertFails(getDocs(collection(aliceDb, 'sharedPlaylists')));

      // Guest cannot create; signed-in can create valid snapshot
      await assertFails(
        setDoc(doc(guestDb, 'sharedPlaylists', 'pl_guest'), {
          v: 1,
          name: 'Guest Mix',
          sharedAt: 1_700_000_000_000,
          tracks: [makeTrack(1)],
          updatedAt: serverTimestamp(),
        })
      );
      await assertSucceeds(
        setDoc(doc(aliceDb, 'sharedPlaylists', 'pl_valid'), {
          v: 1,
          name: 'Valid Mix',
          sharedAt: 1_700_000_000_000,
          tracks: makeTracks(10),
          updatedAt: serverTimestamp(),
        })
      );

      // Reject > 200 tracks, 0 tracks, and overly long names
      await assertFails(
        setDoc(doc(aliceDb, 'sharedPlaylists', 'pl_too_many'), {
          v: 1,
          name: 'Too Many Tracks',
          sharedAt: 1_700_000_000_000,
          tracks: makeTracks(201),
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(
        setDoc(doc(aliceDb, 'sharedPlaylists', 'pl_empty'), {
          v: 1,
          name: 'Empty Mix',
          sharedAt: 1_700_000_000_000,
          tracks: [],
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(
        setDoc(doc(aliceDb, 'sharedPlaylists', 'pl_long_name'), {
          v: 1,
          name: 'A'.repeat(201),
          sharedAt: 1_700_000_000_000,
          tracks: [makeTrack(1)],
          updatedAt: serverTimestamp(),
        })
      );

      // Strictly immutable: update and delete denied
      await assertFails(
        updateDoc(doc(aliceDb, 'sharedPlaylists', 'pl_existing_1'), { name: 'Tampered' })
      );
      await assertFails(deleteDoc(doc(aliceDb, 'sharedPlaylists', 'pl_existing_1')));
    });
  });

  describe('jamRooms two-client real-time session flow (host + guest)', () => {
    function waitForSnapshot(
      db: Firestore,
      roomId: string,
      predicate: (room: JamRoomDoc) => boolean,
      timeoutMs = 5000
    ): Promise<JamRoomDoc> {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          unsub();
          reject(new Error(`Timed out waiting for Jam room ${roomId} snapshot`));
        }, timeoutMs);

        const unsub = onSnapshot(
          doc(db, 'jamRooms', roomId),
          (snap) => {
            if (!snap.exists()) return;
            const data = snap.data() as JamRoomDoc;
            if (predicate(data)) {
              clearTimeout(timer);
              unsub();
              resolve(data);
            }
          },
          (err) => {
            clearTimeout(timer);
            unsub();
            reject(err);
          }
        );
      });
    }

    it('synchronizes room creation, guest join by code, queue append, and vote-skip between host and guest under strict rules', async () => {
      const roomId = 'MNL-LIVE2U01';
      const now = Date.now();
      const hostDb = asDb(testEnv.authenticatedContext('host').firestore());
      const guestDb = asDb(testEnv.authenticatedContext('guest').firestore());

      // 1) Host creates the Jam room
      const initialTrack = makeTrack(1);
      const nextTrack = makeTrack(2);
      await assertSucceeds(
        setDoc(doc(hostDb, 'jamRooms', roomId), {
          roomId,
          hostUid: 'host',
          hostName: 'Host DJ',
          createdAt: now,
          active: true,
          allowGuestControl: false,
          currentTrack: initialTrack,
          isPlaying: true,
          positionSec: 5,
          positionUpdatedAt: now,
          queue: [initialTrack, nextTrack],
          participants: {
            host: { name: 'Host DJ', joinedAt: now, lastSeenAt: now },
          },
          messages: [],
          lastReaction: null,
          skipVotes: null,
          updatedByClientId: 'jam-host-e2e',
          updatedAt: now,
        })
      );

      // 2) Host listens while Guest fetches room by code and joins
      const hostSeesGuestJoin = waitForSnapshot(
        hostDb,
        roomId,
        (r) => Object.keys(r.participants || {}).length === 2 && Boolean(r.participants?.guest)
      );
      const guestSnapBeforeJoin = await assertSucceeds(getDoc(doc(guestDb, 'jamRooms', roomId)));
      expect(guestSnapBeforeJoin.exists()).toBe(true);

      await assertSucceeds(
        updateDoc(doc(guestDb, 'jamRooms', roomId), {
          'participants.guest': { name: 'Guest Listener', joinedAt: now + 10, lastSeenAt: now + 10 },
        })
      );

      const hostRoomAfterJoin = await hostSeesGuestJoin;
      const guestRoomAfterJoin = await waitForSnapshot(
        guestDb,
        roomId,
        (r) => Object.keys(r.participants || {}).length === 2
      );
      expect(Object.keys(hostRoomAfterJoin.participants).sort()).toEqual(['guest', 'host']);
      expect(Object.keys(guestRoomAfterJoin.participants).sort()).toEqual(['guest', 'host']);

      // 3) Guest appends Track 3 to shared queue -> Host observes it in real time
      const addedTrack = { ...makeTrack(3), addedByUid: 'guest', addedByName: 'Guest Listener' };
      const hostSeesQueuedTrack = waitForSnapshot(
        hostDb,
        roomId,
        (r) => Array.isArray(r.queue) && r.queue.some((tr) => tr.id === addedTrack.id)
      );
      await assertSucceeds(
        updateDoc(doc(guestDb, 'jamRooms', roomId), {
          queue: [...hostRoomAfterJoin.queue, addedTrack],
          updatedByClientId: 'jam-guest-e2e',
          updatedAt: now + 20,
        })
      );
      const hostQueueState = await hostSeesQueuedTrack;
      expect(hostQueueState.queue.map((t) => t.id)).toEqual([
        initialTrack.id,
        nextTrack.id,
        addedTrack.id,
      ]);

      // 3b) Guest CANNOT remove even their own appended track when allowGuestControl is false;
      // Host CAN remove it and Guest observes the updated queue in real time.
      await assertFails(
        updateDoc(doc(guestDb, 'jamRooms', roomId), {
          queue: [initialTrack, nextTrack],
          updatedByClientId: 'jam-guest-e2e',
          updatedAt: now + 22,
        })
      );

      const guestSeesHostRemoval = waitForSnapshot(
        guestDb,
        roomId,
        (r) => Array.isArray(r.queue) && r.queue.length === 2 && !r.queue.some((tr) => tr.id === addedTrack.id)
      );
      await assertSucceeds(
        updateDoc(doc(hostDb, 'jamRooms', roomId), {
          queue: [initialTrack, nextTrack],
          updatedByClientId: 'jam-host-e2e',
          updatedAt: now + 25,
        })
      );
      const guestQueueAfterRemoval = await guestSeesHostRemoval;
      expect(guestQueueAfterRemoval.queue.map((t) => t.id)).toEqual([
        initialTrack.id,
        nextTrack.id,
      ]);

      // 4) Guest casts first skip vote (1/2 -> threshold not reached); Guest cannot advance track directly
      await assertSucceeds(
        updateDoc(doc(guestDb, 'jamRooms', roomId), {
          skipVotes: { trackId: initialTrack.id, uids: ['guest'] },
          updatedByClientId: 'jam-guest-e2e',
          updatedAt: now + 30,
        })
      );
      await assertFails(
        updateDoc(doc(guestDb, 'jamRooms', roomId), {
          currentTrack: nextTrack,
          skipVotes: null,
          updatedByClientId: 'jam-guest-e2e',
          updatedAt: now + 31,
        })
      );

      const afterFirstVote = await waitForSnapshot(
        hostDb,
        roomId,
        (r) => (r.skipVotes?.uids || []).includes('guest')
      );
      const eval1 = evaluateJamSkipVotes(afterFirstVote, now + 35, 'host');
      expect(eval1.validVoteUids).toEqual(['guest']);
      expect(eval1.threshold).toBe(2);
      expect(eval1.thresholdReached).toBe(false);

      // 5) Host casts second skip vote (2/2 -> threshold reached) and executes track advance
      const guestSeesTrackAdvance = waitForSnapshot(
        guestDb,
        roomId,
        (r) => r.currentTrack?.id === nextTrack.id && r.skipVotes === null
      );
      await assertSucceeds(
        updateDoc(doc(hostDb, 'jamRooms', roomId), {
          skipVotes: { trackId: initialTrack.id, uids: ['guest', 'host'] },
          updatedByClientId: 'jam-host-e2e',
          updatedAt: now + 40,
        })
      );
      const afterSecondVote = await waitForSnapshot(
        hostDb,
        roomId,
        (r) => (r.skipVotes?.uids || []).length === 2
      );
      const eval2 = evaluateJamSkipVotes(afterSecondVote, now + 45, 'host');
      expect(eval2.thresholdReached).toBe(true);

      await assertSucceeds(
        updateDoc(doc(hostDb, 'jamRooms', roomId), {
          currentTrack: nextTrack,
          isPlaying: true,
          positionSec: 0,
          positionUpdatedAt: now + 50,
          skipVotes: null,
          updatedByClientId: 'jam-vote-skip',
          updatedAt: now + 50,
        })
      );

      const guestSyncedAfterSkip = await guestSeesTrackAdvance;
      expect(guestSyncedAfterSkip.currentTrack?.id).toBe(nextTrack.id);
      expect(guestSyncedAfterSkip.skipVotes).toBeNull();

      // 6) Guest leaves room cleanly and Host closes session
      await assertSucceeds(
        updateDoc(doc(guestDb, 'jamRooms', roomId), {
          'participants.guest': deleteField(),
        })
      );
      await assertSucceeds(
        updateDoc(doc(hostDb, 'jamRooms', roomId), {
          active: false,
          isPlaying: false,
          updatedAt: now + 60,
        })
      );
    });
  });

  describe('jamRooms/{roomId}/queueItems v2 subcollection', () => {
    const roomId = 'MNL-SUBQ1234';

    beforeEach(async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const adminDb = asDb(ctx.firestore());
        await setDoc(doc(adminDb, 'jamRooms', roomId), buildJamRoomSeed({
          roomId,
          queue: [],
          queueSchemaVersion: 2,
          allowGuestControl: false,
        }));
        await setDoc(doc(adminDb, 'jamRooms', roomId, 'queueItems', 'jqi-host-1'), {
          ...makeTrack(1),
          addedByUid: 'host',
          addedByName: 'Host',
          queueItemId: 'jqi-host-1',
          order: 1000,
        });
        await setDoc(doc(adminDb, 'jamRooms', roomId, 'queueItems', 'jqi-member-1'), {
          ...makeTrack(2),
          addedByUid: 'member',
          addedByName: 'Member',
          queueItemId: 'jqi-member-1',
          order: 2000,
        });
      });
    });

    it('enforces member creation, own-track deletion, anti-spoofing, and outsider denial', async () => {
      const guestDb = asDb(testEnv.unauthenticatedContext().firestore());
      const hostDb = asDb(testEnv.authenticatedContext('host').firestore());
      const memberDb = asDb(testEnv.authenticatedContext('member').firestore());
      const outsiderDb = asDb(testEnv.authenticatedContext('outsider').firestore());

      // Unauthenticated cannot read or write; signed-in can read
      await assertFails(getDocs(collection(guestDb, 'jamRooms', roomId, 'queueItems')));
      await assertSucceeds(getDocs(collection(memberDb, 'jamRooms', roomId, 'queueItems')));

      // Member can append their own subcollection queue item
      await assertSucceeds(
        setDoc(doc(memberDb, 'jamRooms', roomId, 'queueItems', 'jqi-member-2'), {
          ...makeTrack(3),
          addedByUid: 'member',
          addedByName: 'Member',
          queueItemId: 'jqi-member-2',
          order: 3000,
        })
      );

      // Member CANNOT spoof addedByUid of host
      await assertFails(
        setDoc(doc(memberDb, 'jamRooms', roomId, 'queueItems', 'jqi-spoof'), {
          ...makeTrack(4),
          addedByUid: 'host',
          addedByName: 'Host',
          queueItemId: 'jqi-spoof',
          order: 4000,
        })
      );

      // Outsider CANNOT add or delete queue items
      await assertFails(
        setDoc(doc(outsiderDb, 'jamRooms', roomId, 'queueItems', 'jqi-out'), {
          ...makeTrack(5),
          addedByUid: 'outsider',
          addedByName: 'Outsider',
          queueItemId: 'jqi-out',
          order: 5000,
        })
      );
      await assertFails(deleteDoc(doc(outsiderDb, 'jamRooms', roomId, 'queueItems', 'jqi-member-1')));

      // Member CAN delete their OWN track even with allowGuestControl=false
      await assertSucceeds(deleteDoc(doc(memberDb, 'jamRooms', roomId, 'queueItems', 'jqi-member-1')));

      // Member CANNOT delete host track or update order when allowGuestControl=false
      await assertFails(deleteDoc(doc(memberDb, 'jamRooms', roomId, 'queueItems', 'jqi-host-1')));
      await assertFails(
        updateDoc(doc(memberDb, 'jamRooms', roomId, 'queueItems', 'jqi-host-1'), { order: 9000 })
      );

      // Host CAN update order (preserving addedByUid) and delete any member track
      await assertSucceeds(
        updateDoc(doc(hostDb, 'jamRooms', roomId, 'queueItems', 'jqi-member-2'), { order: 500 })
      );
      await assertFails(
        updateDoc(doc(hostDb, 'jamRooms', roomId, 'queueItems', 'jqi-member-2'), {
          addedByUid: 'host',
        })
      );
      await assertSucceeds(deleteDoc(doc(hostDb, 'jamRooms', roomId, 'queueItems', 'jqi-member-2')));

      // Closing room blocks further queue item writes
      await assertSucceeds(
        updateDoc(doc(hostDb, 'jamRooms', roomId), { active: false, isPlaying: false })
      );
      await assertFails(
        setDoc(doc(memberDb, 'jamRooms', roomId, 'queueItems', 'jqi-after-close'), {
          ...makeTrack(6),
          addedByUid: 'member',
          addedByName: 'Member',
          queueItemId: 'jqi-after-close',
          order: 6000,
        })
      );
    });
  });

  describe('collabPlaylists/{collabId}/trackItems v2 subcollection', () => {
    const collabId = 'cpl_sub_1';

    beforeEach(async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const adminDb = asDb(ctx.firestore());
        await setDoc(
          doc(adminDb, 'collabPlaylists', collabId),
          buildCollabSeed({
            id: collabId,
            tracks: [],
            tracksSchemaVersion: 2,
          })
        );
        await setDoc(doc(adminDb, 'collabPlaylists', collabId, 'trackItems', 'cti-owner-1'), {
          ...makeTrack(1),
          addedByUid: 'owner',
          addedByName: 'Owner',
          trackItemId: 'cti-owner-1',
          order: 1000,
        });
        await setDoc(doc(adminDb, 'collabPlaylists', collabId, 'trackItems', 'cti-member-1'), {
          ...makeTrack(2),
          addedByUid: 'member',
          addedByName: 'Member',
          trackItemId: 'cti-member-1',
          order: 2000,
        });
      });
    });

    it('enforces member append, member own-track delete, owner reorder/delete, and blocks spoofing/outsiders', async () => {
      const guestDb = asDb(testEnv.unauthenticatedContext().firestore());
      const ownerDb = asDb(testEnv.authenticatedContext('owner').firestore());
      const memberDb = asDb(testEnv.authenticatedContext('member').firestore());
      const outsiderDb = asDb(testEnv.authenticatedContext('outsider').firestore());

      await assertFails(getDocs(collection(guestDb, 'collabPlaylists', collabId, 'trackItems')));
      await assertSucceeds(getDocs(collection(memberDb, 'collabPlaylists', collabId, 'trackItems')));

      // Member appends own track item
      await assertSucceeds(
        setDoc(doc(memberDb, 'collabPlaylists', collabId, 'trackItems', 'cti-member-2'), {
          ...makeTrack(3),
          addedByUid: 'member',
          addedByName: 'Member',
          trackItemId: 'cti-member-2',
          order: 3000,
        })
      );

      // Member cannot forge owner's addedByUid
      await assertFails(
        setDoc(doc(memberDb, 'collabPlaylists', collabId, 'trackItems', 'cti-spoof'), {
          ...makeTrack(4),
          addedByUid: 'owner',
          addedByName: 'Owner',
          trackItemId: 'cti-spoof',
          order: 4000,
        })
      );

      // Outsider cannot add or delete
      await assertFails(
        setDoc(doc(outsiderDb, 'collabPlaylists', collabId, 'trackItems', 'cti-out'), {
          ...makeTrack(5),
          addedByUid: 'outsider',
          addedByName: 'Outsider',
          trackItemId: 'cti-out',
          order: 5000,
        })
      );
      await assertFails(
        deleteDoc(doc(outsiderDb, 'collabPlaylists', collabId, 'trackItems', 'cti-member-1'))
      );

      // Member CAN delete their OWN track, CANNOT delete owner track, CANNOT reorder
      await assertSucceeds(
        deleteDoc(doc(memberDb, 'collabPlaylists', collabId, 'trackItems', 'cti-member-1'))
      );
      await assertFails(
        deleteDoc(doc(memberDb, 'collabPlaylists', collabId, 'trackItems', 'cti-owner-1'))
      );
      await assertFails(
        updateDoc(doc(memberDb, 'collabPlaylists', collabId, 'trackItems', 'cti-member-2'), {
          order: 100,
        })
      );

      // Owner CAN reorder (keeping addedByUid immutable) and delete any track
      await assertSucceeds(
        updateDoc(doc(ownerDb, 'collabPlaylists', collabId, 'trackItems', 'cti-member-2'), {
          order: 100,
        })
      );
      await assertFails(
        updateDoc(doc(ownerDb, 'collabPlaylists', collabId, 'trackItems', 'cti-member-2'), {
          addedByUid: 'owner',
        })
      );
      await assertSucceeds(
        deleteDoc(doc(ownerDb, 'collabPlaylists', collabId, 'trackItems', 'cti-member-2'))
      );

      // Closing collab playlist blocks new subcollection writes
      await assertSucceeds(updateDoc(doc(ownerDb, 'collabPlaylists', collabId), { active: false }));
      await assertFails(
        setDoc(doc(memberDb, 'collabPlaylists', collabId, 'trackItems', 'cti-closed'), {
          ...makeTrack(6),
          addedByUid: 'member',
          addedByName: 'Member',
          trackItemId: 'cti-closed',
          order: 6000,
        })
      );
    });
  });
});
