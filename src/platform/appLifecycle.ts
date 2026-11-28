/**
 * App lifecycle hooks (visibility/resume) abstracted cleanly so future native
 * wrappers (e.g., Capacitor App.addListener('appStateChange')) can plug in.
 */
export function subscribeAppResume(callback: () => void, minIntervalMs = 5000): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => undefined;
  }

  let lastFired = 0;
  const trigger = () => {
    const now = Date.now();
    if (now - lastFired < minIntervalMs) return;
    lastFired = now;
    callback();
  };

  const handleVisibility = () => {
    if (document.visibilityState === 'visible') {
      trigger();
    }
  };

  const handleFocus = () => {
    trigger();
  };

  document.addEventListener('visibilitychange', handleVisibility);
  window.addEventListener('focus', handleFocus);

  return () => {
    document.removeEventListener('visibilitychange', handleVisibility);
    window.removeEventListener('focus', handleFocus);
  };
}
