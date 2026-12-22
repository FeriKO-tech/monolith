import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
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
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Firestore,
} from 'firebase/firestore';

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
          queue: [makeTrack(1), makeTrack(2), makeTrack(3)],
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

    it('restricts tracks editing to members/owner and enforces max 200 tracks', async () => {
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

      // Member can edit tracks up to 200
      await assertSucceeds(
        updateDoc(doc(memberDb, 'collabPlaylists', 'cpl_test_1'), {
          tracks: makeTracks(200),
          updatedAt: 1_700_000_001_000,
        })
      );

      // Member cannot exceed 200 tracks or mutate metadata
      await assertFails(
        updateDoc(doc(memberDb, 'collabPlaylists', 'cpl_test_1'), {
          tracks: makeTracks(201),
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
});
