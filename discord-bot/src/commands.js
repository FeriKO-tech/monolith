import { config } from './config.js';
import { discordRest, normalizeName } from './discordApi.js';

const RELEASE_CACHE_TTL_MS = 5 * 60 * 1000;
const META_CACHE_TTL_MS = 5 * 60 * 1000;

let releaseCache = { data: null, expiresAt: 0 };
const guildMetaCache = new Map();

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
];

export async function getGuildMeta(guildId) {
  const now = Date.now();
  const cached = guildMetaCache.get(guildId);
  if (cached && cached.expiresAt > now) return cached;

  const [rolesRes, channelsRes] = await Promise.all([
    discordRest('GET', `/guilds/${guildId}/roles`),
    discordRest('GET', `/guilds/${guildId}/channels`),
  ]);

  const roles = rolesRes.ok && Array.isArray(rolesRes.data) ? rolesRes.data : [];
  const channels = channelsRes.ok && Array.isArray(channelsRes.data) ? channelsRes.data : [];

  const findRoleId = (names) =>
    roles.find((r) => !r.managed && names.includes(normalizeName(r.name)))?.id || null;

  const meta = {
    listenerRoleId: findRoleId(['listener', 'member']),
    earlyAdopterRoleId: findRoleId(['early adopter', 'early member']),
    jamPingsRoleId: findRoleId(['jam pings']),
    generalChannelId:
      channels.find((c) => c.type === 0 && normalizeName(c.name) === 'general')?.id || null,
    expiresAt: now + META_CACHE_TTL_MS,
  };

  if (rolesRes.ok && channelsRes.ok) {
    guildMetaCache.set(guildId, meta);
  }
  return meta;
}

export function validateEcholithJamUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > 512 || /\s/.test(trimmed)) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password || parsed.port) return null;
  const host = parsed.hostname.toLowerCase();
  if (host !== 'echolith.web.app' && host !== 'www.echolith.web.app') return null;
  return parsed.toString();
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

async function probeEndpoint(url, method = 'GET') {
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
      publishedAt: raw.published_at || null,
    };
    releaseCache = { data: parsed, expiresAt: now + RELEASE_CACHE_TTL_MS };
    return parsed;
  } catch {
    return releaseCache.data;
  }
}

export async function buildStatusResponse() {
  const [nodeProbe, webHead] = await Promise.all([
    probeEndpoint(config.nodeHealthUrl, 'GET'),
    probeEndpoint(config.webUrl, 'HEAD'),
  ]);
  const webProbe = webHead.ok ? webHead : await probeEndpoint(config.webUrl, 'GET');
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

  const buttons = [
    { type: 2, style: 5, label: 'Web App', url: config.webUrl },
    { type: 2, style: 5, label: 'Windows (.exe)', url: exeUrl },
    { type: 2, style: 5, label: 'Android (.apk)', url: apkUrl },
    { type: 2, style: 5, label: 'iOS (.ipa)', url: ipaUrl },
  ];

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
    components: [{ type: 1, components: buttons }],
  };
}

export async function buildJamResponse(interaction) {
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
  const safeNote = rawNote.replace(/[\u2013\u2014]/g, '-');
  const meta = interaction.guild_id ? await getGuildMeta(interaction.guild_id) : null;
  const jamRoleId = meta?.jamPingsRoleId || null;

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
