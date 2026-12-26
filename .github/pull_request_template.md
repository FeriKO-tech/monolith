## Summary

Describe what changed and why. Link related issues if applicable (`Closes #123`).

## Type of Change

- [ ] Bug fix
- [ ] New feature
- [ ] Refactor / performance improvement
- [ ] Security / Firestore rules / CI-CD
- [ ] Documentation

## Verification Checklist

See [CONTRIBUTING.md](CONTRIBUTING.md) for full details.

- [ ] `npm run lint` passes (0 errors, 0 warnings, no new explicit `any`)
- [ ] `npm run typecheck` passes
- [ ] `npm run test:coverage` passes (all thresholds met)
- [ ] `npm run build:static` and `npm run check:bundle` pass
- [ ] `npm run test:e2e` passes (Chromium + WebKit)
- [ ] `npm run test:rules` passes (if `firestore.rules` or social sync changed)
- [ ] New UI strings translated across `src/lib/i18n/{types,en,ru,uk}.ts` (if UI text changed)
- [ ] No secrets, tokens, or `.env*` files included in the diff
