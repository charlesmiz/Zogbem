'use client';

import { useCallback, useEffect, useState } from 'react';

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export interface UsePWAInstallState {
  canPromptInstall: boolean;
  isInstalled: boolean;
  isIos: boolean;
  isInstallSupported: boolean;
  promptOutcome: 'accepted' | 'dismissed' | null;
  triggerInstall: () => Promise<'accepted' | 'dismissed' | 'ios-guide' | 'unavailable'>;
}

export function isStandaloneDisplayMode(): boolean {
  if (typeof window === 'undefined') return false;
  const mediaMatch = window.matchMedia?.('(display-mode: standalone)')?.matches;
  const iosStandalone = Boolean(
    (window.navigator as Navigator & { standalone?: boolean }).standalone
  );
  return Boolean(mediaMatch || iosStandalone);
}

export function detectIosMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIosUa = /iphone|ipad|ipod/i.test(ua);
  const isTouchMac =
    /macintosh/i.test(ua) &&
    typeof navigator.maxTouchPoints === 'number' &&
    navigator.maxTouchPoints > 1;
  return isIosUa || isTouchMac;
}

export function usePWAInstall(): UsePWAInstallState {
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIos, setIsIos] = useState(false);
  const [promptOutcome, setPromptOutcome] = useState<
    'accepted' | 'dismissed' | null
  >(null);

  useEffect(() => {
    setIsInstalled(isStandaloneDisplayMode());
    setIsIos(detectIosMobileDevice());

    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setDeferredPrompt(event as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
      setPromptOutcome('accepted');
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      window.removeEventListener(
        'beforeinstallprompt',
        handleBeforeInstallPrompt
      );
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  const triggerInstall = useCallback(async () => {
    if (isInstalled) return 'unavailable' as const;

    if (deferredPrompt) {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      setPromptOutcome(choice.outcome);
      setDeferredPrompt(null);
      if (choice.outcome === 'accepted') {
        setIsInstalled(true);
      }
      return choice.outcome;
    }

    if (isIos) {
      return 'ios-guide' as const;
    }

    return 'unavailable' as const;
  }, [deferredPrompt, isInstalled, isIos]);

  return {
    canPromptInstall: Boolean(deferredPrompt) && !isInstalled,
    isInstalled,
    isIos,
    isInstallSupported: (Boolean(deferredPrompt) || isIos) && !isInstalled,
    promptOutcome,
    triggerInstall,
  };
}
