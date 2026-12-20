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
import {
  classifyGatewayClose,
  computeReconnectDelayMs,
  formatUptimeDuration,
  normalizeResumeGatewayUrl,
  selectGatewayConnectUrl,
} from './gatewayPolicy.js';

assertConfig();
store.load();

const INTENT_GUILDS = 1 << 0;
const INTENT_GUILD_MEMBERS = 1 << 1;
const INTENT_GUILD_INVITES = 1 << 6;
const INTENT_GUILD_VOICE_STATES = 1 << 7;
const INTENT_GUILD_MESSAGES = 1 << 9;
const INTENT_GUILD_MESSAGE_REACTIONS = 1 << 10;
const STABLE_SESSION_MS = 30_000;
const ZOMBIE_CLOSE_FORCE_MS = 4_000;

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
let invalidSessionTimer = null;
let stabilityTimer = null;
let zombieCloseForceTimer = null;
let bootstrapFallbackTimer = null;
let heartbeatAcked = true;
let lastSeq = null;
let sessionId = null;
let resumeGatewayUrl = null;
let reconnectAttempt = 0;
let rapid4000Streak = 0;
let sessionConnectedAt = 0;
let pendingLocalCloseReason = null;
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
  if (zombieCloseForceTimer) {
    clearTimeout(zombieCloseForceTimer);
    zombieCloseForceTimer = null;
  }
}

function clearSessionTimers() {
  clearHeartbeat();
  if (invalidSessionTimer) {
    clearTimeout(invalidSessionTimer);
    invalidSessionTimer = null;
  }
  if (stabilityTimer) {
    clearTimeout(stabilityTimer);
    stabilityTimer = null;
  }
}

function resetGatewaySessionState() {
  sessionId = null;
  lastSeq = null;
  resumeGatewayUrl = null;
}

function armSessionStabilityReset(socket) {
  if (stabilityTimer) {
    clearTimeout(stabilityTimer);
    stabilityTimer = null;
  }
  stabilityTimer = setTimeout(() => {
    stabilityTimer = null;
    if (socket !== ws || shuttingDown) return;
    reconnectAttempt = 0;
    rapid4000Streak = 0;
  }, STABLE_SESSION_MS);
}

function sendGateway(payload, targetSocket = ws) {
  if (targetSocket && targetSocket === ws && targetSocket.readyState === WebSocket.OPEN) {
    targetSocket.send(JSON.stringify(payload));
  }
}

function closeSocketForReconnect(socket, trigger, closeReasonText) {
  if (socket !== ws || shuttingDown) return;
  pendingLocalCloseReason = trigger;
  clearHeartbeat();
  try {
    socket.close(4000, closeReasonText);
  } catch {}

  // Guard against half-open zombie TCP sockets where `close` never fires promptly
  zombieCloseForceTimer = setTimeout(() => {
    zombieCloseForceTimer = null;
    if (socket !== ws || shuttingDown) return;
    console.warn(`[BOT] Zombie socket did not emit close (${trigger}); forcing reconnect.`);
    ws = null;
    clearSessionTimers();
    const uptimeLabel = formatUptimeDuration(
      sessionConnectedAt > 0 ? Date.now() - sessionConnectedAt : 0
    );
    pendingLocalCloseReason = null;
    if (trigger !== 'op7_reconnect') {
      rapid4000Streak += 1;
    }
    const reset = rapid4000Streak >= 3;
    console.warn(
      `[BOT] Forced reconnect after ${uptimeLabel} (cause=${trigger}, resume=${!reset}).`
    );
    scheduleReconnect(reset);
  }, ZOMBIE_CLOSE_FORCE_MS);
}

function startHeartbeat(socket, intervalMs) {
  clearHeartbeat();
  heartbeatAcked = true;
  const firstDelay = Math.max(500, Math.floor(intervalMs * Math.random()));
  const tick = () => {
    if (socket !== ws || shuttingDown) {
      clearHeartbeat();
      return;
    }
    if (socket.readyState !== WebSocket.OPEN) {
      clearHeartbeat();
      return;
    }
    if (!heartbeatAcked) {
      console.warn('[BOT] Heartbeat ACK missed (zombie timeout); closing socket to reconnect.');
      closeSocketForReconnect(socket, 'zombie_heartbeat', 'Heartbeat timeout');
      return;
    }
    heartbeatAcked = false;
    sendGateway({ op: 1, d: lastSeq }, socket);
  };
  heartbeatTimeout = setTimeout(() => {
    heartbeatTimeout = null;
    if (socket !== ws || shuttingDown || socket.readyState !== WebSocket.OPEN) return;
    tick();
    heartbeatTimer = setInterval(tick, intervalMs);
  }, firstDelay);
}

function sendIdentify(socket = ws) {
  const baseIntents =
    INTENT_GUILDS |
    INTENT_GUILD_INVITES |
    INTENT_GUILD_VOICE_STATES |
    INTENT_GUILD_MESSAGES |
    INTENT_GUILD_MESSAGE_REACTIONS;
  const intents = state.allowMembersIntent ? baseIntents | INTENT_GUILD_MEMBERS : baseIntents;
  sendGateway(
    {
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
    },
    socket
  );
}

function sendResume(socket = ws) {
  sendGateway(
    {
      op: 6,
      d: {
        token: config.botToken,
        session_id: sessionId,
        seq: lastSeq,
      },
    },
    socket
  );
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

function handleDispatch(eventName, data, socket) {
  if (eventName === 'READY') {
    state.botUserId = data.user?.id || null;
    sessionId = data.session_id || null;
    resumeGatewayUrl = normalizeResumeGatewayUrl(data.resume_gateway_url);
    sessionConnectedAt = Date.now();
    armSessionStabilityReset(socket);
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
    sessionConnectedAt = Date.now();
    armSessionStabilityReset(socket);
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
  if (shuttingDown) return 0;
  if (resetSession) {
    resetGatewaySessionState();
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  const delayMs = computeReconnectDelayMs(reconnectAttempt);
  reconnectAttempt += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectGateway();
  }, delayMs);
  return delayMs;
}

function connectGateway() {
  if (shuttingDown) return;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  clearSessionTimers();

  // Safely retire any prior socket before creating a new connection (prevents double sessions)
  if (ws) {
    const prevSocket = ws;
    ws = null;
    try {
      if (
        prevSocket.readyState === WebSocket.OPEN ||
        prevSocket.readyState === WebSocket.CONNECTING
      ) {
        prevSocket.close(1000, 'Replacing connection');
      }
    } catch {}
  }

  pendingLocalCloseReason = null;
  const url = selectGatewayConnectUrl({ sessionId, lastSeq, resumeGatewayUrl });
  const socket = new WebSocket(url);
  ws = socket;

  socket.addEventListener('message', (event) => {
    if (socket !== ws || shuttingDown) return;
    let packet;
    try {
      packet = JSON.parse(String(event.data));
    } catch {
      return;
    }
    const { op, d, s, t } = packet;
    if (typeof s === 'number') lastSeq = s;

    if (op === 10 && d?.heartbeat_interval) {
      startHeartbeat(socket, d.heartbeat_interval);
      if (sessionId && lastSeq !== null) {
        sendResume(socket);
      } else {
        sendIdentify(socket);
      }
    } else if (op === 11) {
      heartbeatAcked = true;
    } else if (op === 1) {
      sendGateway({ op: 1, d: lastSeq }, socket);
    } else if (op === 0 && t) {
      handleDispatch(t, d, socket);
    } else if (op === 7) {
      closeSocketForReconnect(socket, 'op7_reconnect', 'Reconnect requested');
    } else if (op === 9) {
      const resumable = Boolean(d);
      if (invalidSessionTimer) {
        clearTimeout(invalidSessionTimer);
        invalidSessionTimer = null;
      }
      if (!resumable) {
        resetGatewaySessionState();
      }
      const waitMs = 1500 + Math.floor(Math.random() * 1500);
      invalidSessionTimer = setTimeout(() => {
        invalidSessionTimer = null;
        if (socket !== ws || shuttingDown || socket.readyState !== WebSocket.OPEN) return;
        if (resumable && sessionId && lastSeq !== null) {
          sendResume(socket);
        } else {
          resetGatewaySessionState();
          sendIdentify(socket);
        }
      }, waitMs);
    }
  });

  socket.addEventListener('close', (event) => {
    if (socket !== ws) return;
    ws = null;
    clearSessionTimers();

    const code = event.code;
    const reason = event.reason || '';
    const localTrigger = pendingLocalCloseReason;
    pendingLocalCloseReason = null;

    if (shuttingDown) return;

    const uptimeMs = sessionConnectedAt > 0 ? Date.now() - sessionConnectedAt : 0;
    const uptimeLabel = formatUptimeDuration(uptimeMs);

    if (code === 4014 && state.allowMembersIntent) {
      console.warn(
        '[BOT] Server Members Intent is disabled in Discord Developer Portal. Reconnecting without GUILD_MEMBERS (enable SERVER MEMBERS INTENT for automatic join roles and Listener Pass cards).'
      );
      state.allowMembersIntent = false;
      scheduleReconnect(true);
      return;
    }

    if (code === 4000 && localTrigger !== 'op7_reconnect') {
      rapid4000Streak = uptimeMs < 60_000 ? rapid4000Streak + 1 : 1;
    } else if (localTrigger === 'op7_reconnect' && uptimeMs >= 60_000) {
      rapid4000Streak = 0;
    }

    const decision = classifyGatewayClose({
      code,
      reason,
      localTrigger,
      rapid4000Streak,
    });

    if (decision.fatal) {
      console.error('[BOT] Authentication failed (code=4004). Check DISCORD_BOT_TOKEN.');
      process.exit(1);
    }

    if (decision.resetSession) {
      rapid4000Streak = 0;
    }

    const delayMs = scheduleReconnect(decision.resetSession);
    const delaySec = (delayMs / 1000).toFixed(1);
    console.warn(
      `[BOT] Gateway closed (code=${code}, cause=${decision.cause}, uptime=${uptimeLabel}). Reconnecting in ${delaySec}s (resume=${!decision.resetSession})...`
    );
  });

  socket.addEventListener('error', (err) => {
    if (socket !== ws || shuttingDown) return;
    console.warn('[BOT] Gateway socket error:', err?.message || 'connection error');
  });
}

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  clearSessionTimers();
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (bootstrapFallbackTimer) {
    clearTimeout(bootstrapFallbackTimer);
    bootstrapFallbackTimer = null;
  }
  stopLiveStatsScheduler();
  clearAllPendingTempDeletes();
  store.flushSync();
  console.log(`[BOT] Shutting down on ${signal}...`);
  const closingSocket = ws;
  ws = null;
  try {
    closingSocket?.close(1000, 'Shutdown');
  } catch {}
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

registerGuildCommands()
  .catch((err) => console.warn('[BOT]', err.message))
  .finally(() => connectGateway());
