'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import Image from 'next/image';
import {
  Users,
  Radio,
  Clock,
  Headphones,
  RefreshCw,
  Loader2,
  Smartphone,
  Globe,
  Monitor,
  Trophy,
  Shield,
  Disc3,
  AlertTriangle,
} from 'lucide-react';
import { resolveApiUrl } from '@/lib/streamNode';
import { useTranslation } from '@/lib/i18n';
import type { AdminUsageReport, AdminUsageUserRow, UsagePeriod } from '@/lib/usageStore';

interface AdminUsageTabProps {
  token: string;
}

type UsageSortKey = 'activeSec' | 'listeningSec' | 'lastSeenAt';

const LABELS = {
  en: {
    topUsers: 'Top Users Leaderboard',
    subtitle: 'Activity duration, music listening & real-time presence',
    refresh: 'Refresh',
    today: 'Today',
    days7: '7 Days',
    allTime: 'All Time',
    sortBy: 'Sort',
    sortAppTime: 'App Time',
    sortListening: 'Listening',
    sortLastSeen: 'Last Seen',
    totalUsers: 'Total Users',
    activeSuffix: 'active',
    onlineNow: 'Online Now',
    onlineHint: 'Last 2.5 min',
    totalAppTime: 'App Time',
    totalListening: 'Music Listening',
    tracksUnit: 'tracks',
    sessionsUnit: 'sessions',
    online: 'ONLINE',
    neverSeen: 'Never',
    justNow: 'just now',
    minAgo: 'm ago',
    hrAgo: 'h ago',
    appBadge: 'APP',
    desktopBadge: 'DESKTOP',
    webBadge: 'WEB',
    empty: 'No usage telemetry recorded yet. Activity appears automatically once users open the app or listen to tracks.',
  },
  ru: {
    topUsers: 'Топ пользователей',
    subtitle: 'Время в приложении, прослушивание музыки и онлайн-статус',
    refresh: 'Обновить',
    today: 'Сегодня',
    days7: '7 дней',
    allTime: 'Всё время',
    sortBy: 'Сортировка',
    sortAppTime: 'В приложении',
    sortListening: 'Музыка',
    sortLastSeen: 'Последний визит',
    totalUsers: 'Пользователей',
    activeSuffix: 'активн.',
    onlineNow: 'Сейчас в сети',
    onlineHint: 'За 2.5 мин',
    totalAppTime: 'Время в приложении',
    totalListening: 'Прослушано',
    tracksUnit: 'трек.',
    sessionsUnit: 'сес.',
    online: 'ONLINE',
    neverSeen: 'Не заходил',
    justNow: 'только что',
    minAgo: 'м назад',
    hrAgo: 'ч назад',
    appBadge: 'APP',
    desktopBadge: 'ПК',
    webBadge: 'WEB',
    empty: 'Статистика пока пуста. Она появится автоматически, когда пользователи откроют приложение или включат музыку.',
  },
  uk: {
    topUsers: 'Топ користувачів',
    subtitle: 'Час у застосунку, прослуховування музики та онлайн-статус',
    refresh: 'Оновити',
    today: 'Сьогодні',
    days7: '7 днів',
    allTime: 'Увесь час',
    sortBy: 'Сортування',
    sortAppTime: 'У застосунку',
    sortListening: 'Музика',
    sortLastSeen: 'Останній візит',
    totalUsers: 'Користувачів',
    activeSuffix: 'активн.',
    onlineNow: 'Зараз онлайн',
    onlineHint: 'За 2.5 хв',
    totalAppTime: 'Час у застосунку',
    totalListening: 'Прослухано',
    tracksUnit: 'трек.',
    sessionsUnit: 'сес.',
    online: 'ONLINE',
    neverSeen: 'Ще не був',
    justNow: 'щойно',
    minAgo: 'хв тому',
    hrAgo: 'год тому',
    appBadge: 'APP',
    desktopBadge: 'ПК',
    webBadge: 'WEB',
    empty: 'Статистика поки порожня. Дані зʼявляться автоматично, коли користувачі відкриють застосунок або запустять треки.',
  },
} as const;

function formatHumanDuration(totalSec: number, locale: 'en' | 'ru' | 'uk'): string {
  const clean = Math.max(0, Math.round(totalSec || 0));
  const hUnit = locale === 'en' ? 'h' : locale === 'uk' ? 'г' : 'ч';
  const mUnit = locale === 'en' ? 'm' : locale === 'uk' ? 'хв' : 'м';
  const sUnit = locale === 'en' ? 's' : 'с';

  if (clean === 0) return `0${mUnit}`;
  if (clean < 60) return `${clean}${sUnit}`;
  const minsTotal = Math.floor(clean / 60);
  const hrs = Math.floor(minsTotal / 60);
  const mins = minsTotal % 60;
  if (hrs > 0) {
    return mins > 0 ? `${hrs}${hUnit} ${mins}${mUnit}` : `${hrs}${hUnit}`;
  }
  return `${mins}${mUnit}`;
}

function formatLastSeen(ts: number | null, locale: 'en' | 'ru' | 'uk'): string {
  const copy = LABELS[locale] || LABELS.en;
  if (!ts) return copy.neverSeen;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return copy.justNow;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}${copy.minAgo}`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}${copy.hrAgo}`;
  try {
    return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : locale === 'uk' ? 'uk-UA' : 'ru-RU', {
      month: 'short',
      day: 'numeric',
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toISOString().slice(0, 10);
  }
}

function rankBadgeStyle(rank: number): string {
  if (rank === 1) {
    return 'bg-amber-400/20 text-amber-300 border-amber-400/50 shadow-[0_0_12px_rgba(251,191,36,0.2)]';
  }
  if (rank === 2) {
    return 'bg-slate-300/15 text-slate-200 border-slate-300/40';
  }
  if (rank === 3) {
    return 'bg-orange-400/15 text-orange-300 border-orange-400/40';
  }
  return 'bg-white/[0.04] text-white/70 border-white/10';
}

export const AdminUsageTab: React.FC<AdminUsageTabProps> = ({ token }) => {
  const { locale } = useTranslation();
  const safeLocale = locale === 'ru' || locale === 'uk' ? locale : 'en';
  const copy = LABELS[safeLocale];

  const [period, setPeriod] = useState<UsagePeriod>('all');
  const [sortKey, setSortKey] = useState<UsageSortKey>('activeSec');
  const [refreshNonce, setRefreshNonce] = useState(0);
  const cleanToken = token.trim();
  const requestKey = cleanToken ? `${cleanToken}:${period}:${refreshNonce}` : null;
  const [fetchState, setFetchState] = useState<{
    key: string | null;
    report: AdminUsageReport | null;
    error: string | null;
  }>({ key: null, report: null, error: null });

  const isLoading = Boolean(requestKey && fetchState.key !== requestKey);
  const report = fetchState.report;
  const error = fetchState.key === requestKey ? fetchState.error : null;

  const triggerRefresh = useCallback(() => {
    setRefreshNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!cleanToken || !requestKey) return;
    let cancelled = false;

    async function loadUsageReport() {
      try {
        const res = await fetch(
          resolveApiUrl(`/api/admin/usage?period=${encodeURIComponent(period)}`),
          {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${cleanToken}`,
            },
            cache: 'no-store',
          }
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        if (!cancelled) {
          setFetchState({ key: requestKey, report: data as AdminUsageReport, error: null });
        }
      } catch (err) {
        if (!cancelled) {
          setFetchState((prev) => ({
            key: requestKey,
            report: prev.report,
            error: err instanceof Error ? err.message : 'Failed to load usage analytics.',
          }));
        }
      }
    }

    void loadUsageReport();
    return () => {
      cancelled = true;
    };
  }, [cleanToken, period, requestKey]);

  const sortedUsers = useMemo<AdminUsageUserRow[]>(() => {
    const list = report?.users ? [...report.users] : [];
    list.sort((a, b) => {
      if (sortKey === 'listeningSec') {
        if (b.listeningSec !== a.listeningSec) return b.listeningSec - a.listeningSec;
        if (b.activeSec !== a.activeSec) return b.activeSec - a.activeSec;
      } else if (sortKey === 'lastSeenAt') {
        const aOnline = a.isOnline ? 1 : 0;
        const bOnline = b.isOnline ? 1 : 0;
        if (bOnline !== aOnline) return bOnline - aOnline;
        if ((b.lastSeenAt || 0) !== (a.lastSeenAt || 0)) {
          return (b.lastSeenAt || 0) - (a.lastSeenAt || 0);
        }
      } else {
        if (b.activeSec !== a.activeSec) return b.activeSec - a.activeSec;
        if (b.listeningSec !== a.listeningSec) return b.listeningSec - a.listeningSec;
      }
      return (b.lastSeenAt || 0) - (a.lastSeenAt || 0);
    });
    return list;
  }, [report, sortKey]);

  const topBarBaseline = useMemo(() => {
    if (sortedUsers.length === 0) return 0;
    if (sortKey === 'listeningSec') {
      return Math.max(...sortedUsers.map((u) => u.listeningSec), 0);
    }
    return Math.max(...sortedUsers.map((u) => u.activeSec), 0);
  }, [sortedUsers, sortKey]);

  return (
    <div className="space-y-4">
      {/* Header + Period Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 font-display text-xs font-bold uppercase tracking-widest text-white">
            <Trophy className="w-4 h-4 text-[var(--accent)]" />
            <span>{copy.topUsers}</span>
          </h3>
          <p className="text-xs font-mono text-white/65 mt-0.5">{copy.subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex p-0.5 rounded-[var(--radius-md)] bg-black/55 border border-[var(--border-subtle)]">
            {(
              [
                { id: 'today', label: copy.today },
                { id: '7d', label: copy.days7 },
                { id: 'all', label: copy.allTime },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setPeriod(opt.id)}
                className={`px-2.5 py-1 rounded-[var(--radius-sm)] text-xs font-mono transition-colors ${
                  period === opt.id
                    ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold'
                    : 'text-white/70 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={isLoading}
            onClick={triggerRefresh}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-md)] bg-white/[0.05] hover:bg-white/[0.1] border border-[var(--border-subtle)] text-xs font-mono text-white/80 hover:text-white transition-colors disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${isLoading ? 'animate-spin' : ''}`} />
            <span>{copy.refresh}</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2 p-3 rounded-[var(--radius-md)] bg-red-500/10 border border-red-500/30 text-xs font-mono text-red-200">
          <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* 4 Summary KPI Cards */}
      {report && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <div className="p-3 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)]">
            <div className="flex items-center gap-1.5 text-xs font-mono text-white/65 uppercase">
              <Users className="w-3 h-3 text-[var(--accent)]" />
              <span>{copy.totalUsers}</span>
            </div>
            <div className="mt-1 font-mono text-sm font-bold text-white">
              {report.summary.totalUsers}
              <span className="ml-1.5 text-xs font-normal text-white/65">
                ({report.summary.activeUsersInPeriod} {copy.activeSuffix})
              </span>
            </div>
          </div>

          <div className="p-3 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)]">
            <div className="flex items-center gap-1.5 text-xs font-mono text-white/65 uppercase">
              <Radio
                className={`w-3 h-3 ${
                  report.summary.onlineNow > 0 ? 'text-emerald-400 animate-pulse' : 'text-white/65'
                }`}
              />
              <span>{copy.onlineNow}</span>
            </div>
            <div className="mt-1 font-mono text-sm font-bold text-white">
              {report.summary.onlineNow}
              <span className="ml-1.5 text-xs font-normal text-white/65">
                ({copy.onlineHint})
              </span>
            </div>
          </div>

          <div className="p-3 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)]">
            <div className="flex items-center gap-1.5 text-xs font-mono text-white/65 uppercase">
              <Clock className="w-3 h-3 text-[var(--accent)]" />
              <span>{copy.totalAppTime}</span>
            </div>
            <div className="mt-1 font-mono text-sm font-bold text-white">
              {formatHumanDuration(report.summary.totalActiveSec, safeLocale)}
            </div>
          </div>

          <div className="p-3 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)]">
            <div className="flex items-center gap-1.5 text-xs font-mono text-white/65 uppercase">
              <Headphones className="w-3 h-3 text-[var(--accent)]" />
              <span>{copy.totalListening}</span>
            </div>
            <div className="mt-1 font-mono text-sm font-bold text-white">
              {formatHumanDuration(report.summary.totalListeningSec, safeLocale)}
              <span className="ml-1.5 text-xs font-normal text-white/65">
                ({report.summary.totalTracksPlayed} {copy.tracksUnit})
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Sort Bar */}
      <div className="flex items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-xs font-mono uppercase tracking-wider text-white/65 mr-1">
            {copy.sortBy}:
          </span>
          {(
            [
              { id: 'activeSec', label: copy.sortAppTime },
              { id: 'listeningSec', label: copy.sortListening },
              { id: 'lastSeenAt', label: copy.sortLastSeen },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setSortKey(opt.id)}
              className={`px-2 py-0.5 rounded text-xs font-mono border transition-colors ${
                sortKey === opt.id
                  ? 'bg-white/15 border-white/30 text-white font-semibold'
                  : 'bg-white/[0.02] border-white/10 text-white/70 hover:text-white'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {isLoading && (
          <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)] shrink-0" />
        )}
      </div>

      {/* Leaderboard List */}
      {isLoading && !report ? (
        <div className="flex items-center justify-center py-10 gap-2 text-xs font-mono text-white/70">
          <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
          <span>Loading user telemetry...</span>
        </div>
      ) : sortedUsers.length === 0 ? (
        <div className="p-5 rounded-[var(--radius-md)] bg-black/35 border border-[var(--border-subtle)] text-xs font-mono text-white/65 text-center">
          {copy.empty}
        </div>
      ) : (
        <div className="space-y-2">
          {sortedUsers.map((user, index) => {
            const rank = index + 1;
            const barValue = sortKey === 'listeningSec' ? user.listeningSec : user.activeSec;
            const barPct =
              topBarBaseline > 0 && barValue > 0
                ? Math.max(4, Math.min(100, Math.round((barValue / topBarBaseline) * 100)))
                : 0;

            return (
              <div
                key={user.email}
                className={`p-3 rounded-[var(--radius-md)] border transition-colors ${
                  rank <= 3 && barValue > 0
                    ? 'bg-white/[0.04] border-white/15'
                    : 'bg-black/40 border-[var(--border-subtle)]'
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  {/* Rank + User Identity */}
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className={`w-7 h-7 rounded-[var(--radius-sm)] border flex items-center justify-center text-xs font-mono font-bold shrink-0 ${rankBadgeStyle(
                        rank
                      )}`}
                    >
                      #{rank}
                    </div>

                    {user.photoUrl ? (
                      <Image
                        src={user.photoUrl}
                        alt={user.displayName}
                        width={32}
                        height={32}
                        unoptimized
                        className="w-8 h-8 rounded-full object-cover border border-white/15 shrink-0"
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      <div className="w-8 h-8 rounded-full bg-white/[0.08] border border-white/10 flex items-center justify-center text-xs font-mono font-bold text-white/75 uppercase shrink-0">
                        {(user.displayName || user.email).charAt(0)}
                      </div>
                    )}

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-mono font-semibold text-white truncate max-w-[180px] sm:max-w-[230px]">
                          {user.displayName}
                        </span>

                        {user.isSuperAdmin && (
                          <span
                            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[var(--accent)]/15 border border-[var(--accent)]/35 text-xs font-mono text-[var(--accent)] uppercase"
                            title="Super Admin"
                          >
                            <Shield className="w-2.5 h-2.5" />
                            ADMIN
                          </span>
                        )}

                        {user.lastPlatform && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/[0.06] border border-white/10 text-xs font-mono text-white/70 uppercase">
                            {user.lastPlatform === 'mobile' ? (
                              <>
                                <Smartphone className="w-2.5 h-2.5" />
                                {copy.appBadge}
                              </>
                            ) : user.lastPlatform === 'desktop' ? (
                              <>
                                <Monitor className="w-2.5 h-2.5" />
                                {copy.desktopBadge}
                              </>
                            ) : (
                              <>
                                <Globe className="w-2.5 h-2.5" />
                                {copy.webBadge}
                              </>
                            )}
                          </span>
                        )}

                        {user.isOnline ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/35 text-xs font-mono text-emerald-300 font-semibold">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                            {copy.online}
                          </span>
                        ) : (
                          <span className="text-xs font-mono text-white/65">
                            {formatLastSeen(user.lastSeenAt, safeLocale)}
                          </span>
                        )}
                      </div>

                      <div className="text-xs font-mono text-white/65 truncate">
                        {user.email}
                      </div>
                    </div>
                  </div>

                  {/* Quantitative Metrics */}
                  <div className="flex items-center gap-3 sm:gap-4 text-xs font-mono shrink-0 pl-9 sm:pl-0">
                    <div className="text-right">
                      <div className="text-xs uppercase text-white/65">{copy.sortAppTime}</div>
                      <div className="text-white font-semibold tabular-nums">
                        {formatHumanDuration(user.activeSec, safeLocale)}
                      </div>
                    </div>

                    <div className="text-right">
                      <div className="text-xs uppercase text-white/65">{copy.sortListening}</div>
                      <div className="text-white/85 tabular-nums flex items-center justify-end gap-1">
                        <Headphones className="w-3 h-3 text-[var(--accent)]" />
                        <span>{formatHumanDuration(user.listeningSec, safeLocale)}</span>
                      </div>
                    </div>

                    <div className="text-right">
                      <div className="text-xs uppercase text-white/65">{copy.tracksUnit}</div>
                      <div className="text-white/80 tabular-nums flex items-center justify-end gap-1">
                        <Disc3 className="w-3 h-3 text-white/65" />
                        <span>{user.tracksPlayed}</span>
                      </div>
                    </div>

                    <div className="text-right hidden md:block">
                      <div className="text-xs uppercase text-white/65">{copy.sessionsUnit}</div>
                      <div className="text-white/60 tabular-nums">{user.sessionsCount}</div>
                    </div>
                  </div>
                </div>

                {/* Progress Bar vs #1 */}
                <div className="mt-2 h-1 rounded-full bg-white/[0.06] overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      rank === 1
                        ? 'bg-amber-400'
                        : rank === 2
                        ? 'bg-slate-300'
                        : rank === 3
                        ? 'bg-orange-400'
                        : 'bg-[var(--accent)]/80'
                    }`}
                    style={{ width: `${barPct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default AdminUsageTab;
