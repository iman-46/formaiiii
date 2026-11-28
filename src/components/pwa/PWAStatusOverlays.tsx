import React from 'react';
import {
  RefreshCw,
  WifiOff,
  CloudUpload,
  AlertTriangle,
  X,
  CheckCircle2,
} from 'lucide-react';
import { usePWAUpdate } from '../../platform/pwa';
import { useApp } from '../../contexts/AppContext';

export const PWAStatusOverlays: React.FC = () => {
  const {
    needRefresh,
    offlineReady,
    updating,
    applyUpdate,
    dismissUpdate,
    dismissOfflineReady,
  } = usePWAUpdate();

  const {
    isOnline,
    syncQueue,
    isSyncingQueue,
    retrySyncQueue,
    dismissSyncQueueItem,
  } = useApp();

  const pendingCount = syncQueue.filter((item) => item.status === 'pending').length;
  const failedItems = syncQueue.filter((item) => item.status === 'failed');
  const failedCount = failedItems.length;

  const hasVisibleOverlay =
    needRefresh || offlineReady || !isOnline || pendingCount > 0 || failedCount > 0;

  if (!hasVisibleOverlay) return null;

  return (
    <div
      className="fixed bottom-[calc(4.25rem+env(safe-area-inset-bottom,0px))] lg:bottom-5 left-3 right-3 sm:left-auto sm:right-5 sm:w-[376px] z-50 flex flex-col gap-2.5 pointer-events-none"
      aria-live="polite"
    >
      {/* Safe App Update Prompt */}
      {needRefresh && (
        <div className="pointer-events-auto rounded-xl border border-[#D2AE75]/45 bg-[#123C35] dark:bg-[#18221F] text-[#F5F1E8] p-3.5 shadow-lg">
          <div className="flex items-start justify-between gap-2.5">
            <div className="flex items-start gap-2.5 min-w-0">
              <RefreshCw className="w-4 h-4 text-[#D2AE75] shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="font-display text-xs font-semibold text-[#F5F1E8]">
                  Update available
                </p>
                <p className="text-[11px] text-[#D4DDD3] leading-relaxed mt-0.5">
                  A newer version of FormWise AI is ready. Reload safely to apply updates.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={dismissUpdate}
              aria-label="Dismiss update notification"
              className="min-w-[28px] min-h-[28px] flex items-center justify-center rounded-md text-[#A8B9A9] hover:text-[#F5F1E8]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="mt-3 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={dismissUpdate}
              className="min-h-[34px] px-3 py-1 rounded-lg text-[11px] font-medium text-[#D4DDD3] hover:bg-[#F5F1E8]/10 transition-settle"
            >
              Later
            </button>
            <button
              type="button"
              disabled={updating}
              onClick={() => void applyUpdate()}
              className="min-h-[34px] inline-flex items-center gap-1.5 px-3.5 py-1 rounded-lg bg-[#D2AE75] hover:bg-[#DEC08F] text-[#122420] text-[11px] font-semibold transition-settle disabled:opacity-60"
            >
              <RefreshCw className={`w-3 h-3 ${updating ? 'animate-spin' : ''}`} />
              {updating ? 'Updating...' : 'Update & Reload'}
            </button>
          </div>
        </div>
      )}

      {/* Offline Ready One-Time Confirmation */}
      {offlineReady && !needRefresh && isOnline && (
        <div className="pointer-events-auto rounded-xl border border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success-text)] px-3.5 py-2.5 shadow-md flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span className="truncate">FormWise AI is ready for offline access.</span>
          </div>
          <button
            type="button"
            onClick={dismissOfflineReady}
            aria-label="Dismiss offline ready message"
            className="min-w-[28px] min-h-[28px] flex items-center justify-center rounded-md opacity-80 hover:opacity-100"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Failed Sync Banner */}
      {failedCount > 0 && (
        <div className="pointer-events-auto rounded-xl border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger-text)] p-3 shadow-md text-xs space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="font-semibold">
                  {failedCount} queued {failedCount === 1 ? 'change' : 'changes'} failed to sync
                </p>
                <p className="text-[11px] opacity-90 truncate mt-0.5">
                  {failedItems[0]?.lastError || 'Check connection and retry sync.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => dismissSyncQueueItem(failedItems[0].id)}
              aria-label="Dismiss failed sync item"
              className="min-w-[28px] min-h-[28px] flex items-center justify-center rounded-md opacity-80 hover:opacity-100"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              disabled={!isOnline || isSyncingQueue}
              onClick={() => void retrySyncQueue()}
              className="min-h-[32px] px-3 py-1 rounded-lg bg-[var(--status-danger-text)] text-white text-[11px] font-semibold disabled:opacity-50"
            >
              {isSyncingQueue ? 'Retrying...' : 'Retry Sync'}
            </button>
          </div>
        </div>
      )}

      {/* Offline / Pending Sync Indicator */}
      {(!isOnline || pendingCount > 0) && (
        <div className="pointer-events-auto rounded-xl border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning-text)] px-3.5 py-2.5 shadow-md flex items-center justify-between gap-2.5 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            {!isOnline ? (
              <WifiOff className="w-4 h-4 shrink-0" />
            ) : (
              <CloudUpload className={`w-4 h-4 shrink-0 ${isSyncingQueue ? 'animate-pulse' : ''}`} />
            )}
            <span className="truncate font-medium">
              {!isOnline
                ? pendingCount > 0
                  ? `Offline — ${pendingCount} ${pendingCount === 1 ? 'change' : 'changes'} queued`
                  : 'Offline mode — cached workspace active'
                : isSyncingQueue
                  ? `Syncing ${pendingCount} queued ${pendingCount === 1 ? 'change' : 'changes'}...`
                  : `${pendingCount} ${pendingCount === 1 ? 'change' : 'changes'} waiting to sync`}
            </span>
          </div>
          {isOnline && pendingCount > 0 && !isSyncingQueue && (
            <button
              type="button"
              onClick={() => void retrySyncQueue()}
              className="px-2.5 py-1 rounded-md border border-[var(--status-warning-border)] text-[11px] font-semibold shrink-0"
            >
              Sync
            </button>
          )}
        </div>
      )}
    </div>
  );
};
