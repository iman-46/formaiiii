export type AppPlatformRuntime = 'pwa-standalone' | 'mobile-web' | 'desktop-web';

export function isStandaloneMode(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: minimal-ui)').matches ||
    nav.standalone === true
  );
}

export function isIOSDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator.userAgent.toLowerCase();
  return /iphone|ipad|ipod/.test(ua);
}

export function isAndroidDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator.userAgent.toLowerCase();
  return /android/.test(ua);
}

export function isMobileViewport(): boolean {
  if (typeof window === 'undefined') return false;
  return isAndroidDevice() || isIOSDevice() || window.innerWidth < 768;
}

export function getPlatformRuntime(): AppPlatformRuntime {
  if (isStandaloneMode()) return 'pwa-standalone';
  if (isMobileViewport()) return 'mobile-web';
  return 'desktop-web';
}

export function canUseNativeShare(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function';
}
