import { config } from './config.js';
import { discordRest } from './discordApi.js';
import { reactionIdentifier, state } from './guildState.js';
import {
  extractPlatformNames,
  getUserAvatarUrl,
  pickPromptTopic,
  resolveMemberRank,
  sanitizeDashes,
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
  const platforms = extractPlatformNames(roleIds, state.roles.platforms);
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
          { name: 'Status', value: `**${rank.label}**`, inline: true },
          { name: 'Joined', value: joinedText, inline: true },
          {
            name: 'Platforms',
            value: platforms.length > 0 ? platforms.join(' · ') : 'Not selected yet',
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
