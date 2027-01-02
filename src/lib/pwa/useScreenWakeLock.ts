'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

export interface WakeLockSentinelLike {
  released: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: 'release', listener: () => void) => void;
  removeEventListener?: (type: 'release', listener: () => void) => void;
}

export interface WakeLockNavigatorLike {
  wakeLock?: {
    request: (type: 'screen') => Promise<WakeLockSentinelLike>;
  };
}

export type ScreenWakeLockStatus =
  | 'inactive'
  | 'active'
  | 'unsupported'
  | 'blocked';

export interface ScreenWakeLockState {
  supported: boolean;
  active: boolean;
  status: ScreenWakeLockStatus;
  error: string | null;
}

/**
 * Pure controller helper enabling deterministic unit testing of Screen Wake Lock
 * acquisition, release, visibility re-acquisition, and unsupported-browser fallback.
 */
export function createScreenWakeLockController(options: {
  nav: WakeLockNavigatorLike | null | undefined;
  getVisibilityState: () => DocumentVisibilityState;
  onStatusChange?: (state: ScreenWakeLockState) => void;
}) {
  let sentinel: WakeLockSentinelLike | null = null;
  let enabled = false;
  const supported = Boolean(
    options.nav?.wakeLock && typeof options.nav.wakeLock.request === 'function'
  );

  let state: ScreenWakeLockState = {
    supported,
    active: false,
    status: supported ? 'inactive' : 'unsupported',
    error: null,
  };

  const emit = (next: ScreenWakeLockState) => {
    state = next;
    options.onStatusChange?.(next);
  };

  const handleSentinelRelease = () => {
    sentinel = null;
    if (!supported) {
      emit({
        supported: false,
        active: false,
        status: 'unsupported',
        error: null,
      });
      return;
    }
    emit({
      supported: true,
      active: false,
      status: 'inactive',
      error: null,
    });
  };

  const release = async (): Promise<void> => {
    const current = sentinel;
    sentinel = null;
    if (current && !current.released) {
      try {
        current.removeEventListener?.('release', handleSentinelRelease);
        await current.release();
      } catch {
        // Ignore browser release errors
      }
    }
    emit({
      supported,
      active: false,
      status: supported ? 'inactive' : 'unsupported',
      error: null,
    });
  };

  const request = async (): Promise<boolean> => {
    if (!supported || !options.nav?.wakeLock) {
      emit({
        supported: false,
        active: false,
        status: 'unsupported',
        error: null,
      });
      return false;
    }

    if (!enabled || options.getVisibilityState() !== 'visible') {
      return false;
    }

    if (sentinel && !sentinel.released) {
      return true;
    }

    try {
      const nextSentinel = await options.nav.wakeLock.request('screen');
      if (!enabled) {
        await nextSentinel.release().catch(() => undefined);
        return false;
      }
      sentinel = nextSentinel;
      sentinel.addEventListener?.('release', handleSentinelRelease);
      emit({
        supported: true,
        active: true,
        status: 'active',
        error: null,
      });
      return true;
    } catch (err) {
      sentinel = null;
      const message =
        err instanceof Error
          ? err.message
          : 'Screen wake lock was blocked by the browser or power-saver mode.';
      emit({
        supported: true,
        active: false,
        status: 'blocked',
        error: message,
      });
      return false;
    }
  };

  const setEnabled = async (nextEnabled: boolean): Promise<void> => {
    enabled = nextEnabled;
    if (enabled) {
      await request();
    } else {
      await release();
    }
  };

  const handleVisibilityChange = async (): Promise<void> => {
    if (!enabled) return;
    if (options.getVisibilityState() === 'visible') {
      await request();
    } else {
      await release();
    }
  };

  return {
    getState: () => state,
    setEnabled,
    handleVisibilityChange,
    release,
  };
}

/**
 * Acquires Screen Wake Lock ONLY while `enabled` is true (approved rider in Free
 * mode) and the page is visible. Automatically releases when switching away from
 * Free, unmounting, or signing out, and re-acquires when returning to foreground.
 */
export function useScreenWakeLock(enabled: boolean): ScreenWakeLockState {
  const [state, setState] = useState<ScreenWakeLockState>({
    supported: false,
    active: false,
    status: 'inactive',
    error: null,
  });

  const controllerRef = useRef<ReturnType<
    typeof createScreenWakeLockController
  > | null>(null);

  const ensureController = useCallback(() => {
    if (!controllerRef.current && typeof navigator !== 'undefined') {
      controllerRef.current = createScreenWakeLockController({
        nav: navigator as unknown as WakeLockNavigatorLike,
        getVisibilityState: () =>
          typeof document !== 'undefined' ? document.visibilityState : 'hidden',
        onStatusChange: (next) => setState(next),
      });
    }
    return controllerRef.current;
  }, []);

  useEffect(() => {
    const controller = ensureController();
    if (!controller) return;

    setState(controller.getState());
    void controller.setEnabled(enabled);

    const onVisibilityChange = () => {
      void controller.handleVisibilityChange();
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      void controller.release();
    };
  }, [enabled, ensureController]);

  return state;
}
