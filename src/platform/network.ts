import { useEffect, useState } from 'react';

export function getIsOnline(): boolean {
  return typeof navigator !== 'undefined' ? navigator.onLine : true;
}

export function subscribeOnlineStatus(callback: (online: boolean) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;

  const handleOnline = () => callback(true);
  const handleOffline = () => callback(false);

  window.addEventListener('online', handleOnline);
  window.addEventListener('offline', handleOffline);

  return () => {
    window.removeEventListener('online', handleOnline);
    window.removeEventListener('offline', handleOffline);
  };
}

export function useOnlineStatus(): boolean {
  const [isOnline, setIsOnline] = useState<boolean>(getIsOnline);

  useEffect(() => {
    setIsOnline(getIsOnline());
    return subscribeOnlineStatus(setIsOnline);
  }, []);

  return isOnline;
}
