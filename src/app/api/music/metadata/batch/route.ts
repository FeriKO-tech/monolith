import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import { guardApiRequest, RATE_LIMITS } from '@/lib/rateLimit';
import {
  isPayloadTooLargeError,
  payloadTooLargeResponse,
  readJsonWithLimit,
  REQUEST_BODY_LIMITS,
} from '@/lib/requestGuard';
import {
  getTrackMetaBatchSnapshot,
  isServerBpmAnalysisEnabled,
  upsertTrackMetaUpdates,
} from '@/lib/trackMetaCache';

const MAX_BATCH_ITEMS = 30;
const YT_TRACK_ID_RE = /^(?:yt-)?([a-zA-Z0-9_-]{11})$/;

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function POST(req: NextRequest) {
  const blocked = guardApiRequest(req, 'metadataBatch', RATE_LIMITS.metadataBatch);
  if (blocked) return blocked;

  let body: unknown;
  try {
    body = await readJsonWithLimit<unknown>(req, REQUEST_BODY_LIMITS.standard);
  } catch (err) {
    if (isPayloadTooLargeError(err)) {
      return payloadTooLargeResponse(req, err.maxBytes);
    }
    return corsJson({ error: 'Invalid JSON payload' }, { status: 400 }, req);
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return corsJson({ error: 'Request body must be a JSON object' }, { status: 400 }, req);
  }

  const payload = body as {
    ids?: unknown;
    updates?: unknown;
  };

  if (Array.isArray(payload.updates) && payload.updates.length > 0) {
    const candidateItems: Array<{
      id: string;
      bpm?: number;
      duration?: number;
    }> = [];

    for (const rawItem of payload.updates.slice(0, MAX_BATCH_ITEMS)) {
      if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) continue;
      const item = rawItem as Record<string, unknown>;
      const rawId = typeof item.id === 'string' ? item.id.trim() : '';
      if (!YT_TRACK_ID_RE.test(rawId)) continue;

      const rawDur = typeof item.duration === 'number' ? Math.round(item.duration) : NaN;
      const validDuration =
        Number.isFinite(rawDur) && rawDur >= 1 && rawDur <= 36000 ? rawDur : undefined;

      const rawBpm = typeof item.bpm === 'number' ? Math.round(item.bpm) : NaN;
      const validBpm =
        Number.isFinite(rawBpm) && rawBpm >= 40 && rawBpm <= 240 ? rawBpm : undefined;

      if (validDuration === undefined && validBpm === undefined) continue;

      candidateItems.push({
        id: rawId,
        ...(validBpm !== undefined ? { bpm: validBpm } : {}),
        ...(validDuration !== undefined ? { duration: validDuration } : {}),
      });
    }

    if (candidateItems.length > 0) {
      const { items: existingItems } = getTrackMetaBatchSnapshot(
        candidateItems.map((c) => c.id)
      );
      const validUpdates: Array<{
        id: string;
        bpm?: number;
        duration?: number;
        verified: false;
        analyzed: false;
      }> = [];

      for (const candidate of candidateItems) {
        const existing = existingItems[candidate.id];
        const nextBpm =
          candidate.bpm !== undefined && !(existing && existing.bpm > 0)
            ? candidate.bpm
            : undefined;
        const nextDuration =
          candidate.duration !== undefined && !(existing && existing.duration > 0)
            ? candidate.duration
            : undefined;
        if (nextBpm === undefined && nextDuration === undefined) continue;
        validUpdates.push({
          id: candidate.id,
          ...(nextBpm !== undefined ? { bpm: nextBpm } : {}),
          ...(nextDuration !== undefined ? { duration: nextDuration } : {}),
          // Never trust client-supplied verified/analyzed flags or overwrite existing BPM/duration
          verified: false,
          analyzed: false,
        });
      }

      if (validUpdates.length > 0) {
        upsertTrackMetaUpdates(validUpdates);
      }
    }
  }

  const ids = Array.isArray(payload.ids)
    ? payload.ids
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim())
        .filter((id) => YT_TRACK_ID_RE.test(id))
        .slice(0, MAX_BATCH_ITEMS)
    : [];

  const { items, pending } =
    ids.length > 0 ? getTrackMetaBatchSnapshot(ids) : { items: {}, pending: [] };

  return corsJson(
    {
      items,
      pending: isServerBpmAnalysisEnabled() ? pending : [],
    },
    undefined,
    req
  );
}
