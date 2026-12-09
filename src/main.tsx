import React from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './App.tsx';
import { CLIENT_BUILD_ID, SW_CACHE_NAME, SW_META_CACHE_NAME } from './lib/buildInfo.ts';

console.info('[QUANTIS] buildId:', CLIENT_BUILD_ID);

async function syncServiceWorkerAndPurgeStaleCaches() {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;

  try {
    let foundStaleCache = false;
    if ('caches' in window) {
      const cacheKeys = await caches.keys();
      const staleKeys = cacheKeys.filter(
        (key) => key !== SW_CACHE_NAME && key !== SW_META_CACHE_NAME
      );
      if (staleKeys.length > 0) {
        foundStaleCache = true;
        await Promise.all(cacheKeys.map((key) => caches.delete(key)));
      }
    }

    const registrations = await navigator.serviceWorker.getRegistrations();
    const reloadFlagKey = 'quantis_sw_migrated_v3';

    if (foundStaleCache) {
      await Promise.all(registrations.map((reg) => reg.unregister().catch(() => false)));
      if (!sessionStorage.getItem(reloadFlagKey)) {
        sessionStorage.setItem(reloadFlagKey, '1');
        window.location.reload();
        return;
      }
    }

    if (window.location.protocol === 'https:') {
      const reg = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
      void reg.update().catch(() => {});
    }
  } catch {
    // Non-fatal in private browsing or restricted contexts
  }
}

void syncServiceWorkerAndPurgeStaleCaches();

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}
