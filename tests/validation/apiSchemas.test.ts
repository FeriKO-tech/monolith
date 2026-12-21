import { describe, expect, it } from 'vitest';
import {
  parseAccessRedeemBody,
  parseAdminAccessBody,
  parseFeedbackBody,
  parseForYouBody,
  parseScHlsQuery,
  parseStreamQuery,
  parseUsageHeartbeatBody,
} from '@/lib/validation/apiSchemas';

describe('validation/apiSchemas', () => {
  describe('POST /api/usage/heartbeat', () => {
    it('accepts valid heartbeat payloads', () => {
      const res = parseUsageHeartbeatBody({
        email: '  User@Example.COM ',
        displayName: 'Listener',
        deltaActiveSec: 30,
        deltaListeningSec: '25',
        tracksDelta: 1,
        platform: 'mobile',
        newSession: true,
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.data.email).toBe('user@example.com');
        expect(res.data.deltaListeningSec).toBe(25);
        expect(res.data.platform).toBe('mobile');
        expect(res.data.newSession).toBe(true);
      }
    });

    it('rejects invalid email, negative/overflow deltas, unknown platform, and oversized strings', () => {
      expect(parseUsageHeartbeatBody(null).ok).toBe(false);
      expect(parseUsageHeartbeatBody([]).ok).toBe(false);
      expect(parseUsageHeartbeatBody({ email: 'not-an-email' }).ok).toBe(false);
      expect(
        parseUsageHeartbeatBody({ email: 'a@b.com', deltaActiveSec: -10 }).ok
      ).toBe(false);
      expect(
        parseUsageHeartbeatBody({ email: 'a@b.com', deltaActiveSec: 999_999 }).ok
      ).toBe(false);
      expect(
        parseUsageHeartbeatBody({ email: 'a@b.com', platform: 'smart-fridge' }).ok
      ).toBe(false);
      expect(
        parseUsageHeartbeatBody({ email: 'a@b.com', displayName: 'x'.repeat(200) }).ok
      ).toBe(false);
    });
  });

  describe('POST /api/access/redeem', () => {
    it('accepts valid invite redemption payloads', () => {
      const res = parseAccessRedeemBody({
        code: ' mnl-ab12cd ',
        email: 'Friend@Example.com',
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.data).toEqual({ code: 'MNL-AB12CD', email: 'friend@example.com' });
      }
    });

    it('rejects missing, malformed, or injection-like invite codes and bad emails', () => {
      expect(parseAccessRedeemBody({ code: '', email: 'a@b.com' }).ok).toBe(false);
      expect(
        parseAccessRedeemBody({ code: "MNL-123'; DROP TABLE--", email: 'a@b.com' }).ok
      ).toBe(false);
      expect(
        parseAccessRedeemBody({ code: 'A'.repeat(100), email: 'a@b.com' }).ok
      ).toBe(false);
      expect(parseAccessRedeemBody({ code: 'MNL-123456', email: 'bad' }).ok).toBe(false);
    });
  });

  describe('POST /api/admin/access', () => {
    it('accepts valid discriminated mutations', () => {
      expect(parseAdminAccessBody({ action: 'addEmail', email: 'u@test.dev' }).ok).toBe(true);
      expect(parseAdminAccessBody({ action: 'setOpenAccess', openAccess: true }).ok).toBe(true);
      const created = parseAdminAccessBody({
        action: 'createInvite',
        label: 'Beta VIP',
        maxUses: 5,
        expiresAt: Date.now() + 60_000,
      });
      expect(created.ok).toBe(true);
      expect(parseAdminAccessBody({ action: 'deleteInvite', code: 'MNL-ABC123' }).ok).toBe(true);
    });

    it('rejects unknown action, wrong types, oversized label, and out-of-range maxUses', () => {
      expect(parseAdminAccessBody({ action: 'dropDatabase' }).ok).toBe(false);
      expect(parseAdminAccessBody({ action: 'setOpenAccess', openAccess: 'yes' }).ok).toBe(false);
      expect(
        parseAdminAccessBody({ action: 'createInvite', label: 'L'.repeat(200) }).ok
      ).toBe(false);
      expect(
        parseAdminAccessBody({ action: 'createInvite', maxUses: 1_000_000 }).ok
      ).toBe(false);
      expect(parseAdminAccessBody({ action: 'addEmail', email: 'broken' }).ok).toBe(false);
    });
  });

  describe('POST /api/music/for-you', () => {
    it('accepts valid personalized mix requests', () => {
      const res = parseForYouBody({
        seeds: [{ id: 'dQw4w9WgXcQ', weight: 3, title: 'Track', artist: 'Artist' }],
        excludeIds: ['kXYiU_JCYtU'],
        mode: 'night',
        limit: 24,
        refresh: true,
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.data.mode).toBe('night');
        expect(res.data.limit).toBe(24);
        expect(res.data.refresh).toBe(true);
      }
    });

    it('rejects array overflow, invalid mode, non-object seeds, and non-boolean refresh', () => {
      expect(parseForYouBody(['not-an-object']).ok).toBe(false);
      expect(parseForYouBody({ mode: 'invalid_mode' }).ok).toBe(false);
      expect(parseForYouBody({ refresh: 'true' }).ok).toBe(false);
      expect(parseForYouBody({ limit: 500 }).ok).toBe(false);
      expect(
        parseForYouBody({
          seeds: Array.from({ length: 60 }, (_, i) => ({ id: `id_${i}` })),
        }).ok
      ).toBe(false);
      expect(
        parseForYouBody({
          excludeIds: Array.from({ length: 600 }, (_, i) => `id_${i}`),
        }).ok
      ).toBe(false);
      expect(parseForYouBody({ excludeIds: [12345] }).ok).toBe(false);
    });
  });

  describe('POST /api/feedback', () => {
    it('accepts valid bug/idea feedback with context', () => {
      const res = parseFeedbackBody({
        category: 'idea',
        message: 'Please add crossfade presets for car mode.',
        contact: '@tester',
        context: {
          platform: 'ios-pwa',
          locale: 'ru',
          appVersion: '3.4.6',
        },
      });
      expect(res.ok).toBe(true);
    });

    it('rejects too-short, >1500 char overflow messages, bad category, and oversized context fields', () => {
      expect(parseFeedbackBody({ message: 'hi' }).ok).toBe(false);
      expect(parseFeedbackBody({ message: 'a'.repeat(1501) }).ok).toBe(false);
      expect(parseFeedbackBody({ category: 'spam', message: 'Valid length message' }).ok).toBe(false);
      expect(
        parseFeedbackBody({
          message: 'Valid length message',
          context: { platform: 'p'.repeat(100) },
        }).ok
      ).toBe(false);
    });
  });

  describe('GET /api/music/stream & /api/music/sc-hls query schemas', () => {
    it('validates stream query parameters cleanly while ignoring cache-buster params', () => {
      const okYt = parseStreamQuery(
        new URLSearchParams('provider=youtube&id=dQw4w9WgXcQ&quality=high&compat=ios&_cb=12345')
      );
      expect(okYt.ok).toBe(true);

      const okSc = parseStreamQuery(new URLSearchParams('provider=soundcloud&id=641083998&download=1'));
      expect(okSc.ok).toBe(true);

      expect(parseStreamQuery(new URLSearchParams('provider=youtube&id=short')).ok).toBe(false);
      expect(parseStreamQuery(new URLSearchParams('provider=spotify&id=123456')).ok).toBe(false);
      expect(parseStreamQuery(new URLSearchParams('provider=youtube&id=dQw4w9WgXcQ&quality=lossless')).ok).toBe(false);
    });

    it('validates SoundCloud HLS playlist and segment query parameters', () => {
      expect(parseScHlsQuery(new URLSearchParams('mode=playlist&id=sc-641083998')).ok).toBe(true);
      expect(parseScHlsQuery(new URLSearchParams('mode=invalid&id=641083998')).ok).toBe(false);
      expect(parseScHlsQuery(new URLSearchParams('mode=playlist&id=abc')).ok).toBe(false);
      expect(
        parseScHlsQuery(
          new URLSearchParams(
            'mode=seg&ct=mp4&exp=1899999999&sig=abcdef0123456789&u=https%3A%2F%2Fcf-hls-media.sndcdn.com%2Fseg.m4s'
          )
        ).ok
      ).toBe(true);
      expect(parseScHlsQuery(new URLSearchParams('mode=seg&exp=notanumber&sig=short')).ok).toBe(false);
    });
  });
});
