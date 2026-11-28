import { useState } from 'react';
import {
  Cpu,
  Download,
  Trash2,
  HardDrive,
  CheckCircle2,
  AlertTriangle,
  ShieldCheck,
  Loader2,
  Zap,
  RefreshCw,
} from 'lucide-react';
import { useApp } from '../../contexts/AppContext';
import {
  ESTIMATED_MODEL_SIZE_BYTES,
  OFFLINE_MODEL_ID,
  RECOMMENDED_FREE_BYTES,
} from '../../services/localAiEngine';
import { formatBytes } from '../../services/documentService';

export function OfflineModelManagerCard() {
  const {
    isOnline,
    offlineModelState,
    preferences,
    updatePreferences,
    downloadOfflineModel,
    removeOfflineModel,
    releaseOfflineModelMemory,
    refreshOfflineModel,
  } = useApp();

  const [preferredBackend, setPreferredBackend] = useState<'auto' | 'webgpu' | 'wasm'>('auto');
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const isDownloading =
    offlineModelState.status === 'downloading' || offlineModelState.status === 'verifying';
  const isReady = offlineModelState.verified && offlineModelState.status === 'ready';

  const handleDownload = async () => {
    setActionError(null);
    setActionNotice(null);
    try {
      const result = await downloadOfflineModel(preferredBackend);
      if (result.verified) {
        setActionNotice(
          `Verified ${OFFLINE_MODEL_ID} (${result.cachedFilesCount} cached files) on ${result.backend.toUpperCase()}. Ready for offline use.`
        );
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Download failed.');
    }
  };

  const handleDelete = async () => {
    setActionError(null);
    setActionNotice(null);
    await removeOfflineModel();
    setConfirmDelete(false);
    setActionNotice('Offline AI model weights and runtime caches deleted from this browser.');
  };

  const handleUnload = async () => {
    await releaseOfflineModelMemory();
    setActionNotice('Released model tensors from active memory while keeping cached files.');
  };

  const pct = Math.round(offlineModelState.downloadProgress * 100);
  const storage = offlineModelState.storage;

  return (
    <section
      id="offline-ai"
      className="rounded-2xl surface-sheet p-5 sm:p-7 space-y-5 scroll-mt-20"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 pb-3.5 border-b border-[var(--border-hairline)]">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Cpu className="w-4 h-4 text-[var(--accent-gold-ink)] shrink-0" />
            <h2 className="font-display text-base font-bold">
              Offline AI Model Manager (On-Device LLM)
            </h2>
          </div>
          <p className="text-xs text-[var(--text-muted)]">
            Download once while online to simplify documents and ask grounded questions with zero internet access.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isReady ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success-text)] text-[11px] font-mono font-semibold">
              <CheckCircle2 className="w-3.5 h-3.5" />
              OFFLINE READY ({offlineModelState.backend.toUpperCase()})
            </span>
          ) : isDownloading ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning-text)] text-[11px] font-mono font-semibold">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              {offlineModelState.status === 'verifying' ? 'VERIFYING' : `DOWNLOADING ${pct}%`}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] text-[11px] font-mono font-semibold">
              NOT DOWNLOADED
            </span>
          )}
        </div>
      </div>

      {/* Privacy Guarantee */}
      <div className="rounded-xl border border-[var(--status-success-border)] bg-[var(--status-success-bg)]/60 px-4 py-3 flex items-start gap-2.5 text-xs text-[var(--status-success-text)]">
        <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
        <div>
          <p className="font-semibold">Local AI — Your data stays on this device</p>
          <p className="opacity-90 mt-0.5 leading-relaxed">
            Runs <span className="font-mono">{OFFLINE_MODEL_ID}</span> (4-bit{' '}
            <span className="font-mono">q4</span>) directly inside a browser Web Worker using WebGPU with automatic WASM CPU fallback. No cloud proxy or external inference server is ever used.
          </p>
        </div>
      </div>

      {/* Model & Device Telemetry Grid */}
      <div className="grid sm:grid-cols-3 gap-3 text-xs">
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5 space-y-1">
          <p className="text-[var(--text-muted)]">Model &amp; Quantization</p>
          <p className="font-mono font-semibold text-[var(--text-primary)] truncate">
            Qwen2.5-0.5B-Instruct
          </p>
          <p className="text-[11px] text-[var(--text-muted)] font-mono">
            ONNX · dtype: {offlineModelState.dtype}
          </p>
        </div>

        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5 space-y-1">
          <p className="text-[var(--text-muted)] flex items-center gap-1">
            <Zap className="w-3 h-3 text-[var(--accent-gold-ink)]" /> Compute Acceleration
          </p>
          <p className="font-mono font-semibold text-[var(--text-primary)]">
            {offlineModelState.webGpuAvailable ? 'WebGPU + WASM Fallback' : 'WASM CPU Fallback'}
          </p>
          <p className="text-[11px] text-[var(--text-muted)]">
            {offlineModelState.loadedInMemory
              ? `Loaded in memory (${offlineModelState.backend.toUpperCase()})`
              : isReady
                ? 'Cached on disk (loads on demand)'
                : 'Not yet initialized'}
          </p>
        </div>

        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5 space-y-1">
          <p className="text-[var(--text-muted)] flex items-center gap-1">
            <HardDrive className="w-3 h-3 text-[var(--accent-ink)]" /> Storage Requirement
          </p>
          <p className="font-mono font-semibold text-[var(--text-primary)] tabular-nums">
            ~{formatBytes(isReady ? offlineModelState.downloadedBytes : ESTIMATED_MODEL_SIZE_BYTES)}
          </p>
          <p className="text-[11px] text-[var(--text-muted)] tabular-nums">
            {storage.supported
              ? `${formatBytes(storage.availableBytes)} free of ${formatBytes(storage.quotaBytes)}`
              : `~${Math.round(RECOMMENDED_FREE_BYTES / (1024 * 1024))} MB free recommended`}
          </p>
        </div>
      </div>

      {/* Low Storage Warning */}
      {storage.supported && !storage.sufficientForModel && !isReady && (
        <div className="rounded-xl border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] p-3.5 text-xs text-[var(--status-danger-text)] flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">Insufficient browser storage detected</p>
            <p className="mt-0.5 leading-relaxed">
              Only {formatBytes(storage.availableBytes)} is available, while{' '}
              {formatBytes(RECOMMENDED_FREE_BYTES)} is recommended for model weights and ONNX WASM runtime files. Clear unused site data before downloading.
            </p>
          </div>
        </div>
      )}

      {/* Download Progress Bar */}
      {isDownloading && (
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-[var(--text-primary)] truncate">
              {offlineModelState.generationProgressText ||
                (offlineModelState.currentFile
                  ? `Fetching ${offlineModelState.currentFile}`
                  : 'Downloading model files...')}
            </span>
            <span className="font-mono tabular-nums shrink-0 font-semibold">
              {pct}% ({formatBytes(offlineModelState.downloadedBytes)})
            </span>
          </div>
          <div className="w-full h-2 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
            <div
              className="h-full bg-[#123C35] dark:bg-[#D2AE75] transition-all duration-200"
              style={{ width: `${Math.max(2, pct)}%` }}
            />
          </div>
        </div>
      )}

      {(actionError || offlineModelState.errorMessage) && (
        <div className="rounded-xl border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] p-3.5 text-xs text-[var(--status-danger-text)] flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{actionError || offlineModelState.errorMessage}</span>
        </div>
      )}

      {actionNotice && (
        <div className="rounded-xl border border-[var(--status-success-border)] bg-[var(--status-success-bg)] p-3.5 text-xs text-[var(--status-success-text)] flex items-start gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{actionNotice}</span>
        </div>
      )}

      {/* Explicit Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-[var(--border-hairline)]">
        <div className="flex flex-wrap items-center gap-2.5">
          {!isReady && (
            <>
              <select
                aria-label="Compute backend preference"
                value={preferredBackend}
                disabled={isDownloading}
                onChange={(e) =>
                  setPreferredBackend(e.target.value as 'auto' | 'webgpu' | 'wasm')
                }
                className="min-h-[40px] px-3 py-1.5 text-xs rounded-lg input-luxe"
              >
                <option value="auto">Auto (WebGPU → WASM)</option>
                <option value="wasm">Force WASM CPU</option>
              </select>

              <button
                type="button"
                disabled={isDownloading || !isOnline}
                onClick={() => void handleDownload()}
                className="btn-primary min-h-[42px] inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold disabled:opacity-55 whitespace-nowrap"
              >
                {isDownloading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                {isDownloading
                  ? `Downloading (${pct}%)...`
                  : 'Download Offline AI Model'}
              </button>
            </>
          )}

          {isReady && (
            <>
              <button
                type="button"
                onClick={() => void refreshOfflineModel()}
                className="btn-secondary min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Verify Cache ({offlineModelState.cachedFilesCount} files)
              </button>

              {offlineModelState.loadedInMemory && (
                <button
                  type="button"
                  onClick={() => void handleUnload()}
                  className="btn-secondary min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium"
                >
                  Release Memory
                </button>
              )}

              {!confirmDelete ? (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[var(--status-danger-border)] text-[var(--status-danger-text)] hover:bg-[var(--status-danger-bg)] text-xs font-medium transition-settle"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Delete Model
                </button>
              ) : (
                <div className="inline-flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleDelete()}
                    className="min-h-[40px] px-3.5 py-2 rounded-lg bg-[#8F2D38] text-white text-xs font-semibold"
                  >
                    Confirm Delete
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="btn-secondary min-h-[40px] px-3 py-2 rounded-lg text-xs"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {!isOnline && !isReady && (
          <p className="text-[11px] text-[var(--status-warning-text)]">
            Reconnect to the internet to download the offline model.
          </p>
        )}
      </div>

      {/* Prefer Local AI Even When Connected */}
      <div className="pt-4 border-t border-[var(--border-hairline)]">
        <label className="flex items-start sm:items-center justify-between gap-4 cursor-pointer text-xs">
          <div>
            <p className="font-semibold text-[var(--text-primary)]">
              Prefer Local AI even when connected
            </p>
            <p className="text-[var(--text-muted)] mt-0.5 leading-relaxed">
              Route simplification and Ask Your Document Q&amp;A to your downloaded on-device model even when online, instead of using Cloud Gemini.
            </p>
          </div>
          <input
            type="checkbox"
            checked={Boolean(preferences.preferLocalWhenConnected)}
            onChange={(e) =>
              void updatePreferences({ preferLocalWhenConnected: e.target.checked })
            }
            className="w-5 h-5 mt-0.5 sm:mt-0 accent-[#123C35] dark:accent-[#D2AE75] shrink-0"
          />
        </label>
      </div>
    </section>
  );
}
