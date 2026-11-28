import { useCallback, useEffect, useRef, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { isIOSDevice, isStandaloneMode } from './capabilities';
import { subscribeAppResume } from './appLifecycle';
import { subscribeOnlineStatus } from './network';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState<boolean>(isStandaloneMode);
  const [isIOS, setIsIOS] = useState<boolean>(isIOSDevice);

  useEffect(() => {
    setIsInstalled(isStandaloneMode());
    setIsIOS(isIOSDevice());

    const mediaQuery = window.matchMedia('(display-mode: standalone)');
    const handleDisplayModeChange = () => setIsInstalled(isStandaloneMode());

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    mediaQuery.addEventListener?.('change', handleDisplayModeChange);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
      mediaQuery.removeEventListener?.('change', handleDisplayModeChange);
    };
  }, []);

  const install = useCallback(async (): Promise<boolean> => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
      return true;
    }
    return false;
  }, [deferredPrompt]);

  return {
    isInstallable: Boolean(deferredPrompt) && !isInstalled,
    isInstalled,
    isIOS,
    install,
  };
}

export function usePWAUpdate() {
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const [updating, setUpdating] = useState(false);
  const [checking, setChecking] = useState(false);
  const [lastCheckedAt, setLastCheckedAt] = useState<string | null>(null);

  const {
    needRefresh: [needRefresh, setNeedRefresh],
    offlineReady: [offlineReady, setOfflineReady],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_swUrl, registration) {
      if (registration) {
        registrationRef.current = registration;
      }
    },
    onRegisterError(error) {
      console.warn('Service worker registration notice:', error);
    },
  });

  const checkForUpdates = useCallback(async (): Promise<'update-found' | 'up-to-date' | 'unavailable'> => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return 'unavailable';
    }

    setChecking(true);
    try {
      const reg =
        registrationRef.current ??
        (await navigator.serviceWorker.getRegistration()) ??
        null;

      if (!reg) {
        return 'unavailable';
      }

      registrationRef.current = reg;
      await reg.update();
      setLastCheckedAt(new Date().toISOString());

      if (reg.waiting || reg.installing) {
        setNeedRefresh(true);
        return 'update-found';
      }
      return needRefresh ? 'update-found' : 'up-to-date';
    } catch {
      return 'unavailable';
    } finally {
      setChecking(false);
    }
  }, [needRefresh, setNeedRefresh]);

  useEffect(() => {
    // Poll every 15 minutes while open, on reconnect, and when returning to the app
    const interval = window.setInterval(() => {
      if (navigator.onLine) {
        void checkForUpdates();
      }
    }, 15 * 60 * 1000);

    const unsubResume = subscribeAppResume(() => {
      if (navigator.onLine) {
        void checkForUpdates();
      }
    }, 15000);

    const unsubOnline = subscribeOnlineStatus((online) => {
      if (online) {
        void checkForUpdates();
      }
    });

    return () => {
      window.clearInterval(interval);
      unsubResume();
      unsubOnline();
    };
  }, [checkForUpdates]);

  const applyUpdate = useCallback(async () => {
    setUpdating(true);
    try {
      await updateServiceWorker(true);
    } finally {
      setUpdating(false);
    }
  }, [updateServiceWorker]);

  const dismissUpdate = useCallback(() => {
    setNeedRefresh(false);
  }, [setNeedRefresh]);

  const dismissOfflineReady = useCallback(() => {
    setOfflineReady(false);
  }, [setOfflineReady]);

  return {
    needRefresh,
    offlineReady,
    updating,
    checking,
    lastCheckedAt,
    checkForUpdates,
    applyUpdate,
    dismissUpdate,
    dismissOfflineReady,
  };
}
