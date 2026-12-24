// ECHOLITH - ListenBrainz & Last.fm Scrobbling Server Proxy (Zero Secret Logging)
import crypto from 'node:crypto';
import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import {
  isPayloadTooLargeError,
  payloadTooLargeResponse,
  readJsonWithLimit,
  REQUEST_BODY_LIMITS,
} from '@/lib/requestGuard';

interface ScrobbleTrackPayload {
  title?: string;
  artist?: string;
  album?: string;
  durationSec?: number;
}

interface ScrobbleRequestBody {
  provider?: 'listenbrainz' | 'lastfm';
  action?: 'playing_now' | 'single' | 'validate_token' | 'now_playing' | 'scrobble';
  userToken?: string;
  apiKey?: string;
  apiSecret?: string;
  sessionKey?: string;
  track?: ScrobbleTrackPayload;
  timestamp?: number;
}

function cleanStr(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function computeLastFmSignature(params: Record<string, string>, secret: string): string {
  const keys = Object.keys(params)
    .filter((k) => k !== 'format' && k !== 'callback')
    .sort();
  let base = '';
  for (const k of keys) {
    base += `${k}${params[k]}`;
  }
  base += secret;
  return crypto.createHash('md5').update(base, 'utf8').digest('hex');
}

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function POST(req: NextRequest) {
  const blocked = guardApiRequest(req, 'scrobble', RATE_LIMITS.scrobble);
  if (blocked) return blocked;

  let body: ScrobbleRequestBody;
  try {
    body = await readJsonWithLimit<ScrobbleRequestBody>(req, REQUEST_BODY_LIMITS.standard);
  } catch (err) {
    if (isPayloadTooLargeError(err)) {
      return payloadTooLargeResponse(req, err.maxBytes);
    }
    return corsJson({ ok: false, error: 'Invalid JSON body' }, { status: 400 }, req);
  }

  const provider = body?.provider;

  if (provider === 'listenbrainz') {
    const userToken = cleanStr(body?.userToken, 200);
    if (!userToken) {
      return corsJson({ ok: false, error: 'ListenBrainz User Token is required' }, { status: 400 }, req);
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);

    try {
      if (body.action === 'validate_token') {
        const res = await fetch('https://api.listenbrainz.org/1/validate-token', {
          method: 'GET',
          headers: {
            Authorization: `Token ${userToken}`,
          },
          signal: controller.signal,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.valid) {
          return corsJson(
            { ok: false, valid: false, error: data?.message || 'Invalid ListenBrainz token' },
            { status: 200 },
            req
          );
        }
        return corsJson(
          {
            ok: true,
            valid: true,
            userName: typeof data.user_name === 'string' ? data.user_name : undefined,
          },
          { status: 200 },
          req
        );
      }

      const listenType = body.action === 'playing_now' ? 'playing_now' : 'single';
      const title = cleanStr(body?.track?.title, 250);
      const artist = cleanStr(body?.track?.artist, 250);
      const album = cleanStr(body?.track?.album, 250);
      const durationSec =
        typeof body?.track?.durationSec === 'number' &&
        Number.isFinite(body.track.durationSec) &&
        body.track.durationSec > 0
          ? Math.round(body.track.durationSec)
          : undefined;

      if (!title || !artist) {
        return corsJson({ ok: false, error: 'Track title and artist are required' }, { status: 400 }, req);
      }

      const listenedAt =
        typeof body?.timestamp === 'number' && Number.isFinite(body.timestamp) && body.timestamp > 0
          ? Math.floor(body.timestamp)
          : Math.floor(Date.now() / 1000);

      const trackMetadata: Record<string, unknown> = {
        artist_name: artist,
        track_name: title,
      };
      if (album) trackMetadata.release_name = album;
      if (durationSec) {
        trackMetadata.additional_info = {
          media_player: 'ECHOLITH',
          submission_client: 'ECHOLITH',
          duration_ms: durationSec * 1000,
        };
      } else {
        trackMetadata.additional_info = {
          media_player: 'ECHOLITH',
          submission_client: 'ECHOLITH',
        };
      }

      const payloadEntry: Record<string, unknown> = { track_metadata: trackMetadata };
      if (listenType === 'single') {
        payloadEntry.listened_at = listenedAt;
      }

      const res = await fetch('https://api.listenbrainz.org/1/submit-listens', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Token ${userToken}`,
        },
        body: JSON.stringify({
          listen_type: listenType,
          payload: [payloadEntry],
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        return corsJson(
          { ok: false, error: errData?.error || `ListenBrainz HTTP ${res.status}` },
          { status: 502 },
          req
        );
      }

      return corsJson({ ok: true, provider: 'listenbrainz', action: listenType }, { status: 200 }, req);
    } catch {
      return corsJson({ ok: false, error: 'ListenBrainz request failed' }, { status: 502 }, req);
    } finally {
      clearTimeout(timeout);
    }
  }

  if (provider === 'lastfm') {
    const apiKey = cleanStr(body?.apiKey, 128);
    const apiSecret = cleanStr(body?.apiSecret, 128);
    const sessionKey = cleanStr(body?.sessionKey, 128);
    if (!apiKey || !apiSecret || !sessionKey) {
      return corsJson(
        { ok: false, error: 'Last.fm apiKey, apiSecret, and sessionKey are required' },
        { status: 400 },
        req
      );
    }

    const title = cleanStr(body?.track?.title, 250);
    const artist = cleanStr(body?.track?.artist, 250);
    const album = cleanStr(body?.track?.album, 250);
    const durationSec =
      typeof body?.track?.durationSec === 'number' &&
      Number.isFinite(body.track.durationSec) &&
      body.track.durationSec > 0
        ? Math.round(body.track.durationSec)
        : undefined;

    if (!title || !artist) {
      return corsJson({ ok: false, error: 'Track title and artist are required' }, { status: 400 }, req);
    }

    const isScrobble = body.action === 'scrobble';
    const method = isScrobble ? 'track.scrobble' : 'track.updateNowPlaying';
    const ts =
      typeof body?.timestamp === 'number' && Number.isFinite(body.timestamp) && body.timestamp > 0
        ? Math.floor(body.timestamp)
        : Math.floor(Date.now() / 1000);

    const params: Record<string, string> = {
      method,
      api_key: apiKey,
      sk: sessionKey,
      artist,
      track: title,
    };
    if (album) params.album = album;
    if (durationSec) params.duration = String(durationSec);
    if (isScrobble) params.timestamp = String(ts);

    const apiSig = computeLastFmSignature(params, apiSecret);
    const form = new URLSearchParams({
      ...params,
      api_sig: apiSig,
      format: 'json',
    });

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);

    try {
      const res = await fetch('https://ws.audioscrobbler.com/2.0/', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        },
        body: form.toString(),
        signal: controller.signal,
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.error) {
        return corsJson(
          { ok: false, error: data?.message || `Last.fm HTTP ${res.status}` },
          { status: 502 },
          req
        );
      }

      return corsJson(
        { ok: true, provider: 'lastfm', action: isScrobble ? 'scrobble' : 'now_playing' },
        { status: 200 },
        req
      );
    } catch {
      return corsJson({ ok: false, error: 'Last.fm request failed' }, { status: 502 }, req);
    } finally {
      clearTimeout(timeout);
    }
  }

  return corsJson({ ok: false, error: 'Unsupported scrobble provider' }, { status: 400 }, req);
}
