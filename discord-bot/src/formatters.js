import {
  PLATFORM_ROLE_NAMES,
  STAT_PREFIX_EARLY,
  STAT_PREFIX_LISTENERS,
  STAT_PREFIX_NODE,
} from './guildState.js';

export const TRACK_OF_THE_DAY_PROMPTS = [
  'Drop one track that hits 10x harder in Slowed + Reverb.',
  'Best 2 AM night drive track in your rotation right now?',
  'Show a screenshot of your current Theme Studio palette or share your MNLTH: code.',
  'Which song sounds unreal with 8D spatial panning turned on?',
  'Share one underrated track with low views that deserves way more listeners.',
  'Drop your go-to sub-bass track for testing the +8dB DSP EQ boost.',
  'What is your favorite late-night coding, studying, or deep focus album?',
  'Name a song intro or drop that gave you instant chills on the first listen.',
  'Post a 1:1 or 9:16 ECHOLITH Share Card of your most played track this week.',
  'If you opened a live Jam room right now, what is the first track in the queue?',
];

export function sanitizeDashes(value) {
  return String(value || '').replace(/[\u2013\u2014]/g, '-');
}

export function formatMemberNumber(count) {
  const safe = Number.isFinite(count) && count > 0 ? Math.floor(count) : 1;
  return `Listener #${String(safe).padStart(3, '0')}`;
}

export function formatStatNames(listenerCount, nodeOnline, earlyLimit = 50) {
  const safeCount = Number.isFinite(listenerCount) && listenerCount >= 0 ? Math.floor(listenerCount) : 0;
  const claimed = Math.min(safeCount, earlyLimit);
  return {
    listeners: `${STAT_PREFIX_LISTENERS} ${safeCount}`,
    early: `${STAT_PREFIX_EARLY} ${claimed} / ${earlyLimit}`,
    node: nodeOnline ? `${STAT_PREFIX_NODE} Online` : `${STAT_PREFIX_NODE} Restarting`,
  };
}

export function formatTempJamRoomName(displayName) {
  const cleaned = sanitizeDashes(displayName).replace(/\s+/g, ' ').trim();
  const short = (cleaned.slice(0, 20).trim() || 'Listener');
  return `◉ ${short}'s Jam`;
}

export function formatShowcaseThreadName(kind, displayName) {
  const prefix = kind === 'theme-studio' ? 'Setup' : 'Discuss';
  const cleaned = sanitizeDashes(displayName).replace(/\s+/g, ' ').trim() || 'listener';
  const maxNameLen = 100 - prefix.length - 3;
  return `${prefix} · ${cleaned.slice(0, maxNameLen).trim()}`;
}

export function getUserAvatarUrl(user) {
  if (!user?.id) {
    return 'https://cdn.discordapp.com/embed/avatars/0.png';
  }
  if (user.avatar) {
    const ext = String(user.avatar).startsWith('a_') ? 'gif' : 'png';
    return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.${ext}?size=256`;
  }
  const disc = String(user.discriminator || '0');
  if (disc !== '0' && /^\d+$/.test(disc)) {
    return `https://cdn.discordapp.com/embed/avatars/${Number(disc) % 5}.png`;
  }
  try {
    const index = Number((BigInt(user.id) >> 22n) % 6n);
    return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
  } catch {
    return 'https://cdn.discordapp.com/embed/avatars/0.png';
  }
}

export function resolveMemberRank(roleIds, roleConfig) {
  const set = new Set(Array.isArray(roleIds) ? roleIds : []);
  if (roleConfig.founderId && set.has(roleConfig.founderId)) {
    return { label: '◈ Founder', color: 0xf5c451 };
  }
  if (roleConfig.coreTeamId && set.has(roleConfig.coreTeamId)) {
    return { label: '✦ Core Team', color: 0xf43f5e };
  }
  if (roleConfig.supporterId && set.has(roleConfig.supporterId)) {
    return { label: '◈ Supporter', color: 0xa855f7 };
  }
  if (roleConfig.earlyAdopterId && set.has(roleConfig.earlyAdopterId)) {
    return { label: '⚡ Early Adopter', color: 0x22d3ee };
  }
  return { label: '♪ Listener', color: 0x8b5cf6 };
}

export function extractPlatformNames(roleIds, platformMap) {
  const set = new Set(Array.isArray(roleIds) ? roleIds : []);
  const matched = [];
  for (const label of PLATFORM_ROLE_NAMES) {
    const id = platformMap instanceof Map ? platformMap.get(label) : platformMap?.[label];
    if (id && set.has(id)) matched.push(label);
  }
  return matched;
}

export function pickPromptTopic(customTopic, lastIndex = -1, randomFn = Math.random) {
  const trimmed = sanitizeDashes(customTopic).trim();
  if (trimmed) {
    return { topic: trimmed.slice(0, 300), index: lastIndex };
  }
  const total = TRACK_OF_THE_DAY_PROMPTS.length;
  let idx = Math.floor(randomFn() * total) % total;
  if (total > 1 && idx === lastIndex) {
    idx = (idx + 1) % total;
  }
  return { topic: TRACK_OF_THE_DAY_PROMPTS[idx], index: idx };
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

export function buildListenerPassEmbed({ user, displayName, memberCount, isEarly, earlyLimit = 50, channels }) {
  const safeCount = Number.isFinite(memberCount) && memberCount > 0 ? Math.floor(memberCount) : 1;
  const claimed = Math.min(safeCount, earlyLimit);
  const statusLine = isEarly
    ? `⚡ Early Adopter · ${claimed} / ${earlyLimit} claimed`
    : '♪ Listener';
  const navParts = [
    channels.downloadsId ? `<#${channels.downloadsId}>` : '`downloads`',
    channels.generalId ? `<#${channels.generalId}>` : '`general`',
    channels.shareMusicId ? `<#${channels.shareMusicId}>` : '`share-music`',
  ];
  const mention = user?.id ? `<@${user.id}>` : `**${displayName || 'Listener'}**`;

  return {
    color: isEarly ? 0x8b5cf6 : 0x22d3ee,
    title: 'NEW LISTENER CONNECTED',
    thumbnail: { url: getUserAvatarUrl(user) },
    description: [
      `Welcome to **ECHOLITH**, ${mention}.`,
      '',
      `Pass: \`${formatMemberNumber(safeCount)}\``,
      `Status: **${statusLine}**`,
      `Start here: ${navParts.join(' · ')}`,
    ].join('\n'),
    timestamp: new Date().toISOString(),
    footer: { text: 'ECHOLITH // LISTENER PASS' },
  };
}
