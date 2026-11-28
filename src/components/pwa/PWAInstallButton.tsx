import React, { useState } from 'react';
import { Download, Smartphone, X, Share, PlusSquare } from 'lucide-react';
import { usePWAInstall } from '../../platform/pwa';

interface PWAInstallButtonProps {
  variant?: 'header' | 'sidebar' | 'hero' | 'settings';
  compact?: boolean;
  className?: string;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  variant = 'header',
  compact = false,
  className = '',
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const [installing, setInstalling] = useState(false);

  if (isInstalled) {
    return null;
  }

  const handleInstall = async () => {
    setInstalling(true);
    try {
      await install();
    } finally {
      setInstalling(false);
    }
  };

  if (isInstallable) {
    if (variant === 'sidebar') {
      return (
        <button
          type="button"
          disabled={installing}
          onClick={() => void handleInstall()}
          className={`w-full min-h-[40px] inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-[#D2AE75]/45 bg-[#D2AE75]/15 hover:bg-[#D2AE75]/25 text-[#F5F1E8] text-xs font-semibold transition-settle disabled:opacity-60 ${className}`}
        >
          <Download className="w-3.5 h-3.5 text-[#D2AE75] shrink-0" />
          <span>{installing ? 'Installing...' : 'Install FormWise AI'}</span>
        </button>
      );
    }

    if (variant === 'hero' || variant === 'settings') {
      return (
        <button
          type="button"
          disabled={installing}
          onClick={() => void handleInstall()}
          className={`btn-secondary inline-flex items-center justify-center gap-2 px-4 min-h-[44px] py-2.5 rounded-lg text-xs sm:text-sm font-semibold whitespace-nowrap disabled:opacity-60 ${className}`}
        >
          <Smartphone className="w-4 h-4 text-[var(--accent-gold-ink)] shrink-0" />
          <span>{installing ? 'Installing...' : 'Install FormWise AI'}</span>
        </button>
      );
    }

    return (
      <button
        type="button"
        disabled={installing}
        onClick={() => void handleInstall()}
        className={`btn-secondary min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap disabled:opacity-60 ${className}`}
        title="Install FormWise AI as an app"
      >
        <Download className="w-3.5 h-3.5 text-[var(--accent-gold-ink)] shrink-0" />
        <span className={compact ? 'hidden sm:inline' : ''}>
          {installing ? 'Installing...' : 'Install FormWise AI'}
        </span>
        {compact && <span className="sm:hidden">Install</span>}
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className={
            variant === 'sidebar'
              ? `w-full min-h-[40px] inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-[#D2AE75]/35 bg-[#F5F1E8]/8 hover:bg-[#F5F1E8]/14 text-[#F5F1E8] text-xs font-medium transition-settle ${className}`
              : `btn-secondary min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap ${className}`
          }
        >
          <Smartphone className="w-3.5 h-3.5 text-[var(--accent-gold)] shrink-0" />
          <span>Install on iOS</span>
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#0C1714]/65 backdrop-blur-xs p-4 safe-pb"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ios-install-title"
          >
            <div className="w-full max-w-sm rounded-2xl surface-sheet p-5 sm:p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 id="ios-install-title" className="font-display text-base font-bold">
                    Install FormWise AI on iPhone or iPad
                  </h3>
                  <p className="text-xs text-[var(--text-muted)] mt-0.5">
                    Add to your home screen for full-screen access.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Close instructions"
                  className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <ol className="space-y-3 text-xs text-[var(--text-secondary)]">
                <li className="flex items-start gap-2.5">
                  <span className="w-6 h-6 rounded-md bg-[var(--bg-subtle)] flex items-center justify-center shrink-0 text-[var(--accent-ink)]">
                    <Share className="w-3.5 h-3.5" />
                  </span>
                  <span>
                    Tap the <strong>Share</strong> icon in your Safari toolbar.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="w-6 h-6 rounded-md bg-[var(--bg-subtle)] flex items-center justify-center shrink-0 text-[var(--accent-ink)]">
                    <PlusSquare className="w-3.5 h-3.5" />
                  </span>
                  <span>
                    Scroll down and select <strong>Add to Home Screen</strong>, then tap{' '}
                    <strong>Add</strong>.
                  </span>
                </li>
              </ol>

              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="btn-primary w-full min-h-[42px] rounded-lg text-xs font-semibold"
              >
                Got it
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};
