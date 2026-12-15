import { config } from './config.js';
import { discordRest, normalizeName } from './discordApi.js';
import {
  PLATFORM_ROLE_NAMES,
  STAT_PREFIX_EARLY,
  STAT_PREFIX_LISTENERS,
  STAT_PREFIX_NODE,
  TEMP_JAM_RE,
  getVoiceChannelCount,
  setInviteSnapshot,
  state,
} from './guildState.js';
import { formatStatNames } from './formatters.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const READ_ONLY_ALLOW = String((1n << 10n) | (1n << 16n) | (1n << 6n));
const READ_ONLY_DENY = String((1n << 11n) | (1n << 35n) | (1n << 36n) | (1n << 38n));
const VOICE_VIEW_ALLOW = String(1n << 10n);
const VOICE_CONNECT_DENY = String(1n << 20n);

export const ANTI_SCAM_RULE_NAME = 'ECHOLITH Anti-Scam & Invite Filter';

export const ANTI_SCAM_REQUIRED_ALLOW_LIST = [
  '*discord.com/invite/u8tuSxSZC9*',
  '*discord.gg/u8tuSxSZC9*',
  '*discord.com/invite/kkmcPsbmcr*',
  '*discord.gg/kkmcPsbmcr*',
  '*echolith.web.app*',
];

export function buildAutoModAllowListPatch(
  existingRule,
  requiredAllowList = ANTI_SCAM_REQUIRED_ALLOW_LIST
) {
  const existingMeta =
    existingRule?.trigger_metadata && typeof existingRule.trigger_metadata === 'object'
      ? existingRule.trigger_metadata
      : {};
  const currentAllowList = Array.isArray(existingMeta.allow_list) ? existingMeta.allow_list : [];

  const mergedAllowList = [];
  const seen = new Set();

  for (const item of currentAllowList) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    mergedAllowList.push(trimmed);
  }

  const added = [];
  for (const required of Array.isArray(requiredAllowList) ? requiredAllowList : []) {
    if (typeof required !== 'string') continue;
    const trimmed = required.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    mergedAllowList.push(trimmed);
    added.push(trimmed);
  }

  if (added.length === 0) {
    return null;
  }

  return {
    added,
    trigger_metadata: {
      ...existingMeta,
      allow_list: mergedAllowList,
    },
  };
}

export function hydrateRolesAndEmojis(roles, emojis) {
  const editable = (Array.isArray(roles) ? roles : []).filter((r) => !r.managed);
  const findRoleId = (keys) =>
    editable.find((r) => keys.includes(normalizeName(r.name)))?.id || null;

  state.roles.founderId = findRoleId(['founder']);
  state.roles.coreTeamId = findRoleId(['core team']);
  state.roles.supporterId = findRoleId(['supporter']);
  state.roles.earlyAdopterId = findRoleId(['early adopter', 'early member']);
  state.roles.bugHunterId = findRoleId(['bug hunter']);
  state.roles.insiderId = findRoleId(['insider']);
  state.roles.listenerId = findRoleId(['listener', 'member']);
  state.roles.jamPingsId = findRoleId(['jam pings']);

  state.roles.platforms.clear();
  for (const label of PLATFORM_ROLE_NAMES) {
    const id = findRoleId([normalizeName(label)]);
    if (id) state.roles.platforms.set(label, id);
  }

  const list = Array.isArray(emojis) ? emojis : [];
  const bolt = list.find((e) => e.name === 'echo_bolt');
  const crown = list.find((e) => e.name === 'echo_crown');
  state.emojis.bolt = bolt ? { id: bolt.id, name: bolt.name } : null;
  state.emojis.crown = crown ? { id: crown.id, name: crown.name } : null;
}

export function hydrateForumTags(channel) {
  if (!channel || !Array.isArray(channel.available_tags)) return;
  if (channel.id === state.channels.bugReportsId) {
    const fixed = channel.available_tags.find((t) => normalizeName(t.name) === 'fixed');
    state.forumTags.bugFixedTagId = fixed?.id || null;
  } else if (channel.id === state.channels.featureRequestsId) {
    const shipped = channel.available_tags.find((t) => normalizeName(t.name) === 'shipped');
    state.forumTags.featureShippedTagId = shipped?.id || null;
  }
}

export function hydrateChannels(channels) {
  const list = Array.isArray(channels) ? channels : [];
  const findCat = (key) => list.find((c) => c.type === 4 && normalizeName(c.name).includes(key));
  const findText = (keys) => list.find((c) => c.type === 0 && keys.includes(normalizeName(c.name)));
  const findForumOrText = (keys) =>
    list.find((c) => c.type === 15 && keys.includes(normalizeName(c.name))) ||
    list.find((c) => c.type === 0 && keys.includes(normalizeName(c.name)));
  const findVoiceExact = (keys) =>
    list.find((c) => c.type === 2 && keys.includes(normalizeName(c.name)));
  const findVoicePrefix = (prefix) =>
    list.find((c) => c.type === 2 && typeof c.name === 'string' && c.name.startsWith(prefix));

  const ch = state.channels;
  ch.liveStatsCatId = findCat('live stats')?.id || null;
  ch.infoCatId = (findCat('echolith') || findCat('info'))?.id || null;
  ch.voiceCatId = findCat('voice')?.id || null;
  ch.welcomeId = findText(['welcome'])?.id || null;
  ch.arrivalsId = findText(['arrivals'])?.id || null;
  ch.rulesId = findText(['rules and faq', 'rules'])?.id || null;
  ch.announcementsId = findText(['announcements'])?.id || null;
  ch.downloadsId = findText(['downloads'])?.id || null;
  ch.releasesId = findText(['releases'])?.id || null;
  ch.serverStatusId = findText(['server status'])?.id || null;
  ch.supportId = findText(['support us', 'support'])?.id || null;
  ch.generalId = findText(['general'])?.id || null;
  ch.shareMusicId = findText(['share music'])?.id || null;
  ch.themeStudioId = findText(['theme studio'])?.id || null;
  const bugForum = findForumOrText(['bug reports']);
  const featForum = findForumOrText(['feature requests']);
  ch.bugReportsId = bugForum?.id || null;
  ch.featureRequestsId = featForum?.id || null;
  hydrateForumTags(bugForum);
  hydrateForumTags(featForum);
  ch.adminLogsId =
    list.find((c) => c.type === 0 && normalizeName(c.name).includes('admin logs'))?.id || null;
  ch.listeningLoungeId = findVoiceExact(['listening lounge'])?.id || null;
  ch.createJamId = findVoiceExact(['create jam room'])?.id || null;
  ch.jamSession1Id = findVoiceExact(['jam session #1', 'jam voice'])?.id || null;
  ch.afkId = findVoiceExact(['late night afk', 'afk'])?.id || null;

  const sListeners = findVoicePrefix(STAT_PREFIX_LISTENERS);
  const sEarly = findVoicePrefix(STAT_PREFIX_EARLY);
  const sNode = findVoicePrefix(STAT_PREFIX_NODE);
  ch.statListenersId = sListeners?.id || null;
  ch.statEarlyId = sEarly?.id || null;
  ch.statNodeId = sNode?.id || null;

  state.channelNames.clear();
  for (const c of list) {
    if (c?.id && typeof c.name === 'string') {
      state.channelNames.set(c.id, c.name);
    }
  }
}

export async function runGuildBootstrap({ probeNodeHealth, fetchListenerCount, scheduleEmptyTempDelete }) {
  const guildId = config.guildId;
  console.log(`[BOOTSTRAP] Starting idempotent server check for guild ${guildId}...`);

  const [guildRes, channelsRes, rolesRes, emojisRes] = await Promise.all([
    discordRest('GET', `/guilds/${guildId}?with_counts=true`),
    discordRest('GET', `/guilds/${guildId}/channels`),
    discordRest('GET', `/guilds/${guildId}/roles`),
    discordRest('GET', `/guilds/${guildId}/emojis`),
  ]);

  if (!guildRes.ok || !channelsRes.ok) {
    console.warn(
      `[BOOTSTRAP] Skipped: unable to fetch guild (${guildRes.status}) or channels (${channelsRes.status}).`
    );
    return;
  }

  const guild = guildRes.data;
  let channels = Array.isArray(channelsRes.data) ? channelsRes.data : [];
  hydrateRolesAndEmojis(rolesRes.data, emojisRes.data);
  hydrateChannels(channels);

  // 1. Disable default gray join system messages + ensure read-only arrivals channel
  try {
    if (guild.system_channel_id !== null) {
      const sysRes = await discordRest('PATCH', `/guilds/${guildId}`, {
        body: { system_channel_id: null },
        reason: 'Disable default join messages in favor of arrivals Listener Pass',
      });
      if (sysRes.ok) {
        console.log('[BOOTSTRAP] Disabled guild system_channel_id.');
      } else {
        console.warn(`[BOOTSTRAP] Could not clear system_channel_id: ${sysRes.error}`);
      }
      await sleep(350);
    }

    if (!state.channels.arrivalsId) {
      const readOnlyOverwrites = [
        { id: guildId, type: 0, allow: READ_ONLY_ALLOW, deny: READ_ONLY_DENY },
      ];
      const crt = await discordRest('POST', `/guilds/${guildId}/channels`, {
        body: {
          name: '✦┃arrivals',
          type: 0,
          parent_id: state.channels.infoCatId || undefined,
          topic: 'Live Listener Passes for every new ECHOLITH member',
          permission_overwrites: readOnlyOverwrites,
        },
        reason: 'Create read-only arrivals channel for Listener Passes',
      });
      if (crt.ok && crt.data) {
        channels.push(crt.data);
        state.channels.arrivalsId = crt.data.id;
        state.channelNames.set(crt.data.id, crt.data.name);
        console.log(`[BOOTSTRAP] Created #${crt.data.name} (${crt.data.id}).`);

        const infoOrder = [
          state.channels.welcomeId,
          state.channels.arrivalsId,
          state.channels.rulesId,
          state.channels.announcementsId,
          state.channels.downloadsId,
          state.channels.releasesId,
          state.channels.serverStatusId,
          state.channels.supportId,
        ].filter(Boolean);
        await sleep(350);
        await discordRest('PATCH', `/guilds/${guildId}/channels`, {
          body: infoOrder.map((id, position) => ({ id, position })),
          reason: 'Place arrivals right beneath welcome',
        });
      } else {
        console.warn(`[BOOTSTRAP] Could not create arrivals channel: ${crt.error}`);
      }
    }
  } catch (err) {
    console.warn('[BOOTSTRAP] Step 1 (arrivals/system_channel) error:', err?.message || err);
  }

  // 2. Live Stats category (position 0) + 3 locked voice channels
  try {
    const lockedOverwrites = [
      { id: guildId, type: 0, allow: VOICE_VIEW_ALLOW, deny: VOICE_CONNECT_DENY },
    ];
    let createdStats = false;

    if (!state.channels.liveStatsCatId) {
      const cat = await discordRest('POST', `/guilds/${guildId}/channels`, {
        body: {
          name: '◈ ── 𝗟𝗜𝗩𝗘 𝗦𝗧𝗔𝗧𝗦 ── ◈',
          type: 4,
          position: 0,
          permission_overwrites: lockedOverwrites,
        },
        reason: 'Create LIVE STATS header category',
      });
      if (cat.ok && cat.data) {
        channels.push(cat.data);
        state.channels.liveStatsCatId = cat.data.id;
        state.channelNames.set(cat.data.id, cat.data.name);
        createdStats = true;
        console.log(`[BOOTSTRAP] Created category ${cat.data.name} (${cat.data.id}).`);
      } else {
        console.warn(`[BOOTSTRAP] Could not create LIVE STATS category: ${cat.error}`);
      }
      await sleep(350);
    }

    if (state.channels.liveStatsCatId) {
      const [listenerCount, nodeProbe] = await Promise.all([
        fetchListenerCount(guildId, { forceMemberSync: true }),
        probeNodeHealth(),
      ]);
      const names = formatStatNames(
        listenerCount ?? Math.max(0, (guild.approximate_member_count || 1) - state.knownBotCount),
        nodeProbe.ok,
        config.earlyAdopterLimit
      );

      const specs = [
        { field: 'statListenersId', name: names.listeners, pos: 0 },
        { field: 'statEarlyId', name: names.early, pos: 1 },
        { field: 'statNodeId', name: names.node, pos: 2 },
      ];
      for (const spec of specs) {
        if (state.channels[spec.field]) continue;
        const vc = await discordRest('POST', `/guilds/${guildId}/channels`, {
          body: {
            name: spec.name,
            type: 2,
            parent_id: state.channels.liveStatsCatId,
            position: spec.pos,
            permission_overwrites: lockedOverwrites,
          },
          reason: 'Create live stat voice counter',
        });
        if (vc.ok && vc.data) {
          channels.push(vc.data);
          state.channels[spec.field] = vc.data.id;
          state.channelNames.set(vc.data.id, vc.data.name);
          createdStats = true;
          console.log(`[BOOTSTRAP] Created stat channel "${vc.data.name}".`);
        } else {
          console.warn(`[BOOTSTRAP] Could not create stat channel "${spec.name}": ${vc.error}`);
        }
        await sleep(350);
      }

      const currentLiveCat = channels.find((c) => c.id === state.channels.liveStatsCatId);
      if (createdStats || (currentLiveCat && currentLiveCat.position !== 0)) {
        const categories = channels
          .filter((c) => c.type === 4)
          .sort((a, b) => {
            if (a.id === state.channels.liveStatsCatId) return -1;
            if (b.id === state.channels.liveStatsCatId) return 1;
            const rank = (name) => {
              const n = normalizeName(name);
              if (n.includes('echolith') || n.includes('info')) return 1;
              if (n.includes('community')) return 2;
              if (n.includes('feedback')) return 3;
              if (n.includes('voice')) return 4;
              if (n.includes('admin')) return 5;
              return 6;
            };
            return rank(a.name) - rank(b.name) || a.position - b.position;
          });
        const statIds = [
          state.channels.statListenersId,
          state.channels.statEarlyId,
          state.channels.statNodeId,
        ].filter(Boolean);
        await discordRest('PATCH', `/guilds/${guildId}/channels`, {
          body: [
            ...categories.map((c, position) => ({ id: c.id, position })),
            ...statIds.map((id, position) => ({ id, position })),
          ],
          reason: 'Keep LIVE STATS pinned at top of guild',
        });
      }
    }
  } catch (err) {
    console.warn('[BOOTSTRAP] Step 2 (LIVE STATS) error:', err?.message || err);
  }

  // 3. Join-to-Create voice channel inside VOICE LOUNGE + orphan temp Jam recovery
  try {
    if (state.channels.voiceCatId) {
      let voiceChanged = false;
      if (!state.channels.createJamId) {
        const crt = await discordRest('POST', `/guilds/${guildId}/channels`, {
          body: {
            name: '＋ Create Jam Room',
            type: 2,
            parent_id: state.channels.voiceCatId,
          },
          reason: 'Create Join-to-Create temporary Jam room trigger',
        });
        if (crt.ok && crt.data) {
          channels.push(crt.data);
          state.channels.createJamId = crt.data.id;
          state.channelNames.set(crt.data.id, crt.data.name);
          voiceChanged = true;
          console.log(`[BOOTSTRAP] Created voice trigger "${crt.data.name}" (${crt.data.id}).`);
        } else {
          console.warn(`[BOOTSTRAP] Could not create Jam trigger channel: ${crt.error}`);
        }
        await sleep(350);
      }

      // Replace static "Jam Session #2" only when snapshot is loaded and nobody is connected
      const jam2 = channels.find(
        (c) =>
          c.type === 2 &&
          c.parent_id === state.channels.voiceCatId &&
          normalizeName(c.name) === 'jam session #2'
      );
      if (jam2 && state.channels.createJamId && state.readyGuildReceived) {
        if (getVoiceChannelCount(jam2.id) === 0) {
          const del = await discordRest('DELETE', `/channels/${jam2.id}`, {
            reason: 'Replaced empty static Jam Session #2 with Join-to-Create',
          });
          if (del.ok) {
            channels = channels.filter((c) => c.id !== jam2.id);
            state.channelNames.delete(jam2.id);
            voiceChanged = true;
            console.log('[BOOTSTRAP] Removed empty static "Jam Session #2".');
          }
          await sleep(350);
        }
      }

      if (voiceChanged) {
        const voiceOrder = [
          state.channels.listeningLoungeId,
          state.channels.createJamId,
          state.channels.jamSession1Id,
          state.channels.afkId,
        ].filter(Boolean);
        await discordRest('PATCH', `/guilds/${guildId}/channels`, {
          body: voiceOrder.map((id, position) => ({ id, position })),
          reason: 'Order VOICE LOUNGE channels',
        });
      }

      // Track any existing temporary "◉ ...'s Jam" channels after container restart
      for (const c of channels) {
        if (c.type === 2 && c.parent_id === state.channels.voiceCatId && TEMP_JAM_RE.test(c.name)) {
          state.tempJamChannels.add(c.id);
          if (state.readyGuildReceived && getVoiceChannelCount(c.id) === 0) {
            scheduleEmptyTempDelete(c.id, 5000);
          }
        }
      }
    }
  } catch (err) {
    console.warn('[BOOTSTRAP] Step 3 (Create Jam Room) error:', err?.message || err);
  }

  // 4. Built-in Discord AutoMod rules -> alerts to admin-logs
  try {
    const rulesListRes = await discordRest('GET', `/guilds/${guildId}/auto-moderation/rules`);
    if (rulesListRes.ok && Array.isArray(rulesListRes.data)) {
      const existingByName = new Map(
        rulesListRes.data.map((r) => [String(r.name || '').toLowerCase(), r])
      );
      const exemptRoles = [state.roles.founderId, state.roles.coreTeamId].filter(Boolean);
      const actions = [
        { type: 1, metadata: { custom_message: 'Blocked by ECHOLITH AutoMod.' } },
        ...(state.channels.adminLogsId
          ? [{ type: 2, metadata: { channel_id: state.channels.adminLogsId } }]
          : []),
      ];

      const desiredRules = [
        {
          name: ANTI_SCAM_RULE_NAME,
          event_type: 1,
          trigger_type: 1,
          trigger_metadata: {
            keyword_filter: [
              '*discord.gg/*',
              '*discord.com/invite/*',
              '*steamcommunity.*nitro*',
              '*free nitro*',
              '*airdrop*',
            ],
            allow_list: [...ANTI_SCAM_REQUIRED_ALLOW_LIST],
          },
          actions,
          enabled: true,
          exempt_roles: exemptRoles,
          exempt_channels: [],
        },
        {
          name: 'ECHOLITH Anti-Mention Spam',
          event_type: 1,
          trigger_type: 5,
          trigger_metadata: {
            mention_total_limit: 5,
            mention_raid_protection_enabled: true,
          },
          actions,
          enabled: true,
          exempt_roles: exemptRoles,
          exempt_channels: [],
        },
      ];

      for (const rule of desiredRules) {
        const existingRule = existingByName.get(rule.name.toLowerCase());
        if (existingRule) {
          if (rule.name.toLowerCase() === ANTI_SCAM_RULE_NAME.toLowerCase() && existingRule.id) {
            const patchPlan = buildAutoModAllowListPatch(
              existingRule,
              ANTI_SCAM_REQUIRED_ALLOW_LIST
            );
            if (patchPlan) {
              try {
                const upd = await discordRest(
                  'PATCH',
                  `/guilds/${guildId}/auto-moderation/rules/${existingRule.id}`,
                  {
                    body: { trigger_metadata: patchPlan.trigger_metadata },
                    reason: 'Sync official ECHOLITH invite patterns in AutoMod allow_list',
                  }
                );
                if (upd.ok) {
                  console.log(
                    `[BOOTSTRAP] Updated AutoMod rule "${existingRule.name}" allow_list (+${patchPlan.added.length}: ${patchPlan.added.join(', ')}).`
                  );
                } else {
                  console.warn(
                    `[BOOTSTRAP] AutoMod rule "${existingRule.name}" allow_list update skipped: ${upd.error}`
                  );
                }
              } catch (patchErr) {
                console.warn(
                  `[BOOTSTRAP] AutoMod rule "${existingRule.name}" allow_list update error:`,
                  patchErr?.message || patchErr
                );
              }
              await sleep(350);
            }
          }
          continue;
        }
        const crt = await discordRest('POST', `/guilds/${guildId}/auto-moderation/rules`, {
          body: rule,
          reason: 'Create default ECHOLITH AutoMod rule',
        });
        if (crt.ok) {
          console.log(`[BOOTSTRAP] Created AutoMod rule "${rule.name}".`);
        } else {
          console.warn(`[BOOTSTRAP] AutoMod rule "${rule.name}" skipped: ${crt.error}`);
        }
        await sleep(350);
      }
    } else {
      console.warn(`[BOOTSTRAP] Could not list AutoMod rules: ${rulesListRes.error}`);
    }
  } catch (err) {
    console.warn('[BOOTSTRAP] Step 4 (AutoMod) error:', err?.message || err);
  }

  // 5. Ensure arrivals is included in Community Onboarding default channels (preserving prompts)
  try {
    if (state.channels.arrivalsId) {
      const obRes = await discordRest('GET', `/guilds/${guildId}/onboarding`);
      if (obRes.ok && obRes.data) {
        const ob = obRes.data;
        const defaults = Array.isArray(ob.default_channel_ids) ? ob.default_channel_ids : [];
        if (!defaults.includes(state.channels.arrivalsId)) {
          const upd = await discordRest('PUT', `/guilds/${guildId}/onboarding`, {
            body: {
              prompts: ob.prompts || [],
              default_channel_ids: [...defaults, state.channels.arrivalsId],
              enabled: Boolean(ob.enabled),
              mode: typeof ob.mode === 'number' ? ob.mode : 0,
            },
            reason: 'Include arrivals channel in Community Onboarding defaults',
          });
          if (upd.ok) {
            console.log('[BOOTSTRAP] Added arrivals to Community Onboarding default channels.');
          } else {
            console.warn(`[BOOTSTRAP] Onboarding update skipped: ${upd.error}`);
          }
        }
      }
    }
  } catch (err) {
    console.warn('[BOOTSTRAP] Step 5 (Onboarding) error:', err?.message || err);
  }

  // 6. Enable Discord Server Widget for live online counter on /about
  try {
    const widgetRes = await discordRest('PATCH', `/guilds/${guildId}/widget`, {
      body: { enabled: true, channel_id: state.channels.welcomeId || null },
      reason: 'Enable server widget for live Discord badge on echolith.web.app/about',
    });
    if (widgetRes.ok) {
      console.log('[BOOTSTRAP] Discord Server Widget enabled.');
    } else {
      console.warn(`[BOOTSTRAP] Server Widget update skipped: ${widgetRes.error}`);
    }
    await sleep(350);
  } catch (err) {
    console.warn('[BOOTSTRAP] Step 6 (Server Widget) error:', err?.message || err);
  }

  // 7. Ensure non-hoisted ecosystem roles: Bug Hunter and Insider
  try {
    const roleSpecs = [
      { field: 'bugHunterId', name: '⌖ Bug Hunter', color: 0x10b981 },
      { field: 'insiderId', name: '✦ Insider', color: 0xec4899 },
    ];
    for (const spec of roleSpecs) {
      if (state.roles[spec.field]) continue;
      const crt = await discordRest('POST', `/guilds/${guildId}/roles`, {
        body: {
          name: spec.name,
          color: spec.color,
          hoist: false,
          permissions: '0',
          mentionable: false,
        },
        reason: `Create ECHOLITH badge role ${spec.name}`,
      });
      if (crt.ok && crt.data?.id) {
        state.roles[spec.field] = crt.data.id;
        console.log(`[BOOTSTRAP] Created role "${crt.data.name}" (${crt.data.id}).`);
      } else {
        console.warn(`[BOOTSTRAP] Role "${spec.name}" skipped: ${crt.error}`);
      }
      await sleep(350);
    }
  } catch (err) {
    console.warn('[BOOTSTRAP] Step 7 (badge roles) error:', err?.message || err);
  }

  // 8. Cache active guild invites for silent Invite Tracker
  try {
    const invRes = await discordRest('GET', `/guilds/${guildId}/invites`);
    if (invRes.ok && Array.isArray(invRes.data)) {
      setInviteSnapshot(invRes.data);
      console.log(`[BOOTSTRAP] Cached ${state.invites.size} guild invite(s).`);
    } else {
      console.warn(`[BOOTSTRAP] Could not fetch guild invites: ${invRes.error}`);
    }
  } catch (err) {
    console.warn('[BOOTSTRAP] Step 8 (invite cache) error:', err?.message || err);
  }

  console.log('[BOOTSTRAP] Complete.');
}
