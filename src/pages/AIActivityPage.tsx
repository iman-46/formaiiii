import { Link } from 'react-router-dom';
import {
  Cpu,
  Cloud,
  ArrowLeftRight,
  Activity,
  Download,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import { AIStatusBadge } from '../components/ai/AIStatusBadge';
import { formatBytes } from '../services/documentService';

export default function AIActivityPage() {
  const {
    preferences,
    deviceModelState,
    offlineModelState,
    remoteConfig,
    aiLogs,
  } = useApp();

  const localCount = aiLogs.filter((l) => l.inferenceSource === 'on_device').length;
  const cloudCount = aiLogs.filter((l) => l.inferenceSource === 'in_cloud').length;
  const fallbackCount = aiLogs.filter((l) => l.usedFallback).length;
  const errorCount = aiLogs.filter((l) => l.status === 'error').length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight">
            Hybrid AI Transparency
          </h1>
          <p className="text-sm text-[var(--text-secondary)] mt-1">
            Live verification of on-device Transformers.js inference vs. Firebase AI Logic cloud execution.
          </p>
        </div>

        <Link
          to="/settings#offline-ai"
          className="w-full sm:w-auto min-h-[42px] inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg btn-primary text-xs font-semibold whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          Manage Offline AI Model
        </Link>
      </div>

      <AIStatusBadge />

      {/* Runtime Environment & Model Status */}
      <div className="grid md:grid-cols-2 gap-5">
        <div className="rounded-2xl surface-sheet p-5 sm:p-6 space-y-4">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-[var(--border-hairline)]">
            <h2 className="font-display text-sm font-bold flex items-center gap-2">
              <Cpu className="w-4 h-4 text-[var(--status-success-text)] shrink-0" />
              On-Device Offline AI (Transformers.js)
            </h2>
            <span className="font-mono text-xs uppercase text-[var(--text-muted)] shrink-0">
              {offlineModelState.verified ? 'READY' : offlineModelState.status}
            </span>
          </div>

          <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5 text-xs">
            <dt className="text-[var(--text-muted)]">Model ID</dt>
            <dd className="font-mono text-right truncate">{offlineModelState.modelId}</dd>
            <dt className="text-[var(--text-muted)]">Compute Backend</dt>
            <dd className="font-mono text-right uppercase truncate">
              {offlineModelState.backend !== 'none'
                ? offlineModelState.backend
                : offlineModelState.webGpuAvailable
                  ? 'WebGPU Ready'
                  : 'WASM CPU'}
            </dd>
            <dt className="text-[var(--text-muted)]">Cached Storage</dt>
            <dd className="font-mono text-right tabular-nums">
              {offlineModelState.verified
                ? `${formatBytes(offlineModelState.downloadedBytes)} (${offlineModelState.cachedFilesCount} files)`
                : 'Not downloaded'}
            </dd>
            <dt className="text-[var(--text-muted)]">Prefer Local Online</dt>
            <dd className="text-right font-semibold">
              {preferences.preferLocalWhenConnected ? 'Yes' : 'No (Cloud primary)'}
            </dd>
            <dt className="text-[var(--text-muted)]">Chrome Prompt API</dt>
            <dd className="text-right font-mono">
              {deviceModelState.promptApiDetected ? 'Detected' : 'Not detected'}
            </dd>
          </dl>

          {offlineModelState.errorMessage && (
            <p className="text-xs text-[var(--status-warning-text)] bg-[var(--status-warning-bg)] border border-[var(--status-warning-border)] rounded-xl p-3.5 leading-relaxed">
              {offlineModelState.errorMessage}
            </p>
          )}
        </div>

        <div className="rounded-2xl surface-sheet p-5 sm:p-6 space-y-4">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-[var(--border-hairline)]">
            <h2 className="font-display text-sm font-bold flex items-center gap-2">
              <Cloud className="w-4 h-4 text-[var(--accent-gold-ink)] shrink-0" />
              Cloud Engine (Firebase AI Logic)
            </h2>
            <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--status-success-text)] shrink-0">
              <CheckCircle2 className="w-3.5 h-3.5" /> Configured
            </span>
          </div>

          <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5 text-xs">
            <dt className="text-[var(--text-muted)]">Active Cloud Model</dt>
            <dd className="font-mono text-right truncate">{remoteConfig.cloudModelId}</dd>
            <dt className="text-[var(--text-muted)]">Config Source</dt>
            <dd className="font-mono text-right truncate">{remoteConfig.source}</dd>
            <dt className="text-[var(--text-muted)]">Max Input Characters</dt>
            <dd className="font-mono text-right tabular-nums">
              {remoteConfig.maxInputChars.toLocaleString()}
            </dd>
            <dt className="text-[var(--text-muted)]">Max Output Tokens</dt>
            <dd className="font-mono text-right tabular-nums">
              {remoteConfig.maxOutputTokens.toLocaleString()}
            </dd>
          </dl>
        </div>
      </div>

      {/* Unified Recorded Metrics Strip */}
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--border-hairline)] grid grid-cols-2 lg:grid-cols-4 gap-px overflow-hidden">
        <div className="bg-[var(--bg-surface)] p-4 sm:p-5">
          <div className="flex items-center gap-2 text-xs text-[var(--status-success-text)] font-medium">
            <Cpu className="w-4 h-4 shrink-0" />
            <span>Local Inferences</span>
          </div>
          <p className="font-mono text-xl sm:text-2xl font-semibold tabular-nums mt-1.5">{localCount}</p>
        </div>

        <div className="bg-[var(--bg-surface)] p-4 sm:p-5">
          <div className="flex items-center gap-2 text-xs text-[var(--accent-gold-ink)] font-medium">
            <Cloud className="w-4 h-4 shrink-0" />
            <span>Cloud Inferences</span>
          </div>
          <p className="font-mono text-xl sm:text-2xl font-semibold tabular-nums mt-1.5">{cloudCount}</p>
        </div>

        <div className="bg-[var(--bg-surface)] p-4 sm:p-5">
          <div className="flex items-center gap-2 text-xs text-[var(--status-warning-text)] font-medium">
            <ArrowLeftRight className="w-4 h-4 shrink-0" />
            <span>Automatic Fallbacks</span>
          </div>
          <p className="font-mono text-xl sm:text-2xl font-semibold tabular-nums mt-1.5">{fallbackCount}</p>
        </div>

        <div className="bg-[var(--bg-surface)] p-4 sm:p-5">
          <div className="flex items-center gap-2 text-xs text-[var(--status-danger-text)] font-medium">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>Failed Operations</span>
          </div>
          <p className="font-mono text-xl sm:text-2xl font-semibold tabular-nums mt-1.5">{errorCount}</p>
        </div>
      </div>

      {/* Recorded Event Log */}
      <section className="rounded-2xl surface-sheet p-5 sm:p-6">
        <h2 className="font-display text-base font-bold mb-4">Recorded AI Operations</h2>

        {aiLogs.length === 0 ? (
          <div className="py-10 sm:py-12 text-center border border-dashed border-[var(--border-hairline)] rounded-xl px-4">
            <Activity className="w-8 h-8 text-[var(--text-muted)] mx-auto mb-3" />
            <p className="text-sm font-semibold mb-1">No recorded AI operations yet</p>
            <p className="text-xs text-[var(--text-muted)] max-w-md mx-auto leading-relaxed">
              Every real call to Firebase AI Logic records its requested mode, actual{' '}
              <span className="font-mono">inferenceSource</span>, fallback status, model ID, and latency here.
            </p>
          </div>
        ) : (
          <>
            {/* Mobile Card List */}
            <div className="sm:hidden divide-y divide-[var(--border-hairline)]">
              {aiLogs.map((log) => (
                <div key={log.id} className="py-3.5 first:pt-0 last:pb-0 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold capitalize">
                      {log.operation.replace('_', ' ')}
                    </span>
                    <span className="font-mono text-[11px] font-semibold">
                      {log.inferenceSource === 'on_device' ? (
                        <span className="text-[var(--status-success-text)]">ON_DEVICE</span>
                      ) : log.inferenceSource === 'error' ? (
                        <span className="text-[var(--status-danger-text)]">ERROR</span>
                      ) : (
                        <span className="text-[var(--accent-gold-ink)]">IN_CLOUD</span>
                      )}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--text-secondary)] truncate">
                    {log.docTitle || 'Workspace'}
                  </p>
                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-[var(--text-muted)]">
                    <span className="truncate">
                      {log.modelId} · {log.usedFallback ? 'Fallback' : 'Direct'}
                    </span>
                    <span className="tabular-nums shrink-0">{log.latencyMs} ms</span>
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop Table */}
            <div className="hidden sm:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-hairline)] text-[var(--text-muted)]">
                    <th className="py-2.5 pr-4 font-medium">Operation</th>
                    <th className="py-2.5 pr-4 font-medium">Document</th>
                    <th className="py-2.5 pr-4 font-medium">Requested Mode</th>
                    <th className="py-2.5 pr-4 font-medium">Actual Source</th>
                    <th className="py-2.5 pr-4 font-medium">Fallback</th>
                    <th className="py-2.5 pr-4 font-medium">Model</th>
                    <th className="py-2.5 text-right font-medium">Latency</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)]">
                  {aiLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-[var(--bg-canvas)]/70 transition-settle">
                      <td className="py-3 pr-4 font-medium capitalize">
                        {log.operation.replace('_', ' ')}
                      </td>
                      <td className="py-3 pr-4 text-[var(--text-secondary)] truncate max-w-[200px]">
                        {log.docTitle || 'Workspace'}
                      </td>
                      <td className="py-3 pr-4 font-mono text-[var(--text-muted)]">
                        {log.requestedMode}
                      </td>
                      <td className="py-3 pr-4 font-mono font-semibold">
                        {log.inferenceSource === 'on_device' ? (
                          <span className="text-[var(--status-success-text)]">ON_DEVICE</span>
                        ) : log.inferenceSource === 'error' ? (
                          <span className="text-[var(--status-danger-text)]">ERROR</span>
                        ) : (
                          <span className="text-[var(--accent-gold-ink)]">IN_CLOUD</span>
                        )}
                      </td>
                      <td className="py-3 pr-4 text-[var(--text-secondary)]">
                        {log.usedFallback ? 'Yes (Fallback)' : 'Direct'}
                      </td>
                      <td className="py-3 pr-4 font-mono text-[var(--text-muted)]">{log.modelId}</td>
                      <td className="py-3 text-right font-mono tabular-nums text-[var(--text-muted)]">
                        {log.latencyMs} ms
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
