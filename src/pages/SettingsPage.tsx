import React, { useState } from 'react';
import {
  ShieldCheck,
  RefreshCw,
  Sun,
  Moon,
  Save,
  KeyRound,
  CheckCircle2,
  Sliders,
  Smartphone,
  Wifi,
  WifiOff,
  CloudUpload,
  AlertTriangle,
  Trash2,
} from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import { updateUserDisplayName, resetUserPassword } from '../firebase/auth';
import { PWAInstallButton } from '../components/pwa/PWAInstallButton';
import { OfflineModelManagerCard } from '../components/ai/OfflineModelManagerCard';
import { usePWAInstall, usePWAUpdate } from '../platform/pwa';
import { getPlatformRuntime } from '../platform/capabilities';
import type { HybridInferenceMode, SupportedLanguage } from '../types';

export default function SettingsPage() {
  const {
    user,
    theme,
    preferences,
    updatePreferences,
    remoteConfig,
    refreshRemoteConfig,
    appCheckState,
    refreshAppCheck,
    cloudConsentGranted,
    grantCloudConsent,
    revokeCloudConsent,
    isOnline,
    syncQueue,
    isSyncingQueue,
    retrySyncQueue,
    dismissSyncQueueItem,
  } = useApp();

  const { isInstalled } = usePWAInstall();
  const {
    needRefresh,
    checking: checkingUpdate,
    updating: applyingUpdate,
    checkForUpdates,
    applyUpdate,
  } = usePWAUpdate();
  const runtime = getPlatformRuntime();

  const [displayName, setDisplayName] = useState(user?.displayName || '');
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [refreshingRc, setRefreshingRc] = useState(false);
  const [updateCheckStatus, setUpdateCheckStatus] = useState<string | null>(null);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    await updateUserDisplayName(displayName);
    setSavedNotice('Account display name updated.');
    setTimeout(() => setSavedNotice(null), 3000);
  };

  const handleResetPassword = async () => {
    if (!user?.email) return;
    await resetUserPassword(user.email);
    setSavedNotice(`Password reset email sent to ${user.email}.`);
    setTimeout(() => setSavedNotice(null), 4000);
  };

  const handleRefreshRc = async () => {
    setRefreshingRc(true);
    await refreshRemoteConfig();
    setRefreshingRc(false);
    setSavedNotice('Firebase Remote Config parameters refreshed.');
    setTimeout(() => setSavedNotice(null), 3000);
  };

  const handleCheckUpdates = async () => {
    const status = await checkForUpdates();
    if (status === 'update-found') {
      setUpdateCheckStatus('A new version of FormWise AI is ready to install.');
    } else if (status === 'up-to-date') {
      setUpdateCheckStatus('You are running the latest deployed version.');
    } else {
      setUpdateCheckStatus('Update check is only active when service worker is registered.');
    }
  };

  return (
    <div className="max-w-4xl space-y-6">
      <div>
        <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight">
          Account &amp; Workspace Settings
        </h1>
        <p className="text-sm text-[var(--text-secondary)] mt-1">
          Configure appearance, hybrid AI routing defaults, Firestore privacy retention, App Check, and Firebase Remote Config.
        </p>
      </div>

      {savedNotice && (
        <div className="rounded-xl border border-[var(--status-success-border)] bg-[var(--status-success-bg)] p-3.5 text-xs text-[var(--status-success-text)] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{savedNotice}</span>
        </div>
      )}

      {/* Offline AI Model Manager */}
      <OfflineModelManagerCard />

      {/* Appearance & Workspace Preferences */}
      <section className="rounded-2xl surface-sheet p-5 sm:p-7 space-y-6">
        <div className="flex items-center gap-2 pb-3 border-b border-[var(--border-hairline)]">
          <Sliders className="w-4 h-4 text-[var(--accent-gold-ink)]" />
          <h2 className="font-display text-base font-bold">Workspace &amp; Hybrid AI Preferences</h2>
        </div>

        <div className="grid sm:grid-cols-2 gap-4 sm:gap-5">
          <div>
            <label className="block text-xs font-medium mb-2">Interface Theme</label>
            <div className="grid grid-cols-2 w-full sm:w-auto sm:inline-flex p-1 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-hairline)]">
              <button
                type="button"
                onClick={() => void updatePreferences({ theme: 'light' })}
                className={`min-h-[38px] inline-flex items-center justify-center gap-1.5 px-4 py-1.5 text-xs font-medium rounded-md transition-settle ${
                  theme === 'light'
                    ? 'bg-[#FCFaf5] text-[#123C35] shadow-xs border border-[#D2AE75]/40'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Sun className="w-3.5 h-3.5" /> Light
              </button>
              <button
                type="button"
                onClick={() => void updatePreferences({ theme: 'dark' })}
                className={`min-h-[38px] inline-flex items-center justify-center gap-1.5 px-4 py-1.5 text-xs font-medium rounded-md transition-settle ${
                  theme === 'dark'
                    ? 'bg-[#123C35] text-[#D2AE75] shadow-xs border border-[#D2AE75]/35'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Moon className="w-3.5 h-3.5" /> Dark
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="pref-mode" className="block text-xs font-medium mb-2">
              Default Hybrid Inference Mode
            </label>
            <select
              id="pref-mode"
              value={preferences.defaultInferenceMode}
              onChange={(e) =>
                void updatePreferences({
                  defaultInferenceMode: e.target.value as HybridInferenceMode,
                })
              }
              className="w-full min-h-[42px] px-3 py-2 text-xs rounded-lg input-luxe"
            >
              <option value="prefer_on_device">Prefer On-Device (Auto Cloud Fallback)</option>
              <option value="only_on_device">Only On-Device (Strict Local)</option>
              <option value="prefer_in_cloud">Prefer In-Cloud</option>
              <option value="only_in_cloud">Only In-Cloud</option>
            </select>
          </div>

          <div>
            <label htmlFor="pref-lang" className="block text-xs font-medium mb-2">
              Default Output Language
            </label>
            <select
              id="pref-lang"
              value={preferences.preferredLanguage}
              onChange={(e) =>
                void updatePreferences({
                  preferredLanguage: e.target.value as SupportedLanguage,
                })
              }
              className="w-full min-h-[42px] px-3 py-2 text-xs rounded-lg input-luxe"
            >
              {remoteConfig.supportedLanguages.map((lang) => (
                <option key={lang} value={lang}>
                  {lang}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="pt-5 border-t border-[var(--border-hairline)] divide-y divide-[var(--border-hairline)] text-xs">
          <label className="py-3.5 first:pt-0 flex items-start sm:items-center justify-between gap-4 cursor-pointer">
            <div>
              <p className="font-semibold text-[var(--text-primary)]">
                Auto-save analyses to Cloud Firestore
              </p>
              <p className="text-[var(--text-muted)] mt-0.5 leading-relaxed">
                Persist document metadata, action plans, deadlines, and checklists for verified accounts.
              </p>
            </div>
            <input
              type="checkbox"
              checked={preferences.autoSaveToFirestore}
              onChange={(e) => void updatePreferences({ autoSaveToFirestore: e.target.checked })}
              className="w-5 h-5 mt-0.5 sm:mt-0 accent-[#123C35] dark:accent-[#D2AE75] shrink-0"
            />
          </label>

          <label className="py-3.5 flex items-start sm:items-center justify-between gap-4 cursor-pointer">
            <div>
              <p className="font-semibold text-[var(--text-primary)]">
                Save extracted document text in Firestore
              </p>
              <p className="text-[var(--text-muted)] mt-0.5 leading-relaxed">
                Disable this to save only AI summaries, checklists, and deadlines without storing raw document text in the cloud.
              </p>
            </div>
            <input
              type="checkbox"
              checked={preferences.saveExtractedText}
              onChange={(e) => void updatePreferences({ saveExtractedText: e.target.checked })}
              className="w-5 h-5 mt-0.5 sm:mt-0 accent-[#123C35] dark:accent-[#D2AE75] shrink-0"
            />
          </label>

          <div className="py-3.5 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
            <div>
              <p className="font-semibold text-[var(--text-primary)]">Session Cloud AI Consent</p>
              <p className="text-[var(--text-muted)] mt-0.5">
                Current status:{' '}
                {cloudConsentGranted
                  ? 'Granted for this session'
                  : 'Will prompt before cloud processing'}
              </p>
            </div>
            {cloudConsentGranted ? (
              <button
                type="button"
                onClick={revokeCloudConsent}
                className="w-full sm:w-auto min-h-[40px] px-3.5 py-1.5 rounded-lg btn-secondary text-xs font-medium whitespace-nowrap"
              >
                Revoke Consent
              </button>
            ) : (
              <button
                type="button"
                onClick={grantCloudConsent}
                className="w-full sm:w-auto min-h-[40px] px-3.5 py-1.5 rounded-lg btn-secondary text-xs font-medium whitespace-nowrap"
              >
                Grant for Session
              </button>
            )}
          </div>
        </div>
      </section>

      {/* PWA App Installation, Updates & Offline Sync */}
      <section className="rounded-2xl surface-sheet p-5 sm:p-7 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--border-hairline)]">
          <div className="flex items-center gap-2">
            <Smartphone className="w-4 h-4 text-[var(--accent-gold-ink)]" />
            <h2 className="font-display text-base font-bold">
              App Installation, Updates &amp; Offline Sync
            </h2>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-mono ${
              isOnline
                ? 'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success-text)]'
                : 'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning-text)]'
            }`}
          >
            {isOnline ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
            {isOnline ? 'ONLINE' : 'OFFLINE'}
          </span>
        </div>

        <div className="grid sm:grid-cols-2 gap-4 text-xs">
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 space-y-2.5">
            <p className="font-semibold text-[var(--text-primary)]">Device Runtime &amp; Install</p>
            <p className="text-[var(--text-muted)] leading-relaxed">
              Mode:{' '}
              <span className="font-mono text-[var(--text-primary)]">
                {isInstalled ? 'Installed App (Standalone)' : runtime}
              </span>
            </p>
            {isInstalled ? (
              <div className="inline-flex items-center gap-1.5 text-[var(--status-success-text)] font-medium">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>Running as an installed FormWise AI app</span>
              </div>
            ) : (
              <div className="pt-1 flex flex-wrap items-center gap-2">
                <PWAInstallButton variant="settings" />
                <span className="text-[11px] text-[var(--text-muted)]">
                  Install on Android Chrome via “Install FormWise AI” or browser menu → Add to Home screen.
                </span>
              </div>
            )}
          </div>

          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 space-y-2.5">
            <p className="font-semibold text-[var(--text-primary)]">Automatic App Updates</p>
            <p className="text-[var(--text-muted)] leading-relaxed">
              New deployments are detected safely in the background without discarding unsaved form edits.
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={checkingUpdate || !isOnline}
                onClick={() => void handleCheckUpdates()}
                className="btn-secondary min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdate ? 'animate-spin' : ''}`} />
                {checkingUpdate ? 'Checking...' : 'Check for Updates'}
              </button>
              {needRefresh && (
                <button
                  type="button"
                  disabled={applyingUpdate}
                  onClick={() => void applyUpdate()}
                  className="btn-primary min-h-[38px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${applyingUpdate ? 'animate-spin' : ''}`} />
                  {applyingUpdate ? 'Updating...' : 'Update & Reload'}
                </button>
              )}
            </div>
            {updateCheckStatus && (
              <p className="text-[11px] text-[var(--text-secondary)]">{updateCheckStatus}</p>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CloudUpload className="w-4 h-4 text-[var(--accent-ink)]" />
              <span className="font-semibold text-[var(--text-primary)]">
                Offline Sync Queue ({syncQueue.length})
              </span>
            </div>
            {syncQueue.length > 0 && (
              <button
                type="button"
                disabled={!isOnline || isSyncingQueue}
                onClick={() => void retrySyncQueue()}
                className="btn-secondary min-h-[34px] px-3 py-1 rounded-lg text-[11px] font-medium disabled:opacity-50"
              >
                {isSyncingQueue ? 'Syncing...' : 'Sync Now'}
              </button>
            )}
          </div>

          {syncQueue.length === 0 ? (
            <p className="text-[var(--text-muted)]">
              All task, checklist, deadline, and preference updates are synchronized with Firebase.
            </p>
          ) : (
            <ul className="divide-y divide-[var(--border-hairline)]">
              {syncQueue.map((item) => (
                <li key={item.id} className="py-2 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium text-[var(--text-primary)] truncate">
                      {item.label}
                    </p>
                    <p className="text-[11px] text-[var(--text-muted)] flex items-center gap-1.5">
                      {item.status === 'failed' ? (
                        <AlertTriangle className="w-3 h-3 text-[var(--status-danger-text)] shrink-0" />
                      ) : null}
                      <span className="uppercase font-mono">{item.status}</span>
                      {item.lastError ? `· ${item.lastError}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => dismissSyncQueueItem(item.id)}
                    aria-label="Discard queued mutation"
                    className="min-w-[32px] min-h-[32px] flex items-center justify-center rounded-md text-[var(--text-muted)] hover:text-[var(--status-danger-text)]"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* Account Profile */}
      {user && (
        <section className="rounded-2xl surface-sheet p-5 sm:p-7 space-y-4">
          <h2 className="font-display text-base font-bold pb-3 border-b border-[var(--border-hairline)]">
            User Profile
          </h2>
          <form
            onSubmit={(e) => void handleSaveProfile(e)}
            className="grid sm:grid-cols-2 gap-4 items-end"
          >
            <div>
              <label htmlFor="settings-name" className="block text-xs font-medium mb-1.5">
                Display Name
              </label>
              <input
                id="settings-name"
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full min-h-[42px] px-3.5 py-2 text-sm rounded-lg input-luxe"
              />
            </div>
            <div className="grid grid-cols-1 sm:flex sm:flex-wrap gap-2">
              <button
                type="submit"
                className="w-full sm:w-auto min-h-[42px] inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg btn-primary text-xs font-semibold"
              >
                <Save className="w-3.5 h-3.5" />
                Save Name
              </button>
              <button
                type="button"
                onClick={() => void handleResetPassword()}
                className="w-full sm:w-auto min-h-[42px] inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg btn-secondary text-xs font-medium"
              >
                <KeyRound className="w-3.5 h-3.5" />
                Send Password Reset
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Firebase App Check & Remote Config Inspection */}
      <div className="grid md:grid-cols-2 gap-5">
        <section className="rounded-2xl surface-sheet p-5 sm:p-6 space-y-3">
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--border-hairline)]">
            <h2 className="font-display text-sm font-bold flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[var(--status-success-text)] shrink-0" />
              Firebase App Check
            </h2>
            <button
              type="button"
              onClick={() => void refreshAppCheck()}
              className="min-h-[36px] px-2 text-xs font-medium text-[var(--accent-ink)] hover:underline shrink-0"
            >
              Verify Token
            </button>
          </div>
          <dl className="text-xs space-y-2">
            <div className="flex justify-between gap-3">
              <dt className="text-[var(--text-muted)] shrink-0">Mode</dt>
              <dd className="font-mono truncate">{appCheckState.mode}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[var(--text-muted)] shrink-0">Provider</dt>
              <dd className="font-mono truncate">{appCheckState.provider}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[var(--text-muted)] shrink-0">Debug Flag</dt>
              <dd className="font-mono truncate">{appCheckState.debugEnabled ? 'enabled' : 'disabled'}</dd>
            </div>
            {appCheckState.tokenPreview && (
              <div className="flex justify-between gap-3">
                <dt className="text-[var(--text-muted)] shrink-0">Token Preview</dt>
                <dd className="font-mono truncate">{appCheckState.tokenPreview}</dd>
              </div>
            )}
          </dl>
          {appCheckState.error && (
            <div className="rounded-lg border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] p-2.5 text-[11px] text-[var(--status-danger-text)] break-words">
              {appCheckState.error}
            </div>
          )}
          <p className="text-[11px] text-[var(--text-muted)] leading-relaxed pt-1 break-words">
            Production uses <span className="font-mono">ReCaptchaEnterpriseProvider</span> with <span className="font-mono">VITE_FIREBASE_APPCHECK_SITE_KEY</span> (or <span className="font-mono">firebase-applet-config.json → recaptchaSiteKey</span>). Local Vite dev uses <span className="font-mono">self.FIREBASE_APPCHECK_DEBUG_TOKEN = true</span>.
          </p>
        </section>

        <section className="rounded-2xl surface-sheet p-5 sm:p-6 space-y-3">
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--border-hairline)]">
            <h2 className="font-display text-sm font-bold">Firebase Remote Config</h2>
            <button
              type="button"
              disabled={refreshingRc}
              onClick={() => void handleRefreshRc()}
              className="min-h-[36px] px-2 inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-ink)] hover:underline shrink-0"
            >
              <RefreshCw className={`w-3 h-3 ${refreshingRc ? 'animate-spin' : ''}`} />
              Fetch
            </button>
          </div>
          <dl className="text-xs space-y-2">
            <div className="flex justify-between gap-3">
              <dt className="text-[var(--text-muted)] shrink-0">cloud_model_id</dt>
              <dd className="font-mono truncate">{remoteConfig.cloudModelId}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[var(--text-muted)] shrink-0">hybrid_inference_mode</dt>
              <dd className="font-mono truncate">{remoteConfig.defaultInferenceMode}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[var(--text-muted)] shrink-0">max_input_chars</dt>
              <dd className="font-mono tabular-nums">{remoteConfig.maxInputChars}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[var(--text-muted)] shrink-0">max_output_tokens</dt>
              <dd className="font-mono tabular-nums">{remoteConfig.maxOutputTokens}</dd>
            </div>
          </dl>
        </section>
      </div>
    </div>
  );
}
