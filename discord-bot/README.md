# ECHOLITH Discord Bot

Zero-dependency Node.js 22 (ESM) Discord Gateway v10 bot built for the 1 GB Oracle VPS footprint (`mem_limit: 80m`, `--max-old-space-size=48`, typical RSS below 60 MB).

## Gateway Intents
Uses only `GUILDS`, `GUILD_MEMBERS` (automatic fallback without it on Gateway close `4014`), `GUILD_VOICE_STATES`, and `GUILD_MESSAGES`. Does **not** require `MESSAGE_CONTENT`.

## Idempotent Startup Bootstrap (`src/bootstrap.js`)
Runs once after the bot connects (every step isolated in `try/catch`, no duplicates):
1. Clears `system_channel_id` to stop default gray Discord join messages and ensures read-only `✦┃arrivals` sits right below `✦┃welcome`.
2. Creates the top category `◈ ── 𝗟𝗜𝗩𝗘 𝗦𝗧𝗔𝗧𝗦 ── ◈` (`position: 0`) with 3 locked voice counter channels: `◉ Listeners: <N>`, `⚡ Early Spots: <N> / 50`, and `● Node: Online`.
3. Ensures `＋ Create Jam Room` exists under `◉ Listening Lounge` inside `◈ ── 𝗩𝗢𝗜𝗖𝗘 𝗟𝗢𝗨𝗡𝗚𝗘 ── ◈`, removes static `◉ Jam Session #2` only when empty, and tracks any existing `◉ ...'s Jam` temp channels across restarts.
4. Creates two native Discord AutoMod rules logging alerts to `🔒┃admin-logs` (exempting `◈ Founder` and `✦ Core Team`): `ECHOLITH Anti-Scam & Invite Filter` (allowing `discord.gg/kkmcPsbmcr` and `echolith.web.app`) and `ECHOLITH Anti-Mention Spam` (limit 5 mentions + raid protection).
5. Adds `✦┃arrivals` to Community Onboarding default channels when missing while preserving existing role prompts.

## Live Features (`src/features.js`)
- **Presence:** `online`, `Listening to ECHOLITH · echolith.web.app`.
- **Listener Pass Arrivals (`GUILD_MEMBER_ADD`):** grants `♪ Listener` (plus `⚡ Early Adopter` while below 50 listeners), posts a Neo-Noir `NEW LISTENER CONNECTED` embed (`Listener #00N`, avatar thumbnail, channel navigation, `Open Web App` and `Download App` link buttons) in `✦┃arrivals`, and reacts with `echo_bolt` (fallback `⚡`).
- **Rate-Limit-Safe Live Counters:** refreshes 15 seconds after startup and then every 12 minutes; sends `PATCH /channels/{id}` only when the formatted channel name actually changed (`● Node: Online` / `● Node: Restarting`, without milliseconds).
- **Join-to-Create Temp Jam Rooms (`VOICE_STATE_UPDATE`):** entering `＋ Create Jam Room` creates `◉ {displayName}'s Jam` (name capped at 20 chars) with `MANAGE_CHANNELS` and `MOVE_MEMBERS` for its creator, moves them in, and deletes the room 3 seconds after it becomes empty.
- **Auto-Showcase (`MESSAGE_CREATE`, no `MESSAGE_CONTENT`):** on new top-level human messages in `#♪┃share-music` and `#✧┃theme-studio` (20-second cooldown per user), adds `echo_bolt` and `echo_crown` reactions (fallbacks `🔥`, `👑`) and opens a 24h thread (`Discuss · {username}` or `Setup · {username}`).

## Slash Commands (guild-scoped, registered on startup)
- `/status`: checks `https://monolith-node.duckdns.org/api/health` (5s timeout) and reports exact latency in `ms` plus `https://echolith.web.app` availability.
- `/download`: shows the latest `FeriKO-tech/echolith-releases` release (5-minute memory cache) with buttons for Web, Windows `.exe`, Android `.apk`, and iOS `.ipa`.
- `/jam link:<url> [note:<text>]`: strictly validates `https://echolith.web.app` URLs (anti-phishing), posts a `#8B5CF6` invite card with a `Join Jam Session` button, and pings `Jam Pings` when present.
- `/card [user:<user>]`: displays a personal **ECHOLITH Listener Pass** colored by highest role (`Founder`, `Core Team`, `Supporter`, `Early Adopter`, or `Listener`) with avatar, platform roles, join date, and `Open ECHOLITH` button.
- `/prompt [topic:<text>]` (`Administrator` only): posts a `TRACK OF THE DAY` embed in `#♪┃share-music` using the given topic or one of 10 built-in prompts.

## Prerequisite: Discord Developer Portal
Open Discord Developer Portal -> **Bot** -> **Privileged Gateway Intents** and keep **SERVER MEMBERS INTENT** turned **ON** for automatic join roles and Listener Pass cards. `MESSAGE CONTENT INTENT` is not needed.

## Local Test (Node.js 22+)
```bash
cd discord-bot
cp .env.example .env
# Edit discord-bot/.env with real values
npm start
```

Register commands only:
```bash
npm run register
```

## Automated Oracle VPS Deploy
Pushing to `main` with edits in `discord-bot/**`, `docker-compose.yml`, or `.github/workflows/deploy-discord-bot.yml` (or clicking **Run workflow** manually) triggers **Deploy ECHOLITH Discord Bot**, which writes `~/monolith/discord-bot/.env` (`chmod 600`) from `secrets.DISCORD_BOT_TOKEN` and restarts only the `discord-bot` container without touching `monolith`.
