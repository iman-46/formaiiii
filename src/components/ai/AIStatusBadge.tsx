import { Link } from 'react-router-dom';
import {
  Cpu,
  Cloud,
  Loader2,
  ArrowLeftRight,
  AlertCircle,
  CheckCircle2,
  Download,
  WifiOff,
} from 'lucide-react';
import { useApp } from '../../contexts/AppContext';
import type { AIStatusState } from '../../types';

const STATUS_META: Record<
  AIStatusState,
  {
    label: string;
    subtitle: string;
    toneClass: string;
    iconBgClass: string;
    Icon: typeof Cpu;
  }
> = {
  IDLE: {
    label: 'Hybrid Ready',
    subtitle: 'Online Gemini + On-Device Local AI routing ready.',
    toneClass: 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-primary)]',
    iconBgClass: 'bg-[var(--bg-subtle)] text-[var(--accent-ink)]',
    Icon: Cpu,
  },
  INITIALIZING: {
    label: 'Preparing Model',
    subtitle: 'Loading or downloading on-device model weights.',
    toneClass: 'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--text-primary)]',
    iconBgClass: 'bg-[var(--accent-gold-soft)] text-[var(--accent-gold-ink)]',
    Icon: Loader2,
  },
  LOCAL_AI: {
    label: 'Local AI',
    subtitle: 'Local AI — Your data stays on this device.',
    toneClass: 'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--text-primary)]',
    iconBgClass: 'bg-[#123C35] text-[#F5F1E8] dark:bg-[#1E5349] dark:text-[#F5F1E8]',
    Icon: Cpu,
  },
  CLOUD_AI: {
    label: 'Online AI (Gemini)',
    subtitle: 'Processed via Firebase AI Logic cloud Gemini.',
    toneClass: 'border-[var(--accent-gold)]/45 bg-[var(--accent-gold-soft)] text-[var(--text-primary)]',
    iconBgClass: 'bg-[#123C35] text-[#D2AE75] dark:bg-[#D2AE75] dark:text-[#122420]',
    Icon: Cloud,
  },
  FALLBACK: {
    label: 'Cloud Fallback',
    subtitle: 'Cloud inference selected automatically.',
    toneClass: 'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--text-primary)]',
    iconBgClass: 'bg-[var(--accent-gold-soft)] text-[var(--status-warning-text)]',
    Icon: ArrowLeftRight,
  },
  ERROR: {
    label: 'Attention Needed',
    subtitle: 'AI processing could not complete.',
    toneClass: 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--text-primary)]',
    iconBgClass: 'bg-[var(--status-danger-bg)] text-[var(--status-danger-text)] border border-[var(--status-danger-border)]',
    Icon: AlertCircle,
  },
};

export function AIStatusBadge({ compact = false }: { compact?: boolean }) {
  const { isOnline, aiStatus, aiStatusDetail, offlineModelState, preferences } = useApp();

  const localPreferredOrOffline =
    !isOnline ||
    Boolean(preferences.preferLocalWhenConnected) ||
    preferences.defaultInferenceMode === 'only_on_device';

  const effectiveStatus: AIStatusState =
    aiStatus !== 'IDLE'
      ? aiStatus
      : localPreferredOrOffline && offlineModelState.verified
        ? 'LOCAL_AI'
        : isOnline
          ? 'CLOUD_AI'
          : 'IDLE';

  const meta = STATUS_META[effectiveStatus];
  const Icon = meta.Icon;

  const badgeLabel =
    !isOnline && effectiveStatus === 'LOCAL_AI'
      ? `Offline AI (${offlineModelState.backend.toUpperCase()})`
      : meta.label;

  const subMessage =
    offlineModelState.generationProgressText ||
    (effectiveStatus === 'LOCAL_AI'
      ? 'Local AI — Your data stays on this device.'
      : aiStatusDetail);

  if (compact) {
    return (
      <div
        className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs transition-settle ${meta.toneClass}`}
      >
        {!isOnline ? (
          <WifiOff className="w-3.5 h-3.5 shrink-0" />
        ) : (
          <Icon className={`w-3.5 h-3.5 shrink-0 ${effectiveStatus === 'INITIALIZING' ? 'animate-spin' : ''}`} />
        )}
        <span className="font-mono text-[11px] font-semibold tracking-tight whitespace-nowrap">
          {badgeLabel}
        </span>
      </div>
    );
  }

  const isDownloading =
    offlineModelState.status === 'downloading' || offlineModelState.status === 'verifying';
  const localReady = offlineModelState.verified && offlineModelState.status === 'ready';

  return (
    <div className={`rounded-xl border px-4 sm:px-5 py-4 transition-settle ${meta.toneClass}`}>
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 sm:gap-4">
        <div className="flex items-start sm:items-center gap-3.5 min-w-0">
          <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${meta.iconBgClass}`}>
            <Icon className={`w-4 h-4 ${effectiveStatus === 'INITIALIZING' ? 'animate-spin' : ''}`} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="font-mono text-xs font-semibold">{badgeLabel}</span>
              <span className="hidden sm:inline text-xs opacity-50" aria-hidden="true">·</span>
              <span className="text-xs font-medium">{meta.subtitle}</span>
            </div>
            <p className="text-xs text-[var(--text-muted)] mt-1 sm:mt-0.5 line-clamp-2 sm:truncate max-w-2xl">
              {subMessage}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 w-full sm:w-auto shrink-0">
          {isDownloading && (
            <div className="flex items-center gap-2.5 text-xs font-mono tabular-nums w-full sm:w-auto">
              <div className="flex-1 sm:w-32 h-1.5 rounded-full bg-[var(--border-hairline)] overflow-hidden">
                <div
                  className="h-full bg-[var(--accent-primary)] transition-all duration-150"
                  style={{ width: `${Math.round(offlineModelState.downloadProgress * 100)}%` }}
                />
              </div>
              <span>{Math.round(offlineModelState.downloadProgress * 100)}%</span>
            </div>
          )}

          {localReady ? (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--status-success-text)] whitespace-nowrap">
              <CheckCircle2 className="w-3.5 h-3.5" />
              Offline AI ready ({offlineModelState.backend.toUpperCase()})
            </span>
          ) : !isDownloading ? (
            <Link
              to="/settings#offline-ai"
              className="btn-secondary w-full sm:w-auto min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5 text-[var(--accent-gold-ink)]" />
              Set Up Offline AI
            </Link>
          ) : null}
        </div>
      </div>
    </div>
  );
}
