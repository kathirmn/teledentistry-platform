'use client';

/**
 * Code-split room panels. Each is mounted only after its first open (see useEverTrue) so the initial room bundle
 * stays small; preloadRoomPanels() warms the chunks on idle so opening a panel is instant.
 */
import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';

const loaders = {
  mobile: () => import('@/components/clinical/MobilePairingModal').then((m) => m.MobilePairingModal),
  devices: () => import('@/components/clinical/IntraoralCamManager').then((m) => m.IntraoralCamManager),
  gallery: () => import('@/components/clinical/CaseGalleryDrawer').then((m) => m.CaseGalleryDrawer),
  chat: () => import('@/components/communication/InCallChat').then((m) => m.InCallChat),
  recording: () => import('@/components/recording/RecordingControls').then((m) => m.RecordingControls),
  settings: () => import('@/components/clinical/SettingsPanel').then((m) => m.SettingsPanel),
  wrapUp: () => import('@/components/clinical/WrapUpModal').then((m) => m.WrapUpModal),
  studio: () => import('@/components/telestration/FreezeAnnotateStudio').then((m) => m.FreezeAnnotateStudio),
};

export const LazyMobilePairingModal = dynamic(loaders.mobile, { ssr: false });
export const LazyIntraoralCamManager = dynamic(loaders.devices, { ssr: false });
export const LazyCaseGalleryDrawer = dynamic(loaders.gallery, { ssr: false });
export const LazyInCallChat = dynamic(loaders.chat, { ssr: false });
export const LazyRecordingControls = dynamic(loaders.recording, { ssr: false });
export const LazySettingsPanel = dynamic(loaders.settings, { ssr: false });
export const LazyWrapUpModal = dynamic(loaders.wrapUp, { ssr: false });
export const LazyFreezeAnnotateStudio = dynamic(loaders.studio, { ssr: false });

/** Latches true once `flag` has been true (keeps a lazily mounted panel mounted afterwards). */
export function useEverTrue(flag: boolean): boolean {
  const [seen, setSeen] = useState(flag);
  useEffect(() => {
    if (flag) setSeen(true);
  }, [flag]);
  return seen || flag;
}

/** Warms the likely-next chunks once the browser is idle (never blocks the call setup). */
export function preloadRoomPanels(): () => void {
  const run = () => {
    // fire-and-forget; failures are harmless (the panel loads on demand)
    [loaders.chat, loaders.settings, loaders.recording, loaders.wrapUp, loaders.devices, loaders.gallery, loaders.mobile, loaders.studio].forEach((l) => void l().catch(() => undefined));
  };
  const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (h: number) => void };
  if (w.requestIdleCallback) {
    const h = w.requestIdleCallback(run, { timeout: 4000 });
    return () => w.cancelIdleCallback?.(h);
  }
  const t = window.setTimeout(run, 2000);
  return () => window.clearTimeout(t);
}

export const loadPdfExport = () => import('@/lib/pdf-export');
