# ECHOLITH Discord Bot

Zero-dependency Node.js 22 (ESM) Discord Gateway v10 bot built for the 1 GB Oracle VPS footprint (`mem_limit: 80m`, typical RSS around 35-45 MB).

## Features
- Presence: `online`, `Listening to ECHOLITH · echolith.web.app`.
- Auto-roles on member join (`GUILD_MEMBER_ADD`):
  - Grants `♪ Listener` to every non-bot member.
  - While the guild has fewer than 50 members, also grants `⚡ Early Adopter` and posts a short welcome card in `◈┃general`.
  - If `SERVER MEMBERS INTENT` is turned off, the bot logs a warning and keeps running slash commands instead of crashing.
- Guild-scoped slash commands (registered automatically on startup):
  - `/status`: checks `https://monolith-node.duckdns.org/api/health` (5s timeout), reports latency in `ms` and `https://echolith.web.app` reachability.
  - `/download`: shows the latest `FeriKO-tech/echolith-releases` release (5-minute in-memory cache) with buttons for Web, Windows `.exe`, Android `.apk`, and iOS `.ipa`.
  - `/jam link:<url> [note:<text>]`: validates that the URL is strictly `https://echolith.web.app/...` (blocks phishing links), posts a `#8B5CF6` invite card with a `Join Jam Session` button, and pings `Jam Pings` if present.

## Prerequisite: Discord Developer Portal
Open your application in Discord Developer Portal -> **Bot** -> **Privileged Gateway Intents** and make sure **SERVER MEMBERS INTENT** is toggled **ON** so auto-roles on join are delivered.

## Local Test (Node.js 22+)
```bash
cd discord-bot
cp .env.example .env
# Edit discord-bot/.env with real values
npm start
```

To register slash commands only without staying connected:
```bash
npm run register
```

## Run on Oracle VPS (Optional Docker Compose Profile)
Add the variables to `~/monolith/.env` (never commit them to git):
```env
DISCORD_BOT_TOKEN=your_discord_bot_token_here
DISCORD_CLIENT_ID=1577212261662064741
DISCORD_GUILD_ID=1580349992344879268
```

Make sure `discord-bot/` is copied next to `docker-compose.yml` in `~/monolith/discord-bot`, then start the optional profile explicitly (regular `docker compose up -d` does not launch it):
```bash
cd ~/monolith
docker compose --profile discord-bot up -d --build discord-bot
docker stats --no-stream
```

To view logs or stop the bot:
```bash
docker compose --profile discord-bot logs -f --tail=50 discord-bot
docker compose --profile discord-bot stop discord-bot
```
