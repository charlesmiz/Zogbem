'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

export interface ServiceWorkerState {
  supported: boolean;
  registered: boolean;
  updateAvailable: boolean;
  registration: ServiceWorkerRegistration | null;
  applyUpdate: () => void;
}

export function useServiceWorker(): ServiceWorkerState {
  const [supported, setSupported] = useState(false);
  const [registered, setRegistered] = useState(false);
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [registration, setRegistration] =
    useState<ServiceWorkerRegistration | null>(null);
  const waitingWorkerRef = useRef<ServiceWorker | null>(null);
  const reloadingRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
      return;
    }
    setSupported(true);

    let cancelled = false;

    const handleControllerChange = () => {
      if (reloadingRef.current) return;
      reloadingRef.current = true;
      window.location.reload();
    };

    navigator.serviceWorker.addEventListener(
      'controllerchange',
      handleControllerChange
    );

    const registerSw = async () => {
      try {
        const reg = await navigator.serviceWorker.register('/sw.js', {
          scope: '/',
          updateViaCache: 'none',
        });

        if (cancelled) return;
        setRegistration(reg);
        setRegistered(true);

        if (reg.waiting && navigator.serviceWorker.controller) {
          waitingWorkerRef.current = reg.waiting;
          setUpdateAvailable(true);
        }

        reg.addEventListener('updatefound', () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (
              installing.state === 'installed' &&
              navigator.serviceWorker.controller
            ) {
              waitingWorkerRef.current = reg.waiting ?? installing;
              if (!cancelled) {
                setUpdateAvailable(true);
              }
            }
          });
        });

        // Periodically check for updates while open (non-disruptive)
        const updateTimer = window.setInterval(() => {
          if (document.visibilityState === 'visible') {
            void reg.update().catch(() => undefined);
          }
        }, 30 * 60_000);

        return () => window.clearInterval(updateTimer);
      } catch {
        // Non-fatal: app functions normally even if SW registration fails
        return undefined;
      }
    };

    let cleanupTimer: (() => void) | undefined;
    void registerSw().then((cleanup) => {
      cleanupTimer = cleanup;
    });

    return () => {
      cancelled = true;
      cleanupTimer?.();
      navigator.serviceWorker.removeEventListener(
        'controllerchange',
        handleControllerChange
      );
    };
  }, []);

  const applyUpdate = useCallback(() => {
    const waiting = waitingWorkerRef.current ?? registration?.waiting ?? null;
    if (waiting) {
      waiting.postMessage({ type: 'SKIP_WAITING' });
    } else {
      window.location.reload();
    }
  }, [registration]);

  return {
    supported,
    registered,
    updateAvailable,
    registration,
    applyUpdate,
  };
}
