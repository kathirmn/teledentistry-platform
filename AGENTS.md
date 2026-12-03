# Teledentistry Workspace Guardrails

## Verification
- After any code change, run `npm run ci` (lint, typecheck, unit tests, Next.js build) and `npm run test:e2e` (Playwright) before finishing.

## Motion & Overlay Primitives
- Use `MotionModal` (`src/components/ui/MotionModal.tsx`) for all modals and `MotionPopover` (`src/components/ui/MotionPopover.tsx`) for all popovers, using presets from `src/lib/motion.ts` (`LazyMotion` + `domAnimation`, `MotionConfig reducedMotion="user"`).
- Maintain the global z-index hierarchy: Freeze Studio (`z-[90]`) < Toast (`z-[100]`) < Modals & Popovers (`z-[120]`).
- Restrict animations to GPU-composited `transform` and `opacity`; never animate layout properties on active `<video>` decode nodes.
- When using `framer-motion` `m` in files with `messages.map((m) => ...)`, alias it as `import { m as motion } from 'framer-motion'`.

## Mobile & WebRTC Stage Invariants
- Mobile HUD/viewport containers must use `100dvh` with `env(safe-area-inset-bottom)` so controls stay visible above mobile browser chrome.
- Never bandwidth-pause the primary stage video feed; only secondary/background feeds may be paused under low bandwidth.
- Keep live-room toasts in the bottom-left safe zone (`bottom-[88px] left-5`) so they do not overlap header popovers or centered modals.
