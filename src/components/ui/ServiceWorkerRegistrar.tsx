'use client';

import { useEffect } from 'react';

/** Registers /sw.js in production only. The worker caches static shell assets, never API/socket/media. */
export function ServiceWorkerRegistrar() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production') return;
    if (!('serviceWorker' in navigator)) return;
    const onLoad = () => { navigator.serviceWorker.register('/sw.js').catch(() => { /* optional enhancement */ }); };
    if (document.readyState === 'complete') onLoad();
    else window.addEventListener('load', onLoad, { once: true });
    return () => window.removeEventListener('load', onLoad);
  }, []);
  return null;
}
