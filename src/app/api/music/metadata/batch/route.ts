import { NextRequest } from 'next/server';
import { corsJson, corsOptionsResponse } from '@/lib/cors';
import {
  getTrackMetaBatchSnapshot,
  upsertTrackMetaUpdates,
} from '@/lib/trackMetaCache';

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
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
    upsertTrackMetaUpdates(
      payload.updates as Array<{
        id?: unknown;
        bpm?: unknown;
        duration?: unknown;
        verified?: unknown;
        analyzed?: unknown;
      }>
    );
  }

  const ids = Array.isArray(payload.ids)
    ? payload.ids.filter((id): id is string => typeof id === 'string')
    : [];

  const { items, pending } =
    ids.length > 0 ? getTrackMetaBatchSnapshot(ids) : { items: {}, pending: [] };

  return corsJson(
    {
      items,
      pending,
    },
    undefined,
    req
  );
}
