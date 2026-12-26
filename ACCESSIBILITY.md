# Accessibility Statement

ECHOLITH aims to remain usable across desktop, mobile, keyboard-only, and reduced-motion environments while maintaining its dark Neo-Noir interface.

## Standards and Current Measures

- **Automated audits:** Production builds are checked with Lighthouse Accessibility (currently scoring `100` on both Mobile and Desktop in clean Incognito audits) and Playwright layout/accessibility assertions across `en`, `ru`, and `uk` locales (`tests/e2e/smoke.spec.ts`).
- **Keyboard navigation:** Primary playback, navigation, search (`Ctrl+K` / Command Palette), and modal controls support keyboard access with visible `:focus-visible` outlines.
- **Reduced motion:** CSS transitions and UI chrome respect `@media (prefers-reduced-motion: reduce)`.
- **Touch targets and contrast:** Primary mobile controls enforce `>= 44px` touch targets, readable `>= 12px` labels, and high-contrast foreground text against dark surfaces.
- **Screen reader semantics:** Interactive buttons, icon-only controls, dialogs, and navigation landmarks include descriptive `aria-label`, `aria-haspopup`, and heading hierarchy attributes.

## Supported Environments

- Modern Chromium (Chrome, Edge, Brave), Firefox, and Safari on desktop
- iOS Safari / PWA and Android Chrome / Capacitor APK
- Windows Electron desktop client

## Known Limitations

- Real-time audio visualizers (Canvas 2D Wave/Bars/Mesh, 3D WebGL cube, and OLED Edge Mode) are decorative audio-reactive surfaces marked `aria-hidden` and do not provide text equivalents of frequency spectra.
- Third-party synced lyrics from LRCLIB depend on community submissions and are not available for every track.

## Reporting Accessibility Barriers

If you encounter an accessibility issue or barrier while using ECHOLITH, please report it through one of the following channels:

- Open a GitHub issue using the Bug Report template: https://github.com/FeriKO-tech/monolith/issues/new?template=bug_report.md
- Reach the maintainers in the ECHOLITH Discord community: https://discord.gg/kkmcPsbmcr

Please include the affected screen or control, your platform/browser, any assistive technology used, and steps to reproduce.
