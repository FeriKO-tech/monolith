FROM public.ecr.aws/docker/library/node:22-bookworm-slim AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

ARG NEXT_PUBLIC_ALLOWED_EMAILS=""
ENV NEXT_TELEMETRY_DISABLED=1 \
    NEXT_PUBLIC_ALLOWED_EMAILS=${NEXT_PUBLIC_ALLOWED_EMAILS}
RUN npm run build

FROM public.ecr.aws/docker/library/node:22-bookworm-slim AS runner

WORKDIR /app

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    NODE_OPTIONS="--max-old-space-size=384 --max-http-header-size=65536" \
    PORT=3000 \
    HOSTNAME="0.0.0.0" \
    PATH="/opt/ytdlp/bin:$PATH"

RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 \
      python3-venv \
      ffmpeg \
      ca-certificates \
    && python3 -m venv /opt/ytdlp \
    && /opt/ytdlp/bin/pip install --no-cache-dir --upgrade pip \
    && /opt/ytdlp/bin/pip install --no-cache-dir "yt-dlp[default]" bgutil-ytdlp-pot-provider shazamio SpeechRecognition \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /tmp/yt-dlp-cache \
    && printf '%s\n' \
      '--js-runtimes node' \
      '--cache-dir /tmp/yt-dlp-cache' \
      > /etc/yt-dlp.conf

COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/scripts/ytdlp-daemon.py ./scripts/ytdlp-daemon.py
COPY --from=builder /app/scripts/recognize_audio.py ./scripts/recognize_audio.py
COPY --from=builder /app/scripts/transcribe_audio.py ./scripts/transcribe_audio.py
COPY --from=builder /app/scripts/server-entry.mjs ./scripts/server-entry.mjs

RUN mkdir -p /tmp/yts /app/data \
    && chmod 777 /app/data \
    && npm install --prefix /tmp/yts --no-audit --no-fund yt-search \
    && cp -rn /tmp/yts/node_modules/. /app/node_modules/ \
    && rm -rf /tmp/yts

EXPOSE 3000

CMD ["node", "scripts/server-entry.mjs"]