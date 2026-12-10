import { config } from './config.js';
import { discordRest } from './discordApi.js';
import { store } from './store.js';
import {
  getVoiceChannelCount,
  pruneCooldownMap,
  reactionIdentifier,
  setInviteSnapshot,
  state,
} from './guildState.js';
import {
  STAT_PATCH_MIN_INTERVAL_MS,
  buildListenerPassEmbed,
  computeHumanCount,
  computeStatPatchDelayMs,
  detectUsedInvite,
  formatShowcaseThreadName,
  formatStatNames,
  formatTempJamRoomName,
  getHumanCrownCount,
  isHallOfFameEmoji,
} from './formatters.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const STATS_INTERVAL_MS = 12 * 60 * 1000;
const STATS_INITIAL_DELAY_MS = 15 * 1000;
const STATS_MEMBER_DEBOUNCE_MS = 30 * 1000;
const SHOWCASE_COOLDOWN_MS = 20 * 1000;
const JAM_CREATE_COOLDOWN_MS = 4 * 1000;
const TEMP_JAM_OVERWRITE_ALLOW = String((1n << 4n) | (1n << 24n));

let statsInitialTimer = null;
let statsIntervalTimer = null;
let statsMemberDebounceTimer = null;
let statsDeferredTimer = null;
let statsDeferredDueAt = 0;
let statsDeferredIncludeNode = false;

export async function probeNodeHealth() {
  const started = performance.now();
  try {
    const res = await fetch(config.nodeHealthUrl, {
      method: 'GET',
      headers: { 'User-Agent': 'ECHOLITH-Bot/1.0' },
      signal: AbortSignal.timeout(5000),
    });
    const latencyMs = Math.max(1, Math.round(performance.now() - started));
    return { ok: res.ok, status: res.status, latencyMs };
  } catch (err) {
    const latencyMs = Math.max(1, Math.round(performance.now() - started));
    return { ok: false, status: err?.name === 'TimeoutError' ? 'TIMEOUT' : 'ERR', latencyMs };
  }
}

export async function fetchListenerCount(guildId, { forceMemberSync = false } = {}) {
  if (state.allowMembersIntent && (forceMemberSync || !state.humanMembersSynced)) {
    const memRes = await discordRest('GET', `/guilds/${guildId}/members?limit=1000`);
    if (memRes.ok && Array.isArray(memRes.data)) {
      const nextHumans = new Set();
      let bots = 0;
      for (const m of memRes.data) {
        if (m?.user?.bot) {
          bots += 1;
        } else if (m?.user?.id) {
          nextHumans.add(m.user.id);
        }
      }
      state.knownBotCount = Math.max(1, bots);
      if (memRes.data.length < 1000) {
        state.humanMemberIds = nextHumans;
        state.humanMembersSynced = true;
      } else {
        state.humanMembersSynced = false;
      }
    }
  }

  if (state.allowMembersIntent && state.humanMembersSynced) {
    return computeHumanCount({
      humanMembersSynced: true,
      humanSetSize: state.humanMemberIds.size,
      approxMemberCount: null,
      knownBotCount: state.knownBotCount,
    });
  }

  const guildRes = await discordRest('GET', `/guilds/${guildId}?with_counts=true`);
  const approx = guildRes.ok ? guildRes.data?.approximate_member_count : null;
  return computeHumanCount({
    humanMembersSynced: false,
    humanSetSize: 0,
    approxMemberCount: approx,
    knownBotCount: state.knownBotCount,
  });
}

function scheduleDeferredStatsRetry(delayMs, includeNode) {
  const safeDelay = Math.max(1000, Math.ceil(delayMs));
  const targetAt = Date.now() + safeDelay;
  statsDeferredIncludeNode = statsDeferredIncludeNode || Boolean(includeNode);
  if (statsDeferredTimer && statsDeferredDueAt <= targetAt) {
    return;
  }
  if (statsDeferredTimer) {
    clearTimeout(statsDeferredTimer);
  }
  statsDeferredDueAt = targetAt;
  statsDeferredTimer = setTimeout(() => {
    const withNode = statsDeferredIncludeNode;
    statsDeferredTimer = null;
    statsDeferredDueAt = 0;
    statsDeferredIncludeNode = false;
    void updateLiveStatsOnce({ skipNodeProbe: !withNode });
  }, safeDelay);
}

export function scheduleMemberStatsRefresh(delayMs = STATS_MEMBER_DEBOUNCE_MS) {
  if (statsMemberDebounceTimer) {
    clearTimeout(statsMemberDebounceTimer);
  }
  statsMemberDebounceTimer = setTimeout(() => {
    statsMemberDebounceTimer = null;
    void updateLiveStatsOnce({ skipNodeProbe: true });
  }, Math.max(1000, delayMs));
}

export async function updateLiveStatsOnce({ skipNodeProbe = false } = {}) {
  const guildId = config.guildId;
  const { statListenersId, statEarlyId, statNodeId } = state.channels;
  if (!statListenersId && !statEarlyId && !statNodeId) return;

  try {
    const listenerCount = await fetchListenerCount(guildId);
    const nodeProbe = !skipNodeProbe && statNodeId ? await probeNodeHealth() : null;
    const desired = formatStatNames(
      listenerCount ?? 0,
      nodeProbe ? nodeProbe.ok : true,
      config.earlyAdopterLimit
    );

    const targets = [
      listenerCount !== null && statListenersId ? { id: statListenersId, name: desired.listeners } : null,
      listenerCount !== null && statEarlyId ? { id: statEarlyId, name: desired.early } : null,
      nodeProbe && statNodeId ? { id: statNodeId, name: desired.node } : null,
    ].filter(Boolean);

    let shortestWaitMs = Number.POSITIVE_INFINITY;
    for (const target of targets) {
      const currentName = state.channelNames.get(target.id);
      if (currentName === target.name) continue;
      const waitMs = computeStatPatchDelayMs(
        state.lastStatPatchAt.get(target.id),
        Date.now(),
        STAT_PATCH_MIN_INTERVAL_MS
      );
      if (waitMs > 0) {
        shortestWaitMs = Math.min(shortestWaitMs, waitMs);
        continue;
      }
      const res = await discordRest('PATCH', `/channels/${target.id}`, {
        body: { name: target.name },
        reason: 'Refresh ECHOLITH live stats counter',
      });
      if (res.ok) {
        state.channelNames.set(target.id, target.name);
        state.lastStatPatchAt.set(target.id, Date.now());
        console.log(`[STATS] Updated channel ${target.id} -> "${target.name}"`);
      } else {
        console.warn(`[STATS] Could not update "${target.name}": ${res.error}`);
      }
      await sleep(450);
    }

    if (Number.isFinite(shortestWaitMs)) {
      scheduleDeferredStatsRetry(shortestWaitMs + 250, !skipNodeProbe);
    }
  } catch (err) {
    console.warn('[STATS] Update error:', err?.message || err);
  }
}

export function startLiveStatsScheduler() {
  stopLiveStatsScheduler();
  statsInitialTimer = setTimeout(() => {
    statsInitialTimer = null;
    void updateLiveStatsOnce();
    statsIntervalTimer = setInterval(() => {
      void updateLiveStatsOnce();
    }, STATS_INTERVAL_MS);
  }, STATS_INITIAL_DELAY_MS);
}

export function stopLiveStatsScheduler() {
  if (statsInitialTimer) {
    clearTimeout(statsInitialTimer);
    statsInitialTimer = null;
  }
  if (statsIntervalTimer) {
    clearInterval(statsIntervalTimer);
    statsIntervalTimer = null;
  }
  if (statsMemberDebounceTimer) {
    clearTimeout(statsMemberDebounceTimer);
    statsMemberDebounceTimer = null;
  }
  if (statsDeferredTimer) {
    clearTimeout(statsDeferredTimer);
    statsDeferredTimer = null;
  }
  statsDeferredDueAt = 0;
  statsDeferredIncludeNode = false;
}

export function handleMemberRemove(payload) {
  const user = payload?.user;
  const guildId = payload?.guild_id;
  if (!user?.id || user.bot || guildId !== config.guildId) return;
  if (state.allowMembersIntent && state.humanMembersSynced) {
    state.humanMemberIds.delete(user.id);
  }
  scheduleMemberStatsRefresh();
}

export async function handleMemberJoin(member) {
  try {
    const user = member?.user;
    const guildId = member?.guild_id;
    if (!user || user.bot || !guildId) return;

    if (state.allowMembersIntent && state.humanMembersSynced && user.id) {
      state.humanMemberIds.add(user.id);
    }
    scheduleMemberStatsRefresh();

    if (state.roles.listenerId) {
      const r = await discordRest(
        'PUT',
        `/guilds/${guildId}/members/${user.id}/roles/${state.roles.listenerId}`,
        { reason: 'Auto-assign Listener role on join' }
      );
      if (!r.ok) console.warn(`[ARRIVALS] Listener role failed for ${user.id}: ${r.error}`);
    }

    const listenerCount = (await fetchListenerCount(guildId)) ?? 1;
    const isEarly = listenerCount < config.earlyAdopterLimit;

    if (isEarly && state.roles.earlyAdopterId) {
      const er = await discordRest(
        'PUT',
        `/guilds/${guildId}/members/${user.id}/roles/${state.roles.earlyAdopterId}`,
        { reason: 'Auto-assign Early Adopter role (<50 listeners)' }
      );
      if (!er.ok) console.warn(`[ARRIVALS] Early Adopter role failed for ${user.id}: ${er.error}`);
    }

    const inviteResult = await trackMemberInvite(guildId, user.id);

    const targetChannelId = state.channels.arrivalsId || state.channels.generalId;
    if (!targetChannelId) return;

    const displayName = member.nick || user.global_name || user.username || 'Listener';
    const embed = buildListenerPassEmbed({
      user,
      displayName,
      memberCount: listenerCount,
      isEarly,
      earlyLimit: config.earlyAdopterLimit,
      channels: state.channels,
      inviterId: inviteResult.inviterId,
      inviterUnlockedInsider: inviteResult.unlockedInsider,
    });

    const sent = await discordRest('POST', `/channels/${targetChannelId}/messages`, {
      body: {
        content: `<@${user.id}>`,
        allowed_mentions: { users: [user.id] },
        embeds: [embed],
        components: [
          {
            type: 1,
            components: [
              { type: 2, style: 5, label: 'Open Web App', url: config.webUrl },
              { type: 2, style: 5, label: 'Download App', url: config.githubReleasesPageUrl },
            ],
          },
        ],
      },
    });

    if (sent.ok && sent.data?.id) {
      const boltReact = reactionIdentifier(state.emojis.bolt, '⚡');
      await discordRest(
        'PUT',
        `/channels/${targetChannelId}/messages/${sent.data.id}/reactions/${boltReact}/@me`
      );
    }
  } catch (err) {
    console.warn('[ARRIVALS] handleMemberJoin error:', err?.message || err);
  }
}

export function cancelPendingTempDelete(channelId) {
  const timer = state.pendingJamDeletes.get(channelId);
  if (timer) {
    clearTimeout(timer);
    state.pendingJamDeletes.delete(channelId);
  }
}

export function scheduleEmptyTempDelete(channelId, delayMs = 3000) {
  if (!channelId || !state.tempJamChannels.has(channelId)) return;
  cancelPendingTempDelete(channelId);
  const timer = setTimeout(async () => {
    state.pendingJamDeletes.delete(channelId);
    if (!state.tempJamChannels.has(channelId)) return;
    if (getVoiceChannelCount(channelId) > 0) return;
    const del = await discordRest('DELETE', `/channels/${channelId}`, {
      reason: 'Remove empty temporary Jam voice room',
    });
    if (del.ok || del.status === 404) {
      state.tempJamChannels.delete(channelId);
      state.channelNames.delete(channelId);
      state.voiceOccupants.delete(channelId);
      console.log(`[VOICE] Deleted empty temp Jam room ${channelId}.`);
    }
  }, delayMs);
  state.pendingJamDeletes.set(channelId, timer);
}

export function clearAllPendingTempDeletes() {
  for (const timer of state.pendingJamDeletes.values()) {
    clearTimeout(timer);
  }
  state.pendingJamDeletes.clear();
}

export async function handleVoiceChange(vs, oldChannelId, newChannelId) {
  try {
    const guildId = vs?.guild_id;
    const userId = vs?.user_id;
    if (!guildId || !userId || guildId !== config.guildId) return;

    if (newChannelId && state.tempJamChannels.has(newChannelId)) {
      cancelPendingTempDelete(newChannelId);
    }

    if (oldChannelId && oldChannelId !== newChannelId && state.tempJamChannels.has(oldChannelId)) {
      if (getVoiceChannelCount(oldChannelId) === 0) {
        scheduleEmptyTempDelete(oldChannelId, 3000);
      }
    }

    if (newChannelId && newChannelId === state.channels.createJamId && state.channels.voiceCatId) {
      if (vs.member?.user?.bot) return;
      const now = Date.now();
      pruneCooldownMap(state.jamCreateCooldowns, now);
      if (state.creatingJamUsers.has(userId)) return;
      if ((state.jamCreateCooldowns.get(userId) || 0) > now) return;

      state.creatingJamUsers.add(userId);
      state.jamCreateCooldowns.set(userId, now + JAM_CREATE_COOLDOWN_MS);
      try {
        const displayName =
          vs.member?.nick ||
          vs.member?.user?.global_name ||
          vs.member?.user?.username ||
          'Listener';
        const roomName = formatTempJamRoomName(displayName);
        const created = await discordRest('POST', `/guilds/${guildId}/channels`, {
          body: {
            name: roomName,
            type: 2,
            parent_id: state.channels.voiceCatId,
            permission_overwrites: [
              { id: userId, type: 1, allow: TEMP_JAM_OVERWRITE_ALLOW, deny: '0' },
            ],
          },
          reason: `Temporary Jam room created for ${userId}`,
        });
        if (!created.ok || !created.data?.id) {
          console.warn(`[VOICE] Failed to create temp Jam room: ${created.error}`);
          return;
        }
        const roomId = created.data.id;
        state.tempJamChannels.add(roomId);
        state.channelNames.set(roomId, created.data.name);

        const move = await discordRest('PATCH', `/guilds/${guildId}/members/${userId}`, {
          body: { channel_id: roomId },
          reason: 'Move creator into temporary Jam voice room',
        });
        if (!move.ok) {
          scheduleEmptyTempDelete(roomId, 3000);
        } else {
          console.log(`[VOICE] Created "${created.data.name}" (${roomId}) for ${userId}.`);
        }
      } finally {
        state.creatingJamUsers.delete(userId);
      }
    }
  } catch (err) {
    console.warn('[VOICE] handleVoiceChange error:', err?.message || err);
  }
}

export async function handleShowcaseMessage(msg) {
  try {
    if (!msg || msg.guild_id !== config.guildId) return;
    if (msg.type !== 0) return;
    if (!msg.author || msg.author.bot || msg.webhook_id) return;

    const isShare = msg.channel_id === state.channels.shareMusicId;
    const isTheme = msg.channel_id === state.channels.themeStudioId;
    if (!isShare && !isTheme) return;

    const now = Date.now();
    pruneCooldownMap(state.showcaseCooldowns, now);
    if ((state.showcaseCooldowns.get(msg.author.id) || 0) > now) return;
    state.showcaseCooldowns.set(msg.author.id, now + SHOWCASE_COOLDOWN_MS);

    store.incrementUserStat(msg.author.id, isTheme ? 'themesShared' : 'tracksShared');

    const boltReact = reactionIdentifier(state.emojis.bolt, '🔥');
    const crownReact = reactionIdentifier(state.emojis.crown, '👑');
    await discordRest(
      'PUT',
      `/channels/${msg.channel_id}/messages/${msg.id}/reactions/${boltReact}/@me`
    );
    await sleep(280);
    await discordRest(
      'PUT',
      `/channels/${msg.channel_id}/messages/${msg.id}/reactions/${crownReact}/@me`
    );

    const displayName =
      msg.member?.nick || msg.author.global_name || msg.author.username || 'listener';
    const threadName = formatShowcaseThreadName(
      isTheme ? 'theme-studio' : 'share-music',
      displayName
    );
    await discordRest('POST', `/channels/${msg.channel_id}/messages/${msg.id}/threads`, {
      body: {
        name: threadName,
        auto_archive_duration: 1440,
      },
      reason: 'Auto-open showcase discussion thread',
    });
  } catch (err) {
    console.warn('[SHOWCASE] handleShowcaseMessage error:', err?.message || err);
  }
}

export function handleInviteCreate(invite) {
  if (!invite?.code || invite.guild_id !== config.guildId) return;
  state.invites.set(invite.code, {
    uses: typeof invite.uses === 'number' ? invite.uses : 0,
    inviterId: invite.inviter?.id || null,
    inviterBot: Boolean(invite.inviter?.bot),
  });
}

export function handleInviteDelete(invite) {
  if (!invite?.code || invite.guild_id !== config.guildId) return;
  state.invites.delete(invite.code);
}

async function trackMemberInvite(guildId, memberId) {
  try {
    const invRes = await discordRest('GET', `/guilds/${guildId}/invites`);
    if (!invRes.ok || !Array.isArray(invRes.data)) {
      return { inviterId: null, unlockedInsider: false };
    }
    const used = detectUsedInvite(state.invites, invRes.data);
    setInviteSnapshot(invRes.data);
    if (!used || used.inviterId === memberId) {
      return { inviterId: null, unlockedInsider: false };
    }
    const { recorded, newCount } = store.recordInvite(memberId, used.inviterId);
    if (!recorded) {
      return { inviterId: null, unlockedInsider: false };
    }
    let unlockedInsider = false;
    if (newCount >= config.insiderInviteThreshold && state.roles.insiderId) {
      const memRes = await discordRest('GET', `/guilds/${guildId}/members/${used.inviterId}`);
      const existingRoles = memRes.ok && Array.isArray(memRes.data?.roles) ? memRes.data.roles : [];
      if (memRes.ok && !memRes.data?.user?.bot && !existingRoles.includes(state.roles.insiderId)) {
        const grant = await discordRest(
          'PUT',
          `/guilds/${guildId}/members/${used.inviterId}/roles/${state.roles.insiderId}`,
          { reason: `Unlocked Insider role (${newCount} invites)` }
        );
        if (grant.ok) {
          unlockedInsider = true;
          console.log(`[INVITES] Granted Insider role to ${used.inviterId} (invites=${newCount}).`);
        }
      }
    }
    return { inviterId: used.inviterId, unlockedInsider };
  } catch (err) {
    console.warn('[INVITES] trackMemberInvite error:', err?.message || err);
    return { inviterId: null, unlockedInsider: false };
  }
}

export async function handleThreadUpdate(thread) {
  try {
    if (!thread?.id || thread.guild_id !== config.guildId) return;
    const isBug = thread.parent_id === state.channels.bugReportsId;
    const isFeature = thread.parent_id === state.channels.featureRequestsId;
    if (!isBug && !isFeature) return;

    const targetTagId = isBug
      ? state.forumTags.bugFixedTagId
      : state.forumTags.featureShippedTagId;
    if (!targetTagId) return;

    const applied = Array.isArray(thread.applied_tags) ? thread.applied_tags : [];
    if (!applied.includes(targetTagId)) return;
    if (store.hasRewardedThread(thread.id) || state.rewardedThreadsInFlight.has(thread.id)) return;

    state.rewardedThreadsInFlight.add(thread.id);
    try {
      let ownerId = thread.owner_id || null;
      if (!ownerId) {
        const chRes = await discordRest('GET', `/channels/${thread.id}`);
        if (chRes.ok) ownerId = chRes.data?.owner_id || null;
      }
      if (!ownerId) return;

      const memRes = await discordRest('GET', `/guilds/${config.guildId}/members/${ownerId}`);
      if (!memRes.ok || memRes.data?.user?.bot) return;

      if (!store.markThreadRewarded(thread.id)) return;
      store.incrementUserStat(ownerId, isBug ? 'bugsFixed' : 'featuresShipped');

      const memberRoles = Array.isArray(memRes.data?.roles) ? memRes.data.roles : [];
      if (state.roles.bugHunterId && !memberRoles.includes(state.roles.bugHunterId)) {
        const grant = await discordRest(
          'PUT',
          `/guilds/${config.guildId}/members/${ownerId}/roles/${state.roles.bugHunterId}`,
          { reason: `Forum thread marked ${isBug ? 'Fixed' : 'Shipped'}` }
        );
        if (!grant.ok) {
          console.warn(`[FORUM] Could not grant Bug Hunter to ${ownerId}: ${grant.error}`);
        }
      }

      const tagWord = isBug ? 'Fixed' : 'Shipped';
      await discordRest('POST', `/channels/${thread.id}/messages`, {
        body: {
          content: `<@${ownerId}>`,
          allowed_mentions: { users: [ownerId] },
          embeds: [
            {
              color: 0x10b981,
              title: 'SHIPPED // THANK YOU',
              description: [
                `Thanks for helping improve **ECHOLITH**, <@${ownerId}>. This report has been marked **${tagWord}**.`,
                '',
                'Badge awarded: **⌖ Bug Hunter**',
              ].join('\n'),
              footer: { text: 'ECHOLITH // COMMUNITY FEEDBACK' },
            },
          ],
        },
      });
      console.log(`[FORUM] Rewarded ${ownerId} for thread ${thread.id} (${tagWord}).`);
    } finally {
      state.rewardedThreadsInFlight.delete(thread.id);
    }
  } catch (err) {
    console.warn('[FORUM] handleThreadUpdate error:', err?.message || err);
  }
}

export async function handleReactionAdd(ev) {
  try {
    if (!ev || ev.guild_id !== config.guildId) return;
    if (!ev.user_id || ev.user_id === state.botUserId || ev.member?.user?.bot) return;
    const isShowcase =
      ev.channel_id === state.channels.shareMusicId ||
      ev.channel_id === state.channels.themeStudioId;
    if (!isShowcase) return;
    if (!isHallOfFameEmoji(ev.emoji, state.emojis.crown)) return;
    if (store.hasHallOfFame(ev.message_id) || state.hallOfFameInFlight.has(ev.message_id)) return;

    state.hallOfFameInFlight.add(ev.message_id);
    try {
      const msgRes = await discordRest(
        'GET',
        `/channels/${ev.channel_id}/messages/${ev.message_id}`
      );
      if (!msgRes.ok || !msgRes.data) return;
      const msg = msgRes.data;
      if (!msg.author || msg.author.bot || msg.webhook_id) return;

      const humanCrowns = getHumanCrownCount(msg.reactions, state.emojis.crown);
      if (humanCrowns < config.hallOfFameThreshold) return;
      if (!store.markHallOfFame(msg.id)) return;

      store.incrementUserStat(msg.author.id, 'hallOfFameCount');

      const pinsRes = await discordRest('GET', `/channels/${ev.channel_id}/pins`);
      const pinCount = pinsRes.ok && Array.isArray(pinsRes.data) ? pinsRes.data.length : 50;
      if (pinCount < 45) {
        const pin = await discordRest('PUT', `/channels/${ev.channel_id}/pins/${msg.id}`, {
          reason: 'ECHOLITH Certified Hall of Fame pick',
        });
        if (pin.ok) {
          const recent = await discordRest('GET', `/channels/${ev.channel_id}/messages?limit=5`);
          if (recent.ok && Array.isArray(recent.data)) {
            for (const m of recent.data) {
              if (m.type === 6) {
                await discordRest('DELETE', `/channels/${ev.channel_id}/messages/${m.id}`);
              }
            }
          }
        }
      }

      await discordRest('POST', `/channels/${ev.channel_id}/messages`, {
        body: {
          message_reference: { message_id: msg.id, fail_if_not_exists: false },
          allowed_mentions: { replied_user: false, users: [msg.author.id] },
          embeds: [
            {
              color: 0xf5c451,
              title: 'ECHOLITH CERTIFIED // HALL OF FAME',
              description: `Pick by <@${msg.author.id}> earned **${humanCrowns}** community crowns and joined the Hall of Fame.`,
              footer: { text: 'ECHOLITH // CERTIFIED' },
            },
          ],
        },
      });
      console.log(`[HOF] Certified message ${msg.id} by ${msg.author.id} (${humanCrowns} crowns).`);
    } finally {
      state.hallOfFameInFlight.delete(ev.message_id);
    }
  } catch (err) {
    console.warn('[HOF] handleReactionAdd error:', err?.message || err);
  }
}
