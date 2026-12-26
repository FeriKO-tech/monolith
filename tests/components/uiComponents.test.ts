import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ErrorBoundary } from '@/components/common/ErrorBoundary';
import { StaticShell } from '@/components/shell/StaticShell';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { CoverArt } from '@/components/ui/CoverArt';
import AboutPage from '@/app/about/page';
import PrivacyPage from '@/app/privacy/page';

describe('React UI component rendering and accessibility contracts', () => {
  it('renders StaticShell with SSR Hero geometry, My Wave heading, and mobile action controls', () => {
    const html = renderToStaticMarkup(React.createElement(StaticShell));
    expect(html).toContain('data-static-shell="true"');
    expect(html).toContain('ECHOLITH');
    expect(html).toContain('My Wave');
    expect(html).toContain('Import taste');
    expect(html).toContain('Sonic Radar');
    expect(html).toContain('min-h-[44px]');
  });

  it('renders CoverArt with resized HTTPS cover URL and falls back cleanly for invalid URLs', () => {
    const validHtml = renderToStaticMarkup(
      React.createElement(CoverArt, {
        coverUrl: 'https://lh3.googleusercontent.com/test-cover=w544-h544-l90-rj',
        size: 64,
        alt: 'Midnight Signal',
        priority: true,
      })
    );
    expect(validHtml).toContain('<img');
    expect(validHtml).toContain('role="img"');
    expect(validHtml).toContain('aria-label="Midnight Signal"');
    expect(validHtml).toContain('w288-h288-l80-rj-rw');

    const fallbackHtml = renderToStaticMarkup(
      React.createElement(CoverArt, {
        coverUrl: 'javascript:alert(1)',
        seed: 42,
        size: 64,
        alt: 'Broken Track',
      })
    );
    expect(fallbackHtml).not.toContain('javascript:');
    expect(fallbackHtml).toContain('data:image/svg+xml');
  });

  it('renders ErrorBoundary children normally and switches to accessible alert fallback on error', () => {
    const normalHtml = renderToStaticMarkup(
      React.createElement(
        ErrorBoundary,
        { moduleName: 'Player' },
        React.createElement('div', { 'data-ok': 'yes' }, 'Healthy UI')
      )
    );
    expect(normalHtml).toContain('data-ok="yes"');
    expect(normalHtml).toContain('Healthy UI');

    // Verify getDerivedStateFromError state transition and inline alert fallback rendering
    const nextState = ErrorBoundary.getDerivedStateFromError(new Error('Simulated render crash'));
    expect(nextState.hasError).toBe(true);
    expect(nextState.error?.message).toBe('Simulated render crash');

    const boundary = new ErrorBoundary({
      moduleName: 'Queue',
      variant: 'inline',
      title: 'Queue recovered',
      description: 'Click retry to reload the panel.',
      children: React.createElement('div', null, 'hidden'),
    });
    boundary.state = nextState;
    const fallbackHtml = renderToStaticMarkup(boundary.render() as React.ReactElement);
    expect(fallbackHtml).toContain('role="alert"');
    expect(fallbackHtml).toContain('Queue recovered');
    expect(fallbackHtml).toContain('Click retry to reload the panel.');
  });

  it('renders BrandLogo SVG cleanly and keeps trailing-slash links on AboutPage and PrivacyPage', () => {
    const logoHtml = renderToStaticMarkup(React.createElement(BrandLogo, { className: 'w-5 h-5' }));
    expect(logoHtml).toContain('<svg');

    const aboutHtml = renderToStaticMarkup(React.createElement(AboutPage));
    expect(aboutHtml).toContain('ECHOLITH: Music Player');
    expect(aboutHtml).toContain('href="/privacy/"');

    const privacyHtml = renderToStaticMarkup(React.createElement(PrivacyPage));
    expect(privacyHtml).toContain('Privacy Policy');
    expect(privacyHtml).toContain('href="/about/"');
    expect(privacyHtml).toContain('/api/account/delete');
  });
});
