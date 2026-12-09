import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertConfig, config } from './config.js';
import { discordRest } from './discordApi.js';
import { COMMAND_DEFINITIONS } from './commands.js';

export async function registerGuildCommands() {
  const res = await discordRest(
    'PUT',
    `/applications/${config.clientId}/guilds/${config.guildId}/commands`,
    { body: COMMAND_DEFINITIONS }
  );
  if (!res.ok) {
    throw new Error(`Command registration failed (${res.status}): ${res.error}`);
  }
  const names = (res.data || []).map((c) => `/${c.name}`).join(', ');
  console.log(`[BOT] Registered guild commands (${config.guildId}): ${names}`);
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  assertConfig();
  registerGuildCommands().catch((err) => {
    console.error('[BOT]', err.message);
    process.exit(1);
  });
}
