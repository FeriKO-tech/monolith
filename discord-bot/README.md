# ECHOLITH Discord Bot

Zero-dependency Node.js 22 (ESM) Discord Gateway v10 bot built for the 1 GB Oracle VPS footprint (`mem_limit: 80m`, `--max-old-space-size=48`, typical RSS below 60 MB).

## Gateway Intents
Uses `GUILDS` (`1<<0`), `GUILD_MEMBERS` (`1<<1`, automatic fallback without it on Gateway close `4014`), `GUILD_INVITES` (`1<<6`), `GUILD_VOICE_STATES` (`1<<7`), `GUILD_MESSAGES` (`1<<9`), and `GUILD_MESSAGE_REACTIONS` (`1<<10`). Does **not** enable `MESSAGE_CONTENT`.

## Persistent State (`src/store.js`)
Stores quiet community metrics and deduplication IDs in `${BOT_DATA_DIR:-./data}/state.json` (mounted at `./discord-bot/data:/app/data` in `docker-compose.yml` and preserved on every CI deploy):
- Atomic saves via `state.json.tmp` + rename, 2-second write debounce, and synchronous flush on `SIGINT` / `SIGTERM`.
- Tracks `users[userId]` (`tracksShared`, `themesShared`, `bugsFixed`, `featuresShipped`, `invitesCount`, `hallOfFameCount`), `invitedBy`, `rewardedThreads`, and `hallOfFameMessages`.

## Idempotent Startup Bootstrap (`src/bootstrap.js`)
Runs once after connect (every step isolated in `try/catch`):
1. Clears `system_channel_id` and ensures read-only `✦┃arrivals` sits under `✦┃welcome`.
2. Creates top category `◈ ── 𝗟𝗜𝗩𝗘 𝗦𝗧𝗔𝗧𝗦 ── ◈` (`position: 0`) with 3 locked voice counters: `◉ Listeners: <N>`, `⚡ Early Spots: <N> / 50`, and `● Node: Online`.
3. Ensures `＋ Create Jam Room` exists in `◈ ── 𝗩𝗢𝗜𝗖𝗘 𝗟𝗢𝗨𝗡𝗚𝗘 ── ◈`, removes static `◉ Jam Session #2` only when empty, and picks up existing `◉ ...'s Jam` rooms across restarts.
4. Creates two Discord AutoMod rules sending alerts to `🔒┃admin-logs` (exempting `◈ Founder` and `✦ Core Team`): anti-scam/invite filter and anti-mention spam.
5. Includes `✦┃arrivals` in Community Onboarding default channels when missing while preserving existing role prompts.
6. Enables the Discord Server Widget pointing at `✦┃welcome` for the live online badge on `https://echolith.web.app/about`.
7. Ensures non-hoisted badge roles `⌖ Bug Hunter` (`#10B981`) and `✦ Insider` (`#EC4899`).
8. Snapshots active guild invites for the silent Invite Tracker.

## Live Mechanics (`src/features.js`)
- **Presence:** `online`, `Listening to ECHOLITH · echolith.web.app`.
- **Listener Pass Arrivals (`GUILD_MEMBER_ADD`):** assigns `♪ Listener` (plus `⚡ Early Adopter` below 50 listeners), tracks inviter usage silently (awards `✦ Insider` at 3 unique invites without spamming `#general`), posts `NEW LISTENER CONNECTED` in `✦┃arrivals`, and reacts with `echo_bolt`.
- **Rate-Limit-Safe Live Counters:** when `GUILD_MEMBERS` is available, loads `/members?limit=1000` once into an in-memory human-only `Set` updated on `GUILD_MEMBER_ADD` and `GUILD_MEMBER_REMOVE` (falling back to `max(1, approximate_member_count - knownBotCount)` otherwise). Join/leave events debounce counter refreshes by 30s with a strict 6-minute minimum cooldown per channel (deferred retry if a rename arrives inside the window), while the regular 12-minute interval checks `● Node: Online` / `● Node: Restarting`.
- **Join-to-Create Temp Jam Rooms (`VOICE_STATE_UPDATE`):** entering `＋ Create Jam Room` spawns `◉ {displayName}'s Jam` with `MANAGE_CHANNELS` / `MOVE_MEMBERS` for its creator and deletes it 3s after emptying.
- **Auto-Showcase & Quiet Counters (`MESSAGE_CREATE`):** on top-level human messages in `#♪┃share-music` and `#✧┃theme-studio` (20s cooldown per user), increments `tracksShared` / `themesShared`, reacts with `echo_bolt` and `echo_crown`, and opens a 24h thread.
- **Forum Auto-Reward (`THREAD_UPDATE`):** marking a thread `Fixed` (`bug-reports`) or `Shipped` (`feature-requests`) rewards the non-bot thread author once with `⌖ Bug Hunter`, increments their stat, and posts `SHIPPED // THANK YOU`.
- **Hall of Fame (`MESSAGE_REACTION_ADD`):** when a human post in `#♪┃share-music` or `#✧┃theme-studio` reaches 4 non-bot `echo_crown` (or `👑`) reactions, certifies it once, increments `hallOfFameCount`, pins it (if under 45 pins), and replies with `ECHOLITH CERTIFIED // HALL OF FAME`.

## Slash Commands (9 guild-scoped commands, auto-registered on startup)
- `/status`: probes `https://monolith-node.duckdns.org/api/health` (5s timeout) and `https://echolith.web.app`.
- `/download`: fetches the latest `FeriKO-tech/echolith-releases` release (5-minute cache) with direct download buttons.
- `/jam link:<url> [note:<text>]`: validates `https://echolith.web.app` URLs and shares a `#8B5CF6` invite card (pinging `Jam Pings` if present).
- `/friend code:<string> [note:<text>]`: normalizes `MNL-XXXXXX` (or bare 6-character codes) and posts a `#22D3EE` Neo-Noir card with a 1-click `Add Friend in ECHOLITH` button linking to `https://echolith.web.app/?friend=MNL-XXXXXX`.
- `/vibe mood:<choice>`: outputs one of 5 Audio Lab vibe recipes (`Night Drive`, `2 AM Slowed`, `Cyberpunk Focus`, `Bass Mode`, `Lo-Fi Chill`) with a 1-click `Apply in ECHOLITH` deep-link button.
- `/preset name:<string> [speed] [reverb] [bass] [spatial] [note]`: builds a validated deep-link card with a 1-click `Apply in ECHOLITH` button.
- `/card [user:<user>]`: displays the member's **ECHOLITH Listener Pass** with all earned badges, platform roles, join date, and quiet community stats.
- `/prompt [topic:<text>]` (`Administrator` only): posts a `TRACK OF THE DAY` card in `#♪┃share-music`.
- `/event title:<string> in_hours:<integer> [description] [jam_link]` (`Administrator` only): creates a native Discord voice scheduled event in `◉ Listening Lounge` and announces it in `⚡┃announcements`.

## Automated Oracle VPS Deploy
Pushing to `main` with edits in `discord-bot/**`, `docker-compose.yml`, or `.github/workflows/deploy-discord-bot.yml` (or running the workflow manually) syncs code while excluding and preserving `~/monolith/discord-bot/data` (with ownership `1000:1000` for container user `node`), writes `discord-bot/.env` (`chmod 600`), and restarts only `discord-bot`.
