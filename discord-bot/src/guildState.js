export const PLATFORM_ROLE_NAMES = ['Windows', 'Android', 'iOS', 'Web'];

export const STAT_PREFIX_LISTENERS = '◉ Listeners:';
export const STAT_PREFIX_EARLY = '⚡ Early Spots:';
export const STAT_PREFIX_NODE = '● Node:';

export const TEMP_JAM_RE = /^◉ .+'s Jam$/;

export const state = {
  botUserId: null,
  readyGuildReceived: false,
  bootstrapStarted: false,
  allowMembersIntent: true,
  knownBotCount: 1,
  humanMembersSynced: false,
  humanMemberIds: new Set(),
  lastStatPatchAt: new Map(),
  roles: {
    founderId: null,
    coreTeamId: null,
    supporterId: null,
    earlyAdopterId: null,
    bugHunterId: null,
    insiderId: null,
    listenerId: null,
    jamPingsId: null,
    platforms: new Map(),
  },
  channels: {
    liveStatsCatId: null,
    infoCatId: null,
    voiceCatId: null,
    welcomeId: null,
    arrivalsId: null,
    rulesId: null,
    announcementsId: null,
    downloadsId: null,
    releasesId: null,
    serverStatusId: null,
    supportId: null,
    generalId: null,
    shareMusicId: null,
    themeStudioId: null,
    bugReportsId: null,
    featureRequestsId: null,
    adminLogsId: null,
    listeningLoungeId: null,
    createJamId: null,
    jamSession1Id: null,
    afkId: null,
    statListenersId: null,
    statEarlyId: null,
    statNodeId: null,
  },
  forumTags: {
    bugFixedTagId: null,
    featureShippedTagId: null,
  },
  invites: new Map(),
  channelNames: new Map(),
  emojis: {
    bolt: null,
    crown: null,
  },
  userVoiceChannel: new Map(),
  voiceOccupants: new Map(),
  tempJamChannels: new Set(),
  creatingJamUsers: new Set(),
  jamCreateCooldowns: new Map(),
  pendingJamDeletes: new Map(),
  showcaseCooldowns: new Map(),
  rewardedThreadsInFlight: new Set(),
  hallOfFameInFlight: new Set(),
  lastPromptIndex: -1,
};

export function setInviteSnapshot(invitesList) {
  state.invites.clear();
  if (!Array.isArray(invitesList)) return;
  for (const inv of invitesList) {
    if (!inv?.code) continue;
    state.invites.set(inv.code, {
      uses: typeof inv.uses === 'number' ? inv.uses : 0,
      inviterId: inv.inviter?.id || null,
      inviterBot: Boolean(inv.inviter?.bot),
    });
  }
}

export function reactionIdentifier(emojiObj, fallbackUnicode) {
  if (emojiObj?.id && emojiObj?.name) {
    return encodeURIComponent(`${emojiObj.name}:${emojiObj.id}`);
  }
  return encodeURIComponent(fallbackUnicode);
}

export function setVoiceSnapshot(voiceStates) {
  state.userVoiceChannel.clear();
  state.voiceOccupants.clear();
  if (!Array.isArray(voiceStates)) return;
  for (const vs of voiceStates) {
    if (!vs?.user_id || !vs?.channel_id) continue;
    state.userVoiceChannel.set(vs.user_id, vs.channel_id);
    let members = state.voiceOccupants.get(vs.channel_id);
    if (!members) {
      members = new Set();
      state.voiceOccupants.set(vs.channel_id, members);
    }
    members.add(vs.user_id);
  }
}

export function applyVoiceStateUpdate(vs) {
  const userId = vs?.user_id;
  if (!userId) return { oldChannelId: null, newChannelId: null };
  const oldChannelId = state.userVoiceChannel.get(userId) || null;
  const newChannelId = vs.channel_id || null;
  if (oldChannelId === newChannelId) return { oldChannelId, newChannelId };

  if (oldChannelId) {
    const prev = state.voiceOccupants.get(oldChannelId);
    if (prev) {
      prev.delete(userId);
      if (prev.size === 0) state.voiceOccupants.delete(oldChannelId);
    }
  }
  if (newChannelId) {
    state.userVoiceChannel.set(userId, newChannelId);
    let next = state.voiceOccupants.get(newChannelId);
    if (!next) {
      next = new Set();
      state.voiceOccupants.set(newChannelId, next);
    }
    next.add(userId);
  } else {
    state.userVoiceChannel.delete(userId);
  }
  return { oldChannelId, newChannelId };
}

export function getVoiceChannelCount(channelId) {
  if (!channelId) return 0;
  return state.voiceOccupants.get(channelId)?.size || 0;
}

export function pruneCooldownMap(map, now) {
  if (map.size <= 64) return;
  for (const [key, expiresAt] of map.entries()) {
    if (expiresAt <= now) map.delete(key);
  }
}
