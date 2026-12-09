import { assertConfig, config } from './config.js';
import { discordRest } from './discordApi.js';
import {
  buildDownloadResponse,
  buildJamResponse,
  buildStatusResponse,
  getGuildMeta,
} from './commands.js';
import { registerGuildCommands } from './register.js';

assertConfig();

const DEFAULT_GATEWAY_URL = 'wss://gateway.discord.gg/?v=10&encoding=json';
const INTENT_GUILDS = 1 << 0;
const INTENT_GUILD_MEMBERS = 1 << 1;

const PRESENCE = {
  since: null,
  status: 'online',
  afk: false,
  activities: [
    {
      name: 'ECHOLITH · echolith.web.app',
      type: 2,
    },
  ],
};

let ws = null;
let heartbeatTimeout = null;
let heartbeatTimer = null;
let reconnectTimer = null;
let heartbeatAcked = true;
let lastSeq = null;
let sessionId = null;
let resumeGatewayUrl = null;
let allowMembersIntent = true;
let reconnectAttempt = 0;
let shuttingDown = false;

function clearHeartbeat() {
  if (heartbeatTimeout) {
    clearTimeout(heartbeatTimeout);
    heartbeatTimeout = null;
  }
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function sendGateway(payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function startHeartbeat(intervalMs) {
  clearHeartbeat();
  heartbeatAcked = true;
  const firstDelay = Math.max(500, Math.floor(intervalMs * Math.random()));
  const tick = () => {
    if (!heartbeatAcked) {
      console.warn('[BOT] Heartbeat ACK missed; reconnecting session.');
      try {
        ws?.close(4000, 'Heartbeat timeout');
      } catch {}
      return;
    }
    heartbeatAcked = false;
    sendGateway({ op: 1, d: lastSeq });
  };
  heartbeatTimeout = setTimeout(() => {
    heartbeatTimeout = null;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    tick();
    heartbeatTimer = setInterval(tick, intervalMs);
  }, firstDelay);
}

function sendIdentify() {
  const intents = allowMembersIntent
    ? INTENT_GUILDS | INTENT_GUILD_MEMBERS
    : INTENT_GUILDS;
  sendGateway({
    op: 2,
    d: {
      token: config.botToken,
      intents,
      properties: {
        os: process.platform,
        browser: 'echolith-bot',
        device: 'echolith-bot',
      },
      presence: PRESENCE,
    },
  });
}

function sendResume() {
  sendGateway({
    op: 6,
    d: {
      token: config.botToken,
      session_id: sessionId,
      seq: lastSeq,
    },
  });
}

async function handleMemberAdd(member) {
  try {
    const user = member?.user;
    const guildId = member?.guild_id;
    if (!user || user.bot || !guildId) return;

    const meta = await getGuildMeta(guildId);
    if (meta.listenerRoleId) {
      const r = await discordRest(
        'PUT',
        `/guilds/${guildId}/members/${user.id}/roles/${meta.listenerRoleId}`,
        { reason: 'Auto-assign Listener role on join' }
      );
      if (!r.ok) {
        console.warn(`[BOT] Could not assign Listener to ${user.id}: ${r.error}`);
      }
    }

    const guildRes = await discordRest('GET', `/guilds/${guildId}?with_counts=true`);
    const memberCount = guildRes.ok ? guildRes.data?.approximate_member_count : null;
    if (typeof memberCount === 'number' && memberCount < config.earlyAdopterLimit) {
      if (meta.earlyAdopterRoleId) {
        const er = await discordRest(
          'PUT',
          `/guilds/${guildId}/members/${user.id}/roles/${meta.earlyAdopterRoleId}`,
          { reason: 'Auto-assign Early Adopter role (<50 members)' }
        );
        if (!er.ok) {
          console.warn(`[BOT] Could not assign Early Adopter to ${user.id}: ${er.error}`);
        }
      }

      if (meta.generalChannelId) {
        await discordRest('POST', `/channels/${meta.generalChannelId}/messages`, {
          body: {
            content: `Welcome to **ECHOLITH**, <@${user.id}>.`,
            allowed_mentions: { users: [user.id] },
            embeds: [
              {
                color: 0x22d3ee,
                description:
                  `You are listener **#${memberCount}**, so you received the limited **Early Adopter** role. Open **echolith.web.app**, tune your DSP rack, or jump into a Jam room.`,
                footer: { text: 'ECHOLITH // EARLY ADOPTER' },
              },
            ],
          },
        });
      }
    }
  } catch (err) {
    console.warn('[BOT] GuildMemberAdd error:', err?.message || err);
  }
}

async function handleInteraction(interaction) {
  if (!interaction || interaction.type !== 2) return;
  const cmdName = interaction.data?.name;
  const { id, token } = interaction;
  if (!cmdName || !id || !token) return;

  try {
    if (cmdName === 'jam') {
      const data = await buildJamResponse(interaction);
      await discordRest('POST', `/interactions/${id}/${token}/callback`, {
        body: { type: 4, data },
        auth: false,
      });
      return;
    }

    if (cmdName === 'status' || cmdName === 'download') {
      const ack = await discordRest('POST', `/interactions/${id}/${token}/callback`, {
        body: { type: 5 },
        auth: false,
      });
      if (!ack.ok) return;

      const data =
        cmdName === 'status' ? await buildStatusResponse() : await buildDownloadResponse();
      await discordRest('PATCH', `/webhooks/${config.clientId}/${token}/messages/@original`, {
        body: data,
        auth: false,
      });
    }
  } catch (err) {
    console.error(`[BOT] Interaction /${cmdName} error:`, err?.message || err);
  }
}

function handleDispatch(eventName, data) {
  if (eventName === 'READY') {
    sessionId = data.session_id || null;
    resumeGatewayUrl = data.resume_gateway_url
      ? `${data.resume_gateway_url.replace(/\/+$/, '')}/?v=10&encoding=json`
      : null;
    reconnectAttempt = 0;
    const rssMb = (process.memoryUsage().rss / (1024 * 1024)).toFixed(1);
    console.log(
      `[BOT] Online as ${data.user?.username} (membersIntent=${allowMembersIntent}, rss=${rssMb}MB)`
    );
    return;
  }
  if (eventName === 'RESUMED') {
    reconnectAttempt = 0;
    console.log('[BOT] Gateway session resumed.');
    return;
  }
  if (eventName === 'GUILD_MEMBER_ADD') {
    void handleMemberAdd(data);
    return;
  }
  if (eventName === 'INTERACTION_CREATE') {
    void handleInteraction(data);
  }
}

function scheduleReconnect(resetSession = false) {
  if (shuttingDown) return;
  if (resetSession) {
    sessionId = null;
    lastSeq = null;
    resumeGatewayUrl = null;
  }
  clearTimeout(reconnectTimer);
  const delayMs = Math.min(30000, 1500 * Math.pow(2, Math.min(reconnectAttempt, 4)));
  reconnectAttempt++;
  reconnectTimer = setTimeout(connectGateway, delayMs);
}

function connectGateway() {
  if (shuttingDown) return;
  clearHeartbeat();
  const url = sessionId && resumeGatewayUrl ? resumeGatewayUrl : DEFAULT_GATEWAY_URL;
  ws = new WebSocket(url);

  ws.addEventListener('message', (event) => {
    let packet;
    try {
      packet = JSON.parse(String(event.data));
    } catch {
      return;
    }
    const { op, d, s, t } = packet;
    if (typeof s === 'number') lastSeq = s;

    if (op === 10 && d?.heartbeat_interval) {
      startHeartbeat(d.heartbeat_interval);
      if (sessionId && lastSeq !== null) {
        sendResume();
      } else {
        sendIdentify();
      }
    } else if (op === 11) {
      heartbeatAcked = true;
    } else if (op === 1) {
      sendGateway({ op: 1, d: lastSeq });
    } else if (op === 0 && t) {
      handleDispatch(t, d);
    } else if (op === 7) {
      ws?.close(4000, 'Reconnect requested');
    } else if (op === 9) {
      const resumable = Boolean(d);
      setTimeout(() => {
        if (resumable && sessionId) sendResume();
        else {
          sessionId = null;
          lastSeq = null;
          sendIdentify();
        }
      }, 1500);
    }
  });

  ws.addEventListener('close', (event) => {
    clearHeartbeat();
    const code = event.code;
    if (code === 4014 && allowMembersIntent) {
      console.warn(
        '[BOT] Server Members Intent is disabled in Discord Developer Portal. Falling back to slash commands only (enable SERVER MEMBERS INTENT to auto-assign join roles).'
      );
      allowMembersIntent = false;
      scheduleReconnect(true);
      return;
    }
    if (code === 4004) {
      console.error('[BOT] Authentication failed (HTTP/WS 4004). Check DISCORD_BOT_TOKEN.');
      process.exit(1);
    }
    const nonResumable = code === 4003 || code === 4007 || code === 4009;
    console.warn(`[BOT] Gateway closed (code=${code}). Reconnecting...`);
    scheduleReconnect(nonResumable);
  });

  ws.addEventListener('error', (err) => {
    console.warn('[BOT] Gateway socket error:', err?.message || 'connection error');
  });
}

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  clearHeartbeat();
  clearTimeout(reconnectTimer);
  console.log(`[BOT] Shutting down on ${signal}...`);
  try {
    ws?.close(1000, 'Shutdown');
  } catch {}
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

registerGuildCommands()
  .catch((err) => console.warn('[BOT]', err.message))
  .finally(() => connectGateway());
