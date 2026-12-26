'use client';

import React, { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import {
  X,
  Cloud,
  Mail,
  Lock,
  AlertCircle,
  Loader2,
  ShieldAlert,
  Ticket,
  KeyRound,
  CheckCircle2,
  Globe,
  Trash2,
  LogOut,
  ExternalLink,
} from 'lucide-react';
import { useMonolithStore } from '@/lib/store';
import { ensureFirebaseAuthWired } from '@/lib/store/cloudBridge';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { useTranslation, SUPPORTED_LOCALES, LOCALE_BUTTON_LABELS } from '@/lib/i18n';
import {
  canReauthenticateWithGooglePopup,
  clearLastGoogleRedirectError,
  deleteCurrentUserAccountAndData,
  formatFirebaseAuthError,
  getLastGoogleRedirectError,
  isFirebaseConfigured,
  reauthenticateCurrentUserWithGoogle,
  resetPasswordForEmail,
  signInWithGoogle,
  signInWithEmail,
  signOutUser,
  signUpWithEmail,
} from '@/lib/firebase';
import { getPendingInviteCode, setPendingInviteCode } from '@/lib/accessClient';

type AuthProviderTab = 'google' | 'email';
type EmailFormMode = 'signin' | 'signup' | 'reset';

export const AuthModal: React.FC = () => {
  const {
    authUser,
    isAuthModalOpen,
    setAuthModalOpen,
    authRestrictedError,
    setAuthRestrictedError,
    authPromptReason,
    pendingInviteCode,
    setPendingInviteCodeState,
    showPlaylistToast,
  } = useMonolithStore(
    useShallow((s) => ({
      authUser: s.authUser,
      isAuthModalOpen: s.isAuthModalOpen,
      setAuthModalOpen: s.setAuthModalOpen,
      authRestrictedError: s.authRestrictedError,
      setAuthRestrictedError: s.setAuthRestrictedError,
      authPromptReason: s.authPromptReason,
      pendingInviteCode: s.pendingInviteCode,
      setPendingInviteCodeState: s.setPendingInviteCodeState,
      showPlaylistToast: s.showPlaylistToast,
    }))
  );
  const { locale, setLocale, t } = useTranslation();

  const [providerTab, setProviderTab] = useState<AuthProviderTab>('google');
  const [emailMode, setEmailMode] = useState<EmailFormMode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showInviteInput, setShowInviteInput] = useState(false);
  const [manualInviteOverride, setManualInviteOverride] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteConfirmInput, setDeleteConfirmInput] = useState('');
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [needsRecentLogin, setNeedsRecentLogin] = useState(false);

  const manualInvite =
    manualInviteOverride ??
    (pendingInviteCode || (isAuthModalOpen ? getPendingInviteCode() : '') || '');

  useEffect(() => {
    if (!isAuthModalOpen) return;
    if (isFirebaseConfigured) {
      ensureFirebaseAuthWired();
    }
    const activeInvite = pendingInviteCode || getPendingInviteCode();
    if (activeInvite && activeInvite !== pendingInviteCode) {
      setPendingInviteCodeState(activeInvite);
    }
  }, [isAuthModalOpen, pendingInviteCode, setPendingInviteCodeState]);

  useEffect(() => {
    const handlePageShow = (e: PageTransitionEvent) => {
      if (e.persisted) {
        setIsLoading(false);
      }
    };
    window.addEventListener('pageshow', handlePageShow);
    return () => window.removeEventListener('pageshow', handlePageShow);
  }, []);

  const errorMessage =
    localError || authRestrictedError || (isAuthModalOpen ? getLastGoogleRedirectError() : null);

  const handleClose = React.useCallback(() => {
    if ((isLoading || isDeletingAccount) && isFirebaseConfigured) return;
    setManualInviteOverride(null);
    setLocalError(null);
    setInfoMessage(null);
    setShowDeleteConfirm(false);
    setDeleteConfirmInput('');
    setNeedsRecentLogin(false);
    setAuthRestrictedError(null);
    clearLastGoogleRedirectError();
    setAuthModalOpen(false);
  }, [isDeletingAccount, isLoading, setAuthModalOpen, setAuthRestrictedError]);

  const handleDeleteAccount = async () => {
    if (deleteConfirmInput.trim().toUpperCase() !== 'DELETE') return;
    setLocalError(null);
    setInfoMessage(null);
    setNeedsRecentLogin(false);
    setIsDeletingAccount(true);
    try {
      const outcome = await deleteCurrentUserAccountAndData();
      if (outcome.ok) {
        setShowDeleteConfirm(false);
        setDeleteConfirmInput('');
        setAuthModalOpen(false);
        showPlaylistToast(t('auth.deleteAccountSuccess'));
        return;
      }
      if (outcome.requiresRecentLogin) {
        setNeedsRecentLogin(true);
        setLocalError(t('auth.deleteRequiresRecentLogin'));
        return;
      }
      setLocalError(outcome.error || 'Failed to delete account');
    } catch (err) {
      setLocalError(formatFirebaseAuthError(err));
    } finally {
      setIsDeletingAccount(false);
    }
  };

  const handleReauthGoogle = async () => {
    setLocalError(null);
    setIsDeletingAccount(true);
    try {
      await reauthenticateCurrentUserWithGoogle();
      setNeedsRecentLogin(false);
      setInfoMessage(t('auth.deleteConfirmPrompt'));
    } catch (err) {
      setLocalError(formatFirebaseAuthError(err));
    } finally {
      setIsDeletingAccount(false);
    }
  };

  useEffect(() => {
    if (!isAuthModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isAuthModalOpen, handleClose]);

  const handleApplyManualInvite = (val: string) => {
    const clean = val.trim().toUpperCase();
    setManualInviteOverride(clean);
    setPendingInviteCode(clean || null);
    setPendingInviteCodeState(clean || null);
  };

  const handleGoogleLogin = async () => {
    ensureFirebaseAuthWired();
    setLocalError(null);
    setInfoMessage(null);
    setAuthRestrictedError(null);
    clearLastGoogleRedirectError();
    setIsLoading(true);
    let didRedirect = false;
    try {
      const result = await signInWithGoogle();
      if (result.redirected) {
        didRedirect = true;
        return;
      }
      setAuthModalOpen(false);
    } catch (err) {
      setLocalError(formatFirebaseAuthError(err));
    } finally {
      if (!didRedirect) {
        setIsLoading(false);
      }
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) return;
    ensureFirebaseAuthWired();
    setLocalError(null);
    setInfoMessage(null);
    setAuthRestrictedError(null);
    setIsLoading(true);

    try {
      if (emailMode === 'reset') {
        await resetPasswordForEmail(email);
        setInfoMessage(t('auth.resetSentMsg', { email: email.trim() }));
        setEmailMode('signin');
        return;
      }

      if (!password) return;
      if (emailMode === 'signin') {
        await signInWithEmail(email, password);
      } else {
        await signUpWithEmail(email, password);
      }
      setEmail('');
      setPassword('');
      setAuthModalOpen(false);
    } catch (err) {
      setLocalError(formatFirebaseAuthError(err));
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <AnimatePresence>
      {isAuthModalOpen && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) handleClose();
          }}
          className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/80"
        >
          <motion.div
            data-auth-modal="true"
            data-firebase-configured={isFirebaseConfigured ? 'true' : 'false'}
            initial={{ scale: 0.94, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.94, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="w-full max-w-md p-6 rounded-[var(--radius-lg)] bg-[var(--bg-surface)] border border-[var(--border-active)] shadow-[var(--glow-shadow)] space-y-5 select-none"
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3.5">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-7 h-7 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shadow-[var(--glow-shadow)] shrink-0">
                  <BrandLogo className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-display font-bold text-base text-white tracking-tight truncate">
                    {authUser ? t('auth.accountTitle') : t('auth.vaultTitle')}
                  </h3>
                  <p className="text-xs font-mono text-white/70 uppercase tracking-wider truncate">
                    {authUser ? t('auth.accountSubtitle') : t('auth.vaultSubtitle')}
                  </p>
                </div>
              </div>
              <div className="relative z-10 flex items-center gap-1.5 shrink-0 pointer-events-auto">
                {/* Inline Language Toggle for International Invites */}
                <div className="flex items-center gap-0.5 px-1 py-0.5 rounded-[var(--radius-sm)] bg-black/45 border border-[var(--border-subtle)] pointer-events-auto">
                  <Globe className="w-3 h-3 text-[var(--accent)] mx-0.5 shrink-0 pointer-events-none" />
                  {SUPPORTED_LOCALES.map((loc) => (
                    <button
                      key={loc}
                      type="button"
                      onClick={() => setLocale(loc)}
                      className={`px-1 py-0.5 rounded text-xs font-mono transition-colors cursor-pointer ${
                        locale === loc
                          ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold'
                          : 'text-white/70 hover:text-white'
                      }`}
                    >
                      {LOCALE_BUTTON_LABELS[loc]}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={handleClose}
                  disabled={isLoading && isFirebaseConfigured}
                  className="p-1.5 rounded-lg text-white/70 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer pointer-events-auto"
                  aria-label={t('common.close')}
                >
                  <X className="w-4 h-4 pointer-events-none" />
                </button>
              </div>
            </div>

            {!isFirebaseConfigured ? (
              <div
                data-auth-zero-config="true"
                className="p-4 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] space-y-3 text-xs text-white/70"
              >
                <div className="flex items-center gap-2 font-mono text-white font-semibold">
                  <ShieldAlert className="w-4 h-4 text-[var(--accent)] shrink-0" />
                  <span>{t('auth.localOnlyTitle')}</span>
                </div>
                <p className="text-white/70 leading-relaxed">{t('auth.localOnlyDesc')}</p>
                <button
                  type="button"
                  onClick={handleClose}
                  className="w-full py-2 px-3 rounded-[var(--radius-md)] bg-white/[0.08] hover:bg-white/[0.14] text-white font-mono text-xs transition-colors cursor-pointer"
                >
                  {t('common.close')}
                </button>
              </div>
            ) : authUser ? (
              <div className="space-y-4">
                <div className="p-3.5 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-display font-bold text-white truncate">
                      {authUser.displayName || authUser.email?.split('@')[0] || 'ECHOLITH'}
                    </div>
                    <div className="text-xs font-mono text-white/70 truncate mt-0.5">
                      {authUser.email}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      void signOutUser().then(() => setAuthModalOpen(false));
                    }}
                    disabled={isDeletingAccount}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-[var(--radius-sm)] bg-white/[0.06] hover:bg-white/[0.12] border border-[var(--border-subtle)] text-xs font-mono text-white/85 hover:text-white transition-colors shrink-0 disabled:opacity-50"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>{t('sidebar.signOut')}</span>
                  </button>
                </div>

                <a
                  href="/privacy/"
                  className="w-full flex items-center justify-between px-3.5 py-2.5 rounded-[var(--radius-md)] bg-white/[0.03] hover:bg-white/[0.07] border border-[var(--border-subtle)] text-xs font-mono text-white/80 hover:text-white transition-colors"
                >
                  <span>{t('auth.privacyPolicyLink')}</span>
                  <ExternalLink className="w-3.5 h-3.5 text-white/65 shrink-0" />
                </a>

                {errorMessage && (
                  <div className="p-3 rounded-[var(--radius-md)] bg-rose-500/10 border border-rose-500/30 flex items-start gap-2.5 text-xs text-rose-200">
                    <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                    <span>{errorMessage}</span>
                  </div>
                )}

                {infoMessage && (
                  <div className="p-3 rounded-[var(--radius-md)] bg-emerald-500/10 border border-emerald-500/30 flex items-start gap-2.5 text-xs text-emerald-200">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    <span>{infoMessage}</span>
                  </div>
                )}

                {/* Danger Zone: Two-step Account & Data Deletion */}
                <div className="p-4 rounded-[var(--radius-md)] bg-rose-500/[0.06] border border-rose-500/25 space-y-3">
                  <div className="flex items-center gap-2 text-xs font-mono uppercase tracking-wider text-rose-300 font-bold">
                    <Trash2 className="w-3.5 h-3.5 shrink-0" />
                    <span>{t('auth.dangerZoneTitle')}</span>
                  </div>

                  {!showDeleteConfirm ? (
                    <button
                      type="button"
                      onClick={() => {
                        setShowDeleteConfirm(true);
                        setLocalError(null);
                        setNeedsRecentLogin(false);
                      }}
                      className="w-full py-2.5 px-3 rounded-[var(--radius-sm)] bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-200 hover:text-white font-mono text-xs font-semibold transition-colors"
                    >
                      {t('auth.deleteAccountBtn')}
                    </button>
                  ) : (
                    <div className="space-y-3">
                      <p className="text-xs text-white/80 leading-relaxed">
                        {t('auth.deleteAccountWarning')}
                      </p>

                      {needsRecentLogin && (
                        <div className="flex flex-wrap gap-2">
                          {canReauthenticateWithGooglePopup() && (
                            <button
                              type="button"
                              onClick={handleReauthGoogle}
                              disabled={isDeletingAccount}
                              className="flex-1 py-2 px-3 rounded-[var(--radius-sm)] bg-white text-black font-semibold text-xs hover:bg-white/90 transition-colors disabled:opacity-50"
                            >
                              {t('auth.reauthGoogleBtn')}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              void signOutUser().then(() => {
                                setShowDeleteConfirm(false);
                                setDeleteConfirmInput('');
                                setNeedsRecentLogin(false);
                              });
                            }}
                            disabled={isDeletingAccount}
                            className="flex-1 py-2 px-3 rounded-[var(--radius-sm)] bg-white/[0.08] hover:bg-white/[0.14] border border-white/15 text-white font-mono text-xs transition-colors disabled:opacity-50"
                          >
                            {t('auth.signOutToReauthBtn')}
                          </button>
                        </div>
                      )}

                      <div className="space-y-1.5">
                        <label
                          htmlFor="echolith-delete-account-confirm"
                          className="block text-xs font-mono text-rose-200"
                        >
                          {t('auth.deleteConfirmPrompt')}
                        </label>
                        <input
                          id="echolith-delete-account-confirm"
                          type="text"
                          value={deleteConfirmInput}
                          onChange={(e) => setDeleteConfirmInput(e.target.value)}
                          placeholder={t('auth.deleteConfirmPlaceholder')}
                          disabled={isDeletingAccount}
                          autoComplete="off"
                          className="w-full px-3 py-2 rounded-[var(--radius-sm)] bg-black/60 border border-rose-500/35 text-xs font-mono text-white placeholder-white/50 focus:outline-none focus:border-rose-400"
                        />
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setShowDeleteConfirm(false);
                            setDeleteConfirmInput('');
                            setLocalError(null);
                            setNeedsRecentLogin(false);
                          }}
                          disabled={isDeletingAccount}
                          className="px-3 py-2 rounded-[var(--radius-sm)] bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-xs font-mono text-white/80 hover:text-white transition-colors disabled:opacity-50"
                        >
                          {t('common.cancel')}
                        </button>
                        <button
                          type="button"
                          onClick={handleDeleteAccount}
                          disabled={
                            isDeletingAccount ||
                            deleteConfirmInput.trim().toUpperCase() !== 'DELETE'
                          }
                          className="flex-1 py-2 px-3 rounded-[var(--radius-sm)] bg-rose-600 hover:bg-rose-500 text-white font-mono text-xs font-bold transition-colors disabled:opacity-40"
                        >
                          {isDeletingAccount ? (
                            <span className="inline-flex items-center gap-1.5">
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              <span>{t('auth.deletingAccount')}</span>
                            </span>
                          ) : (
                            t('auth.deleteConfirmBtn')
                          )}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <>
                {/* Honest Local-First Notice */}
                <p className="px-3 py-2 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)] text-xs font-mono text-white/65 leading-relaxed">
                  {t('auth.localFirstNotice')}
                </p>

                {/* Pending Invite Link Banner */}
                {pendingInviteCode && (
                  <div className="p-3 rounded-[var(--radius-md)] bg-[var(--accent)]/12 border border-[var(--border-active)] flex items-start justify-between gap-2 text-xs">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <Ticket className="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <div className="font-mono font-bold text-white text-xs">
                          {t('auth.inviteReady', { code: pendingInviteCode })}
                        </div>
                        <p className="text-xs text-white/65 mt-0.5">
                          {t('auth.inviteReadyDesc')}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleApplyManualInvite('')}
                      className="text-white/65 hover:text-white p-0.5 shrink-0"
                      title={t('auth.clearInvite')}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {authPromptReason && !errorMessage && (
                  <div className="p-3 rounded-[var(--radius-md)] bg-[var(--accent)]/12 border border-[var(--border-active)] flex items-start gap-2.5 text-xs text-white/90">
                    <Cloud className="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" />
                    <span>
                      {authPromptReason.startsWith('auth.')
                        ? t(authPromptReason as Parameters<typeof t>[0])
                        : authPromptReason}
                    </span>
                  </div>
                )}

                {errorMessage && (
                  <div className="p-3 rounded-[var(--radius-md)] bg-rose-500/10 border border-rose-500/30 flex items-start gap-2.5 text-xs text-rose-300">
                    <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                    <span>{errorMessage}</span>
                  </div>
                )}

                {infoMessage && (
                  <div className="p-3 rounded-[var(--radius-md)] bg-emerald-500/10 border border-emerald-500/30 flex items-start gap-2.5 text-xs text-emerald-200">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    <span>{infoMessage}</span>
                  </div>
                )}

                {/* Primary Provider Tabs: Google vs Email & Password */}
                <div className="flex p-1 rounded-[var(--radius-md)] bg-black/45 border border-[var(--border-subtle)]">
                  <button
                    type="button"
                    onClick={() => {
                      setProviderTab('google');
                      setLocalError(null);
                    }}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-[var(--radius-sm)] text-xs font-mono transition-colors ${
                      providerTab === 'google'
                        ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                        : 'text-white/70 hover:text-white'
                    }`}
                  >
                    <Cloud className="w-3.5 h-3.5" />
                    <span>{t('auth.googleTab')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setProviderTab('email');
                      setLocalError(null);
                    }}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-[var(--radius-sm)] text-xs font-mono transition-colors ${
                      providerTab === 'email'
                        ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-bold shadow-[var(--glow-shadow)]'
                        : 'text-white/70 hover:text-white'
                    }`}
                  >
                    <Mail className="w-3.5 h-3.5" />
                    <span>{t('auth.emailTab')}</span>
                  </button>
                </div>

                {providerTab === 'google' ? (
                  <div className="space-y-3">
                    <button
                      type="button"
                      onClick={handleGoogleLogin}
                      disabled={isLoading}
                      className="w-full flex items-center justify-center gap-2.5 py-3 px-4 rounded-[var(--radius-md)] bg-white text-black font-semibold text-xs hover:bg-white/90 active:scale-[0.98] transition-all shadow-lg disabled:opacity-50"
                    >
                      {isLoading ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Cloud className="w-4 h-4" />
                      )}
                      <span>{t('auth.continueGoogle')}</span>
                    </button>

                    <p className="text-xs font-mono text-white/65 text-center leading-relaxed">
                      {t('auth.nonGoogleHint')}{' '}
                      <button
                        type="button"
                        onClick={() => setProviderTab('email')}
                        className="text-[var(--accent)] hover:underline font-semibold"
                      >
                        {t('auth.nonGoogleSwitch')}
                      </button>
                      .
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3.5">
                    {/* Sign In / Register Switcher */}
                    {emailMode !== 'reset' && (
                      <div className="flex p-1 rounded-[var(--radius-md)] bg-white/[0.03] border border-[var(--border-subtle)]">
                        <button
                          type="button"
                          onClick={() => {
                            setEmailMode('signin');
                            setLocalError(null);
                            setInfoMessage(null);
                          }}
                          className={`flex-1 py-1.5 rounded-[var(--radius-sm)] text-xs font-mono transition-colors ${
                            emailMode === 'signin'
                              ? 'bg-white text-black font-bold'
                              : 'text-white/70 hover:text-white'
                          }`}
                        >
                          {t('auth.signInTab')}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEmailMode('signup');
                            setLocalError(null);
                            setInfoMessage(null);
                          }}
                          className={`flex-1 py-1.5 rounded-[var(--radius-sm)] text-xs font-mono transition-colors ${
                            emailMode === 'signup'
                              ? 'bg-white text-black font-bold'
                              : 'text-white/70 hover:text-white'
                          }`}
                        >
                          {t('auth.createAccountTab')}
                        </button>
                      </div>
                    )}

                    <form onSubmit={handleEmailSubmit} className="space-y-3">
                      <div className="relative">
                        <Mail className="w-3.5 h-3.5 text-white/65 absolute left-3.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="email"
                          required
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder={t('auth.emailPlaceholder')}
                          disabled={isLoading}
                          className="w-full pl-10 pr-3.5 py-2.5 rounded-[var(--radius-md)] bg-black/55 border border-[var(--border-subtle)] text-xs text-white placeholder-white/65 focus:outline-none focus:border-[var(--border-active)] transition-colors"
                        />
                      </div>

                      {emailMode !== 'reset' && (
                        <div className="relative">
                          <Lock className="w-3.5 h-3.5 text-white/65 absolute left-3.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="password"
                            required
                            minLength={6}
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            placeholder={t('auth.passwordPlaceholder')}
                            disabled={isLoading}
                            className="w-full pl-10 pr-3.5 py-2.5 rounded-[var(--radius-md)] bg-black/55 border border-[var(--border-subtle)] text-xs text-white placeholder-white/65 focus:outline-none focus:border-[var(--border-active)] transition-colors"
                          />
                        </div>
                      )}

                      <div className="flex items-center justify-between text-xs font-mono">
                        {emailMode === 'reset' ? (
                          <button
                            type="button"
                            onClick={() => {
                              setEmailMode('signin');
                              setLocalError(null);
                            }}
                            className="text-white/70 hover:text-white"
                          >
                            {t('auth.backToSignIn')}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setEmailMode('reset');
                              setLocalError(null);
                              setInfoMessage(null);
                            }}
                            className="text-white/70 hover:text-[var(--accent)] flex items-center gap-1"
                          >
                            <KeyRound className="w-3 h-3" />
                            <span>{t('auth.forgotPassword')}</span>
                          </button>
                        )}
                      </div>

                      <button
                        type="submit"
                        disabled={
                          isLoading ||
                          !email.trim() ||
                          (emailMode !== 'reset' && password.length < 6)
                        }
                        className="w-full py-2.5 px-4 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-foreground)] font-bold text-xs shadow-[var(--glow-shadow)] hover:opacity-95 transition-all disabled:opacity-40"
                      >
                        {isLoading ? (
                          <span className="inline-flex items-center gap-2">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>{t('auth.processing')}</span>
                          </span>
                        ) : emailMode === 'reset' ? (
                          t('auth.sendResetBtn')
                        ) : emailMode === 'signin' ? (
                          t('auth.signInSyncBtn')
                        ) : (
                          t('auth.registerSyncBtn')
                        )}
                      </button>
                    </form>
                  </div>
                )}

                {/* Optional Manual Invite Code Drawer */}
                <div className="pt-2 border-t border-[var(--border-subtle)]">
                  {!showInviteInput && !pendingInviteCode ? (
                    <button
                      type="button"
                      onClick={() => setShowInviteInput(true)}
                      className="text-xs font-mono text-white/65 hover:text-[var(--accent)] flex items-center gap-1.5 mx-auto"
                    >
                      <Ticket className="w-3 h-3" />
                      <span>{t('auth.haveInvite')}</span>
                    </button>
                  ) : (
                    <div className="space-y-1.5">
                      <label className="block text-xs font-mono uppercase tracking-wider text-white/65">
                        {t('auth.inviteLabel')}
                      </label>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={manualInvite}
                          onChange={(e) => handleApplyManualInvite(e.target.value)}
                          placeholder={t('auth.invitePlaceholder')}
                          className="flex-1 px-3 py-1.5 rounded-[var(--radius-sm)] bg-black/50 border border-[var(--border-subtle)] focus:border-[var(--border-active)] text-xs font-mono text-white uppercase placeholder-white/65 focus:outline-none"
                        />
                        {showInviteInput && !manualInvite && (
                          <button
                            type="button"
                            onClick={() => setShowInviteInput(false)}
                            className="px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs font-mono text-white/70 hover:text-white"
                          >
                            {t('common.hide')}
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Continue as Guest */}
                <button
                  type="button"
                  onClick={handleClose}
                  className="w-full py-2 rounded-[var(--radius-md)] bg-white/[0.04] hover:bg-white/[0.09] border border-[var(--border-subtle)] text-xs font-mono text-white/65 hover:text-white transition-colors"
                >
                  {t('auth.continueAsGuest')}
                </button>
              </>
            )}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};

export default AuthModal;
