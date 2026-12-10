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
    const reloadFlagKey = `quantis_sw_migrated_${CLIENT_BUILD_ID}`;
    const triggerControlledReload = () => {
      if (!sessionStorage.getItem(reloadFlagKey)) {
        sessionStorage.setItem(reloadFlagKey, '1');
        window.location.reload();
        return true;
      }
      return false;
    };

    if (foundStaleCache) {
      await Promise.all(registrations.map((reg) => reg.unregister().catch(() => false)));
      if (triggerControlledReload()) return;
    }

    if (window.location.protocol === 'https:') {
      navigator.serviceWorker.addEventListener('message', (event) => {
        if (
          event.data &&
          event.data.type === 'QUANTIS_BUILD_UPDATED' &&
          typeof event.data.buildId === 'string' &&
          event.data.buildId !== CLIENT_BUILD_ID
        ) {
          void caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k)))).finally(() => {
            triggerControlledReload();
          });
        }
      });

      const reg = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
      void reg.update().catch(() => {});
    }

    if (CLIENT_BUILD_ID !== 'dev-local') {
      const resp = await fetch(`/build-info.json?t=${Date.now()}`, { cache: 'no-store' }).catch(() => null);
      if (resp && resp.ok) {
        const info = (await resp.json().catch(() => null)) as { buildId?: string } | null;
        if (info?.buildId && info.buildId !== CLIENT_BUILD_ID) {
          if ('caches' in window) {
            const keys = await caches.keys();
            await Promise.all(keys.map((k) => caches.delete(k)));
          }
          triggerControlledReload();
        }
      }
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
