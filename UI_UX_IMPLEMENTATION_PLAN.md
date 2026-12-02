# Teledentistry Platform — Commercial-Grade UI/UX Overhaul Plan

**Status:** Awaiting Approval (No application code in `src/` has been modified)  
**Target Stack:** Next.js 14.2.15 (App Router), React 18.3.1, TypeScript 5.6.3, Tailwind CSS 3.4.14, Lucide React 1.63.0  
**Generated Design System:** [`design-system/teledentistry/MASTER.md`](file:///e:/Teledentistry/design-system/teledentistry/MASTER.md) (+ page overrides: `lobby.md`, `consultation-room.md`, `mobile-companion.md`)  
**Baseline Browser Validation:** `taste-skill` (`copy-lint.mjs`, `consistency.mjs`, `shoot.mjs`) run against `http://127.0.0.1:3099/` across `1440`, `1024`, `768`, `390`, and `320` viewports.

---

## 1. Skill Audit Summary & Conflict Resolution

### 1.1 `ui-ux-pro-max` Findings (Lead: Design System & Clinical App UX)
Running `search.py --design-system --persist --tokens css -p "Teledentistry"` produced:
- **Master Spec:** [`design-system/teledentistry/MASTER.md`](file:///e:/Teledentistry/design-system/teledentistry/MASTER.md) & [`tokens.css`](file:///e:/Teledentistry/design-system/teledentistry/tokens.css)
- **Page Overrides:**
  - [`design-system/teledentistry/pages/lobby.md`](file:///e:/Teledentistry/design-system/teledentistry/pages/lobby.md)
  - [`design-system/teledentistry/pages/consultation-room.md`](file:///e:/Teledentistry/design-system/teledentistry/pages/consultation-room.md) (`--density 8` compact clinical workspace scale)
  - [`design-system/teledentistry/pages/mobile-companion.md`](file:///e:/Teledentistry/design-system/teledentistry/pages/mobile-companion.md)
- **Targeted UX & Tailwind Rules Applied:**
  - **WCAG 2.2 AA / AAA Focus Not Obscured:** Sticky footers, bottom bars, and floating chat/toast overlays must NEVER cover focused controls (`scroll-padding`, docked sidebars instead of floating overlaps, top-center non-blocking toasts).
  - **Modal Dialog Focus:** Move focus inside on open, trap `Tab`/`Shift+Tab`, close on `Escape`, return focus to opener on close.
  - **Touch & Glove Ergonomics:** Minimum `44×44px` interactive targets on primary clinical actions and mobile controls with `>= 8px` gap between adjacent buttons; `>= 4.5:1` contrast for normal text (and `>= 7:1` in High Contrast AAA).
  - **Semantic Token Discipline:** Zero raw `bg-slate-*` / `text-white` / `bg-cyan-*` utility overrides in components; register semantic tokens in `tailwind.config.ts` backed by CSS custom properties.
  - **Reconciliation with Mandatory Clinical Constraints:** `ui-ux-pro-max`'s generic healthcare preset suggested Neumorphism and cyan `#0891B2` on `#ECFEFF`. Per mandatory clinical constraints, we **override** those generic values with flat, crisp, color-accurate clinical surfaces: **Clinical Light** (`#F6F8FA` / `#FFFFFF` / `#0F766E`), **Operatory Neutral Dark** (true achromatic charcoal `#0F1114` / `#16191D` / `#14B8A6` — zero blue/navy cast next to intraoral video), and **High Contrast AAA** (`#000000` / `#FFFFFF`, 2px borders), paired with **Plus Jakarta Sans + Inter + JetBrains Mono** (`tabular-nums`).

### 1.2 `taste-skill` Baseline Findings (Lead: Visual Restraint, Copy Audit & Browser Validation)
Baseline scripts were executed against the live Lobby (`http://127.0.0.1:3099/`):

- **`copy-lint.mjs` (`--kind software`):**
  - **Result:** `253 words — 0 FAIL, 0 WARN` (`INFO copy-triads`: 3 lists of three in `ConsentNotice`).
  - **Manual Clinical Copy Audit Findings:** Raw WebRTC jargon (`Signaling server`, `Network (STUN)`, `Firewall relay (TURN)`, `NotAllowedError`, `ICE candidate`, `qualityLimitationReason`, `Encoder limit`) is currently exposed directly in front-facing clinician UI (`PreCallPanel.tsx:219-221`, `HardwareFixCard.tsx:36`, `SettingsPanel.tsx:188-203`, `LowBandwidthBanner.tsx:79`).

- **`consistency.mjs` (`--widths 1440,1024,768,390`, plus `320` narrow check):**
  - **Total Baseline:** **`84 FAIL, 22 WARN`** across viewports.
  - **High-Signal Real Defects Caught by Browser Engine:**
    | Check ID | Severity | Baseline Evidence | Production Fix |
    | :--- | :---: | :--- | :--- |
    | `text-contrast` | **FAIL** | `"Start consultation"` (`#FFFFFF` on `#0891B2` `bg-cyan-600`) = **3.68:1** (fails WCAG AA 4.5:1) | Switch primary accent to `#0F766E` (`5.41:1` with white text in Light) & `#14B8A6` with `#0B1110` text (`8.7:1` in Operatory Dark). |
    | `text-contrast` | **FAIL** | `"NotAllowedError"` (`#64748B` `text-slate-500` on `#020617`) = **4.24:1** | Hide raw DOMException name in collapsed Details; elevate subtle text token to `>= 4.8:1`. |
    | `button-styles` | **FAIL** | 3 conflicting button styles on one screen (`bg-cyan-600` round CTA, `bg-amber-500` Retry, `bg-slate-800` outlined Chime) | Standardize to exactly 1 Primary, 1 Secondary, and 1 Destructive button family with consistent radius & height. |
    | `field-label` | **FAIL** | Speaker `<select>` in `PreCallPanel.tsx:212` has only `aria-label`, no visible `<label for>` | Add visible `<label htmlFor="precall-speaker">` above/beside the select. |
    | `empty-visual` | **FAIL** | `<video>` preview in `PreCallPanel.tsx:177` renders 99% pure `#000000` when camera access is absent | Render an intentional, structured clinical standby surface (`bg-surface-sunken` + clear iconography & status) when no stream is active. |
    | `copy-headline` | **FAIL** | `<h1>TELEDENTISTRY PLATFORM</h1>` is generic and omits the clinical dental consultation noun | Rewrite to plain clinical copy, e.g., `Clinical Dental Teleconsultation` with clear subhead. |
    | `tap-size` | **WARN** | `input#name` (`42px`) and action buttons (`36px`) fall below `44px` on `390px`/`320px` viewports | Enforce `min-h-[44px]` on all primary inputs, buttons, and mobile/glove controls. |
    | `hero-fill` / `section-height` / `one-section` | **FAIL** *(marketing rule)* | `consistency.mjs` flags single-screen SaaS app shells as marketing heroes | For Lobby, structure clean semantic layout with proper `<header>` / `<main>` spacing and record explicit clinical-app waivers in `.taste-skill/waivers.json` only for marketing-only rules (never waiving contrast, tap-size, a11y, button-styles, or overflow). |

- **`shoot.mjs` Baseline Captures:** Saved to `.taste-skill/shots/lobby-1440.png` and `.taste-skill/shots/lobby-390.png` for before/after visual diffing.

---

## 2. Complete Defect Inventory (Ranked P0 / P1 / P2)

### P0 — Critical Blockers (Broken Themes, Unreadable Contrast, Navigation Clipping)

| ID | Defect | Exact File(s) & Line(s) | Root Cause & Impact |
| :--- | :--- | :--- | :--- |
| **P0-1** | **Broken CSS Theme Compatibility Hack** | `src/app/globals.css:168-202`, `src/components/ui/ThemeProvider.tsx:5-15`, `src/app/layout.tsx:24,29` | Instead of semantic tokens, `globals.css` uses brittle `[class*=' bg-slate-950']` attribute-selector overrides. Selected role cards (`src/app/page.tsx:150`) use `bg-cyan-950/40 text-white` — in `clinical-light`, `bg-cyan-950` turns pale cyan (`#CFFAFE`) while `text-white` is excluded by `:not(button[class*='bg-cyan-'])`, causing **white text on pale cyan**! Unselected cards/inputs with opacity modifiers fail to remap cleanly. |
| **P0-2** | **Saturated Navy Dark Theme Biases Tooth Shade** | `src/app/globals.css:10-29`, `tailwind.config.ts:47-55` | Default `surgical-dark` uses blue-tinted `#020617` / `#0B1120` / `#0F172A` (`slate-950/900`). Blue surroundings induce yellow complementary chromatic adaptation, distorting clinical tooth shade and gingival erythema assessment. Must use true achromatic Operatory Neutral Dark (`#0F1114` / `#16191D`). |
| **P0-3** | **Wrong Default Theme per Route** | `src/components/ui/ThemeProvider.tsx:12,37-45` | Global single default is `surgical-dark`. Public Lobby should default to **Clinical Light**, while Live Consultation Room & Freeze Studio should default to **Operatory Neutral Dark** (while honoring explicit user theme selection). |
| **P0-4** | **High Contrast AAA Failures** | `src/app/globals.css:52-71,194-202` | Hardcoded `bg-cyan-950/40`, `bg-emerald-950/30`, `bg-rose-950/40`, and `1px` borders leave low-contrast cards in High Contrast mode instead of `#000000` canvas, `#FFFFFF` text (`>= 7:1`), and crisp `2px` borders. |
| **P0-5** | **WCAG AA Contrast Failure on Primary CTA & Error Text** | `src/app/page.tsx:205,250`, `src/components/ui/HardwareFixCard.tsx:36` | `#FFFFFF` on `bg-cyan-600` (`#0891B2`) = **3.68:1**; `text-slate-500` on `bg-slate-950` = **4.24:1** (both fail WCAG AA 4.5:1). |

### P1 — Major Usability, Layout & Clinical Workflow Defects

| ID | Defect | Exact File(s) & Line(s) | Root Cause & Impact |
| :--- | :--- | :--- | :--- |
| **P1-1** | **Bottom-Right Toasts Occlude Critical Controls** | `src/components/ui/Toast.tsx:106` | `fixed z-[200] bottom-4 right-4` overlaps the Lobby TURN status row (`PreCallPanel.tsx:221`), Freeze Studio `Undo/Redo/Clear` buttons (`FreezeAnnotateStudio.tsx:566-596`), and Secondary Feeds in the consultation room. **Fix:** Move to top-center non-blocking pill stack (`top-3 left-1/2 -translate-x-1/2`). |
| **P1-2** | **Lobby Vertical Clipping (`<768px` height) & Missing Scroll Reset** | `src/app/page.tsx:159`, `src/app/layout.tsx:29` | `sm:justify-center` on an `overflow-y-auto` flex column clips the top of the Lobby card when viewport height `< 768px`. Leaving `/room/[roomId]` via `router.push('/')` (`room/[roomId]/page.tsx:647`) does not reset the `<main>` scroll container to top. **Fix:** Use `my-auto` on inner wrapper + `useEffect` scroll-to-top on mount. |
| **P1-3** | **AI-Template Visual Tells on Lobby & Header** | `src/app/page.tsx:165-171,205,250`, `src/components/communication/SessionHeader.tsx:17` | `<Sparkles>` gradient brand box, radial cyan hero glow, neon CTA drop shadows (`shadow-cyan-600/30`), and generic `"TELEDENTISTRY PLATFORM"` copy read as an AI template rather than a clinical dental product. |
| **P1-4** | **Consultation Room Chrome Bloat (3–4 Stacked Top Bars)** | `src/app/room/[roomId]/page.tsx:666-762`, `SessionHeader.tsx`, `LowBandwidthBanner.tsx` | Room stacks `SessionHeader` + Audio Unlock Banner + `RecoveryBanner` + `LowBandwidthBanner` + `connectionWarning` + a standalone full-width `"Clear all live markings"` row (`page.tsx:754-762`), stealing 140–210px of vertical height from the intraoral video stage! **Fix:** Collapse into 1 slim `52px` top header (with compact network pill + recording pill) and 1 clean bottom clinical control dock (`64px`) with `>= 44×44px` controls and 1-word micro-labels. |
| **P1-5** | **Giant Empty Black Stage When Intraoral Cam Is Unplugged** | `src/components/clinical/MultiFeedDashboard.tsx:95,105,148` | `primaryFeedType` initializes to `'intraoral'` permanently. When only a webcam or Senior Specialist feed is active, the 75% main stage displays a giant empty `USB INTRAORAL CAMERA INACTIVE` box while the live feed is crammed into a small thumbnail. **Fix:** Auto-promote the first active live stream (`screen > intraoral > senior-cam > webcam > mobile`) until the clinician manually pins a feed, and auto-promote `'intraoral'` the moment a USB wand plugs in. |
| **P1-6** | **Floating Chat Overlaps Secondary Feeds & Blocking Case Drawer** | `src/components/communication/InCallChat.tsx:100`, `src/components/clinical/CaseGalleryDrawer.tsx:217` | `InCallChat` is `fixed bottom-16 right-4 z-40` (directly covers Secondary Feeds), while `CaseGalleryDrawer` renders a full-screen `bg-black/60 backdrop-blur-sm` modal overlay that hides the live patient video while writing notes! **Fix:** Replace both with a unified, non-blocking collapsible right-hand workspace dock (`360px` on desktop, slide-over on `<1024px`) with 3 tabs: **`Feeds | Case | Chat`**. |
| **P1-7** | **Case Drawer Sticky Footer Clipping & Scroll Fatigue** | `src/components/clinical/CaseGalleryDrawer.tsx:234-400` | `Export Case Summary PDF` (line 286) is buried inside a long scrolling stack (5 textareas + Odontogram + Timeline + Snapshots) and gets visually clipped by the pinned `End & Clear Case` footer (line 391). **Fix:** Split `Case` tab into **`Notes | Odontogram | Snapshots`** sub-tabs with a unified pinned action footer (`Export PDF` primary + `End & Clear` secondary). |
| **P1-8** | **Freeze Studio Popover Blocks Canvas & Non-Anatomical Tooth Picker** | `src/components/telestration/FreezeAnnotateStudio.tsx:482-493`, `src/components/telestration/ToothBadgeTool.tsx:54-73` | `ToothBadgeTool` floats at `absolute top-4 left-4 z-30` directly over the intraoral image and displays teeth in an arbitrary 4-column scrolling list. **Fix:** Dock `ToothBadgeTool` into a dedicated right-hand inspector rail (`280px`) with a true 4-quadrant anatomical FDI layout (`UR 18–11 | UL 21–28` over `LR 48–41 | LL 31–38`) and visual midline divider. |

### P2 — Polish, Ergonomics & Secondary Modal/Mobile Defects

| ID | Defect | Exact File(s) & Line(s) | Root Cause & Impact |
| :--- | :--- | :--- | :--- |
| **P2-1** | **LiveTelestrator Captures Pointer Events by Default** | `src/components/clinical/VideoViewport.tsx:107`, `src/components/telestration/LiveTelestrator.tsx:350` | `isTelestrateActive` defaults to `true`, so `LiveTelestrator` sits with `pointer-events-auto cursor-crosshair` even when the user is not drawing, causing accidental laser lines and intercepting clicks on thumbnails. **Fix:** Default to `false` (off) on thumbnails and only enable `pointer-events-auto` when the user explicitly toggles the Laser/Telestrate tool active. |
| **P2-2** | **Settings & Diagnostics Mixes Preferences with Raw WebRTC Telemetry** | `src/components/clinical/SettingsPanel.tsx:114-206` | Appearance, snapshot settings, and raw ICE/TURN/encoder metrics are dumped in one scrolling modal. **Fix:** Split into 2 clean tabs: **`General`** (Theme, Snapshots, Tooth System, Audio/Shortcuts) and **`Diagnostics`** (Transport, Peer Links, ICE/TURN, RTT/Loss/Uplink, Encoder status). |
| **P2-3** | **Front-Facing WebRTC Jargon in Lobby & Banners** | `PreCallPanel.tsx:219-221`, `LowBandwidthBanner.tsx:79`, `HardwareFixCard.tsx:36` | Expose plain clinical labels (`Clinic connection`, `Audio & video quality`) in the main UI; move `STUN`, `TURN`, `ICE candidate`, `NotAllowedError`, and `qualityLimitationReason` into a collapsed `Technical details` disclosure or `Diagnostics` tab. |
| **P2-4** | **Mobile Pairing Modal Copy & QR Layout Clutter** | `src/components/clinical/MobilePairingModal.tsx:121-311` | Long inline technical instructions, LAN URL list clutter, and mixed button styles. **Fix:** Clean 2-step QR card with crisp countdown ring, prominent `Connected / Waiting` status, 1-click Copy Link + Regenerate + Unpair, and collapsed `Same-Wi-Fi fallback` disclosure. |
| **P2-5** | **Mobile Companion HUD & Expired QR Polish** | `src/app/room/[roomId]/mobile/page.tsx:663-796` | Unpaired/revoked screen uses raw dark styling (`bg-black text-white`); active HUD has overlapping floating status chips at `top-20` and a cluttered bottom stack. **Fix:** Clean theme-aware expired/unpaired card + full-bleed clinical viewfinder with safe-area-inset (`env(safe-area-inset-*)`) top status bar and thumb-reachable bottom capture dock (`Torch`, `Flip`, `Zoom/Exposure/Focus` sheet, `Mic`). |
| **P2-6** | **Sub-44px Hit Targets & Missing Labels on Controls** | `SessionHeader.tsx:89` (`h-9` = 36px), `VideoViewport.tsx:76` (`p-1.5`), `FreezeAnnotateStudio.tsx:547` (`w-5 h-5` color dots) | Violates `44×44px` glove ergonomics and `taste-skill` `tap-size` checks. Upgrade primary clinical buttons and mobile controls to `min-h-[44px] min-w-[44px]` with visible 1-word micro-labels. |

---

## 3. Final Token & Theme Specification

### 3.1 Zero Hardcoded Colors Architecture
Remove the entire `:root[data-theme='...'] :is([class^='bg-slate-...'])` hack in `src/app/globals.css:159-202`. Every component will exclusively consume semantic Tailwind tokens mapped to space-separated RGB CSS variables (`rgb(var(--token) / <alpha-value>)`).

### 3.2 Complete 3-Theme Token Table

| Semantic Token | Tailwind Class | **Clinical Light** *(Default: Lobby)* | **Operatory Neutral Dark** *(Default: Room & Freeze)* | **High Contrast AAA** *(Accessibility)* |
| :--- | :--- | :--- | :--- | :--- |
| `--bg-canvas` | `bg-canvas` | `#F6F8FA` (`246 248 250`) | `#0F1114` (`15 17 20`) *(true neutral)* | `#000000` (`0 0 0`) |
| `--bg-surface` | `bg-surface` | `#FFFFFF` (`255 255 255`) | `#16191D` (`22 25 29`) | `#0A0A0A` (`10 10 10`) |
| `--bg-elevated` | `bg-elevated` | `#F0F4F8` (`240 244 248`) | `#1E2228` (`30 34 40`) | `#141414` (`20 20 20`) |
| `--bg-sunken` | `bg-sunken` | `#E8EEF3` (`232 238 243`) | `#0A0C0E` (`10 12 14`) | `#000000` (`0 0 0`) |
| `--border-default` | `border-line` | `#D8E1E8` (`216 225 232`) | `#2A2F37` (`42 47 55`) | `#FFFFFF` (`255 255 255`) *(2px)* |
| `--border-strong` | `border-line-strong` | `#94A3B8` (`148 163 184`) | `#3E4551` (`62 69 81`) | `#FFFFFF` (`255 255 255`) *(2px)* |
| `--text-primary` | `text-fg` | `#0F172A` (`15 23 42`) *(16.5:1)* | `#F3F5F7` (`243 245 247`) *(16.8:1)* | `#FFFFFF` (`255 255 255`) *(21:1)* |
| `--text-secondary` | `text-fg-muted` | `#334155` (`51 65 85`) *(9.7:1)* | `#B8C0CC` (`184 192 204`) *(10.1:1)* | `#FFFFFF` (`255 255 255`) *(21:1)* |
| `--text-subtle` | `text-fg-subtle` | `#475569` (`71 85 105`) *(7.0:1)* | `#8B94A2` (`139 148 162`) *(5.9:1)* | `#E4E4E7` (`228 228 231`) *(16.5:1)* |
| `--accent-primary` | `bg-accent` / `text-accent` | `#0F766E` (`15 118 110`) *(5.4:1 w/ white)* | `#14B8A6` (`20 184 166`) *(8.7:1 w/ dark)* | `#FACC15` (`250 204 21`) *(13.7:1 w/ black)* |
| `--accent-hover` | `hover:bg-accent-hover` | `#0D5E58` (`13 94 88`) | `#2DD4BF` (`45 212 191`) | `#FDE047` (`253 224 71`) |
| `--accent-fg` | `text-accent-fg` | `#FFFFFF` (`255 255 255`) | `#091614` (`9 22 20`) | `#000000` (`0 0 0`) |
| `--accent-soft` | `bg-accent-soft` | `#CCFBF1` (`204 251 241`) | `#132A27` (`19 42 39`) | `#262004` (`38 32 4`) |
| `--accent-soft-fg` | `text-accent-soft-fg` | `#115E59` (`17 94 89`) *(7.1:1)* | `#5EEAD4` (`94 234 212`) *(10.8:1)* | `#FACC15` (`250 204 21`) *(11.5:1)* |
| `--status-success` | `bg-success` / `text-success` | `#047857` / soft `#D1FAE5` | `#34D399` / soft `#0D261F` | `#4ADE80` / `#000000` |
| `--status-warning` | `bg-warning` / `text-warning` | `#B45309` / soft `#FEF3C7` | `#FBBF24` / soft `#2B210B` | `#FACC15` / `#000000` |
| `--status-danger` | `bg-danger` / `text-danger` | `#BE123C` / soft `#FFE4E6` | `#FB7185` / soft `#2D1219` | `#FF6B6B` / `#000000` |
| `--focus-ring` | `ring-focus` | `#0F766E` (`15 118 110`) | `#2DD4BF` (`45 212 191`) | `#FACC15` (`250 204 21`) |
| `--border-width-ui` | *(CSS var)* | `1px` | `1px` | `2px` |

### 3.3 Route-Aware Default Theme Strategy (Edge Case Prevention)
- Add `themeSource: 'auto' | 'user'` in `ThemeProvider.tsx`:
  - When `themeSource === 'auto'` (no manual override saved): `/` (Lobby) resolves to `clinical-light`; `/room/[roomId]` and `/room/[roomId]/mobile` resolve to `operatory-dark`.
  - When a user explicitly picks a theme in `ThemeSwitcher`, save `td:theme` and honor it across all routes (with a `"Reset to automatic"` option).
  - Update `THEME_INIT_SCRIPT` in `layout.tsx` so the first-paint inline script inspects `window.location.pathname` and applies the exact right theme **before hydration** (zero flash of wrong theme!).

### 3.4 Typography (`next/font/google` in `src/app/layout.tsx`)
- **Headings (`--font-display`):** `Plus Jakarta Sans` (weights `600, 700, 800`)
- **Body / UI (`--font-sans`):** `Inter` (weights `400, 500, 600, 700`)
- **Clinical Mono (`--font-mono`):** `JetBrains Mono` (weights `500, 600, 700`) with `font-variant-numeric: tabular-nums` enforced on `.clinical-nums` (timers, room codes, telemetry, FDI tooth numbers, zoom `1.5x`).
- **Minimum Floor:** `12px` for micro-labels/badges; `14px`–`16px` for body/form controls.

---

## 4. Screen-by-Screen Wireframe & Layout Changes

### 4.1 Public Lobby (`src/app/page.tsx` + `PreCallPanel.tsx`)
- **Default Theme:** Clinical Light (`#F6F8FA` canvas, `#FFFFFF` card, `#0F766E` primary CTA).
- **Visual Restraint:** Remove `<Sparkles>`, radial neon glow, and neon CTA shadow. Use a clean geometric dental cross/shield mark (`Stethoscope` / crisp custom SVG mark), flat 1px borders, and 2 button styles total (Solid Teal Primary + Outlined Neutral Secondary).
- **Scroll & Viewport Fix:** Outer container `<main className="flex-1 overflow-y-auto bg-canvas px-4 py-6 sm:px-6">` with inner `<div className="mx-auto my-auto w-full max-w-5xl">` — guarantees zero top clipping on `<768px` heights and auto-scrolls to top on mount.
- **Layout:**
```text
┌────────────────────────────────────────────────────────────────────────────┐
│ [Mark] Clinical Dental Teleconsultation        [Encrypted P2P] [Theme] [?] │
├──────────────────────────────────────┬─────────────────────────────────────┤
│  I am the:                           │  Equipment & Connection Check       │
│  [ Junior Clinician ] [ Specialist ] │  ┌───────────────────────────────┐  │
│                                      │  │ Live Preview / Clean Standby  │  │
│  Clinician Name & Clinic             │  └───────────────────────────────┘  │
│  [ Dr. Sarah Jenkins (Clinic)      ] │  • Camera          [ Ready ]        │
│                                      │  • Microphone      [ ████░░ ]       │
│  (Specialist: Room Code + Invite)    │  • Speaker  [Label] [Select] [Test] │
│                                      │  • Connection      [ Ready ]        │
│  [ Start Consultation  → ] (48px h)  │  ▸ Technical details (STUN/TURN)    │
│                                      │                                     │
│  [Shield] Consent & local privacy ▸  │                                     │
└──────────────────────────────────────┴─────────────────────────────────────┘
```

### 4.2 Consultation Room Shell (`src/app/room/[roomId]/page.tsx`)
- **Default Theme:** Operatory Neutral Dark (`#0F1114` canvas, `#16191D` chrome, `#14B8A6` calm teal).
- **Collapse 3–4 Stacked Top Bars into 1 Slim Header (`52px`) + 1 Bottom Clinical Dock (`64px`):**
  - **Top Header (`52px`):** Brand mark + Room Code (`CASE-XXXXXX`, copyable) + Session Timer (`tabular-nums`) + `RecordingHud` pill (when active) | Right side: Compact Network Status Pill (click opens Diagnostics tab in Settings, replaces full-width `LowBandwidthBanner` unless in `critical` tier!) + Peer Link Pills + `Settings` + `Theme` + `End Call` (destructive).
  - **Top-Center Toast Stack:** `fixed top-14 left-1/2 -translate-x-1/2 z-[200]` non-blocking pill toasts (never covers sidebar, bottom dock, or Freeze Studio).
  - **Main Workspace (`flex-1 min-h-0 flex`):**
    - **Left/Center Main Stage (`flex-1`):** Auto-promoted active primary video feed (`screen > intraoral > senior-cam > webcam > mobile`, locking on manual focus swap, auto-promoting `intraoral` on USB hotplug). Clean subtle overlay chip (`Label • 1280×720 @ 20fps`).
    - **Right Collapsible Workspace Dock (`w-[340px] xl:w-[380px]`, collapsible to `0px` on desktop, slide-over sheet on `<1024px`):**
      - 3 top tabs: **`Feeds (N)` | `Case (N)` | `Chat (N)`**
      - **`Feeds` tab:** Displays all non-primary camera feeds (Webcam, Mobile Companion, Senior Specialist, Screen) with clean standby cards when inactive.
      - **`Case` tab:** Sub-tabs **`Notes | Odontogram | Snapshots`** + single clean pinned footer (`Export Case Summary PDF` primary + `End & Clear` subtle destructive button). Zero clipping!
      - **`Chat` tab:** Full-height embedded clinical chat (replaces floating `InCallChat` that overlapped feeds).
  - **Bottom Clinical Control Dock (`64px`, centered pill bar, all primary actions `>= 44×44px` with 1-word micro-labels):**
    - `[Mic ▾]` (Mute + device menu) | `[Cams]` (USB & Audio devices) | `[Mobile]` (QR pairing, Junior only) | `[Share]` (Screen / X-ray) | `[Laser]` (Toggle LiveTelestrator pointer-events + inline Clear when strokes exist) | **`[Snapshot]`** (Primary Teal CTA, `Space`) | `[Record]` (Local Disk recording) | `[Dock ▸]` (Toggle right dock).

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ [Mark] CASE-7Q27C8 [Copy] • 04:12  [● REC 01:08]   [● Optimal] [⚙] [End]  │ 52px
├───────────────────────────────────────────────────────┬────────────────────┤
│                                                       │ [Feeds] Case  Chat │
│                                                       ├────────────────────┤
│            MAIN AUTO-PROMOTED VIDEO STAGE             │ ┌────────────────┐ │
│        (Operatory Neutral Dark #0F1114 ground)        │ │ Secondary Feed │ │
│                                                       │ └────────────────┘ │
│            (LiveTelestrator pointer-events:           │ ┌────────────────┐ │
│             none unless [Laser] toggled ON)           │ │ Mobile / Spec. │ │
│                                                       │ └────────────────┘ │
├───────────────────────────────────────────────────────┴────────────────────┤
│   [Mic ▾]  [Cams]  [Mobile]  [Share]  [Laser]  [Snapshot]  [Record] [Dock] │ 64px
└────────────────────────────────────────────────────────────────────────────┘
```

### 4.3 Freeze & Annotate Studio (`FreezeAnnotateStudio.tsx` + `ToothBadgeTool.tsx`)
- **Layout:** Full-bleed modal (`bg-canvas`) with:
  - **Top Bar (`52px`):** Frame label, timestamp, `Import X-Ray / Image` button, `Download Annotated PNG`, `Save & Close` primary CTA.
  - **Center Canvas (`flex-1`):** Completely unobstructed intraoral image + vector annotation layer (zero floating popovers over the teeth!).
  - **Docked Right-Hand Inspector Rail (`w-72` / `288px`, collapsible on narrow screens):**
    - Contextual tool inspector: when **Tooth Badge** is active, renders the **4-Quadrant Anatomical FDI Chart**:
      ```text
      Upper Right (Q1)        |        Upper Left (Q2)
      18 17 16 15 14 13 12 11 | 21 22 23 24 25 26 27 28
      ────────────────────────┼────────────────────────
      48 47 46 45 44 43 42 41 | 31 32 33 34 35 36 37 38
      Lower Right (Q4)        |        Lower Left (Q3)
      ```
      plus FDI/Universal toggle and Condition Tag pills (`Caries`, `Prep Margin`, `Fracture`, `Recession`, `Endo`, `Calculus`, `Sound`).
    - Also shows active frame's placed badges list (click to highlight/delete).
  - **Bottom Tool Bar (`60px`):** `Arrow`, `Pen`, `Circle`, `Rect`, `Tooth`, `Text` (`44×44px` buttons) | Color Swatches (`28px` hit targets) | Thickness slider | `Undo`, `Redo`, `Clear`.

### 4.4 Modals & Mobile Companion
- **`SettingsPanel.tsx`:** 2-tab header (`General` | `Diagnostics`). `General` holds Appearance (`ThemeSwitcher` + Auto-by-route option), Snapshot behavior, Shutter sound, Tooth system, Keyboard shortcuts. `Diagnostics` holds all technical WebRTC telemetry (`SFU/P2P`, `ICE candidate`, `RTT`, `Loss`, `Uplink`, `Encoder limit`).
- **`MobilePairingModal.tsx`:** Clean QR card on crisp white quiet-zone, numeric countdown badge (`tabular-nums`), live mobile battery/wake-lock status when paired, `Copy Link` + `New Code` + `Unpair Phone`, and a collapsed `<details>` for `Same-Wi-Fi LAN fallback`.
- **`/room/[roomId]/mobile` (`mobile/page.tsx`):**
  - **Expired / Unpaired State:** Clean centered card using semantic tokens (`bg-canvas`, `bg-surface`, `border-line`), clear step-by-step re-pair instructions, zero jargon.
  - **Active Capture HUD:** Full-bleed viewfinder (`100dvh`), safe-area-padded top pill bar (Room ID, Online dot, Battery, Wake Lock indicator), unobstructed center viewfinder with pinch-to-zoom indicator, and bottom thumb-ergonomic control dock (`Torch`, `Flip`, `Controls` drawer for Zoom/Exposure/Focus, `Mic` anti-feedback toggle — all `>= 48×48px`).

---

## 5. Phased Implementation Roadmap & Verification Gates

Each phase is self-contained, keeps `npm run ci` (`lint`, `typecheck`, `test`, `build`) green, and touches only the listed files.

### Phase 1: Semantic Design Tokens, Fonts & 3-Theme Engine
- **Files:** `tailwind.config.ts`, `src/app/globals.css`, `src/app/layout.tsx`, `src/components/ui/ThemeProvider.tsx`, `src/components/ui/Toast.tsx`
- **Changes:**
  - Load `Plus Jakarta Sans`, `Inter`, and `JetBrains Mono` via `next/font/google` in `layout.tsx`.
  - Define full semantic CSS variables for `clinical-light`, `operatory-dark`, and `high-contrast` in `globals.css`; delete the fragile `:root[data-theme] [class*='bg-slate-']` hack.
  - Implement route-aware default theme (`clinical-light` on `/`, `operatory-dark` on `/room/*`) with pre-paint `THEME_INIT_SCRIPT` (zero FOUC) and user override persistence.
  - Move `Toast.tsx` to top-center non-blocking pill stack with semantic tokens.
- **Gate:** Zero theme flash on reload; `>= 4.5:1` contrast (Light/Dark) and `>= 7:1` + `2px` borders (High Contrast).

### Phase 2: Public Lobby & Pre-Call Onboarding Overhaul
- **Files:** `src/app/page.tsx`, `src/components/ui/PreCallPanel.tsx`, `src/components/ui/ConsentNotice.tsx`, `src/components/ui/HardwareFixCard.tsx`, `src/components/ui/ShortcutsLegend.tsx`
- **Changes:**
  - Replace hardcoded slate/cyan classes with semantic tokens; remove `<Sparkles>`, radial glow, and neon shadows.
  - Fix `<768px` vertical flex clipping (`my-auto` instead of `sm:justify-center`) + scroll-to-top on mount.
  - Standardize button styles (2 families only), add visible `<label htmlFor>` on Speaker select, upgrade touch targets to `>= 44px`, replace empty black `<video>` box with clean standby card, and move STUN/TURN/NotAllowedError into collapsed `Technical details`.
- **Gate:** Run `taste-skill` `copy-lint.mjs` + `consistency.mjs` across `1440`, `1024`, `768`, `390`, `320` on all 3 themes -> **0 contrast/button/label/tap-size/overflow FAILs**.

### Phase 3: Consultation Room Shell, Bottom Dock & Auto-Stage
- **Files:** `src/app/room/[roomId]/page.tsx`, `src/components/communication/SessionHeader.tsx`, `src/components/clinical/MultiFeedDashboard.tsx`, `src/components/clinical/VideoViewport.tsx`, `src/components/clinical/LowBandwidthBanner.tsx`, `src/components/telestration/LiveTelestrator.tsx`, `src/components/recording/RecordingHud.tsx`, `src/components/clinical/ReconnectOverlay.tsx`
- **Changes:**
  - Collapse stacked top bars into 1 slim `52px` `SessionHeader` + 1 centered `64px` Bottom Clinical Control Dock (`44×44px` labeled buttons).
  - Auto-promote active live feed to the primary stage in `MultiFeedDashboard` (preserving manual user selection and auto-promoting `intraoral` on USB hotplug, while keeping `<video>` DOM nodes stable so UVC/WebRTC playback never flickers).
  - Default `isTelestrateActive` to `false` so `LiveTelestrator` is `pointer-events: none` unless `[Laser]` is actively toggled on.
  - Move `LowBandwidthBanner` telemetry into a compact header pill (only expanding an inline slim alert strip when `activeTier === 'critical'`).
- **Gate:** Single-row header + bottom dock fit cleanly at `1440`, `1024`, and `768`; main stage never displays an empty box when another feed is live; `LiveTelestrator` passes clicks through when off.

### Phase 4: Unified Collapsible Right Workspace Dock (`Feeds | Case | Chat`)
- **Files:** `src/components/clinical/CaseGalleryDrawer.tsx`, `src/components/communication/InCallChat.tsx`, `src/components/clinical/Odontogram.tsx`, `src/app/room/[roomId]/page.tsx` (+ new `src/components/clinical/WorkspaceDock.tsx`)
- **Changes:**
  - Introduce `WorkspaceDock` (`Feeds | Case | Chat`) docked non-blockingly on desktop (`>= 1024px`) and slide-over sheet on tablet/mobile.
  - Embed `InCallChat` inside the `Chat` tab (removing `fixed bottom-16 right-4` overlap).
  - Split `Case` tab into **`Notes | Odontogram | Snapshots`** sub-tabs with a unified non-clipping sticky footer (`Export Case Summary PDF` + `End & Clear Case`).
  - Keep all clinical snapshot timestamps, source labels, and FDI tooth/condition tags clearly visible.
- **Gate:** Zero overlap between Chat, Feeds, and Case controls; `Export Case Summary PDF` never clips at `700px` viewport height; live intraoral video remains visible while typing clinical notes.

### Phase 5: Freeze & Annotate Studio + 4-Quadrant Anatomical FDI Rail
- **Files:** `src/components/telestration/FreezeAnnotateStudio.tsx`, `src/components/telestration/ToothBadgeTool.tsx`
- **Changes:**
  - Replace the canvas-blocking `absolute top-4 left-4` `ToothBadgeTool` popover with a docked right-hand inspector rail (`288px`).
  - Redesign `ToothBadgeTool` into a true 4-quadrant anatomical FDI grid (`UR 18–11 | UL 21–28` over `LR 48–41 | LL 31–38`) with midline crosshair and condition tag pills.
  - Ensure all toolbar buttons (`Arrow`, `Pen`, `Circle`, `Rect`, `Tooth`, `Text`, `Undo`, `Redo`, `Clear`) are `>= 44×44px` and styled with semantic tokens.
- **Gate:** Zero canvas occlusion when placing tooth badges; annotations & tooth badges remain accurate across resize and PDF/PNG burn-in export.

### Phase 6: Modals, Mobile Companion & Final Browser Gate QA
- **Files:** `src/components/clinical/SettingsPanel.tsx`, `src/components/clinical/MobilePairingModal.tsx`, `src/components/clinical/IntraoralCamManager.tsx`, `src/components/clinical/WrapUpModal.tsx`, `src/components/recording/RecordingControls.tsx`, `src/components/recording/RecoveryBanner.tsx`, `src/app/room/[roomId]/mobile/page.tsx`, `src/app/room/[roomId]/_components/RoomGate.tsx`
- **Changes:**
  - Tab `SettingsPanel` into `General` vs `Diagnostics`.
  - Polish `MobilePairingModal`, `IntraoralCamManager`, `RecordingControls`, and `WrapUpModal` with 100% semantic tokens, consistent button hierarchy, and keyboard focus trapping.
  - Polish `/room/[roomId]/mobile` expired QR screen and full-bleed `100dvh` capture HUD with safe-area insets and `>= 48px` thumb controls.
- **Final Verification Gate:**
  1. `npm run ci` (`lint`, `typecheck`, `test`, `build`) — **0 errors, 0 warnings, all 90+ tests pass**.
  2. `npm run test:e2e` (Playwright suite across lobby, consult, recording, pdf, mobile) — **100% pass**.
  3. `taste-skill` `copy-lint.mjs`, `consistency.mjs`, `shoot.mjs`, and `gate.mjs` across **all 3 themes** (`clinical-light`, `operatory-dark`, `high-contrast`) and **4 viewports** (`1440`, `1024`, `768`, `390`, plus `320`) — **0 FAILs** (with only documented clinical-app waivers in `.taste-skill/waivers.json` if marketing-only hero rules fire).
  4. Manual visual inspection of all captured screenshots against `MASTER.md` and clinical ergonomics standards.

---

### Edge Cases Explicitly Accounted For
- **No Hydration Flash (FOUC):** Route-aware inline script in `layout.tsx` sets `data-theme` before first paint.
- **USB UVC Lock Safety:** Auto-promoting feeds in `MultiFeedDashboard` only changes which `MediaStream` prop binds to the persistent `<video>` slot—it never calls `getUserMedia` or stops hardware tracks.
- **Narrow Laptop Screens (`1280×720` / `1366×768`):** Lobby scrolls cleanly without top-clipping; Consultation Room header (`52px`) + dock (`64px`) leaves `> 83%` vertical height for intraoral video; right dock collapses smoothly.
- **Touch / iPad / Glove Use:** No hover-only critical actions; all primary clinical buttons `>= 44×44px` with `>= 8px` spacing; `LiveTelestrator` defaults to `pointer-events: none` so touch scrolling/tapping thumbnails never draws stray laser lines.
- **Reduced Motion:** All transitions and pulsing indicators respect `@media (prefers-reduced-motion: reduce)`.
