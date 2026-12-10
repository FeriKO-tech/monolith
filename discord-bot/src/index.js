import { assertConfig, config } from './config.js';
import { discordRest } from './discordApi.js';
import { store } from './store.js';
import {
  applyVoiceStateUpdate,
  setVoiceSnapshot,
  state,
} from './guildState.js';
import { hydrateForumTags, runGuildBootstrap } from './bootstrap.js';
import {
  cancelPendingTempDelete,
  clearAllPendingTempDeletes,
  fetchListenerCount,
  handleInviteCreate,
  handleInviteDelete,
  handleMemberJoin,
  handleMemberRemove,
  handleReactionAdd,
  handleShowcaseMessage,
  handleThreadUpdate,
  handleVoiceChange,
  probeNodeHealth,
  scheduleEmptyTempDelete,
  startLiveStatsScheduler,
  stopLiveStatsScheduler,
} from './features.js';
import {
  buildCardResponse,
  buildDownloadResponse,
  buildEventResponse,
  buildFriendResponse,
  buildJamResponse,
  buildPresetResponse,
  buildPromptResponse,
  buildStatusResponse,
  buildVibeResponse,
} from './commands.js';
import { registerGuildCommands } from './register.js';

assertConfig();
store.load();

const DEFAULT_GATEWAY_URL = 'wss://gateway.discord.gg/?v=10&encoding=json';
const INTENT_GUILDS = 1 << 0;
const INTENT_GUILD_MEMBERS = 1 << 1;
const INTENT_GUILD_INVITES = 1 << 6;
const INTENT_GUILD_VOICE_STATES = 1 << 7;
const INTENT_GUILD_MESSAGES = 1 << 9;
const INTENT_GUILD_MESSAGE_REACTIONS = 1 << 10;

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
let bootstrapFallbackTimer = null;
let heartbeatAcked = true;
let lastSeq = null;
let sessionId = null;
let resumeGatewayUrl = null;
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
  const baseIntents =
    INTENT_GUILDS |
    INTENT_GUILD_INVITES |
    INTENT_GUILD_VOICE_STATES |
    INTENT_GUILD_MESSAGES |
    INTENT_GUILD_MESSAGE_REACTIONS;
  const intents = state.allowMembersIntent ? baseIntents | INTENT_GUILD_MEMBERS : baseIntents;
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

function triggerBootstrapOnce() {
  if (state.bootstrapStarted) return;
  state.bootstrapStarted = true;
  if (bootstrapFallbackTimer) {
    clearTimeout(bootstrapFallbackTimer);
    bootstrapFallbackTimer = null;
  }
  runGuildBootstrap({
    probeNodeHealth,
    fetchListenerCount,
    scheduleEmptyTempDelete,
  })
    .catch((err) => console.warn('[BOOTSTRAP] Unexpected error:', err?.message || err))
    .finally(() => {
      if (!shuttingDown) startLiveStatsScheduler();
    });
}

async function handleInteraction(interaction) {
  if (!interaction || interaction.type !== 2) return;
  const cmdName = interaction.data?.name;
  const { id, token } = interaction;
  if (!cmdName || !id || !token) return;

  try {
    if (cmdName === 'jam' || cmdName === 'vibe' || cmdName === 'preset' || cmdName === 'friend') {
      const data =
        cmdName === 'jam'
          ? buildJamResponse(interaction)
          : cmdName === 'vibe'
          ? buildVibeResponse(interaction)
          : cmdName === 'preset'
          ? buildPresetResponse(interaction)
          : buildFriendResponse(interaction);
      await discordRest('POST', `/interactions/${id}/${token}/callback`, {
        body: { type: 4, data },
        auth: false,
      });
      return;
    }

    if (
      cmdName === 'status' ||
      cmdName === 'download' ||
      cmdName === 'card' ||
      cmdName === 'prompt' ||
      cmdName === 'event'
    ) {
      const isEphemeralDefer = cmdName === 'prompt' || cmdName === 'event';
      const ack = await discordRest('POST', `/interactions/${id}/${token}/callback`, {
        body: isEphemeralDefer ? { type: 5, data: { flags: 64 } } : { type: 5 },
        auth: false,
      });
      if (!ack.ok) return;

      let data;
      if (cmdName === 'status') data = await buildStatusResponse();
      else if (cmdName === 'download') data = await buildDownloadResponse();
      else if (cmdName === 'card') data = await buildCardResponse(interaction);
      else if (cmdName === 'prompt') data = await buildPromptResponse(interaction);
      else data = await buildEventResponse(interaction);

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
    state.botUserId = data.user?.id || null;
    sessionId = data.session_id || null;
    resumeGatewayUrl = data.resume_gateway_url
      ? `${data.resume_gateway_url.replace(/\/+$/, '')}/?v=10&encoding=json`
      : null;
    reconnectAttempt = 0;
    const rssMb = (process.memoryUsage().rss / (1024 * 1024)).toFixed(1);
    console.log(
      `[BOT] Online as ${data.user?.username} (membersIntent=${state.allowMembersIntent}, rss=${rssMb}MB)`
    );
    if (!state.bootstrapStarted && !bootstrapFallbackTimer) {
      bootstrapFallbackTimer = setTimeout(() => triggerBootstrapOnce(), 5000);
    }
    return;
  }
  if (eventName === 'RESUMED') {
    reconnectAttempt = 0;
    console.log('[BOT] Gateway session resumed.');
    return;
  }
  if (eventName === 'GUILD_CREATE' && data?.id === config.guildId) {
    state.readyGuildReceived = true;
    setVoiceSnapshot(data.voice_states);
    triggerBootstrapOnce();
    return;
  }
  if (eventName === 'CHANNEL_UPDATE' && data?.id) {
    if (typeof data.name === 'string') state.channelNames.set(data.id, data.name);
    hydrateForumTags(data);
    return;
  }
  if (eventName === 'CHANNEL_DELETE' && data?.id) {
    cancelPendingTempDelete(data.id);
    state.tempJamChannels.delete(data.id);
    state.channelNames.delete(data.id);
    state.voiceOccupants.delete(data.id);
    return;
  }
  if (eventName === 'GUILD_MEMBER_ADD') {
    void handleMemberJoin(data);
    return;
  }
  if (eventName === 'GUILD_MEMBER_REMOVE') {
    handleMemberRemove(data);
    return;
  }
  if (eventName === 'VOICE_STATE_UPDATE' && data?.guild_id === config.guildId) {
    const { oldChannelId, newChannelId } = applyVoiceStateUpdate(data);
    void handleVoiceChange(data, oldChannelId, newChannelId);
    return;
  }
  if (eventName === 'MESSAGE_CREATE') {
    void handleShowcaseMessage(data);
    return;
  }
  if (eventName === 'MESSAGE_REACTION_ADD') {
    void handleReactionAdd(data);
    return;
  }
  if (eventName === 'THREAD_UPDATE') {
    void handleThreadUpdate(data);
    return;
  }
  if (eventName === 'INVITE_CREATE') {
    handleInviteCreate(data);
    return;
  }
  if (eventName === 'INVITE_DELETE') {
    handleInviteDelete(data);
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
    if (code === 4014 && state.allowMembersIntent) {
      console.warn(
        '[BOT] Server Members Intent is disabled in Discord Developer Portal. Reconnecting without GUILD_MEMBERS (enable SERVER MEMBERS INTENT for automatic join roles and Listener Pass cards).'
      );
      state.allowMembersIntent = false;
      scheduleReconnect(true);
      return;
    }
    if (code === 4004) {
      console.error('[BOT] Authentication failed (code=4004). Check DISCORD_BOT_TOKEN.');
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
  clearTimeout(bootstrapFallbackTimer);
  stopLiveStatsScheduler();
  clearAllPendingTempDeletes();
  store.flushSync();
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
