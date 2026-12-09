import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function loadLocalEnvFile() {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const envPath = path.resolve(dir, '..', '.env');
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    if (!key || process.env[key]) continue;
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

loadLocalEnvFile();

export const config = {
  botToken: (process.env.DISCORD_BOT_TOKEN || '').trim(),
  clientId: (process.env.DISCORD_CLIENT_ID || '').trim(),
  guildId: (process.env.DISCORD_GUILD_ID || '').trim(),
  dataDir: (process.env.BOT_DATA_DIR || './data').trim() || './data',
  webUrl: 'https://echolith.web.app',
  nodeHealthUrl: 'https://monolith-node.duckdns.org/api/health',
  githubLatestReleaseUrl:
    'https://api.github.com/repos/FeriKO-tech/echolith-releases/releases/latest',
  githubReleasesPageUrl:
    'https://github.com/FeriKO-tech/echolith-releases/releases/latest',
  earlyAdopterLimit: 50,
  insiderInviteThreshold: 3,
  hallOfFameThreshold: 4,
};

export function assertConfig() {
  const missing = [];
  if (!config.botToken) missing.push('DISCORD_BOT_TOKEN');
  if (!config.clientId) missing.push('DISCORD_CLIENT_ID');
  if (!config.guildId) missing.push('DISCORD_GUILD_ID');
  if (missing.length > 0) {
    console.error(`[BOT CONFIG] Missing required env vars: ${missing.join(', ')}`);
    process.exit(1);
  }
}
