'use client';

import React from 'react';

export const StaticShell: React.FC = () => (
  <div
    data-static-shell="true"
    className="relative flex flex-col h-[100dvh] w-screen bg-[var(--bg-base)] text-white overflow-hidden font-sans"
  >
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0"
      style={{ backgroundImage: 'var(--ambient-gradient)' }}
    />
    <div className="relative flex flex-1 min-h-0 w-full overflow-hidden">
      <aside
        aria-hidden="true"
        className="hidden md:flex flex-col w-[240px] h-full glass-panel border-0 border-r border-[var(--border-subtle)] shrink-0"
      >
        <div className="flex items-center gap-2 h-18 px-3.5 border-b border-[var(--border-subtle)]">
          <div className="w-6 h-6 rounded-[var(--radius-sm)] bg-[var(--accent)] shrink-0" />
          <span className="font-display font-black text-base tracking-wide text-white">
            ECHOLITH
          </span>
        </div>
        <div className="flex-1 py-4 px-3 space-y-2 text-sm font-medium text-white/45">
          <div className="flex items-center px-3 h-9 rounded-[var(--radius-md)] bg-white/[0.08] text-white/85">
            Discover
          </div>
          <div className="flex items-center px-3 h-9 rounded-[var(--radius-md)] bg-white/[0.04]">
            Sonic Radar
          </div>
          <div className="flex items-center px-3 h-9 rounded-[var(--radius-md)] bg-white/[0.04]">
            Library
          </div>
          <div className="flex items-center px-3 h-9 rounded-[var(--radius-md)] bg-white/[0.04]">
            Playlists
          </div>
        </div>
      </aside>

      <div className="relative flex-1 flex flex-col h-full min-h-0 overflow-hidden min-w-0">
        <header
          aria-hidden="true"
          className="sticky top-0 z-20 flex items-center justify-between h-14 md:h-18 px-3.5 sm:px-6 md:px-10 border-b border-[var(--border-subtle)] bg-[var(--surface-header)] shrink-0"
        >
          <div className="flex items-center gap-2">
            <div className="md:hidden w-6 h-6 rounded-[var(--radius-sm)] bg-[var(--accent)] shrink-0" />
            <span className="font-display font-bold text-base md:text-lg tracking-tight text-white">
              ECHOLITH
            </span>
          </div>
          <div className="flex items-center gap-2">
            <div className="h-8 w-24 rounded-full bg-white/[0.06]" />
            <div className="hidden md:block h-8 w-20 rounded-full bg-white/[0.06]" />
          </div>
        </header>

        <main className="flex-1 overflow-hidden px-3.5 sm:px-8 md:px-10 py-3.5 sm:py-4">
          <div className="max-w-7xl mx-auto space-y-4 sm:space-y-5">
            {/* Mobile SSR Hero Card (matches hydrated HeroSection geometry & typography for early LCP and 0 CLS) */}
            <div
              className="md:hidden relative w-full rounded-2xl border border-[var(--border-active)]/75 p-4 select-none overflow-hidden shadow-[0_14px_38px_rgba(0,0,0,0.65)] space-y-3"
              style={{
                background:
                  'radial-gradient(circle at 18% 12%, rgba(var(--accent-rgb), 0.28) 0%, rgba(var(--accent-rgb), 0.08) 38%, rgba(10, 10, 16, 0.96) 78%)',
              }}
            >
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -top-12 -right-12 w-40 h-40 rounded-full blur-3xl opacity-20"
                style={{ background: 'var(--accent)' }}
              />
              <div className="relative z-10 flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="inline-flex items-center gap-1.5 text-xs font-mono uppercase tracking-[0.16em] text-[var(--accent)] font-bold">
                    <span
                      aria-hidden="true"
                      className="inline-block w-3.5 h-3.5 rounded-full bg-[var(--accent)]/25 shrink-0"
                    />
                    <span>ECHOLITH WAVE</span>
                  </div>
                  <h1 className="font-display font-black text-xl text-white tracking-tight leading-tight">
                    My Wave
                  </h1>
                  <p className="text-sm font-mono text-white/75 leading-snug line-clamp-2">
                    Music adapts automatically to your taste
                  </p>
                </div>
                <div
                  aria-hidden="true"
                  className="shrink-0 w-10 h-10 rounded-full bg-[var(--accent)]/15 border border-[var(--accent)]/40"
                />
              </div>
              <div
                aria-hidden="true"
                className="relative z-10 w-full min-h-[44px] rounded-2xl bg-[var(--accent)] text-[var(--accent-foreground)] font-display font-extrabold text-sm tracking-tight shadow-[var(--glow-shadow)] flex items-center justify-center"
              >
                <span>My Wave</span>
              </div>
              <div aria-hidden="true" className="relative z-10 grid grid-cols-2 gap-2">
                <div className="col-span-2 flex items-center justify-center min-h-[44px] px-3 py-2 rounded-xl bg-white/[0.05] border border-white/[0.1] text-xs font-mono font-semibold text-white/90 whitespace-nowrap">
                  <span>Import taste</span>
                </div>
                <div className="flex items-center justify-center min-h-[44px] px-2.5 py-2 rounded-xl bg-white/[0.05] border border-white/[0.1] text-xs font-mono font-semibold text-white/90 whitespace-nowrap">
                  <span>Sonic Radar</span>
                </div>
                <div className="flex items-center justify-center min-h-[44px] px-2.5 py-2 rounded-xl bg-white/[0.05] border border-white/[0.1] text-xs font-mono font-semibold text-white/90 whitespace-nowrap">
                  <span>Offline</span>
                </div>
              </div>
            </div>

            {/* Mobile SSR Search Container Placeholder */}
            <div
              aria-hidden="true"
              className="md:hidden p-3 rounded-[var(--radius-lg)] bg-[var(--bg-surface)]/92 border border-[var(--border-subtle)] space-y-2.5"
            >
              <div className="h-11 w-full rounded-[var(--radius-md)] bg-white/[0.05]" />
              <div className="flex items-center gap-2">
                <div className="h-8 w-20 rounded-full bg-white/[0.08]" />
                <div className="h-8 w-22 rounded-full bg-white/[0.05]" />
                <div className="h-8 w-24 rounded-full bg-white/[0.05]" />
              </div>
            </div>

            {/* Desktop SSR Top Block */}
            <div className="hidden md:block rounded-[var(--radius-lg)] bg-[var(--bg-surface)]/92 border border-[var(--border-subtle)] p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-3 pb-2 border-b border-white/[0.07]">
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    aria-hidden="true"
                    className="w-9 h-9 rounded-xl bg-[var(--accent)]/15 border border-[var(--accent)]/35 shrink-0"
                  />
                  <div className="min-w-0">
                    <div className="font-display font-extrabold text-lg text-white tracking-tight leading-tight">
                      ECHOLITH
                    </div>
                    <p className="text-xs font-mono text-white/70 truncate">
                      MY WAVE // LISTEN TO OR LIKE 1 TRACK TO TUNE YOUR FEED
                    </p>
                  </div>
                </div>
                <div aria-hidden="true" className="flex items-center gap-2 shrink-0">
                  <div className="h-8 w-32 rounded-[var(--radius-md)] bg-[var(--accent)]/25" />
                  <div className="h-8 w-28 rounded-[var(--radius-md)] bg-white/[0.06]" />
                </div>
              </div>
              <div aria-hidden="true" className="h-11 w-full rounded-[var(--radius-md)] bg-white/[0.05]" />
              <div aria-hidden="true" className="flex items-center gap-2">
                <div className="h-7 w-24 rounded-full bg-white/[0.08]" />
                <div className="h-7 w-24 rounded-full bg-white/[0.05]" />
                <div className="h-7 w-28 rounded-full bg-white/[0.05]" />
                <div className="h-7 w-20 rounded-full bg-white/[0.05]" />
              </div>
            </div>

            <div className="space-y-2.5" aria-hidden="true">
              <div className="h-5 w-36 rounded bg-white/[0.08]" />
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {[0, 1, 2, 3, 4, 5].map((idx) => (
                  <div
                    key={idx}
                    className="flex items-center gap-2.5 p-2 rounded-[var(--radius-md)] bg-[var(--bg-surface)]/85 border border-[var(--border-subtle)]"
                  >
                    <div className="w-11 h-11 rounded-[var(--radius-sm)] bg-white/[0.08] shrink-0" />
                    <div className="flex-1 space-y-1.5 min-w-0">
                      <div className="h-3.5 w-3/4 rounded bg-white/[0.09]" />
                      <div className="h-3 w-1/2 rounded bg-white/[0.05]" />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </main>

        <div
          aria-hidden="true"
          className="md:hidden fixed bottom-0 inset-x-0 h-[58px] bg-[var(--bg-surface)] border-t border-[var(--border-subtle)]"
        />
      </div>
    </div>
  </div>
);
