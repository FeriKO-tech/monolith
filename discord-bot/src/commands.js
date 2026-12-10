import { config } from './config.js';
import { discordRest } from './discordApi.js';
import { store } from './store.js';
import { reactionIdentifier, state } from './guildState.js';
import {
  DSP_BASS_MAX,
  DSP_BASS_MIN,
  DSP_REVERB_MAX,
  DSP_REVERB_MIN,
  DSP_SPEED_MAX,
  DSP_SPEED_MIN,
  DSP_VIBE_RECIPES,
  buildDspDeepLinkUrl,
  buildFriendDeepLinkUrl,
  clampNumber,
  extractPlatformNames,
  getUserAvatarUrl,
  normalizeFriendCode,
  pickPromptTopic,
  resolveMemberBadges,
  resolveMemberRank,
  sanitizeDashes,
  sanitizePresetName,
  validateEcholithJamUrl,
} from './formatters.js';
import { probeNodeHealth } from './features.js';

const RELEASE_CACHE_TTL_MS = 5 * 60 * 1000;
let releaseCache = { data: null, expiresAt: 0 };

export { validateEcholithJamUrl };

export const COMMAND_DEFINITIONS = [
  {
    name: 'status',
    description: 'Check ECHOLITH streaming node health, latency, and web status',
    type: 1,
  },
  {
    name: 'download',
    description: 'Get official ECHOLITH links for Web, Windows, Android, and iOS',
    type: 1,
  },
  {
    name: 'jam',
    description: 'Share a live ECHOLITH Jam room invite card',
    type: 1,
    options: [
      {
        name: 'link',
        description: 'Official https://echolith.web.app Jam invite URL',
        type: 3,
        required: true,
        max_length: 400,
      },
      {
        name: 'note',
        description: 'Optional vibe, genre, or short invite note',
        type: 3,
        required: false,
        max_length: 180,
      },
    ],
  },
  {
    name: 'card',
    description: 'Display a personal ECHOLITH Listener Pass card',
    type: 1,
    options: [
      {
        name: 'user',
        description: 'Member to inspect (defaults to yourself)',
        type: 6,
        required: false,
      },
    ],
  },
  {
    name: 'prompt',
    description: 'Post a TRACK OF THE DAY discussion card in #share-music (Admin only)',
    type: 1,
    default_member_permissions: '8',
    options: [
      {
        name: 'topic',
        description: 'Custom discussion topic (leave empty for a random prompt)',
        type: 3,
        required: false,
        max_length: 280,
      },
    ],
  },
  {
    name: 'vibe',
    description: 'Get a ready-made Audio Lab vibe recipe with 1-click launch link',
    type: 1,
    options: [
      {
        name: 'mood',
        description: 'Pick an Audio Lab vibe preset',
        type: 3,
        required: true,
        choices: [
          { name: 'Night Drive', value: 'night-drive' },
          { name: '2 AM Slowed', value: '2am-slowed' },
          { name: 'Cyberpunk Focus', value: 'cyberpunk-focus' },
          { name: 'Bass Mode', value: 'bass-mode' },
          { name: 'Lo-Fi Chill', value: 'lofi-chill' },
        ],
      },
    ],
  },
  {
    name: 'preset',
    description: 'Share a custom Audio Lab DSP preset with a 1-click Apply button',
    type: 1,
    options: [
      {
        name: 'name',
        description: 'Short preset title (max 32 characters)',
        type: 3,
        required: true,
        max_length: 32,
      },
      {
        name: 'speed',
        description: 'Playback speed (0.65 to 1.50)',
        type: 10,
        required: false,
        min_value: DSP_SPEED_MIN,
        max_value: DSP_SPEED_MAX,
      },
      {
        name: 'reverb',
        description: 'Stereo reverb wet percent (0 to 100)',
        type: 4,
        required: false,
        min_value: DSP_REVERB_MIN,
        max_value: DSP_REVERB_MAX,
      },
      {
        name: 'bass',
        description: 'Sub-bass shelf boost/cut in dB (-12 to 12)',
        type: 4,
        required: false,
        min_value: DSP_BASS_MIN,
        max_value: DSP_BASS_MAX,
      },
      {
        name: 'spatial',
        description: 'Enable 8D spatial orbit panning',
        type: 5,
        required: false,
      },
      {
        name: 'note',
        description: 'Optional genre tip or listening note',
        type: 3,
        required: false,
        max_length: 160,
      },
    ],
  },
  {
    name: 'event',
    description: 'Schedule a Discord voice listening event & announce it (Admin only)',
    type: 1,
    default_member_permissions: '8',
    options: [
      {
        name: 'title',
        description: 'Event title',
        type: 3,
        required: true,
        max_length: 90,
      },
      {
        name: 'in_hours',
        description: 'Start offset in hours from now (1 to 720)',
        type: 4,
        required: true,
        min_value: 1,
        max_value: 720,
      },
      {
        name: 'description',
        description: 'Optional event details or vibe',
        type: 3,
        required: false,
        max_length: 400,
      },
      {
        name: 'jam_link',
        description: 'Optional https://echolith.web.app Jam invite URL',
        type: 3,
        required: false,
        max_length: 400,
      },
    ],
  },
  {
    name: 'friend',
    description: 'Share your ECHOLITH friend code with a 1-click Add Friend button',
    type: 1,
    options: [
      {
        name: 'code',
        description: 'Your friend code (e.g. MNL-72ZLBN or 72ZLBN)',
        type: 3,
        required: true,
        max_length: 20,
      },
      {
        name: 'note',
        description: 'Optional favorite genres or Taste Blend note',
        type: 3,
        required: false,
        max_length: 160,
      },
    ],
  },
];

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

async function probeWeb(url, method = 'HEAD') {
  const started = performance.now();
  try {
    const res = await fetch(url, {
      method,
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

async function getLatestRelease() {
  const now = Date.now();
  if (releaseCache.data && releaseCache.expiresAt > now) {
    return releaseCache.data;
  }
  try {
    const res = await fetch(config.githubLatestReleaseUrl, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'ECHOLITH-Bot/1.0',
      },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return releaseCache.data;
    const raw = await res.json();
    const assets = Array.isArray(raw.assets) ? raw.assets : [];
    const pick = (ext) =>
      assets.find((a) => typeof a.name === 'string' && a.name.toLowerCase().endsWith(ext)) || null;
    const parsed = {
      tag: raw.tag_name || 'latest',
      htmlUrl: raw.html_url || config.githubReleasesPageUrl,
      exe: pick('.exe'),
      apk: pick('.apk'),
      ipa: pick('.ipa'),
    };
    releaseCache = { data: parsed, expiresAt: now + RELEASE_CACHE_TTL_MS };
    return parsed;
  } catch {
    return releaseCache.data;
  }
}

export async function buildStatusResponse() {
  const [nodeProbe, webHead] = await Promise.all([
    probeNodeHealth(),
    probeWeb(config.webUrl, 'HEAD'),
  ]);
  const webProbe = webHead.ok ? webHead : await probeWeb(config.webUrl, 'GET');
  const nodeUp = nodeProbe.ok;

  return {
    embeds: [
      {
        color: nodeUp ? 0x22d3ee : 0xf43f5e,
        title: nodeUp ? 'ECHOLITH Node: Operational' : 'ECHOLITH Node: Unavailable',
        description: nodeUp
          ? 'Streaming node healthcheck passed and audio routes are live.'
          : 'The Oracle VPS node did not respond cleanly. If an update is deploying, wait 1-2 minutes and check again.',
        fields: [
          {
            name: 'Stream Node',
            value: nodeUp ? `Online (HTTP ${nodeProbe.status})` : `Offline (${nodeProbe.status})`,
            inline: true,
          },
          {
            name: 'Node Latency',
            value: `\`${nodeProbe.latencyMs} ms\``,
            inline: true,
          },
          {
            name: 'Web App',
            value: webProbe.ok
              ? `[Online](${config.webUrl}) (\`${webProbe.latencyMs} ms\`)`
              : `[Issue: ${webProbe.status}](${config.webUrl})`,
            inline: true,
          },
        ],
        timestamp: new Date().toISOString(),
        footer: { text: 'ECHOLITH // LIVE HEALTH PROBE' },
      },
    ],
  };
}

export async function buildDownloadResponse() {
  const rel = await getLatestRelease();
  const tag = rel?.tag || 'latest';
  const releaseUrl = rel?.htmlUrl || config.githubReleasesPageUrl;
  const exeUrl = rel?.exe?.browser_download_url || releaseUrl;
  const apkUrl = rel?.apk?.browser_download_url || releaseUrl;
  const ipaUrl = rel?.ipa?.browser_download_url || releaseUrl;

  return {
    embeds: [
      {
        color: 0x22d3ee,
        title: `Download ECHOLITH (${tag})`,
        description:
          'Official ad-free builds from **echolith.web.app** and **FeriKO-tech/echolith-releases**.',
        fields: [
          {
            name: 'Web & iOS PWA',
            value: `Instant launch at [echolith.web.app](${config.webUrl})`,
            inline: true,
          },
          {
            name: 'Windows (.exe)',
            value: `Electron up to 144Hz, Discord RPC${rel?.exe?.size ? ` (${formatBytes(rel.exe.size)})` : ''}`,
            inline: true,
          },
          {
            name: 'Android (.apk)',
            value: `OLED Edge lockscreen & Offline Vault${rel?.apk?.size ? ` (${formatBytes(rel.apk.size)})` : ''}`,
            inline: true,
          },
          {
            name: 'iOS (.ipa)',
            value: `Unsigned AltStore / SideStore build${rel?.ipa?.size ? ` (${formatBytes(rel.ipa.size)})` : ''}`,
            inline: true,
          },
        ],
        footer: { text: 'ECHOLITH // OFFICIAL RELEASES' },
      },
    ],
    components: [
      {
        type: 1,
        components: [
          { type: 2, style: 5, label: 'Web App', url: config.webUrl },
          { type: 2, style: 5, label: 'Windows (.exe)', url: exeUrl },
          { type: 2, style: 5, label: 'Android (.apk)', url: apkUrl },
          { type: 2, style: 5, label: 'iOS (.ipa)', url: ipaUrl },
        ],
      },
    ],
  };
}

export function buildJamResponse(interaction) {
  const opts = interaction.data?.options || [];
  const rawLink = opts.find((o) => o.name === 'link')?.value || '';
  const rawNote = String(opts.find((o) => o.name === 'note')?.value || '').trim();
  const safeUrl = validateEcholithJamUrl(rawLink);

  if (!safeUrl) {
    return {
      flags: 64,
      embeds: [
        {
          color: 0xf43f5e,
          title: 'Invalid Jam Link',
          description:
            'Only official **https://echolith.web.app** invite links are allowed in `/jam`.',
        },
      ],
    };
  }

  const user = interaction.member?.user || interaction.user;
  const hostName = interaction.member?.nick || user?.global_name || user?.username || 'Listener';
  const safeNote = sanitizeDashes(rawNote);
  const jamRoleId = state.roles.jamPingsId;

  return {
    ...(jamRoleId
      ? { content: `<@&${jamRoleId}>`, allowed_mentions: { roles: [jamRoleId] } }
      : { allowed_mentions: { parse: [] } }),
    embeds: [
      {
        color: 0x8b5cf6,
        title: 'Live ECHOLITH Jam Session',
        description: safeNote
          ? `**${hostName}** opened a synced listening room.\n\n> ${safeNote}`
          : `**${hostName}** opened a synced listening room. Jump in to listen together in real time.`,
        fields: [
          { name: 'Host', value: user?.id ? `<@${user.id}>` : hostName, inline: true },
          { name: 'Sync Mode', value: 'Live Queue & Playback', inline: true },
        ],
        timestamp: new Date().toISOString(),
        footer: { text: 'ECHOLITH // JAM ROOM' },
      },
    ],
    components: [
      {
        type: 1,
        components: [{ type: 2, style: 5, label: 'Join Jam Session', url: safeUrl }],
      },
    ],
  };
}

export async function buildCardResponse(interaction) {
  const opts = interaction.data?.options || [];
  const requestedId = opts.find((o) => o.name === 'user')?.value || null;
  const selfUser = interaction.member?.user || interaction.user;

  let targetUser = selfUser;
  let targetMember = interaction.member || null;

  if (requestedId && requestedId !== selfUser?.id) {
    targetUser = interaction.data?.resolved?.users?.[requestedId] || null;
    targetMember = interaction.data?.resolved?.members?.[requestedId] || null;
    if ((!targetUser || !targetMember) && interaction.guild_id) {
      const memRes = await discordRest(
        'GET',
        `/guilds/${interaction.guild_id}/members/${requestedId}`
      );
      if (memRes.ok && memRes.data) {
        targetMember = memRes.data;
        targetUser = memRes.data.user || targetUser;
      }
    }
  }

  if (!targetUser) {
    return {
      flags: 64,
      embeds: [
        {
          color: 0xf43f5e,
          title: 'Member Not Found',
          description: 'Could not load the requested listener profile.',
        },
      ],
    };
  }

  const roleIds = targetMember?.roles || [];
  const rank = resolveMemberRank(roleIds, state.roles);
  const badges = resolveMemberBadges(roleIds, state.roles);
  const platforms = extractPlatformNames(roleIds, state.roles.platforms);
  const stats = store.getUserStats(targetUser.id);
  const feedbackShipped = stats.bugsFixed + stats.featuresShipped;
  const joinedMs = targetMember?.joined_at ? Date.parse(targetMember.joined_at) : Number.NaN;
  const joinedText = Number.isFinite(joinedMs)
    ? `<t:${Math.floor(joinedMs / 1000)}:D>`
    : 'Unknown';
  const displayName =
    targetMember?.nick || targetUser.global_name || targetUser.username || 'Listener';

  return {
    embeds: [
      {
        color: rank.color,
        title: 'ECHOLITH LISTENER PASS',
        thumbnail: { url: getUserAvatarUrl(targetUser) },
        fields: [
          { name: 'Listener', value: `**${displayName}**\n<@${targetUser.id}>`, inline: true },
          { name: 'Joined', value: joinedText, inline: true },
          { name: 'Badges', value: badges.join(' · '), inline: false },
          {
            name: 'Platforms',
            value: platforms.length > 0 ? platforms.join(' · ') : 'Not selected yet',
            inline: false,
          },
          {
            name: 'Community Stats',
            value: `Tracks: **${stats.tracksShared}** · Themes: **${stats.themesShared}** · Bugs/Ideas: **${feedbackShipped}** · Invites: **${stats.invitesCount}** · Certified Crowns: **${stats.hallOfFameCount}**`,
            inline: false,
          },
        ],
        footer: { text: 'ECHOLITH // AUDIO LAB' },
      },
    ],
    components: [
      {
        type: 1,
        components: [{ type: 2, style: 5, label: 'Open ECHOLITH', url: config.webUrl }],
      },
    ],
  };
}

export async function buildPromptResponse(interaction) {
  let isAdmin = false;
  try {
    isAdmin = (BigInt(interaction.member?.permissions || '0') & 8n) === 8n;
  } catch {
    isAdmin = false;
  }
  if (!isAdmin) {
    return {
      flags: 64,
      embeds: [
        {
          color: 0xf43f5e,
          title: 'Admin Only',
          description: 'Only server administrators can publish a TRACK OF THE DAY prompt.',
        },
      ],
    };
  }

  const opts = interaction.data?.options || [];
  const customTopic = opts.find((o) => o.name === 'topic')?.value || '';
  const picked = pickPromptTopic(customTopic, state.lastPromptIndex);
  state.lastPromptIndex = picked.index;

  const targetChannelId = state.channels.shareMusicId || interaction.channel_id;
  const sent = await discordRest('POST', `/channels/${targetChannelId}/messages`, {
    body: {
      embeds: [
        {
          color: 0x8b5cf6,
          title: 'TRACK OF THE DAY',
          description: `**${picked.topic}**\n\nDrop your reply below with a link, artist name, or ECHOLITH Share Card.`,
          timestamp: new Date().toISOString(),
          footer: { text: 'ECHOLITH // COMMUNITY PROMPT' },
        },
      ],
    },
  });

  if (!sent.ok) {
    return {
      flags: 64,
      embeds: [
        {
          color: 0xf43f5e,
          title: 'Failed to Publish Prompt',
          description: `Discord API returned: ${sent.error}`,
        },
      ],
    };
  }

  if (sent.data?.id) {
    const boltReact = reactionIdentifier(state.emojis.bolt, '⚡');
    await discordRest(
      'PUT',
      `/channels/${targetChannelId}/messages/${sent.data.id}/reactions/${boltReact}/@me`
    );
  }

  return {
    flags: 64,
    content: `Published TRACK OF THE DAY prompt in <#${targetChannelId}>.`,
  };
}

function formatDb(value) {
  return value > 0 ? `+${value} dB` : `${value} dB`;
}

export function buildVibeResponse(interaction) {
  const opts = interaction.data?.options || [];
  const moodId = String(opts.find((o) => o.name === 'mood')?.value || 'night-drive');
  const recipe = DSP_VIBE_RECIPES[moodId] || DSP_VIBE_RECIPES['night-drive'];
  const deepLink = buildDspDeepLinkUrl(
    {
      vibe: recipe.id,
      speed: recipe.speed,
      reverb: recipe.reverb,
      bass: recipe.bass,
      spatial: recipe.spatial,
      preset: recipe.label,
    },
    config.webUrl
  );

  return {
    embeds: [
      {
        color: recipe.color,
        title: `AUDIO LAB VIBE: ${recipe.label.toUpperCase()}`,
        description: recipe.summary,
        fields: [
          { name: 'Speed', value: `\`${recipe.speed.toFixed(2)}x\``, inline: true },
          { name: 'Reverb', value: `\`${recipe.reverb}%\``, inline: true },
          { name: 'Bass', value: `\`${formatDb(recipe.bass)}\``, inline: true },
          { name: 'Spatial 8D', value: recipe.spatial ? '`ON`' : '`OFF`', inline: true },
          { name: 'Visual Tip', value: recipe.visualTip, inline: false },
        ],
        footer: { text: 'ECHOLITH // AUDIO LAB PRESET' },
      },
    ],
    components: [
      {
        type: 1,
        components: [{ type: 2, style: 5, label: 'Apply in ECHOLITH', url: deepLink }],
      },
    ],
  };
}

export function buildPresetResponse(interaction) {
  const opts = interaction.data?.options || [];
  const rawName = opts.find((o) => o.name === 'name')?.value || 'Custom DSP';
  const name = sanitizePresetName(rawName) || 'Custom DSP';
  const rawSpeed = opts.find((o) => o.name === 'speed')?.value;
  const rawReverb = opts.find((o) => o.name === 'reverb')?.value;
  const rawBass = opts.find((o) => o.name === 'bass')?.value;
  const rawSpatial = opts.find((o) => o.name === 'spatial')?.value;
  const rawNote = sanitizeDashes(opts.find((o) => o.name === 'note')?.value || '').trim();

  const speed = clampNumber(rawSpeed ?? 1.0, DSP_SPEED_MIN, DSP_SPEED_MAX, 2);
  const reverb = clampNumber(rawReverb ?? 0, DSP_REVERB_MIN, DSP_REVERB_MAX, 0);
  const bass = clampNumber(rawBass ?? 0, DSP_BASS_MIN, DSP_BASS_MAX, 1);
  const spatial = Boolean(rawSpatial);

  const deepLink = buildDspDeepLinkUrl(
    { speed, reverb, bass, spatial, preset: name },
    config.webUrl
  );

  const user = interaction.member?.user || interaction.user;
  const authorName = interaction.member?.nick || user?.global_name || user?.username || 'Listener';

  return {
    embeds: [
      {
        color: 0x8b5cf6,
        title: `DSP PRESET: ${name}`,
        description: rawNote
          ? `Shared by **${authorName}**.\n\n> ${rawNote}`
          : `Custom Audio Lab recipe shared by **${authorName}**.`,
        fields: [
          { name: 'Speed', value: `\`${speed.toFixed(2)}x\``, inline: true },
          { name: 'Reverb', value: `\`${reverb}%\``, inline: true },
          { name: 'Bass', value: `\`${formatDb(bass)}\``, inline: true },
          { name: 'Spatial 8D', value: spatial ? '`ON`' : '`OFF`', inline: true },
          { name: 'Author', value: user?.id ? `<@${user.id}>` : authorName, inline: true },
        ],
        footer: { text: 'ECHOLITH // SHARED DSP PRESET' },
      },
    ],
    components: [
      {
        type: 1,
        components: [{ type: 2, style: 5, label: 'Apply in ECHOLITH', url: deepLink }],
      },
    ],
  };
}

export async function buildEventResponse(interaction) {
  let isAdmin = false;
  try {
    isAdmin = (BigInt(interaction.member?.permissions || '0') & 8n) === 8n;
  } catch {
    isAdmin = false;
  }
  if (!isAdmin) {
    return {
      flags: 64,
      embeds: [
        {
          color: 0xf43f5e,
          title: 'Admin Only',
          description: 'Only server administrators can schedule listening events.',
        },
      ],
    };
  }

  const opts = interaction.data?.options || [];
  const title = sanitizeDashes(opts.find((o) => o.name === 'title')?.value || '').trim().slice(0, 90);
  const inHours = clampNumber(opts.find((o) => o.name === 'in_hours')?.value ?? 1, 1, 720, 0);
  const description = sanitizeDashes(opts.find((o) => o.name === 'description')?.value || '')
    .trim()
    .slice(0, 400);
  const rawJam = opts.find((o) => o.name === 'jam_link')?.value;

  let safeJamUrl = null;
  if (rawJam !== undefined && String(rawJam).trim() !== '') {
    safeJamUrl = validateEcholithJamUrl(rawJam);
    if (!safeJamUrl) {
      return {
        flags: 64,
        embeds: [
          {
            color: 0xf43f5e,
            title: 'Invalid Jam Link',
            description: 'Optional `jam_link` must be an official **https://echolith.web.app** URL.',
          },
        ],
      };
    }
  }

  const voiceChannelId = state.channels.listeningLoungeId || state.channels.jamSession1Id;
  if (!voiceChannelId) {
    return {
      flags: 64,
      embeds: [
        {
          color: 0xf43f5e,
          title: 'Voice Channel Missing',
          description: 'Could not find the Listening Lounge voice channel on this server.',
        },
      ],
    };
  }

  const startMs = Date.now() + inHours * 60 * 60 * 1000;
  const startUnix = Math.floor(startMs / 1000);
  const guildId = interaction.guild_id || config.guildId;

  const created = await discordRest('POST', `/guilds/${guildId}/scheduled-events`, {
    body: {
      channel_id: voiceChannelId,
      name: title || 'ECHOLITH Listening Session',
      privacy_level: 2,
      scheduled_start_time: new Date(startMs).toISOString(),
      description:
        description || 'Live synchronized listening session in ECHOLITH Listening Lounge.',
      entity_type: 2,
    },
    reason: 'Scheduled listening event via /event',
  });

  if (!created.ok || !created.data?.id) {
    return {
      flags: 64,
      embeds: [
        {
          color: 0xf43f5e,
          title: 'Failed to Create Event',
          description: `Discord API returned: ${created.error}`,
        },
      ],
    };
  }

  const eventUrl = `https://discord.com/events/${guildId}/${created.data.id}`;
  const announceId = state.channels.announcementsId || interaction.channel_id;
  const buttons = [{ type: 2, style: 5, label: 'Open Discord Event', url: eventUrl }];
  if (safeJamUrl) {
    buttons.push({ type: 2, style: 5, label: 'Join Jam Room', url: safeJamUrl });
  }

  await discordRest('POST', `/channels/${announceId}/messages`, {
    body: {
      embeds: [
        {
          color: 0x8b5cf6,
          title: `UPCOMING EVENT: ${created.data.name}`,
          url: eventUrl,
          description: [
            description || 'Join us in **Listening Lounge** for a live community session.',
            '',
            `Starts: <t:${startUnix}:F> (<t:${startUnix}:R>)`,
            `Stage: <#${voiceChannelId}>`,
          ].join('\n'),
          footer: { text: 'ECHOLITH // SCHEDULED SESSION' },
        },
      ],
      components: [{ type: 1, components: buttons }],
    },
  });

  return {
    flags: 64,
    content: `Scheduled **${created.data.name}** (<t:${startUnix}:R>) and posted the announcement in <#${announceId}>.`,
  };
}

export function buildFriendResponse(interaction) {
  const opts = interaction.data?.options || [];
  const rawCode = opts.find((o) => o.name === 'code')?.value || '';
  const rawNote = String(opts.find((o) => o.name === 'note')?.value || '').trim();
  const normalizedCode = normalizeFriendCode(rawCode);

  if (!normalizedCode) {
    return {
      flags: 64,
      embeds: [
        {
          color: 0xf43f5e,
          title: 'Invalid Friend Code',
          description:
            'Use format `MNL-XXXXXX` (4 to 10 letters/digits after `MNL-`, or pass a bare 6-character code like `72ZLBN`). You can copy your code inside **Friends & Blend** in ECHOLITH.',
        },
      ],
    };
  }

  const friendUrl = buildFriendDeepLinkUrl(normalizedCode, config.webUrl);
  const user = interaction.member?.user || interaction.user;
  const displayName = sanitizeDashes(
    interaction.member?.nick || user?.global_name || user?.username || 'Listener'
  );
  const safeNote = sanitizeDashes(rawNote).slice(0, 160);

  const lines = [
    `**${displayName}** shared their ECHOLITH friend code for live listening status and Taste Blend.`,
  ];
  if (safeNote) {
    lines.push('', `> ${safeNote}`);
  }

  return {
    allowed_mentions: { parse: [] },
    embeds: [
      {
        color: 0x22d3ee,
        title: `ADD FRIEND · ${displayName}`,
        thumbnail: { url: getUserAvatarUrl(user) },
        description: lines.join('\n'),
        fields: [
          { name: 'Friend Code', value: `\`${normalizedCode}\``, inline: true },
          { name: 'Listener', value: user?.id ? `<@${user.id}>` : displayName, inline: true },
        ],
        timestamp: new Date().toISOString(),
        footer: { text: 'ECHOLITH // FRIENDS & BLEND' },
      },
    ],
    components: [
      {
        type: 1,
        components: [{ type: 2, style: 5, label: 'Add Friend in ECHOLITH', url: friendUrl }],
      },
    ],
  };
}
