'use client';

import React, { useEffect, useState, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  X,
  Shield,
  Activity,
  RefreshCw,
  Upload,
  CheckCircle2,
  AlertTriangle,
  Eye,
  EyeOff,
  Loader2,
  Cookie,
  Cpu,
  Clock,
  Database,
  LogOut,
  Users,
  Ticket,
  Trash2,
  Copy,
  Check,
  Plus,
  Bell,
  Send,
  Globe,
  Lock,
  Layers,
  RotateCcw,
  Gauge,
  Trophy,
  Heart,
  Archive,
} from 'lucide-react';
import { useMonolithStore } from '@/lib/store';
import { resolveApiUrl } from '@/lib/streamNode';
import { buildInviteShareUrl } from '@/lib/accessClient';
import { AdminUsageTab } from './AdminUsageTab';
import { AdminSupportTab } from './AdminSupportTab';
import { useTranslation } from '@/lib/i18n';
import { useClockTick } from '@/hooks/useClientEnv';

interface TelegramTelemetry {
  configured: boolean;
  recentDegradationCount10m: number;
  highMemoryThresholdMb: number;
  lastSentByType?: Record<string, number>;
}

interface ServerCacheTelemetry {
  hits: number;
  misses: number;
  coalesced: number;
  entries: number;
}

interface YtDlpPoolTelemetry {
  active: number;
  queued: number;
  maxConcurrency: number;
  maxQueue: number;
  totalExecuted: number;
  totalRejectedBusy: number;
  totalTimeouts: number;
}

interface CookiePoolSlot {
  id: string;
  label: string;
  addedAt: number;
  status: 'active' | 'cooldown' | 'dead';
  failCount: number;
  cooldownUntil: number | null;
  lastUsedAt: number | null;
  lastError: string | null;
  youtubeCookieEntries: number;
}

interface CookiePoolSummary {
  totalSlots: number;
  activeSlots: number;
  cooldownSlots: number;
  deadSlots: number;
  usingLegacyFallback: boolean;
}

interface AdminTelemetry {
  ok: boolean;
  uptimeSec: number;
  nodeVersion?: string;
  platform?: string;
  startedAt: number;
  innertubeHits: number;
  ytdlpFallbacks: number;
  streamErrors: number;
  lastError: string | null;
  lastErrorAt: number | null;
  streamCacheSize: number;
  recommendCacheSize: number;
  cookiesExists: boolean;
  cookiesUpdatedAt: number | null;
  cookiesSizeBytes: number;
  memoryMb: number;
  youtubeCookieEntries?: number;
  telegram?: TelegramTelemetry;
  cache?: ServerCacheTelemetry;
  ytdlpPool?: YtDlpPoolTelemetry;
  cookiePool?: CookiePoolSummary;
  lastBackupAt?: number | null;
}

interface AdminInviteItem {
  code: string;
  label: string;
  maxUses: number; // 0 = Unlimited
  usedCount: number;
  expiresAt?: number | null;
  createdAt: number;
}

interface AdminAccessState {
  openAccess: boolean;
  allowedEmails: string[];
  invites: AdminInviteItem[];
  superAdminEmails: string[];
  storePath?: string;
}

type AdminTab = 'telemetry' | 'access' | 'usage' | 'support';
type InviteLimitPreset = '1' | '5' | '0';

const SESSION_TOKEN_KEY = 'monolith_admin_session_token';

function formatUptime(sec: number): string {
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const rem = sec % 60;
  if (hrs > 0) return `${hrs}h ${mins}m ${rem}s`;
  if (mins > 0) return `${mins}m ${rem}s`;
  return `${rem}s`;
}

export const NodeAdminModal: React.FC = () => {
  const isAdminModalOpen = useMonolithStore((s) => s.isAdminModalOpen);
  return (
    <AnimatePresence>
      {isAdminModalOpen && <NodeAdminModalContent />}
    </AnimatePresence>
  );
};

const NodeAdminModalContent: React.FC = () => {
  const { t } = useTranslation();
  const { setAdminModalOpen } = useMonolithStore(
    useShallow((s) => ({
      setAdminModalOpen: s.setAdminModalOpen,
    }))
  );

  const [activeTab, setActiveTab] = useState<AdminTab>('telemetry');
  const [token, setToken] = useState(() => {
    if (typeof window === 'undefined') return '';
    try {
      return sessionStorage.getItem(SESSION_TOKEN_KEY) || '';
    } catch {
      return '';
    }
  });
  const [committedToken, setCommittedToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [rememberSession, setRememberSession] = useState(true);
  const [telemetry, setTelemetry] = useState<AdminTelemetry | null>(null);
  const [isLoadingStatus, setIsLoadingStatus] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  // Cookies Hot-Swap & Pool Rotation
  const [cookiesText, setCookiesText] = useState('');
  const [isUpdatingCookies, setIsUpdatingCookies] = useState(false);
  const [cookiesMessage, setCookiesMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [poolSlots, setPoolSlots] = useState<CookiePoolSlot[]>([]);
  const [poolSummary, setPoolSummary] = useState<CookiePoolSummary | null>(null);
  const [newSlotLabel, setNewSlotLabel] = useState('');
  const [newSlotCookiesText, setNewSlotCookiesText] = useState('');
  const [isPoolBusy, setIsPoolBusy] = useState(false);
  const [poolMessage, setPoolMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Telegram Test Alert & Manual Data Backup
  const [isSendingAlert, setIsSendingAlert] = useState(false);
  const [isSendingBackup, setIsSendingBackup] = useState(false);
  const [alertMessage, setAlertMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Access & Invites State
  const [accessState, setAccessState] = useState<AdminAccessState | null>(null);
  const [isLoadingAccess, setIsLoadingAccess] = useState(false);
  const [accessBusy, setAccessBusy] = useState(false);
  const [accessMessage, setAccessMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [newEmailInput, setNewEmailInput] = useState('');
  const [inviteLabel, setInviteLabel] = useState('');
  const [inviteLimit, setInviteLimit] = useState<InviteLimitPreset>('1');
  const [copiedInviteCode, setCopiedInviteCode] = useState<string | null>(null);

  const fetchAccessState = useCallback(async (authToken: string) => {
    const clean = authToken.trim();
    if (!clean) return;
    setIsLoadingAccess(true);
    try {
      const res = await fetch(resolveApiUrl('/api/admin/access'), {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${clean}`,
        },
        cache: 'no-store',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      setAccessState({
        openAccess: Boolean(data.openAccess),
        allowedEmails: Array.isArray(data.allowedEmails) ? data.allowedEmails : [],
        invites: Array.isArray(data.invites) ? data.invites : [],
        superAdminEmails: Array.isArray(data.superAdminEmails) ? data.superAdminEmails : [],
        storePath: typeof data.storePath === 'string' ? data.storePath : undefined,
      });
    } catch (err) {
      setAccessMessage({
        type: 'error',
        text: err instanceof Error ? err.message : t('nodeAdmin.failedLoadAccess'),
      });
    } finally {
      setIsLoadingAccess(false);
    }
  }, [t]);

  const fetchCookiePool = useCallback(async (authToken: string) => {
    const clean = authToken.trim();
    if (!clean) return;
    try {
      const res = await fetch(resolveApiUrl('/api/admin/cookies'), {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${clean}`,
        },
        cache: 'no-store',
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        if (Array.isArray(data.poolSlots)) setPoolSlots(data.poolSlots);
        if (data.summary) setPoolSummary(data.summary);
      }
    } catch {}
  }, []);

  const fetchStatus = useCallback(
    async (authToken: string) => {
      const clean = authToken.trim();
      if (!clean) {
        setStatusError(t('nodeAdmin.enterTokenToInspect'));
        setCommittedToken('');
        setTelemetry(null);
        setAccessState(null);
        setPoolSlots([]);
        setPoolSummary(null);
        return;
      }

      setIsLoadingStatus(true);
      setStatusError(null);
      try {
        const res = await fetch(resolveApiUrl('/api/admin/status'), {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${clean}`,
          },
          cache: 'no-store',
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        setCommittedToken(clean);
        setTelemetry(data as AdminTelemetry);
        if (typeof window !== 'undefined' && rememberSession) {
          try {
            sessionStorage.setItem(SESSION_TOKEN_KEY, clean);
          } catch {}
        }
        void fetchAccessState(clean);
        void fetchCookiePool(clean);
      } catch (err) {
        setCommittedToken('');
        setTelemetry(null);
        setAccessState(null);
        setPoolSlots([]);
        setPoolSummary(null);
        setStatusError(err instanceof Error ? err.message : t('nodeAdmin.failedAuthNode'));
      } finally {
        setIsLoadingStatus(false);
      }
    },
    [rememberSession, fetchAccessState, fetchCookiePool, t]
  );

  const poolClockNowMs = useClockTick(poolSlots.length > 0, 30_000);

  useEffect(() => {
    const initialToken = (() => {
      if (typeof window === 'undefined') return '';
      try {
        return sessionStorage.getItem(SESSION_TOKEN_KEY) || '';
      } catch {
        return '';
      }
    })();
    if (!initialToken.trim()) return;
    let cancelled = false;

    async function loadInitialStatus() {
      try {
        const res = await fetch(resolveApiUrl('/api/admin/status'), {
          method: 'GET',
          headers: { Authorization: `Bearer ${initialToken.trim()}` },
          cache: 'no-store',
        });
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        setCommittedToken(initialToken.trim());
        setTelemetry(data as AdminTelemetry);
        void fetchAccessState(initialToken.trim());
        void fetchCookiePool(initialToken.trim());
      } catch (err) {
        if (!cancelled) {
          setStatusError(err instanceof Error ? err.message : t('nodeAdmin.failedAuthNode'));
        }
      }
    }

    void loadInitialStatus();
    return () => {
      cancelled = true;
    };
  }, [fetchAccessState, fetchCookiePool, t]);

  const postAccessAction = async (payload: Record<string, unknown>, successText?: string) => {
    const cleanToken = committedToken.trim();
    if (!cleanToken) return null;
    setAccessBusy(true);
    setAccessMessage(null);
    try {
      const res = await fetch(resolveApiUrl('/api/admin/access'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cleanToken}`,
        },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      setAccessState({
        openAccess: Boolean(data.openAccess),
        allowedEmails: Array.isArray(data.allowedEmails) ? data.allowedEmails : [],
        invites: Array.isArray(data.invites) ? data.invites : [],
        superAdminEmails: Array.isArray(data.superAdminEmails) ? data.superAdminEmails : [],
      });
      if (successText) {
        setAccessMessage({ type: 'success', text: successText });
      }
      return data;
    } catch (err) {
      setAccessMessage({
        type: 'error',
        text: err instanceof Error ? err.message : t('nodeAdmin.failedUpdateAccess'),
      });
      return null;
    } finally {
      setAccessBusy(false);
    }
  };

  const handleAddEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newEmailInput.trim().toLowerCase();
    if (!cleaned) return;
    const res = await postAccessAction(
      { action: 'addEmail', email: cleaned },
      t('nodeAdmin.addedEmailToast', { email: cleaned })
    );
    if (res) {
      setNewEmailInput('');
    }
  };

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await postAccessAction({
      action: 'createInvite',
      label: inviteLabel.trim() || t('nodeAdmin.friendInviteDefault'),
      maxUses: Number(inviteLimit),
    });
    if (res?.createdInvite?.code) {
      const url = buildInviteShareUrl(res.createdInvite.code);
      await navigator.clipboard.writeText(url).catch(() => {});
      setInviteLabel('');
      setCopiedInviteCode(res.createdInvite.code);
      setAccessMessage({
        type: 'success',
        text: t('nodeAdmin.inviteCreatedToast', { code: res.createdInvite.code }),
      });
      setTimeout(() => setCopiedInviteCode(null), 2400);
    }
  };

  const handleCopyInvite = async (code: string) => {
    const url = buildInviteShareUrl(code);
    await navigator.clipboard.writeText(url).catch(() => {});
    setCopiedInviteCode(code);
    setTimeout(() => setCopiedInviteCode(null), 2200);
  };

  const handleFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setCookiesText(text);
      setCookiesMessage(null);
    } catch {
      setCookiesMessage({ type: 'error', text: t('nodeAdmin.couldNotReadFile') });
    }
    e.target.value = '';
  };

  const handleUploadCookies = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanToken = committedToken.trim();
    if (!cleanToken) {
      setCookiesMessage({ type: 'error', text: t('nodeAdmin.tokenRequiredError') });
      return;
    }
    if (!cookiesText.trim()) {
      setCookiesMessage({ type: 'error', text: t('nodeAdmin.pasteCookiesError') });
      return;
    }

    setIsUpdatingCookies(true);
    setCookiesMessage(null);
    try {
      const res = await fetch(resolveApiUrl('/api/admin/cookies'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cleanToken}`,
        },
        body: JSON.stringify({ cookiesText }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      setTelemetry((prev) => ({
        ...(prev || { uptimeSec: 0 }),
        ...(data as AdminTelemetry),
      }));
      setCookiesText('');
      setCookiesMessage({
        type: 'success',
        text: t('nodeAdmin.cookiesUpdatedMsg', {
          count: String(data.youtubeCookieEntries || 'YouTube'),
        }),
      });
    } catch (err) {
      setCookiesMessage({
        type: 'error',
        text: err instanceof Error ? err.message : t('nodeAdmin.cookiesUploadFailed'),
      });
    } finally {
      setIsUpdatingCookies(false);
    }
  };

  const handleSendTestAlert = async () => {
    const cleanToken = committedToken.trim();
    if (!cleanToken) return;
    setIsSendingAlert(true);
    setAlertMessage(null);
    try {
      const res = await fetch(resolveApiUrl('/api/admin/test-alert'), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cleanToken}`,
        },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      setAlertMessage({
        type: 'success',
        text: data?.message || t('nodeAdmin.testAlertSentDefault'),
      });
    } catch (err) {
      setAlertMessage({
        type: 'error',
        text: err instanceof Error ? err.message : t('nodeAdmin.testAlertFailedDefault'),
      });
    } finally {
      setIsSendingAlert(false);
    }
  };

  const handleSendBackupNow = async () => {
    const cleanToken = committedToken.trim();
    if (!cleanToken) return;
    setIsSendingBackup(true);
    setAlertMessage(null);
    try {
      const res = await fetch(resolveApiUrl('/api/admin/backup'), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cleanToken}`,
        },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      if (typeof data.sentAt === 'number') {
        setTelemetry((prev) => (prev ? { ...prev, lastBackupAt: data.sentAt } : prev));
      }
      const kb = typeof data.sizeBytes === 'number' ? (data.sizeBytes / 1024).toFixed(1) : '0.0';
      setAlertMessage({
        type: 'success',
        text: t('nodeAdmin.backupSentToast', {
          file: data.filename || 'monolith-backup.json.gz',
          kb,
        }),
      });
    } catch (err) {
      setAlertMessage({
        type: 'error',
        text: err instanceof Error ? err.message : t('nodeAdmin.backupFailedDefault'),
      });
    } finally {
      setIsSendingBackup(false);
    }
  };

  const handlePoolSlotFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setNewSlotCookiesText(text);
      if (!newSlotLabel.trim()) {
        const baseName = file.name.replace(/\.txt$/i, '').slice(0, 32);
        if (baseName) setNewSlotLabel(baseName);
      }
      setPoolMessage(null);
    } catch {
      setPoolMessage({ type: 'error', text: t('nodeAdmin.couldNotReadFile') });
    }
    e.target.value = '';
  };

  const postCookiePoolAction = async (
    payload: Record<string, unknown>,
    successMsg: string
  ) => {
    const cleanToken = committedToken.trim();
    if (!cleanToken) return null;
    setIsPoolBusy(true);
    setPoolMessage(null);
    try {
      const res = await fetch(resolveApiUrl('/api/admin/cookies'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cleanToken}`,
        },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      if (Array.isArray(data.poolSlots)) setPoolSlots(data.poolSlots);
      if (data.summary) setPoolSummary(data.summary);
      setPoolMessage({ type: 'success', text: successMsg });
      return data;
    } catch (err) {
      setPoolMessage({
        type: 'error',
        text: err instanceof Error ? err.message : t('nodeAdmin.poolUpdateFailed'),
      });
      return null;
    } finally {
      setIsPoolBusy(false);
    }
  };

  const handleAddPoolSlot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSlotCookiesText.trim()) return;
    const res = await postCookiePoolAction(
      {
        action: 'addSlot',
        label: newSlotLabel.trim() || t('nodeAdmin.defaultBurnerPrefix', { num: poolSlots.length + 1 }),
        cookiesText: newSlotCookiesText,
      },
      t('nodeAdmin.poolSlotAddedMsg')
    );
    if (res) {
      setNewSlotLabel('');
      setNewSlotCookiesText('');
    }
  };

  const handleDisconnectToken = () => {
    setToken('');
    setCommittedToken('');
    setTelemetry(null);
    setAccessState(null);
    setPoolSlots([]);
    setPoolSummary(null);
    setStatusError(null);
    setCookiesMessage(null);
    setPoolMessage(null);
    setAlertMessage(null);
    setAccessMessage(null);
    try {
      sessionStorage.removeItem(SESSION_TOKEN_KEY);
    } catch {}
  };

  return (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={() => setAdminModalOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl max-h-[88vh] overflow-y-auto rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-active)] shadow-2xl p-5 sm:p-6 space-y-5"
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-[var(--radius-md)] bg-[var(--accent)]/15 border border-[var(--accent)]/40 flex items-center justify-center text-[var(--accent)]">
                  <Shield className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="font-display text-base font-bold text-white">
                    {t('nodeAdmin.title')}
                  </h2>
                  <p className="text-xs font-mono text-white/65">
                    {t('nodeAdmin.subtitle', { url: resolveApiUrl('/api/admin/status') })}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setAdminModalOpen(false)}
                className="p-1.5 rounded-lg text-white/70 hover:text-white hover:bg-white/[0.08] transition-colors"
                aria-label={t('nodeAdmin.closeAria')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Token Bar */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                fetchStatus(token);
              }}
              className="space-y-2.5"
            >
              <label className="block text-xs font-mono uppercase tracking-widest text-white/70">
                {t('nodeAdmin.tokenLabel')}
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <div className="relative flex-1">
                  <input
                    type={showToken ? 'text' : 'password'}
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    placeholder={t('nodeAdmin.tokenPlaceholder')}
                    autoComplete="off"
                    className="w-full pl-3 pr-9 py-2 rounded-[var(--radius-md)] bg-black/60 border border-[var(--border-subtle)] focus:border-[var(--border-active)] focus:outline-none text-xs font-mono text-white placeholder-white/65"
                  />
                  <button
                    type="button"
                    onClick={() => setShowToken((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-white/65 hover:text-white"
                    aria-label={showToken ? t('nodeAdmin.hideTokenAria') : t('nodeAdmin.showTokenAria')}
                  >
                    {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={isLoadingStatus}
                  className="flex items-center justify-center gap-1.5 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)] hover:opacity-95 transition-opacity disabled:opacity-50 shrink-0"
                >
                  {isLoadingStatus ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" />
                  )}
                  <span>{telemetry ? t('nodeAdmin.refreshBtn') : t('nodeAdmin.authenticateBtn')}</span>
                </button>

                {token && (
                  <button
                    type="button"
                    onClick={handleDisconnectToken}
                    className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-[var(--radius-md)] bg-white/[0.05] hover:bg-white/[0.1] border border-[var(--border-subtle)] text-xs font-mono text-white/70 hover:text-white shrink-0"
                    title={t('nodeAdmin.clearTokenTooltip')}
                  >
                    <LogOut className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <label className="flex items-center gap-2 text-xs font-mono text-white/70 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={rememberSession}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setRememberSession(checked);
                    if (!checked) {
                      try {
                        sessionStorage.removeItem(SESSION_TOKEN_KEY);
                      } catch {}
                    }
                  }}
                  className="accent-[var(--accent)]"
                />
                <span>{t('nodeAdmin.rememberSessionLabel')}</span>
              </label>
            </form>

            {statusError && (
              <div className="flex items-start gap-2.5 p-3 rounded-[var(--radius-md)] bg-red-500/10 border border-red-500/30 text-xs font-mono text-red-200">
                <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                <span>{statusError}</span>
              </div>
            )}

            {/* Authenticated Content Tabs */}
            {telemetry && (
              <div className="space-y-4">
                {/* Admin Sub-Tabs */}
                <div className="flex p-1 rounded-[var(--radius-md)] bg-black/50 border border-[var(--border-subtle)]">
                  <button
                    type="button"
                    onClick={() => setActiveTab('telemetry')}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-[var(--radius-sm)] text-xs font-mono transition-colors ${
                      activeTab === 'telemetry'
                        ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                        : 'text-white/70 hover:text-white'
                    }`}
                  >
                    <Activity className="w-3.5 h-3.5" />
                    <span>{t('nodeAdmin.tabTelemetry')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab('access');
                      if (!accessState && token.trim()) {
                        fetchAccessState(token);
                      }
                    }}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-[var(--radius-sm)] text-xs font-mono transition-colors ${
                      activeTab === 'access'
                        ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                        : 'text-white/70 hover:text-white'
                    }`}
                  >
                    <Users className="w-3.5 h-3.5" />
                    <span>{t('nodeAdmin.tabAccess')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('usage')}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-[var(--radius-sm)] text-xs font-mono transition-colors ${
                      activeTab === 'usage'
                        ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                        : 'text-white/70 hover:text-white'
                    }`}
                  >
                    <Trophy className="w-3.5 h-3.5" />
                    <span>{t('nodeAdmin.tabUsage')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('support')}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-[var(--radius-sm)] text-xs font-mono transition-colors ${
                      activeTab === 'support'
                        ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                        : 'text-white/70 hover:text-white'
                    }`}
                  >
                    <Heart className="w-3.5 h-3.5" />
                    <span>{t('support.adminTabLabel')}</span>
                  </button>
                </div>

                {activeTab === 'telemetry' ? (
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                      <div className="p-3 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)]">
                        <div className="flex items-center gap-1.5 text-xs font-mono text-white/65 uppercase">
                          <Clock className="w-3 h-3 text-[var(--accent)]" />
                          <span>{t('nodeAdmin.uptimeLabel')}</span>
                        </div>
                        <div className="mt-1 font-mono text-sm font-bold text-white">
                          {formatUptime(telemetry.uptimeSec)}
                        </div>
                      </div>

                      <div className="p-3 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)]">
                        <div className="flex items-center gap-1.5 text-xs font-mono text-white/65 uppercase">
                          <Cpu className="w-3 h-3 text-[var(--accent)]" />
                          <span>{t('nodeAdmin.rssRamLabel')}</span>
                        </div>
                        <div className="mt-1 font-mono text-sm font-bold text-white">
                          {telemetry.memoryMb} MB
                        </div>
                      </div>

                      <div className="p-3 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)]">
                        <div className="flex items-center gap-1.5 text-xs font-mono text-white/65 uppercase">
                          <Activity className="w-3 h-3 text-[var(--accent)]" />
                          <span>{t('nodeAdmin.innertubeYtdlpLabel')}</span>
                        </div>
                        <div className="mt-1 font-mono text-sm font-bold text-white">
                          {telemetry.innertubeHits} / {telemetry.ytdlpFallbacks}
                        </div>
                      </div>

                      <div className="p-3 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)]">
                        <div className="flex items-center gap-1.5 text-xs font-mono text-white/65 uppercase">
                          <Database className="w-3 h-3 text-[var(--accent)]" />
                          <span>{t('nodeAdmin.cachesLabel')}</span>
                        </div>
                        <div className="mt-1 font-mono text-sm font-bold text-white">
                          {telemetry.streamCacheSize} / {telemetry.recommendCacheSize}
                        </div>
                      </div>
                    </div>

                    {/* Server LRU Cache & yt-dlp Concurrency Guard */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs font-mono">
                      <div className="p-3 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)] flex items-center justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-1.5 text-xs text-white/65 uppercase">
                            <Layers className="w-3 h-3 text-[var(--accent)]" />
                            <span>{t('nodeAdmin.apiLruCacheLabel')}</span>
                          </div>
                          <div className="mt-1 text-white font-bold">
                            {t('nodeAdmin.entriesCount', { count: telemetry.cache?.entries ?? 0 })}
                          </div>
                        </div>
                        <div className="text-right text-xs text-white/60">
                          <div>{t('nodeAdmin.hitsLabel', { hits: telemetry.cache?.hits ?? 0 })}</div>
                          <div>
                            {t('nodeAdmin.missCoalLabel', {
                              miss: telemetry.cache?.misses ?? 0,
                              coal: telemetry.cache?.coalesced ?? 0,
                            })}
                          </div>
                        </div>
                      </div>

                      <div className="p-3 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)] flex items-center justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-1.5 text-xs text-white/65 uppercase">
                            <Gauge className="w-3 h-3 text-[var(--accent)]" />
                            <span>{t('nodeAdmin.semaphoreLabel')}</span>
                          </div>
                          <div className="mt-1 text-white font-bold">
                            {t('nodeAdmin.activeSlotsCount', {
                              active: telemetry.ytdlpPool?.active ?? 0,
                              max: telemetry.ytdlpPool?.maxConcurrency ?? 2,
                            })}
                          </div>
                        </div>
                        <div className="text-right text-xs text-white/60">
                          <div>
                            {t('nodeAdmin.queueDepthLabel', {
                              queued: telemetry.ytdlpPool?.queued ?? 0,
                              max: telemetry.ytdlpPool?.maxQueue ?? 8,
                            })}
                          </div>
                          <div>
                            {t('nodeAdmin.busyKillLabel', {
                              busy: telemetry.ytdlpPool?.totalRejectedBusy ?? 0,
                              kill: telemetry.ytdlpPool?.totalTimeouts ?? 0,
                            })}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Telegram Alerts Monitor Card */}
                    <div className="p-3.5 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)] space-y-2.5 text-xs font-mono">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                        <div className="flex items-center gap-2.5">
                          <Bell
                            className={`w-4 h-4 shrink-0 ${
                              telemetry.telegram?.configured
                                ? 'text-emerald-400'
                                : 'text-white/65'
                            }`}
                          />
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="text-white font-semibold">{t('nodeAdmin.telegramAlertsLabel')}</span>
                              <span
                                className={`text-xs px-2 py-0.5 rounded-full border ${
                                  telemetry.telegram?.configured
                                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                    : 'bg-white/[0.06] text-white/70 border-[var(--border-subtle)]'
                                }`}
                              >
                                {telemetry.telegram?.configured
                                  ? t('nodeAdmin.configuredBadge')
                                  : t('nodeAdmin.notConfiguredBadge')}
                              </span>
                            </div>
                            <div className="text-xs text-white/65 mt-0.5">
                              {t('nodeAdmin.cookieRamAlertsLine', {
                                errors: telemetry.telegram?.recentDegradationCount10m ?? 0,
                                mb: telemetry.telegram?.highMemoryThresholdMb ?? 750,
                              })}
                            </div>
                            <div className="text-xs text-white/65 mt-0.5">
                              {t('nodeAdmin.lastBackupLabel', {
                                time: telemetry.lastBackupAt
                                  ? new Date(telemetry.lastBackupAt).toLocaleString()
                                  : t('nodeAdmin.neverBackedUp'),
                              })}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={handleSendBackupNow}
                            disabled={isSendingBackup || !telemetry.telegram?.configured}
                            className="flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--surface-2)] hover:bg-white/[0.12] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-xs text-white disabled:opacity-40 shrink-0 transition-colors"
                          >
                            {isSendingBackup ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Archive className="w-3.5 h-3.5 text-[var(--accent)]" />
                            )}
                            <span>{t('nodeAdmin.sendBackupBtn')}</span>
                          </button>

                          <button
                            type="button"
                            onClick={handleSendTestAlert}
                            disabled={isSendingAlert || !telemetry.telegram?.configured}
                            className="flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--surface-2)] hover:bg-white/[0.12] border border-[var(--border-subtle)] hover:border-[var(--border-active)] text-xs text-white disabled:opacity-40 shrink-0 transition-colors"
                          >
                            {isSendingAlert ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Send className="w-3.5 h-3.5 text-[var(--accent)]" />
                            )}
                            <span>{t('nodeAdmin.sendTestAlertBtn')}</span>
                          </button>
                        </div>
                      </div>

                      {alertMessage && (
                        <div
                          className={`flex items-start gap-2 p-2 rounded-[var(--radius-sm)] text-xs border ${
                            alertMessage.type === 'success'
                              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                              : 'bg-red-500/10 border-red-500/30 text-red-200'
                          }`}
                        >
                          {alertMessage.type === 'success' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                          ) : (
                            <AlertTriangle className="w-3.5 h-3.5 text-red-400 shrink-0 mt-0.5" />
                          )}
                          <span>{alertMessage.text}</span>
                        </div>
                      )}
                    </div>

                    {/* Cookies & Error Status */}
                    <div className="p-3.5 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs font-mono">
                      <div className="flex items-center gap-2">
                        <Cookie
                          className={`w-4 h-4 shrink-0 ${
                            telemetry.cookiesExists ? 'text-emerald-400' : 'text-amber-400'
                          }`}
                        />
                        <div>
                          <span className="text-white/80 font-semibold">
                            {t('nodeAdmin.cookiesStatusPrefix')}{' '}
                            {telemetry.cookiesExists ? t('nodeAdmin.cookiesActive') : t('nodeAdmin.cookiesMissing')}
                          </span>
                          <div className="text-xs text-white/65">
                            {telemetry.cookiesExists
                              ? t('nodeAdmin.cookiesMeta', {
                                  bytes: telemetry.cookiesSizeBytes,
                                  date: telemetry.cookiesUpdatedAt
                                    ? new Date(telemetry.cookiesUpdatedAt).toLocaleString()
                                    : '-',
                                })
                              : t('nodeAdmin.cookiesUploadHint')}
                          </div>
                        </div>
                      </div>

                      <div className="text-right">
                        <span
                          className={`text-xs px-2 py-0.5 rounded-full border ${
                            telemetry.streamErrors > 0
                              ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                              : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                          }`}
                        >
                          {t('nodeAdmin.streamErrorsBadge', { count: telemetry.streamErrors })}
                        </span>
                      </div>
                    </div>

                    {telemetry.lastError && (
                      <div className="p-2.5 rounded-[var(--radius-md)] bg-amber-500/10 border border-amber-500/25 text-xs font-mono text-amber-200 break-words">
                        {t('nodeAdmin.lastErrorPrefix')} {telemetry.lastError}
                      </div>
                    )}

                    {/* Cookie Pool (Multi-Account Rotation) */}
                    <div className="pt-3 border-t border-[var(--border-subtle)] space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="text-xs font-display font-bold text-white flex items-center gap-1.5">
                            <Users className="w-3.5 h-3.5 text-[var(--accent)]" />
                            <span>{t('nodeAdmin.cookiePoolTitle')}</span>
                          </span>
                          <p className="text-xs font-mono text-white/65">
                            {t('nodeAdmin.cookiePoolDesc')}
                          </p>
                        </div>

                        <span
                          className={`text-xs font-mono px-2 py-0.5 rounded-full border ${
                            (poolSummary?.activeSlots ?? 0) > 1
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                              : (poolSummary?.activeSlots ?? 0) === 1
                              ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                              : 'bg-white/[0.06] text-white/60 border-[var(--border-subtle)]'
                          }`}
                        >
                          {poolSummary && poolSummary.totalSlots > 0
                            ? t('nodeAdmin.poolActiveRatio', {
                                active: poolSummary.activeSlots,
                                total: poolSummary.totalSlots,
                              })
                            : t('nodeAdmin.legacyFallbackMode')}
                        </span>
                      </div>

                      {poolSlots.length > 0 && (
                        <div className="max-h-48 overflow-y-auto space-y-2 pr-1">
                          {poolSlots.map((slot) => {
                            const cooldownMins =
                              slot.status === 'cooldown' && slot.cooldownUntil && poolClockNowMs > 0
                                ? Math.max(
                                    1,
                                    Math.ceil((slot.cooldownUntil - poolClockNowMs) / 60_000)
                                  )
                                : null;

                            return (
                              <div
                                key={slot.id}
                                className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-[var(--radius-sm)] bg-black/45 border border-[var(--border-subtle)] text-xs font-mono"
                              >
                                <div className="min-w-0 flex-1 space-y-0.5">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="font-bold text-white truncate">
                                      {slot.label}
                                    </span>
                                    <span
                                      className={`text-xs px-1.5 py-0.5 rounded-full border uppercase ${
                                        slot.status === 'active'
                                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                          : slot.status === 'cooldown'
                                          ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                                          : 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                                      }`}
                                    >
                                      {slot.status === 'active'
                                        ? t('nodeAdmin.statusActive')
                                        : slot.status === 'cooldown'
                                        ? t('nodeAdmin.statusCooldown')
                                        : t('nodeAdmin.statusDead')}
                                      {cooldownMins !== null
                                        ? ` (${t('nodeAdmin.minutesShort', { m: cooldownMins })})`
                                        : ''}
                                    </span>
                                    <span className="text-xs text-white/65">
                                      {t('nodeAdmin.ytCookiesFails', {
                                        cookies: slot.youtubeCookieEntries,
                                        fails: slot.failCount,
                                      })}
                                    </span>
                                  </div>
                                  {slot.lastError && (
                                    <div className="text-xs text-amber-200/80 truncate">
                                      {slot.lastError}
                                    </div>
                                  )}
                                </div>

                                <div className="flex items-center gap-1.5 shrink-0">
                                  {(slot.status !== 'active' || slot.failCount > 0) && (
                                    <button
                                      type="button"
                                      disabled={isPoolBusy}
                                      onClick={() =>
                                        postCookiePoolAction(
                                          { action: 'resetSlot', id: slot.id },
                                          t('nodeAdmin.slotResetMsg', { label: slot.label })
                                        )
                                      }
                                      className="flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] bg-white/[0.06] hover:bg-white/[0.12] border border-[var(--border-subtle)] text-xs text-white"
                                      title={t('nodeAdmin.resetSlotTooltip')}
                                    >
                                      <RotateCcw className="w-3 h-3 text-[var(--accent)]" />
                                      <span>{t('nodeAdmin.resetBtn')}</span>
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    disabled={isPoolBusy}
                                    onClick={() =>
                                      postCookiePoolAction(
                                        { action: 'deleteSlot', id: slot.id },
                                        t('nodeAdmin.slotDeletedMsg', { label: slot.label })
                                      )
                                    }
                                    className="p-1.5 rounded text-white/65 hover:text-rose-300 hover:bg-rose-500/15"
                                    title={t('nodeAdmin.deleteSlotTooltip')}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      <form onSubmit={handleAddPoolSlot} className="space-y-2.5 p-3 rounded-[var(--radius-md)] bg-black/35 border border-[var(--border-subtle)]">
                        <div className="flex flex-col sm:flex-row gap-2">
                          <input
                            type="text"
                            value={newSlotLabel}
                            onChange={(e) => setNewSlotLabel(e.target.value)}
                            placeholder={t('nodeAdmin.slotLabelPlaceholder', { num: poolSlots.length + 1 })}
                            className="flex-1 px-3 py-1.5 rounded-[var(--radius-sm)] bg-black/60 border border-[var(--border-subtle)] focus:border-[var(--border-active)] text-xs font-mono text-white placeholder-white/65 focus:outline-none"
                          />
                          <label className="flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-white/[0.06] hover:bg-white/[0.12] border border-[var(--border-subtle)] text-xs font-mono text-white/80 cursor-pointer shrink-0">
                            <Upload className="w-3 h-3" />
                            <span>{t('nodeAdmin.loadTxtBtn')}</span>
                            <input
                              type="file"
                              accept=".txt,text/plain"
                              onChange={handlePoolSlotFilePick}
                              className="hidden"
                            />
                          </label>
                        </div>

                        <textarea
                          rows={3}
                          value={newSlotCookiesText}
                          onChange={(e) => setNewSlotCookiesText(e.target.value)}
                          placeholder={t('nodeAdmin.slotCookiesPlaceholder')}
                          className="w-full p-2.5 rounded-[var(--radius-sm)] bg-black/65 border border-[var(--border-subtle)] focus:border-[var(--border-active)] focus:outline-none text-xs font-mono text-white/85 placeholder-white/65 resize-y"
                        />

                        {poolMessage && (
                          <div
                            className={`flex items-start gap-2 p-2 rounded-[var(--radius-sm)] text-xs font-mono border ${
                              poolMessage.type === 'success'
                                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                                : 'bg-red-500/10 border-red-500/30 text-red-200'
                            }`}
                          >
                            {poolMessage.type === 'success' ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                            ) : (
                              <AlertTriangle className="w-3.5 h-3.5 text-red-400 shrink-0 mt-0.5" />
                            )}
                            <span>{poolMessage.text}</span>
                          </div>
                        )}

                        <div className="flex justify-end">
                          <button
                            type="submit"
                            disabled={isPoolBusy || !newSlotCookiesText.trim()}
                            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)] hover:opacity-95 disabled:opacity-45"
                          >
                            {isPoolBusy ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Plus className="w-3.5 h-3.5" />
                            )}
                            <span>{t('nodeAdmin.addPoolSlotBtn')}</span>
                          </button>
                        </div>
                      </form>
                    </div>

                    {/* Hot Cookies Update Form (Legacy Fallback) */}
                    <form
                      onSubmit={handleUploadCookies}
                      className="pt-3 border-t border-[var(--border-subtle)] space-y-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-display font-bold text-white">
                          {t('nodeAdmin.hotSwapTitle')}
                        </span>
                        <label className="flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--radius-sm)] bg-white/[0.06] hover:bg-white/[0.12] border border-[var(--border-subtle)] text-xs font-mono text-white/80 cursor-pointer transition-colors">
                          <Upload className="w-3 h-3" />
                          <span>{t('nodeAdmin.loadTxtFileBtn')}</span>
                          <input
                            type="file"
                            accept=".txt,text/plain"
                            onChange={handleFilePick}
                            className="hidden"
                          />
                        </label>
                      </div>

                      <textarea
                        rows={5}
                        value={cookiesText}
                        onChange={(e) => setCookiesText(e.target.value)}
                        placeholder="# Netscape HTTP Cookie File&#10;.youtube.com&#9;TRUE&#9;/&#9;TRUE&#9;...&#9;SAPISID&#9;..."
                        className="w-full p-3 rounded-[var(--radius-md)] bg-black/70 border border-[var(--border-subtle)] focus:border-[var(--border-active)] focus:outline-none text-xs font-mono text-white/85 placeholder-white/65 resize-y"
                      />

                      {cookiesMessage && (
                        <div
                          className={`flex items-start gap-2 p-2.5 rounded-[var(--radius-md)] text-xs font-mono border ${
                            cookiesMessage.type === 'success'
                              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                              : 'bg-red-500/10 border-red-500/30 text-red-200'
                          }`}
                        >
                          {cookiesMessage.type === 'success' ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                          ) : (
                            <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                          )}
                          <span>{cookiesMessage.text}</span>
                        </div>
                      )}

                      <div className="flex justify-end">
                        <button
                          type="submit"
                          disabled={isUpdatingCookies || !cookiesText.trim()}
                          className="flex items-center gap-2 px-4 py-2 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)] hover:opacity-95 transition-opacity disabled:opacity-50"
                        >
                          {isUpdatingCookies ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Cookie className="w-3.5 h-3.5" />
                          )}
                          <span>{t('nodeAdmin.updateCookiesBtn')}</span>
                        </button>
                      </div>
                    </form>
                  </div>
                ) : activeTab === 'usage' ? (
                  <AdminUsageTab token={committedToken} />
                ) : activeTab === 'support' ? (
                  <AdminSupportTab token={committedToken} />
                ) : (
                  /* Access & Invites Tab */
                  <div className="space-y-4">
                    {accessMessage && (
                      <div
                        className={`flex items-start gap-2 p-2.5 rounded-[var(--radius-md)] text-xs font-mono border ${
                          accessMessage.type === 'success'
                            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                            : 'bg-red-500/10 border-red-500/30 text-red-200'
                        }`}
                      >
                        {accessMessage.type === 'success' ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                        ) : (
                          <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                        )}
                        <span>{accessMessage.text}</span>
                      </div>
                    )}

                    {isLoadingAccess && !accessState ? (
                      <div className="py-10 flex items-center justify-center gap-2 text-xs font-mono text-white/70">
                        <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
                        <span>{t('nodeAdmin.loadingAccessStore')}</span>
                      </div>
                    ) : (
                      <>
                        {/* Open Registration Toggle */}
                        <div className="p-3.5 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)] flex items-center justify-between gap-3">
                          <div className="flex items-start gap-2.5">
                            {accessState?.openAccess ? (
                              <Globe className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                            ) : (
                              <Lock className="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" />
                            )}
                            <div>
                              <div className="text-xs font-display font-bold text-white">
                                {t('nodeAdmin.openRegTitle')}
                              </div>
                              <p className="text-xs font-mono text-white/70">
                                {accessState?.openAccess
                                  ? t('nodeAdmin.openRegEnabledDesc')
                                  : t('nodeAdmin.inviteOnlyDesc')}
                              </p>
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={accessBusy}
                            onClick={() =>
                              postAccessAction(
                                {
                                  action: 'setOpenAccess',
                                  openAccess: !accessState?.openAccess,
                                },
                                !accessState?.openAccess
                                  ? t('nodeAdmin.openRegEnabledToast')
                                  : t('nodeAdmin.inviteOnlyToast')
                              )
                            }
                            className={`px-3.5 py-1.5 rounded-full text-xs font-mono font-bold border transition-colors shrink-0 ${
                              accessState?.openAccess
                                ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                                : 'bg-white/[0.06] border-[var(--border-subtle)] text-white/70 hover:text-white'
                            }`}
                          >
                            {accessState?.openAccess ? t('nodeAdmin.openBadge') : t('nodeAdmin.restrictedBadge')}
                          </button>
                        </div>

                        {/* Whitelisted Emails */}
                        <div className="p-4 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)] space-y-3">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-display font-bold text-white">
                              {t('nodeAdmin.allowedEmailsTitle', {
                                count: accessState?.allowedEmails.length || 0,
                              })}
                            </span>
                            {accessState?.superAdminEmails &&
                              accessState.superAdminEmails.length > 0 && (
                                <span className="text-xs font-mono text-[var(--accent)]">
                                  {t('nodeAdmin.envSuperAdminBadge', {
                                    count: accessState.superAdminEmails.length,
                                  })}
                                </span>
                              )}
                          </div>

                          <form onSubmit={handleAddEmail} className="flex gap-2">
                            <input
                              type="email"
                              value={newEmailInput}
                              onChange={(e) => setNewEmailInput(e.target.value)}
                              placeholder={t('nodeAdmin.emailPlaceholder')}
                              disabled={accessBusy}
                              className="flex-1 px-3 py-2 rounded-[var(--radius-sm)] bg-black/60 border border-[var(--border-subtle)] focus:border-[var(--border-active)] text-xs font-mono text-white placeholder-white/65 focus:outline-none"
                            />
                            <button
                              type="submit"
                              disabled={accessBusy || !newEmailInput.trim()}
                              className="flex items-center gap-1.5 px-3.5 py-2 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)] disabled:opacity-40"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              <span>{t('nodeAdmin.addEmailBtn')}</span>
                            </button>
                          </form>

                          {accessState?.superAdminEmails &&
                            accessState.superAdminEmails.length > 0 && (
                              <div className="flex flex-wrap gap-1.5 pt-1">
                                {accessState.superAdminEmails.map((em) => (
                                  <span
                                    key={`sa-${em}`}
                                    className="px-2 py-0.5 rounded-full bg-[var(--accent)]/15 border border-[var(--border-active)] text-xs font-mono text-[var(--accent)]"
                                    title={t('nodeAdmin.superAdminTooltip')}
                                  >
                                    {em} {t('nodeAdmin.superAdminTag')}
                                  </span>
                                ))}
                              </div>
                            )}

                          {accessState && accessState.allowedEmails.length > 0 ? (
                            <div className="max-h-40 overflow-y-auto space-y-1.5 pr-1">
                              {accessState.allowedEmails.map((em) => (
                                <div
                                  key={em}
                                  className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-[var(--radius-sm)] bg-black/40 border border-[var(--border-subtle)] text-xs font-mono"
                                >
                                  <span className="text-white/90 truncate">{em}</span>
                                  <button
                                    type="button"
                                    disabled={accessBusy}
                                    onClick={() =>
                                      postAccessAction(
                                        { action: 'removeEmail', email: em },
                                        t('nodeAdmin.removedEmailToast', { email: em })
                                      )
                                    }
                                    className="p-1 rounded text-white/65 hover:text-rose-300 hover:bg-rose-500/15 transition-colors"
                                    title={t('nodeAdmin.removeEmailTooltip')}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <p className="text-xs font-mono text-white/65">
                              {t('nodeAdmin.noEmailsHint')}
                            </p>
                          )}
                        </div>

                        {/* Invite Links Generator */}
                        <div className="p-4 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)] space-y-3">
                          <div className="flex items-center gap-2 text-xs font-display font-bold text-white">
                            <Ticket className="w-4 h-4 text-[var(--accent)]" />
                            <span>{t('nodeAdmin.invitesTitle')}</span>
                          </div>

                          <form
                            onSubmit={handleCreateInvite}
                            className="grid grid-cols-1 sm:grid-cols-12 gap-2"
                          >
                            <input
                              type="text"
                              value={inviteLabel}
                              onChange={(e) => setInviteLabel(e.target.value)}
                              placeholder={t('nodeAdmin.inviteLabelPlaceholder')}
                              disabled={accessBusy}
                              className="sm:col-span-5 px-3 py-2 rounded-[var(--radius-sm)] bg-black/60 border border-[var(--border-subtle)] focus:border-[var(--border-active)] text-xs font-mono text-white placeholder-white/65 focus:outline-none"
                            />
                            <select
                              value={inviteLimit}
                              onChange={(e) => setInviteLimit(e.target.value as InviteLimitPreset)}
                              disabled={accessBusy}
                              className="sm:col-span-3 px-2.5 py-2 rounded-[var(--radius-sm)] bg-black/60 border border-[var(--border-subtle)] text-xs font-mono text-white focus:outline-none"
                            >
                              <option value="1">{t('nodeAdmin.use1')}</option>
                              <option value="5">{t('nodeAdmin.uses5')}</option>
                              <option value="0">{t('nodeAdmin.unlimitedUses')}</option>
                            </select>
                            <button
                              type="submit"
                              disabled={accessBusy}
                              className="sm:col-span-4 flex items-center justify-center gap-1.5 px-3 py-2 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] text-xs font-mono font-bold shadow-[var(--glow-shadow)] disabled:opacity-40"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              <span>{t('nodeAdmin.generateLinkBtn')}</span>
                            </button>
                          </form>

                          {accessState && accessState.invites.length > 0 ? (
                            <div className="max-h-48 overflow-y-auto space-y-2 pr-1">
                              {accessState.invites.map((inv) => {
                                const limitLabel =
                                  inv.maxUses <= 0 ? '∞' : String(inv.maxUses);
                                const exhausted =
                                  inv.maxUses > 0 && inv.usedCount >= inv.maxUses;
                                return (
                                  <div
                                    key={inv.code}
                                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-[var(--radius-sm)] bg-black/40 border border-[var(--border-subtle)] text-xs font-mono"
                                  >
                                    <div className="min-w-0">
                                      <div className="flex items-center gap-2">
                                        <span className="font-bold text-white">{inv.code}</span>
                                        <span className="text-white/70 truncate">{inv.label}</span>
                                        <span
                                          className={`text-xs px-1.5 py-0.5 rounded-full border ${
                                            exhausted
                                              ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                                              : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                          }`}
                                        >
                                          {inv.usedCount}/{limitLabel}
                                        </span>
                                      </div>
                                      <div className="text-xs text-white/65 truncate mt-0.5">
                                        {buildInviteShareUrl(inv.code)}
                                      </div>
                                    </div>

                                    <div className="flex items-center gap-1.5 shrink-0">
                                      <button
                                        type="button"
                                        onClick={() => handleCopyInvite(inv.code)}
                                        className="flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] bg-white/[0.06] hover:bg-white/[0.12] border border-[var(--border-subtle)] text-xs text-white"
                                      >
                                        {copiedInviteCode === inv.code ? (
                                          <>
                                            <Check className="w-3 h-3 text-emerald-400" />
                                            <span>{t('nodeAdmin.copiedBtn')}</span>
                                          </>
                                        ) : (
                                          <>
                                            <Copy className="w-3 h-3 text-[var(--accent)]" />
                                            <span>{t('nodeAdmin.copyLinkBtn')}</span>
                                          </>
                                        )}
                                      </button>
                                      <button
                                        type="button"
                                        disabled={accessBusy}
                                        onClick={() =>
                                          postAccessAction(
                                            { action: 'deleteInvite', code: inv.code },
                                            t('nodeAdmin.deletedInviteToast', { code: inv.code })
                                          )
                                        }
                                        className="p-1.5 rounded text-white/65 hover:text-rose-300 hover:bg-rose-500/15"
                                        title={t('nodeAdmin.deleteInviteTooltip')}
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          ) : (
                            <p className="text-xs font-mono text-white/65">
                              {t('nodeAdmin.noInvitesHint')}
                            </p>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </motion.div>
        </motion.div>
  );
};

export default NodeAdminModal;
