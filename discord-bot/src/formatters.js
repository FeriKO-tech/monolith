import {
  PLATFORM_ROLE_NAMES,
  STAT_PREFIX_EARLY,
  STAT_PREFIX_LISTENERS,
  STAT_PREFIX_NODE,
} from './guildState.js';

export const DSP_SPEED_MIN = 0.65;
export const DSP_SPEED_MAX = 1.5;
export const DSP_REVERB_MIN = 0;
export const DSP_REVERB_MAX = 100;
export const DSP_BASS_MIN = -12;
export const DSP_BASS_MAX = 12;
export const STAT_PATCH_MIN_INTERVAL_MS = 6 * 60 * 1000;

const FRIEND_CODE_FULL_RE = /^MNL-[A-Z0-9]{4,10}$/;
const FRIEND_CODE_BARE_RE = /^[A-Z0-9]{6}$/;

export const DSP_VIBE_RECIPES = {
  'night-drive': {
    id: 'night-drive',
    label: 'Night Drive',
    color: 0x22d3ee,
    speed: 0.94,
    reverb: 28,
    bass: 4,
    spatial: true,
    visualTip: 'Theater Mode: Wave or OLED Edge: Aurora (Cyan)',
    summary: 'Wide midnight glow with subtle low-end punch and gentle 8D motion.',
  },
  '2am-slowed': {
    id: '2am-slowed',
    label: '2 AM Slowed',
    color: 0x8b5cf6,
    speed: 0.84,
    reverb: 45,
    bass: 3,
    spatial: false,
    visualTip: 'OLED Edge: Wave (Violet) or Theater Mode: Mesh',
    summary: 'Classic slowed drop with lush stereo hall tail and warm softened highs.',
  },
  'cyberpunk-focus': {
    id: 'cyberpunk-focus',
    label: 'Cyberpunk Focus',
    color: 0x38bdf8,
    speed: 1.0,
    reverb: 14,
    bass: 2,
    spatial: false,
    visualTip: 'Theater Mode: 3D WebGL or Bars (144Hz desktop)',
    summary: 'Crisp full-tempo clarity tuned for late-night coding and deep focus.',
  },
  'bass-mode': {
    id: 'bass-mode',
    label: 'Bass Mode',
    color: 0xf43f5e,
    speed: 1.0,
    reverb: 8,
    bass: 8,
    spatial: false,
    visualTip: 'OLED Edge: Bars (High thickness) for instant sub kick response',
    summary: 'Heavy +8 dB sub-bass shelf keeping transients tight and clean.',
  },
  'lofi-chill': {
    id: 'lofi-chill',
    label: 'Lo-Fi Chill',
    color: 0xa855f7,
    speed: 0.9,
    reverb: 34,
    bass: 2,
    spatial: false,
    visualTip: 'Pair with offline Rain or Vinyl ambience inside DSP FX Studio',
    summary: 'Relaxed tape tempo with cozy reverb and rolled-off treble.',
  },
};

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

export function sanitizePresetName(raw) {
  return sanitizeDashes(raw)
    .replace(/[\u0000-\u001F\u007F<>"{}[\]\\`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 32)
    .trim();
}

export function clampNumber(value, min, max, decimals = 2) {
  const num = Number(value);
  if (!Number.isFinite(num)) return min;
  const clamped = Math.max(min, Math.min(max, num));
  const factor = Math.pow(10, decimals);
  return Math.round(clamped * factor) / factor;
}

export function buildDspDeepLinkUrl(
  { vibe, speed, reverb, bass, spatial, preset },
  baseUrl = 'https://echolith.web.app'
) {
  const url = new URL(baseUrl);
  if (vibe && Object.prototype.hasOwnProperty.call(DSP_VIBE_RECIPES, vibe)) {
    url.searchParams.set('vibe', vibe);
  }
  if (speed !== undefined && speed !== null && Number.isFinite(Number(speed))) {
    url.searchParams.set('speed', String(clampNumber(speed, DSP_SPEED_MIN, DSP_SPEED_MAX, 2)));
  }
  if (reverb !== undefined && reverb !== null && Number.isFinite(Number(reverb))) {
    url.searchParams.set('reverb', String(clampNumber(reverb, DSP_REVERB_MIN, DSP_REVERB_MAX, 0)));
  }
  if (bass !== undefined && bass !== null && Number.isFinite(Number(bass))) {
    url.searchParams.set('bass', String(clampNumber(bass, DSP_BASS_MIN, DSP_BASS_MAX, 1)));
  }
  if (typeof spatial === 'boolean') {
    url.searchParams.set('spatial', spatial ? '1' : '0');
  }
  const cleanName = sanitizePresetName(preset);
  if (cleanName) {
    url.searchParams.set('preset', cleanName);
  }
  return url.toString();
}

export function formatMemberNumber(count) {
  const safe = Number.isFinite(count) && count > 0 ? Math.floor(count) : 1;
  return `Listener #${String(safe).padStart(3, '0')}`;
}

export function normalizeFriendCode(raw) {
  const upper = String(raw || '').trim().toUpperCase();
  if (!upper) return null;
  const candidate = FRIEND_CODE_BARE_RE.test(upper) ? `MNL-${upper}` : upper;
  return FRIEND_CODE_FULL_RE.test(candidate) ? candidate : null;
}

export function buildFriendDeepLinkUrl(code, baseUrl = 'https://echolith.web.app') {
  const normalized = normalizeFriendCode(code);
  if (!normalized) return null;
  const url = new URL(baseUrl);
  url.searchParams.set('friend', normalized);
  return url.toString();
}

export function computeHumanCount({
  humanMembersSynced = false,
  humanSetSize = 0,
  approxMemberCount = null,
  knownBotCount = 1,
}) {
  if (humanMembersSynced && Number.isFinite(humanSetSize) && humanSetSize >= 0) {
    return Math.floor(humanSetSize);
  }
  if (typeof approxMemberCount === 'number' && Number.isFinite(approxMemberCount)) {
    const safeBots = Number.isFinite(knownBotCount) && knownBotCount >= 0 ? Math.floor(knownBotCount) : 0;
    return Math.max(1, Math.floor(approxMemberCount) - safeBots);
  }
  return null;
}

export function computeStatPatchDelayMs(
  lastPatchedAt,
  now = Date.now(),
  minIntervalMs = STAT_PATCH_MIN_INTERVAL_MS
) {
  if (typeof lastPatchedAt !== 'number' || !Number.isFinite(lastPatchedAt) || lastPatchedAt <= 0) {
    return 0;
  }
  const elapsed = now - lastPatchedAt;
  if (elapsed >= minIntervalMs) return 0;
  return Math.max(0, Math.ceil(minIntervalMs - elapsed));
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
  const short = cleaned.slice(0, 20).trim() || 'Listener';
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
  if (roleConfig.insiderId && set.has(roleConfig.insiderId)) {
    return { label: '✦ Insider', color: 0xec4899 };
  }
  if (roleConfig.bugHunterId && set.has(roleConfig.bugHunterId)) {
    return { label: '⌖ Bug Hunter', color: 0x10b981 };
  }
  return { label: '♪ Listener', color: 0x8b5cf6 };
}

export function resolveMemberBadges(roleIds, roleConfig) {
  const set = new Set(Array.isArray(roleIds) ? roleIds : []);
  const ordered = [
    [roleConfig.founderId, '◈ Founder'],
    [roleConfig.coreTeamId, '✦ Core Team'],
    [roleConfig.supporterId, '◈ Supporter'],
    [roleConfig.earlyAdopterId, '⚡ Early Adopter'],
    [roleConfig.bugHunterId, '⌖ Bug Hunter'],
    [roleConfig.insiderId, '✦ Insider'],
    [roleConfig.listenerId, '♪ Listener'],
  ];
  const badges = [];
  for (const [id, label] of ordered) {
    if (id && set.has(id)) badges.push(label);
  }
  return badges.length > 0 ? badges : ['♪ Listener'];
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

export function detectUsedInvite(prevMap, nextInvites) {
  if (!(prevMap instanceof Map) || !Array.isArray(nextInvites)) return null;
  const matches = [];
  for (const inv of nextInvites) {
    if (!inv?.code) continue;
    const prev = prevMap.get(inv.code);
    const prevUses = prev ? prev.uses : 0;
    const nextUses = typeof inv.uses === 'number' ? inv.uses : 0;
    if (nextUses > prevUses) {
      matches.push({
        code: inv.code,
        delta: nextUses - prevUses,
        inviterId: inv.inviter?.id || prev?.inviterId || null,
        inviterBot: Boolean(inv.inviter?.bot || prev?.inviterBot),
      });
    }
  }
  if (matches.length !== 1) return null;
  const hit = matches[0];
  if (!hit.inviterId || hit.inviterBot) return null;
  return hit;
}

export function isHallOfFameEmoji(emoji, crownEmoji) {
  if (!emoji) return false;
  if (crownEmoji?.id && emoji.id === crownEmoji.id) return true;
  if (typeof emoji.name === 'string' && emoji.name === 'echo_crown') return true;
  if (!emoji.id && emoji.name === '👑') return true;
  return false;
}

export function getHumanCrownCount(reactions, crownEmoji) {
  if (!Array.isArray(reactions)) return 0;
  let total = 0;
  for (const r of reactions) {
    if (!isHallOfFameEmoji(r?.emoji, crownEmoji)) continue;
    const rawCount = typeof r.count === 'number' ? r.count : 0;
    total += Math.max(0, rawCount - (r.me ? 1 : 0));
  }
  return total;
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

export function buildListenerPassEmbed({
  user,
  displayName,
  memberCount,
  isEarly,
  earlyLimit = 50,
  channels,
  inviterId = null,
  inviterUnlockedInsider = false,
}) {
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
  const lines = [
    `Welcome to **ECHOLITH**, ${mention}.`,
    '',
    `Pass: \`${formatMemberNumber(safeCount)}\``,
    `Status: **${statusLine}**`,
    `Start here: ${navParts.join(' · ')}`,
  ];
  if (inviterId) {
    lines.push(
      inviterUnlockedInsider
        ? `Invited by: <@${inviterId}> (unlocked **✦ Insider**)`
        : `Invited by: <@${inviterId}>`
    );
  }

  return {
    color: isEarly ? 0x8b5cf6 : 0x22d3ee,
    title: 'NEW LISTENER CONNECTED',
    thumbnail: { url: getUserAvatarUrl(user) },
    description: lines.join('\n'),
    timestamp: new Date().toISOString(),
    footer: { text: 'ECHOLITH // LISTENER PASS' },
  };
}
