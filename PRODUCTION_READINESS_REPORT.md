# Teledentistry Clinical Mentorship Platform — Production Readiness & Architectural Audit Report

**Audit Date:** December 1, 2026  
**Codebase Audited:** `e:\Teledentistry` (MVP / Prototype)  
**Target Milestone:** Zero-Bug Commercial / Clinical Production Release (v1.0.0)  
**Storage Model:** Privacy-First / Ephemeral Cloud + **100% Local-First Recording & Documentation** (Zero cloud media storage)

---

## Table of Contents

1. [Executive Summary & Current MVP Status ("What Is Done Till Now")](#1-executive-summary--current-mvp-status-what-is-done-till-now)
2. [Critical Bugs, Security Risks & Technical Debt in Current MVP](#2-critical-bugs-security-risks--technical-debt-in-current-mvp)
3. [New Core Feature: 100% Local-First Clinical Recording Architecture (Zero Cloud)](#3-new-core-feature-100-local-first-clinical-recording-architecture-zero-cloud)
4. [Frontend Production Roadmap (Architecture, Features, UI & UX)](#4-frontend-production-roadmap-architecture-features-ui--ux)
   - [4.1 Frontend Architecture & Engineering Hardening](#41-frontend-architecture--engineering-hardening)
   - [4.2 Missing Frontend Clinical Features](#42-missing-frontend-clinical-features)
   - [4.3 Required UI Changes](#43-required-ui-changes)
   - [4.4 Required UX Workflow Changes](#44-required-ux-workflow-changes)
5. [Backend Production Roadmap & Output Quality Upgrades](#5-backend-production-roadmap--output-quality-upgrades)
   - [5.1 Backend & Media Logic to Maximize Video/Audio Output Quality](#51-backend--media-logic-to-maximize-videoaudio-output-quality)
   - [5.2 Security, Authentication & Healthcare Compliance](#52-security-authentication--healthcare-compliance)
   - [5.3 Persistence, Scaling & Deployment Infrastructure](#53-persistence-scaling--deployment-infrastructure)
6. [Testing, QA, Observability & Zero-Bug Launch Checklist](#6-testing-qa-observability--zero-bug-launch-checklist)
7. [Prioritized Phased Implementation Roadmap](#7-prioritized-phased-implementation-roadmap)

---

## 1. Executive Summary & Current MVP Status ("What Is Done Till Now")

The current codebase in `e:\Teledentistry` is a functional **WebRTC multi-feed clinical mentorship prototype** built on **Next.js 14 (App Router)**, **React 18**, **TypeScript**, **Tailwind CSS**, and a custom **Node.js + Socket.IO** server (`server.js`). It proves the core clinical workflow: a rural Junior Clinician streams both a face webcam and a USB intraoral macro camera—optionally augmented by an over-the-shoulder Mobile Companion camera—to a remote Senior Specialist with live telestration, freeze-frame annotation, and client-side PDF export.

However, moving from an MVP tested between developers to a **bug-free, launch-ready healthcare product** reveals significant gaps across **real network telemetry, authentication/security, hardware recovery, local session persistence, recording capabilities, UI/UX ergonomics, media output quality (SFU/Simulcast), and automated QA**.

### 1.1 Complete Inventory of What Is Implemented Today

#### Frontend (`src/`)
| Area | Implemented Files | Current Capabilities |
| :--- | :--- | :--- |
| **Lobby & Pre-Call Check** | `src/app/page.tsx` | Role selector (`junior-dentist` / `senior-doctor`), clinician name input, random `CASE-XXXXXX` room code generator, basic camera preview + microphone Web Audio VU meter. |
| **Consultation Room** | `src/app/room/[roomId]/page.tsx` | Multi-feed orchestration, isolated audio vs. video `getUserMedia` acquisition, Safari Web Audio autoplay unlock banner, active stream teardown refs (`activeIntraoralRef`, `activeWebcamRef`, `activeAudioRef`), modal/drawer coordination. |
| **Mobile Companion Cam** | `src/app/room/[roomId]/mobile/page.tsx` | Mobile camera capture (`environment` exact-then-ideal rear lens + front flip), Torch/Flashlight control via `applyConstraints`, anti-feedback muted mic toggle, Page Visibility API OS-background detection (`mobile-visibility-change`), Xirsys TURN prefetch, W3C rollback responder signaling. |
| **WebRTC & Signaling Hook** | `src/hooks/useWebRTC.ts` | Mesh `RTCPeerConnection` per peer, W3C Perfect Negotiation (`isPolite`, rollback), deterministic track/stream metadata routing (`track-metadata` + in-band `trackMeta`), direct transceiver track extraction for `mobile-cam` (`recvonly`), chunked `RTCDataChannel` transfer (16KB chunks) for uncompressed snapshots + Socket.IO fallback, `degradationPreference = 'maintain-resolution'` on intraoral sender, `setCodecPreferences` + SDP munging (`AV1 > H.264 > VP9 > VP8`), Opus SDP `useinbandfec=1;usedtx=1;maxaveragebitrate=32000`. |
| **Hardware Enumeration** | `src/hooks/useDeviceEnumeration.ts` | USB `devicechange` hotplug listener, heuristic auto-assignment (intraoral vs. webcam), strict `deviceId: { exact }` resolution fallback ladder (1080p -> 720p -> 480p -> native), post-acquisition `settings.deviceId` verification, `stopMediaStream()` Windows UVC lock release. |
| **Bandwidth Monitor** | `src/hooks/useBandwidthMonitor.ts` | 3-tier state machine (`optimal` / `moderate` / `critical`) with hysteresis, manual "Low-BW Mode: AUTO / FORCED ON" override, asymmetric throttling (`webcamStream` `track.enabled = false` in `critical` tier). *(Note: currently fed by synthetic metrics—see Section 2).* |
| **Multi-Feed Clinical UI** | `src/components/clinical/MultiFeedDashboard.tsx`, `VideoViewport.tsx`, `IntraoralCamManager.tsx`, `MobilePairingModal.tsx`, `LowBandwidthBanner.tsx`, `SessionHeader.tsx` | Focus + Secondary Carousel layout with persistent `<video>` DOM elements, live resolution/FPS badge, mirror toggle, fullscreen (plus CSS fullscreen fallback for iOS Safari), QR modal supporting public HTTPS and LAN HTTP/HTTPS ports, USB camera selector modal with contention alert. |
| **Telestration & Tooth Charting** | `src/components/telestration/LiveTelestrator.tsx`, `FreezeAnnotateStudio.tsx`, `ToothBadgeTool.tsx`, `src/lib/coordinate-utils.ts`, `src/lib/dental-constants.ts` | Resolution-independent normalized `[0..1]` coordinate math accounting for `object-fit: contain` letterboxing and horizontal mirror flip; fading live laser pointer; frozen-frame Pen, Arrow, Circle, Rectangle, Text, and 32-tooth FDI/Universal Dental Badge annotations synced over sockets. |
| **Case Files, Chat & PDF** | `src/components/clinical/CaseGalleryDrawer.tsx`, `InCallChat.tsx`, `src/lib/pdf-export.ts`, `src/hooks/useFootPedalHotkey.ts` | Ephemeral text chat, snapshot gallery drawer, A4 clinical mentorship PDF generator (`jsPDF`), Spacebar/NumpadEnter foot-pedal snapshot hotkey. |
| **Unit Tests** | `test/coordinate-utils.test.js` | 6 unit tests covering `calculateRenderedVideoBox`, `normalizeCoordinates`, and `denormalizeCoordinates` invariance. |

#### Backend (`server.js`, `src/app/api/`)
| Area | Implemented Files | Current Capabilities |
| :--- | :--- | :--- |
| **Custom Dual Server** | `server.js` | Custom Next.js request handler + HTTP server (`PORT`, default `3000`) + optional LAN self-signed HTTPS server with SAN (`HTTPS_PORT`, default `3443`) for local mobile testing. |
| **ICE / TURN Credential Broker** | `server.js` (`/api/ice-servers`), `src/app/api/ice-servers/route.ts` | Fetches Xirsys STUN/TURN servers via HTTPS `PUT /_turn/<channel>?webrtc=1` with 10-minute in-memory cache and Google STUN fallback. |
| **Socket.IO Signaling & Relay** | `server.js` | Ephemeral `rooms = new Map()` participant registry, P2P `senior-doctor` cap warning (when LiveKit env vars absent), relays for `signal`, `track-metadata`, `telestration-stroke`, `telestration-clear`, `request-hardware-snapshot`, `snapshot-captured`, `freeze-annotation-update`, `low-bandwidth-state`, `mobile-visibility-change`, and `chat-message`. |

### 1.2 MVP vs. Production Readiness Scorecard

| Domain | Current MVP Maturity | Production Target Gap |
| :--- | :---: | :--- |
| **Core WebRTC P2P Video Routing** | 75% | Real `getStats()` ABR, SFU Simulcast for multi-mentor/poor uplink, `contentHint` encoder hints |
| **Dual USB & Mobile Hardware Handling** | 80% | Audio device selector, speaker output (`setSinkId`), mobile Wake Lock, persistent device preferences |
| **Local Recording (Zero Cloud)** | **0%** | Entire local-first streaming recorder (`MediaRecorder` + Canvas + WebAudio + File System Access API / OPFS) |
| **Security, Auth & Healthcare Privacy** | **10%** | Hardcoded Xirsys secrets, open CORS, zero auth/RBAC, unvalidated socket events, no audit logs |
| **UI / UX Polish & Accessibility** | 65% | Responsive header decluttering, confirmation modals, error boundaries, light/high-contrast option, WCAG AA |
| **Session Persistence & Reliability** | 20% | Volatile React state (refresh wipes all snapshots/notes/chat); server uses single-process `Map` |
| **Automated Testing & Observability** | 10% | Only 1 math test file; no Playwright E2E, no Sentry/logging, no CI/CD quality gates |

---

## 2. Critical Bugs, Security Risks & Technical Debt in Current MVP

Before adding new features, a deep audit of the existing source reveals **11 concrete defects and production blockers**:

1. **Synthetic Low-Bandwidth Monitor (`src/hooks/useBandwidthMonitor.ts`, lines 91–94):**
   - `rawLoss`, `rawRtt`, and `rawUplink` are generated via `Math.random()` (`2000 + Math.random() * 600`), **not** from `RTCPeerConnection.getStats()`. Consequently, `LowBandwidthBanner` displays fake metrics and automatic low-bandwidth mode **never actually triggers** on a real slow rural connection unless manually forced.
2. **Hardcoded TURN Secrets & Open API Abuse (`server.js` lines 25–27, `src/app/api/ice-servers/route.ts` lines 15–17):**
   - Live Xirsys `ident`, `secret`, and `channel` are committed as fallback strings in source code and git history.
   - `/api/ice-servers` sets `'Access-Control-Allow-Origin': '*'` with zero authentication, allowing third parties to harvest your paid TURN relay quota.
   - `server.js` sets `rejectUnauthorized: false` (line 55) on outbound HTTPS requests to Xirsys, exposing credentials to MITM interception.
3. **Unauthenticated Rooms, Spoofable Roles & DoS Surface (`server.js` lines 198–359):**
   - Socket.IO configures `cors: { origin: '*' }` and `maxHttpBufferSize: 1e8` (**100 MB** per payload!). Any external script can flood rooms with 100MB `snapshot-captured` or `chat-message` events without authentication.
   - Any user can join any `roomId` as `senior-doctor` or emit arbitrary `senderRole`, `telestration-stroke`, or `request-hardware-snapshot` events without ownership or validation.
   - Redundant `/api/ice-servers` logic exists in **both** `server.js` (line 151) and `src/app/api/ice-servers/route.ts`—`server.js` intercepts `/api/ice-servers` before Next.js ever reaches the App Router route, creating split maintenance.
4. **Lobby Overwrites Pasted Room Codes & Fails on Mic-less PCs (`src/app/page.tsx`):**
   - Lines 31–35: `useEffect(..., [role])` regenerates a fresh `CASE-XXXXXX` room ID whenever `role` changes. If a Senior Specialist pastes a colleague's room ID first and then clicks the `Senior Specialist` card, **their pasted room ID is silently overwritten**.
   - Lines 45–48: `navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 360 }, audio: true })` requests audio and video together. On clinic desktops without microphones, the entire preview fails ("Awaiting Access").
   - Line 98: `roomId.trim().toUpperCase()` normalizes room IDs on join, whereas mobile QR or manual URLs might have mixed casing if typed directly.
5. **FPS Display `Infinityfps` & Inconsistent Throttling UI (`VideoViewport.tsx` & `MultiFeedDashboard.tsx`):**
   - In `VideoViewport.tsx` line 82/105, `Math.round(settings.frameRate)` was directly observed in runtime screenshots showing `1280x240 @ Infinityfps` or `640x480 @ 20fps` when USB drivers report `Infinity` or `NaN` for `frameRate`. Needs `Number.isFinite(settings.frameRate)` guard.
   - In `MultiFeedDashboard.tsx` lines 78–95, when `activeTier === 'critical'`, `mobile` sets `isPausedForBandwidth: isCriticalTier`, whereas `webcam` keeps `isPausedForBandwidth: false` and `hasActiveStream` in `VideoViewport.tsx` only checks `stream.getVideoTracks().length > 0` (ignoring `track.enabled === false`). As a result, when `useBandwidthMonitor` disables the clinician webcam track (`track.enabled = false`), the viewport freezes on the last video frame instead of switching cleanly to the "Paused for Bandwidth / INACTIVE" fallback!
6. **Snapshot Dual-Send Duplication & Large Payload Latency (`src/hooks/useWebRTC.ts` lines 430–432, 1054–1056):**
   - Snapshots are transmitted simultaneously over **both** `RTCDataChannel` AND `Socket.IO` (`snapshot-captured`). On `junior-dentist`, receiving `snapshot-captured` back from `io.to(currentRoom).emit(...)` and receiving chunks on DataChannel causes redundant state churn and bandwidth consumption (especially problematic on critical 300 Kbps links!). DataChannel should be primary with Socket.IO ACK-only fallback on timeout/closed DataChannel, or uploaded cleanly when needed.
7. **Single Global `iceConnectionState` Masks Multi-Peer Failures (`src/hooks/useWebRTC.ts` lines 76, 673):**
   - `setIceConnectionState(pc.iceConnectionState)` stores a single scalar for all peer connections (`senior-doctor` + `mobile-cam`). If `mobile-cam` disconnects (`disconnected`/`failed`), the header badge flips to "Relay Reconnecting" even though the Senior Specialist connection is healthy, or vice versa.
8. **Hardcoded Placeholder Clinical Metadata (`src/components/clinical/CaseGalleryDrawer.tsx` lines 41–63):**
   - Defaults to hardcoded `patientAlias = 'PT-1042'`, dummy `clinicalNotes`, `clinicName: 'Rural Community Dental Health Center'`, and `startTime: Date.now() - 25 * 60000` (always fakes a 25-minute call in the PDF!).
   - All snapshots, annotations, and chat vanish irreversibly if a browser tab refreshes.
9. **Production Build & Configuration Debt:**
   - `next.config.mjs` sets `reactStrictMode: false`, hiding lifecycle/cleanup bugs in development.
   - `package.json` includes unused/dead packages (`livekit-client`, `livekit-server-sdk`, `localtunnel`) inflating dependency footprint and audit surface.
   - `server.js` unconditionally generates a 2048-bit self-signed TLS certificate (`selfsigned.generate`) and boots a second HTTPS server on `:3443` even in cloud production (`NODE_ENV=production` on Render/AWS), slowing startup and needlessly binding ports.
   - `tsconfig.json` and ESLint gates are not enforced in a CI workflow.
10. **Mobile Reconnect & Background Edge Cases (`src/app/room/[roomId]/mobile/page.tsx`):**
    - `hasJoinedRoomRef` prevents re-joining on Socket.IO reconnect after a cellular drop (`s.on('connect')` fires again, but `hasJoinedRoomRef.current` stays `true`), leaving the phone dead after a brief network blip until full page reload.
    - No Screen Wake Lock (`navigator.wakeLock`), so phones auto-lock mid-procedure, killing the over-the-shoulder feed.
11. **Live Telestrator Memory Growth & Stale Closures (`src/components/telestration/LiveTelestrator.tsx`):**
    - `externalStrokes` only checks `externalStrokes[externalStrokes.length - 1]` in `useEffect`; if two strokes arrive in the same React render batch, the earlier stroke is dropped.

---

## 3. New Core Feature: 100% Local-First Clinical Recording Architecture (Zero Cloud)

The user explicitly requested a **local recording feature where recordings are saved directly on the user's local device, with no cloud storage required**. This aligns cleanly with dental clinic privacy regulations (avoiding cloud PHI video storage costs and liability).

### 3.1 Architecture Overview

```text
  [Active Intraoral Stream] ──┐
  [Clinician / Senior Feeds] ─┼──► Offscreen Compositor <canvas> (1280x720 / 1920x1080 @ 24-30fps)
  [Live Telestration Layer] ──┘              │
                                             ▼ (canvas.captureStream(fps))
  [Local Mic Audio Track] ────┐              │
  [Remote Peer Audio Tracks] ─┼──► Web Audio API Mixer (AudioContext -> MediaStreamDestination)
                              └──────────────┼──► Combined MediaStream ──► MediaRecorder
                                                                                 │
                                          ┌──────────────────────────────────────┴─────────────────────────────────────┐
                                          ▼ (Chrome / Edge Desktop)                                                    ▼ (Safari / Firefox / Mobile Fallback)
                         File System Access API (showSaveFilePicker)                                    OPFS / IndexedDB Chunk Store -> Blob Download
                         Streamed directly to disk every 3s (0 RAM bloat)                               Includes crash-recovery on unexpected tab close
```

### 3.2 Technical Design Details

#### A. Three Selectable Recording Modes
1. **Follow Primary View (Recommended Default):**
   - Uses an offscreen `<canvas>` compositor (e.g., `1280x720` or `1920x1080`) that draws whichever feed is currently focused in `MultiFeedDashboard` (e.g., Intraoral Camera, Mobile Companion, or Senior Specialist), automatically switching seamlessly inside the same continuous video file when the doctor clicks a secondary feed—**plus** optionally composites active `LiveTelestrator` markings and a subtle clinical timestamp watermark (`Room ID | ISO Timestamp`).
2. **Picture-in-Picture Composite (Intraoral + Clinician/Specialist):**
   - Main 85% region renders the USB Intraoral Camera; bottom-right PiP window renders the Senior Specialist or Junior Clinician camera so diagnostic visual context and verbal discussion stay unified in one file.
3. **Raw Primary Hardware Feed Only:**
   - Feeds `intraoralStream` directly (or via lossless pass-through) into `MediaRecorder` + mixed audio for maximum macro fidelity with minimal CPU usage on low-end clinic PCs.

#### B. Full-Duplex Synchronized Audio Mixing
- Calling `MediaRecorder` on a single stream only captures one peer's audio (or none at all, since `intraoralStream` and `webcamStream` are video-only in `page.tsx`!).
- **Solution (`useAudioMixer`):**
  - Instantiate an `AudioContext` -> `const dest = ctx.createMediaStreamDestination()`.
  - Connect `audioStream` (local mic, respecting `isAudioMuted` via a `GainNode` so muting actually mutes the recording too!) and **every** remote peer's incoming audio track (`remoteAudioStreams`) into `dest`.
  - Pass `dest.stream.getAudioTracks()[0]` alongside the compositor `canvas.captureStream(24)` video track into `MediaRecorder`.
  - **Result:** Both Junior Clinician and Senior Specialist voices are captured in sync without speaker-feedback duplication.

#### C. Zero-RAM-Bloat Disk Streaming (Handling 30–90 Minute Procedures Safely)
Storing `Blob[]` chunks in browser RAM causes `Out of Memory` tab crashes during long endodontic or prosthodontic sessions (~1.5 GB+ per hour at HD).
1. **Tier 1 — File System Access API (Chrome/Edge on Windows & macOS Desktop):**
   - On clicking **Record**, prompt `window.showSaveFilePicker({ suggestedName: 'Teledentistry_CASE-XXXX_2026-12-01_1430.webm', types: [...] })`.
   - Open `const writable = await fileHandle.createWritable()`.
   - Run `mediaRecorder.start(3000)` (timeslice = 3 seconds).
   - Inside `ondataavailable`, immediately call `await writable.write(event.data)` and discard the chunk from JS heap memory.
   - On stop, call `await writable.close()`. RAM usage stays flat (< 50 MB) even for a 3-hour surgery.
2. **Tier 2 — OPFS / IndexedDB Crash-Safe Fallback (Safari, Firefox, Restricted Browsers):**
   - Write 3-second chunks sequentially into **Origin Private File System (OPFS)** (`navigator.storage.getDirectory()`) or IndexedDB (`idb`) rather than holding arrays in JS memory.
   - Maintain a `recording_sessions` metadata entry (`status: 'recording' | 'completed'`).
   - On **Stop**, trigger `URL.createObjectURL(file)` auto-download (`<a download>`) and clear OPFS once user confirms save, OR show a **"Recover Unsaved Recording (X MB)"** banner if the browser crashed/refreshed mid-procedure!
   - Pre-flight check `navigator.storage.estimate()` to warn if free local disk space is under 500 MB.

#### D. Codec Negotiation, Seekability & Quality Presets
- **Codec Ladder via `MediaRecorder.isTypeSupported`:**
  1. `video/webm;codecs=vp9,opus` (best compression/sharpness for intraoral detail on Chrome/Edge/Firefox)
  2. `video/webm;codecs=vp8,opus`
  3. `video/mp4;codecs=avc1.42E01E,mp4a.40.2` (native Safari macOS/iOS support)
- **Bitrate Presets (User-configurable in Recording Menu):**
  - *Diagnostic HD (Default)*: Video `3.5 Mbps` (1080p/720p), Audio `128 kbps` (~26 MB/min)
  - *Balanced*: Video `2.0 Mbps`, Audio `96 kbps` (~15 MB/min)
  - *Compact Archive*: Video `1.0 Mbps`, Audio `64 kbps` (~8 MB/min)
- **WebM Duration Header Fix:** Browser `MediaRecorder` writes `WebM` files without a `Duration` SeekHead metadata element, making scrubbing broken in Windows Media Player/VLC. Use a lightweight client-side EBML metadata patcher (e.g., `ts-ebml` or `webm-duration-fix` worker) when finalizing OPFS/Blob recordings, or write duration into the EBML header on stream close.

#### E. Clinical Consent & Multi-Peer Recording Notification
- Recording a patient/clinician without mutual awareness violates medical/telehealth consent standards.
- Emit Socket.IO event `recording-state-changed` (`{ isRecording, startedBy, mode, timestamp }`) so **every participant** sees an unmistakable red pulsing `REC 04:12 • Local Only` indicator in `SessionHeader.tsx`, with a tooltip confirming *"Saved locally to Dr. Sarah's device — not uploaded to cloud"*.
- Require a one-click **"Confirm Patient Consent & Start Local Recording"** dialog (or toggleable clinic preference) before the first recording starts.

---

## 4. Frontend Production Roadmap (Architecture, Features, UI & UX)

### 4.1 Frontend Architecture & Engineering Hardening

| Priority | Item | Technical Details |
| :--- | :--- | :--- |
| **P0** | **Re-enable React Strict Mode & Error Boundaries** | Set `reactStrictMode: true` in `next.config.mjs` to catch double-mount media track leaks in dev. Wrap `/room/[roomId]` and `MultiFeedDashboard` in granular React Error Boundaries with *"Reload Feed"* recovery so a single component crash never kills an active clinical consultation. |
| **P0** | **Client-Side Session Persistence (IndexedDB + localStorage)** | Persist `caseSnapshots`, annotations, `clinicalNotes`, `patientAlias`, and `chatMessages` keyed by `roomId` in IndexedDB (auto-TTL 24h or cleared on explicit "End & Clear Case"). Persist preferred `selectedIntraoralId`, `selectedWebcamId`, `selectedAudioId`, `selectedSpeakerId`, and tooth numbering system (`FDI`/`Universal`) in `localStorage`. |
| **P0** | **Remove Dead Packages & Strict Typecheck/Lint Gate** | Remove unused `livekit-client` (unless upgrading to LiveKit SFU—see Section 5), `localtunnel` from `package.json`. Enforce `"strict": true` in `tsconfig.json`, configure ESLint (`next/core-web-vitals` + `react-hooks/exhaustive-deps`) and fix all warnings in CI. |
| **P1** | **Web Worker Offloading for Image & Recording Tasks** | Move JPEG compression (`OffscreenCanvas` / image encoding), chunked snapshot reassembly, and `jsPDF` heavy PDF compilation off the React main thread so video playback and telestration stay at a smooth 60fps during export. |
| **P1** | **Service Worker / PWA Offline Shell (Optional)** | Cache static shell assets cleanly without interfering with live Socket.IO/WebRTC routes, enabling reliable mobile companion launch from Home Screen. |

### 4.2 Missing Frontend Clinical Features

1. **Local Video & Audio Session Recording (`useLocalRecorder`):** Complete implementation as detailed in Section 3 (Pause/Resume, elapsed timer, disk quota check, crash recovery).
2. **Screen Sharing & Radiograph / Document Viewer:**
   - Clinicians frequently need to review **RVG periapical X-rays, OPGs, CBCT slices, or patient treatment plans** during mentorship.
   - Add **Share Screen / Radiograph** (`navigator.mediaDevices.getDisplayMedia`) routed as a feed slot or **Upload Local Image into Freeze Studio** (drag-and-drop X-ray `.jpg`/`.png`/`.dcm`-rendered image directly into `FreezeAnnotateStudio` for live collaborative tooth-badging & telestration without cloud storage).
3. **Complete Audio Device & Output Management:**
   - `useDeviceEnumeration` currently enumerates `audioDevices` (`audioinput`), **but never exposes a Microphone selector UI** in `IntraoralCamManager.tsx`, nor does it enumerate `audiooutput` speakers/headsets (`HTMLAudioElement.setSinkId()`).
   - Add Mic selector, Speaker selector, a real-time Mic Input Level bar inside the room, and visual **Remote Muted** badges on participant cards so the Senior Specialist knows immediately if the Junior Clinician is muted vs. experiencing a dead mic.
4. **Structured Dental Documentation & Patient Consent Workflow:**
   - Replace hardcoded `PT-1042` and sample notes in `CaseGalleryDrawer.tsx` with structured fields:
     - Chief Complaint, Provisional Diagnosis, Recommended Treatment Plan, Prescribed Follow-up, Interactive **Odontogram (Tooth Chart summary)** aggregated from all `DentalBadge` placements across snapshots, and **Actual Session Duration** (`sessionEnd - sessionStart`) + timestamped timeline.
   - Support **Annotated Snapshot Burn-In for PDF & PNG Export**: currently `FreezeAnnotateStudio.tsx` passes `annotations` into state, **but verify**: `pdf-export.ts` line 121 embeds `snap.dataUrl` raw *without* flattening `strokes` and `badges` onto an image canvas first! In production, PDF plates and downloaded images MUST render a composited image containing the drawn arrows, circles, text, and tooth badges.
5. **Pre-Call System & TURN Readiness Diagnostics:**
   - Expand the Lobby pre-call widget into a quick automated check: Camera test, Mic test, Speaker test ("Play Test Chime"), Signaling server ping, and **ICE/TURN Relay Check** (verifying UDP/TCP connectivity through clinic firewall before the patient sits in the chair).
6. **Post-Call Summary & Safe Exit Screen:**
   - Clicking `Leave Call` currently executes `router.push('/')` immediately with zero warning—destroying all unsaved snapshots, notes, and local recordings!
   - Replace with a **Session Wrap-Up Modal / View**: shows session duration, checklist of unsaved snapshots, quick **"Export Final PDF Report"**, **"Save Unsaved Recording"**, and **"Confirm End Consultation"**.
7. **Mobile Companion Pro Features (`mobile/page.tsx`):**
   - **Screen Wake Lock API (`navigator.wakeLock.request('screen')`)** so the assistant's phone never sleeps during procedures.
   - **Pinch / Slider Digital Zoom & Exposure/Focus Controls** using `track.getCapabilities().zoom` / `exposureCompensation` / `focusMode` so over-the-shoulder capture can zoom cleanly onto the oral cavity from a sterile distance.
   - **Low-battery & thermal warning** (`navigator.getBattery()`) relayed to the Clinic PC header.

### 4.3 Required UI Changes

| Component | Current MVP UI Issue | Required Production UI Change |
| :--- | :--- | :--- |
| **`SessionHeader.tsx`** | Packed toolbar; buttons overflow or lose labels on 1280px clinic laptops; single global `WebRTC Live` badge hides per-peer issues. | Group controls into logical clusters: **Left** (Brand, Room Code + Copy Invite Link, Session Timer + Recording Status Pill), **Center** (Primary Clinical Actions: Mic + dropdown chevron, Video/USB Cams, Share Screen/X-Ray, Record Local, Freeze/Snapshot), **Right** (Case Files badge, Chat badge, Settings/Diagnostics, End Call). |
| **`MultiFeedDashboard.tsx` & `VideoViewport.tsx`** | Hardcoded `resolutionText` fallback (`1080p @ 20fps`) misleads users before stream starts; hover-only action buttons are unreachable on touchscreens/iPads; `Infinityfps` bug. | Separate **Always-Visible Status Chip** (Live / Paused-BW / Paused-OS / Reconnecting + accurate `W x H @ FPS` + bitrate/loss dot) from **Action Bar** (visible on hover on desktop, persistent compact bar on touch). Add **Audio Active Speaker Ring** (glowing cyan border when peer is speaking) and **Remote Muted Icon**. |
| **Recording HUD** | Non-existent. | Add high-visibility red pill `[● REC 00:14:22 | Local Disk]` in header + subtle status indicator on the recording modal (Mode selector, Pause/Resume, Stop & Save). |
| **`IntraoralCamManager.tsx`** | Only lists video dropdowns with no live visual preview inside the modal; hard to tell `USB Camera (0bda:5846)` from `USB2.0 PC CAMERA (1908:2311)` without guessing. | Add **side-by-side live thumbnail previews** next to each dropdown, plus **Microphone & Speaker Output** selectors, a **"Swap Cameras"** 1-click button, and a hardware resolution/FPS readout per camera. |
| **Toast & Alert System** | Errors are mostly `console.warn` or a single static `connectionWarning` bar; snapshot capture has no shutter feedback. | Add a unified non-blocking **Toast Queue** (e.g., `sonner` or custom portal) for events: *"Senior Specialist joined"*, *"USB Camera disconnected"*, *"Snapshot #3 saved"*, *"Recording saved to Disk"*, *"Network dropped — Low-BW active"*. |
| **Theme & Accessibility** | Strictly dark-only (`bg-slate-950`); small `9px–10px` fonts fail contrast/readability in brightly lit dental operatories. | Support **High-Contrast Dark (Surgical Room)** and **Clinical Light Mode** toggle; enforce minimum `12px` readable labels for core controls, `aria-label`s, focus-visible rings, and keyboard shortcuts legend (`?`). |

### 4.4 Required UX Workflow Changes

1. **Fix Lobby Role-Switch & Room Joining Flow (`src/app/page.tsx`):**
   - Stop resetting `roomId` when toggling between Junior Clinician and Senior Specialist; initialize `roomId` once (and accept `?room=CASE-XXXX` deep links so clicking a shared invite URL pre-fills the room directly!).
   - Provide a **1-Click "Copy Specialist Invite Link"** button directly inside the room (`https://app/room/CASE-XXXX?role=senior-doctor`) instead of making clinicians manually communicate room codes + select roles.
   - Decouple webcam preview from microphone in the lobby so mic-less clinic desktops still see camera readiness.
2. **Guided Hardware & Permission Recovery Wizard:**
   - When `NotAllowedError` (permission blocked), `NotFoundError` (unplugged), or `NotReadableError` (used by Windows Camera app / Zoom) occurs, show an inline **Contextual Fix Card** explaining exact recovery steps (*"Close Windows Camera / Teams and click Retry"* or *"Click lock icon in address bar to Allow Camera"*), rather than silently showing "Inactive".
3. **Zero-Friction Hands-Free Snapshot UX:**
   - When the Junior Clinician presses the **Spacebar Foot Pedal** or clicks **Freeze / Snapshot**, trigger a **brief visual shutter flash + optional subtle shutter click sound** and toast confirmation, and allow configuring whether snapshot automatically pops open `FreezeAnnotateStudio` for both doctors OR quietly saves to `Case Files` so it doesn't interrupt active handpiece instrumentation unless requested.
4. **Clear Collaborative Telestration Ownership:**
   - In `LiveTelestrator.tsx` and `FreezeAnnotateStudio.tsx`, render the author's **name pill & role color** (e.g., `Dr. Alan` in Cyan, `Dr. Sarah` in Amber) near active laser strokes/annotations, add a global **"Clear All Live Markings"** button visible on the toolbar, and add **Undo / Redo stack** (`Ctrl+Z` / `Ctrl+Y`) in `FreezeAnnotateStudio`.
5. **Resilient Reconnection UX:**
   - Replace silent freezes with a clean semi-transparent **"Reconnecting to Specialist / Mobile Companion..."** overlay with an automatic countdown and a manual **"Force Reconnect Media"** button if ICE remains `disconnected` for > 5 seconds.

---

## 5. Backend Production Roadmap & Output Quality Upgrades

### 5.1 Backend & Media Logic to Maximize Video/Audio Output Quality

To consistently deliver **diagnostic-grade intraoral video** across unpredictable rural clinics and hospital firewalls, backend and WebRTC media orchestration need 6 targeted upgrades:

#### 1. Migrate from Pure P2P Mesh to SFU Architecture (`LiveKit` / `mediasoup`) with Simulcast
- **Current Limitation:** Currently (`server.js` line 239), pure P2P mesh forces the rural clinic PC to encode and upload separate full streams to every connected Senior Specialist (capped at 1 Senior Doctor). Even with 1 specialist, there is no server-side adaptive layer switching.
- **Production Upgrade:** Your `package.json` already contains `livekit-client` and `livekit-server-sdk`, and `server.js` already checks `LIVEKIT_URL` / `LIVEKIT_API_KEY`—complete this integration as the primary transport (keeping Xirsys/coturn P2P only as an optional fallback or local LAN mode):
  - **Single Uplink Encode:** Junior PC uploads `intraoral` and `webcam` **once** to the nearest regional SFU edge node.
  - **Simulcast (3 Quality Layers):** Encode Intraoral Camera with **Simulcast** (e.g., `High: 1080p @ 2.5 Mbps`, `Medium: 720p @ 900 Kbps`, `Low: 360p @ 300 Kbps` at crisp keyframes). If the Senior Specialist's laptop or cellular network slows down, the SFU down-switches layers instantly *without degrading the Junior's recording or other viewers*.
  - **Multi-Specialist / Teaching Support:** Enables 2+ consultants, residents, or observers to join safely with zero extra upload load on the rural clinic.

#### 2. Real `RTCPeerConnection.getStats()` Telemetry & Closed-Loop ABR
- Replace the synthetic `Math.random()` loop in `useBandwidthMonitor.ts` with real WebRTC stats polling every `2000ms`:
  - Read `candidate-pair` (`nominated: true`): `currentRoundTripTime` -> `rttMs`, `availableOutgoingBitrate` -> real uplink Kbps.
  - Read `outbound-rtp` (`kind === 'video'`) & `remote-inbound-rtp`: `packetsLost`, `fractionLost`, `jitter`, `framesEncoded`, `framesPerSecond`, `qualityLimitationReason` (`'bandwidth' | 'cpu' | 'none'`).
- Stream lightweight aggregated QoS telemetry to the backend (`qos-telemetry` event or Prometheus metrics) so operations can detect regional ISP bottlenecks, CPU encoder throttling on clinic PCs, or failing TURN relays.

#### 3. Media Encoder Hints (`contentHint`) & Fine-Grained `RTCRtpSender` Tuning
- **Critical Video Sharpness Win:** Set `videoTrack.contentHint = 'detail'` on the **USB Intraoral Camera** track and `videoTrack.contentHint = 'motion'` on the **Clinician Face Webcam**.
  - Chromium's WebRTC engine treats `'detail'` tracks like sharp clinical slides/text: it preserves spatial quantization sharpness (fine caries margins, root canal orifices, crown prep lines) over temporal smoothness, working in tandem with `degradationPreference: 'maintain-resolution'`.
- **Dynamic Encoding Parameters (`sender.setParameters()`):**
  - Instead of only calling `applyConstraints()` (which sometimes resets USB UVC hardware and causes 1–2s black frames on Windows!), tune WebRTC encoder parameters directly on the `RTCRtpSender`:
    - *Optimal:* Intraoral `maxBitrate: 2_500_000`, `maxFramerate: 24`, `scaleResolutionDownBy: 1`.
    - *Moderate:* Intraoral `maxBitrate: 1_000_000`, `maxFramerate: 15`; Webcam `maxBitrate: 300_000`, `scaleResolutionDownBy: 2`.
    - *Critical (< 800 Kbps):* Intraoral `maxBitrate: 450_000`, `maxFramerate: 8`, `degradationPreference: 'maintain-resolution'`; Webcam & Mobile `active: false` on `encodings[0]` (cleanly halts RTP emission without breaking hardware drivers!).

#### 4. Production TURN Infrastructure & Firewall Traversal
- **Ephemeral Credential Generation:** Serve short-lived TURN credentials (TTL 1 hour) from backend only to authenticated room members, and automatically refresh credentials + trigger `restartIce()` if a consultation exceeds credential TTL.
- **Port 443 TLS TURN (`turns:...` on TCP 443):** Rural clinics and hospital corporate firewalls frequently block UDP (`3478`) and high ephemeral ports. Ensure `iceServers` explicitly retains Xirsys/coturn `turns:<host>:443?transport=tcp` entries and remove `rejectUnauthorized: false` in `server.js` so TLS certificates are strictly verified.
- **Real TURN Pre-Flight Probe:** Test `srflx` and `relay` ICE candidate gathering in the Lobby before starting a call so firewall blocks are flagged immediately.

#### 5. Authoritative Server-Side Room, Role & Track Registry
- Currently `server.js` forwards whatever `senderRole` and `trackMeta` a client emits, leading to fragile client-side heuristics (`remoteFeeds` fallback guesswork) whenever packets arrive out of order.
- Maintain authoritative room participant & active feed state on the server (Redis-backed): server assigns/validates role from auth token, assigns monotonic `streamEpoch` IDs on reconnect so stale tracks from a disconnected mobile socket ID are deterministically purged on all peers immediately.

#### 6. Reliable Snapshot Delivery Pipeline
- Eliminate redundant simultaneous DataChannel + Socket.IO full-payload dual transmission:
  - **Primary Path:** Send raw JPEG over `RTCDataChannel` with sequence ACKs and chunk checksum.
  - **Fallback Path:** Only emit via Socket.IO (or dedicated authenticated HTTP `POST /api/rooms/:id/snapshot-relay` transient binary upload if DataChannel isn't open within 1.5s), capped at **10 MB** instead of `100 MB`.
  - **Deduplication:** Both peers deduplicate by `payload.id` before updating UI or gallery.

---

### 5.2 Security, Authentication & Healthcare Compliance

Healthcare teleconsultation platforms process Protected Health Information (PHI / clinical intraoral imagery). Before public launch, the following security controls are mandatory:

1. **Secret Rotation & Environment Hygiene:**
   - **Immediately rotate** the Xirsys `secret` (`e4f5f0f6-...`) currently committed in `server.js` and `src/app/api/ice-servers/route.ts` and scrub fallback defaults from source code. Fail fast on startup if required production env vars are missing.
   - Consolidate `/api/ice-servers` into a single authenticated endpoint (remove the duplicate logic).
2. **Authentication & Role-Based Access Control (RBAC):**
   - Integrate verified authentication (e.g., NextAuth / Auth.js, Clerk, or Supabase Auth) with verified clinician profiles (`junior_clinician`, `senior_specialist`, `clinic_admin`).
   - Issue signed, short-lived **Room Access Tokens (JWT)** so `role` comes from the verified token—never from a URL query string (`?role=senior-doctor`) that any user can edit!
3. **Secure Mobile QR Pairing Tokens:**
   - Today `/room/CASE-XXXX/mobile` has no token validation—anyone guessing a room ID can inject camera video into a consultation.
   - Generate a **single-use, 5-minute HMAC-signed pairing token** (`?token=...`) tied to a specific `roomId` and `junior-dentist` session, plus a 1-click **"Revoke / Unpair Mobile"** button on the clinic PC.
4. **Transport, CORS & Input Validation Hardening:**
   - Replace `cors: { origin: '*' }` in both `/api/ice-servers` and Socket.IO with strict `ALLOWED_ORIGINS` allowlist (`process.env.NEXT_PUBLIC_APP_URL`).
   - Add **Zod schema validation** on every Socket.IO event (`join-room`, `signal`, `chat-message`, `telestration-stroke`, etc.) rejecting malformed payloads or oversized arrays/strings.
   - Add **HTTP & Socket Rate Limiting** (e.g., `rate-limiter-flexible` backed by Redis) to prevent brute-force room guessing or signaling floods.
   - Add **Security Headers** (`Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Content-Security-Policy`, `Permissions-Policy` scoped to camera/mic/display-capture).
   - Reduce `maxHttpBufferSize` on Socket.IO from `1e8` (100MB) to `5e6` (5MB) or `1e7` (10MB).
5. **Immutable Clinical Audit Trail (No PHI Media Stored in Cloud):**
   - Log metadata-only audit events in PostgreSQL: `session_created`, `user_joined`, `mobile_paired`, `snapshot_captured` (ID/timestamp only), `local_recording_started/stopped`, `pdf_exported`, `user_left`, with timestamp, actor ID, role, and IP hash.
   - Display clear **Telehealth Consent & Local-Storage Privacy Notice** on Lobby and Mobile views (HIPAA / India DISHA & DPDP Act / GDPR alignment).

---

### 5.3 Persistence, Scaling & Deployment Infrastructure

1. **Database Layer (PostgreSQL via Prisma / Drizzle):**
   - Tables: `users`, `clinics`, `consultation_rooms` (status, scheduled time, host ID, created/ended timestamps), `room_participants`, `audit_logs`, and optional anonymized `case_metadata` (if clinics opt into cloud metadata history; images/videos remain 100% local by default).
2. **Horizontal Scaling with Redis (`@socket.io/redis-adapter`):**
   - Replace `const rooms = new Map()` in `server.js` with Redis-backed room state + `@socket.io/redis-adapter`. This allows zero-downtime rolling deploys and multi-instance autoscaling behind a load balancer (Render/AWS/GCP/Fly.io) without dropping active signaling sessions.
3. **Clean Dev vs. Production Server Boot (`server.js`):**
   - Only generate `selfsigned` certificates and bind `HTTPS_PORT` (`3443`) when `NODE_ENV !== 'production'` and `ENABLE_LOCAL_HTTPS=true`. In cloud production, terminate TLS cleanly at the reverse proxy/load balancer and run a single fast HTTP process.
   - Add `GET /api/health` (checks Redis, PostgreSQL, Xirsys/LiveKit reachability) for load balancer readiness & liveness probes, plus graceful `SIGTERM` / `SIGINT` shutdown draining active sockets.

---

## 6. Testing, QA, Observability & Zero-Bug Launch Checklist

### 6.1 Multi-Layer Automated Test Suite
| Test Layer | Tooling | Critical Scenarios to Cover |
| :--- | :--- | :--- |
| **Unit Tests** | **Vitest** (replace ad-hoc `node test/...` runner) | Coordinate math (`coordinate-utils.ts`), SDP codec/FEC munging (`mungSdpForCodecsAndAudio`), bandwidth tier hysteresis state machine (`useBandwidthMonitor`), File System Access / OPFS chunk writer & WebM duration patcher, Zod socket validators. |
| **Backend Integration** | **Vitest + Socket.IO Client** | Auth/JWT rejection of forged `senior-doctor` roles, expired mobile QR tokens, room participant cap/cleanup on disconnect, Redis adapter cross-node broadcast, rate limiter enforcement. |
| **End-to-End Browser Tests** | **Playwright** (`--use-fake-device-for-media-stream`) | Full Junior + Senior + Mobile 3-peer join flow; **Dual-camera isolation test** (verifying webcam & intraoral never duplicate); focus swap; live telestration coordinate accuracy on resize; freeze-frame annotate + PDF generation; **Local recording start -> pause -> resume -> stop -> verify valid non-empty `.webm` file**. |
| **Network-Impaired Stress Tests** | Playwright CDP Network Emulation / `tc` / Clumsy | Simulate rural 300 Kbps uplink + 5% packet loss + 300ms RTT: verify `getStats()` monitor drops to `critical`, disables webcam/mobile, maintains sharp intraoral resolution, and delivers DataChannel raw snapshot cleanly. |
| **Hardware & OS Matrix** | Manual + Automated Device Lab | **Windows 10/11** (Chrome & Edge with dual USB UVC cameras—Type-A + Type-C on shared root hub); **macOS** (Chrome + Safari audio unlock + Retina scaling); **iOS Safari 17+** (rear camera lock, backgrounding recovery, CSS fullscreen); **Android Chrome** (torch, flip lens, background resume). |

### 6.2 Production Observability & CI/CD
- **Error Tracking:** **Sentry** (`@sentry/nextjs` + `@sentry/node`) capturing uncaught React exceptions, `getUserMedia` hardware failure distributions (`NotReadableError`, `OverconstrainedError`), and WebRTC ICE failures—with strict PII/PHI scrubbing so patient names or snapshots are never sent to telemetry.
- **Structured Logging:** Replace `console.log` in `server.js` with **Pino** JSON logs (`roomId`, `socketId`, `event`, `latencyMs`) for log aggregation.
- **CI/CD Pipeline (GitHub Actions):** Block merges to `main` unless `npm run lint`, `npx tsc --noEmit`, `npm test`, `npm run build`, and Playwright smoke suite all pass.

---

## 7. Prioritized Phased Implementation Roadmap

### Phase 1 (P0): Security Fixes, Real Telemetry & Critical Bug Elimination
*Goal: Make the existing consultation workflow rock-solid, secure, and truthful before adding new modules.*
- [ ] **Rotate exposed Xirsys credentials**, strip hardcoded fallback secrets from `server.js` & `src/app/api/ice-servers/route.ts`, remove `rejectUnauthorized: false`, and unify `/api/ice-servers`.
- [ ] **Implement Auth & Signed Room/QR Tokens** (verified clinician roles, single-use time-limited mobile QR pairing tokens, strict CORS allowlist, Zod socket validation, 5–10MB `maxHttpBufferSize`, rate limiting).
- [ ] **Replace `Math.random()` in `useBandwidthMonitor.ts` with real `RTCPeerConnection.getStats()` polling** and fix `VideoViewport.tsx` (`Infinityfps` guard + `track.enabled` inactive detection + `webcam` `isPausedForBandwidth` parity).
- [ ] **Fix Lobby & Session Bugs:** preserve pasted `roomId` on role change, decouple mic from camera in Lobby preview, fix mobile reconnect re-join (`hasJoinedRoomRef`), track per-peer `iceConnectionState`, deduplicate snapshot dual-send, remove `reactStrictMode: false` & dead packages, disable production self-signed cert generation.

### Phase 2 (P1): 100% Local Recording, Clinical UX & Data Safety
*Goal: Deliver the user-requested local recording system, session persistence, and clinic-grade UI/UX.*
- [ ] **Build Local-First Clinical Recorder (`useLocalRecorder` + `RecordingControls`):**
  - Canvas compositor (Follow Focus / PiP / Raw Intraoral + optional telestration burn-in) + Web Audio full-duplex mixer.
  - File System Access API direct-to-disk streaming + OPFS/IndexedDB crash-recovery fallback + disk-space warning + seekable WebM duration fix.
  - Synchronized multi-peer `REC` HUD banner and patient consent confirmation.
- [ ] **Add IndexedDB Local Case Persistence & Leave-Call Safeguard** (never lose snapshots/notes/chat on refresh; add post-call summary & export before exit).
- [ ] **Upgrade Audio & Hardware UX:** Mic + Speaker (`setSinkId`) selectors, side-by-side live camera previews in `IntraoralCamManager.tsx`, guided `NotReadableError`/`NotAllowedError` recovery UI, Screen Wake Lock + zoom/exposure controls on Mobile Companion.
- [ ] **Add Radiograph / Screen Share & Burned-In Annotated PDF Exports:** Support sharing X-rays/screen feeds + drag-and-drop image upload into `FreezeAnnotateStudio`; flatten strokes/tooth badges onto exported PNGs and `jsPDF` plates; replace dummy defaults (`PT-1042`, fake 25-min timer) with real case & timer state.
- [ ] **UI Declutter & Light/High-Contrast Mode:** Reorganize `SessionHeader.tsx`, add unified Toast notifications, touch-friendly viewport controls, active-speaker glow, and Undo/Redo in Freeze Studio.

### Phase 3 (P2): Output Quality Upgrade (SFU + Simulcast) & Horizontal Scale
*Goal: Guarantee crisp diagnostic video at scale across multi-mentor consultations and strict clinical networks.*
- [ ] **Activate LiveKit SFU + 3-Layer Simulcast** (eliminating 1-mentor cap and rural uplink duplication), set `contentHint = 'detail'` on intraoral tracks, and move ABR throttling to `RTCRtpSender.setParameters()`.
- [ ] **Add PostgreSQL (Metadata & HIPAA/DISHA Audit Logs) + Redis (`@socket.io/redis-adapter`)** for multi-instance cloud scaling and `/api/health` probes.
- [ ] **Complete QA & Launch Gates:** Vitest unit/integration suite, Playwright E2E + 300 Kbps network-throttled suite, Sentry + Pino observability, GitHub Actions CI/CD, and multi-OS dual-USB hardware sign-off.
