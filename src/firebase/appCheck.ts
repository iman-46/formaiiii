import {
  initializeAppCheck,
  ReCaptchaEnterpriseProvider,
  ReCaptchaV3Provider,
  getToken,
  type AppCheck,
} from 'firebase/app-check';
import {
  firebaseApp,
  firebaseConfigError,
  isFirebaseConfigured,
  typedFirebaseConfig,
} from './config';
import type { AppCheckState } from '../types';

declare global {
  interface Window {
    FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean | string;
  }
}

export type AppCheckProviderType = 'recaptcha_enterprise' | 'recaptcha_v3';

let appCheckInstance: AppCheck | null = null;
let currentState: AppCheckState = {
  initialized: false,
  mode: 'unconfigured',
  provider: 'none',
  debugEnabled: false,
};

const listeners = new Set<(state: AppCheckState) => void>();

function notifyListeners() {
  listeners.forEach((cb) => cb({ ...currentState }));
}

export function subscribeAppCheckState(cb: (state: AppCheckState) => void): () => void {
  listeners.add(cb);
  cb({ ...currentState });
  return () => {
    listeners.delete(cb);
  };
}

export function getAppCheckState(): AppCheckState {
  return { ...currentState };
}

export function getAppCheckInstance(): AppCheck | null {
  return appCheckInstance;
}

function normalizeSiteKey(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().replace(/^["']|["']$/g, '').trim();
  if (!trimmed) return '';
  if (/^((MY|YOUR|REPLACE|PLACEHOLDER|ENTER|TODO)[_-]|<.*>)/i.test(trimmed)) {
    return '';
  }
  if (!/^[A-Za-z0-9_-]{20,120}$/.test(trimmed)) {
    return '';
  }
  return trimmed;
}

function normalizeDebugTokenSetting(raw: unknown): boolean | string {
  if (typeof raw !== 'string') return true;
  const trimmed = raw.trim().replace(/^["']|["']$/g, '').trim();
  if (!trimmed || trimmed.toLowerCase() === 'true') return true;
  if (trimmed.toLowerCase() === 'false' || trimmed === '0') return false;
  if (/^((MY|YOUR|REPLACE|PLACEHOLDER|ENTER|TODO)[_-]|<.*>)/i.test(trimmed)) {
    return true;
  }
  return trimmed;
}

export function resolveAppCheckProviderType(): AppCheckProviderType {
  const raw =
    typeof import.meta.env.VITE_FIREBASE_APPCHECK_PROVIDER === 'string'
      ? import.meta.env.VITE_FIREBASE_APPCHECK_PROVIDER.trim().toLowerCase()
      : '';
  return raw === 'recaptcha_v3' ? 'recaptcha_v3' : 'recaptcha_enterprise';
}

export function resolveAppCheckSiteKey(): string {
  return normalizeSiteKey(import.meta.env.VITE_FIREBASE_APPCHECK_SITE_KEY);
}

function isDummyErrorToken(token: string): boolean {
  if (!token) return true;
  try {
    const decoded = atob(token);
    if (decoded.includes('"error"') && !token.includes('.')) {
      return true;
    }
  } catch {
    // JWT tokens have dot-separated base64url segments and are valid non-dummy tokens
  }
  return false;
}

function getCurrentHostname(): string {
  return typeof window !== 'undefined' && window.location?.hostname
    ? window.location.hostname
    : 'this domain';
}

function formatAppCheckFailure(err: unknown): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const rawMessage = err instanceof Error ? err.message : String(err);
  const providerType = resolveAppCheckProviderType();
  const providerLabel =
    providerType === 'recaptcha_v3' ? 'reCAPTCHA v3' : 'reCAPTCHA Enterprise';
  const hostname = getCurrentHostname();
  const projectLabel = typedFirebaseConfig.projectId || 'your Firebase project';

  if (
    /\b403\b/.test(rawMessage) ||
    /PERMISSION_DENIED/i.test(rawMessage) ||
    code.includes('fetch-status-error')
  ) {
    if (currentState.debugEnabled) {
      return `Firebase App Check rejected the request (403 PERMISSION_DENIED). Register your browser's App Check debug token in Firebase Console -> App Check -> Apps -> Manage debug tokens for project ${projectLabel}, then reload.`;
    }
    return `Firebase App Check token exchange rejected (403 PERMISSION_DENIED). Confirm your ${providerLabel} site key matches Web App ${typedFirebaseConfig.appId} in Firebase Console -> App Check for project ${projectLabel}, and that domain "${hostname}" and the Firebase App Check API are enabled.`;
  }

  if (code.includes('recaptcha-error')) {
    return `${providerLabel} attestation failed (${code}). Confirm VITE_FIREBASE_APPCHECK_SITE_KEY is registered for domain "${hostname}" in project ${projectLabel}, and disable any script/ad blockers.`;
  }

  if (code.includes('initial-throttle') || code.includes('throttled')) {
    return `Firebase App Check token requests are temporarily throttled (${rawMessage}). Verify your App Check registration in Firebase Console for project ${projectLabel} and retry shortly.`;
  }

  if (code.includes('fetch-network-error')) {
    return `Network error while contacting Firebase App Check (${rawMessage}).`;
  }

  return rawMessage || 'Unable to obtain a valid Firebase App Check token.';
}

function createAttestationProvider(providerType: AppCheckProviderType, siteKey: string) {
  return providerType === 'recaptcha_v3'
    ? new ReCaptchaV3Provider(siteKey)
    : new ReCaptchaEnterpriseProvider(siteKey);
}

/**
 * Initializes Firebase App Check ONCE BEFORE any Firebase AI Logic, Firestore,
 * Remote Config, or Auth calls execute.
 * - Development / AI Studio dev preview (`import.meta.env.DEV`): supports the
 *   Firebase App Check debug provider via `self.FIREBASE_APPCHECK_DEBUG_TOKEN`
 *   (never hardcoded in source control).
 * - Production builds (`import.meta.env.DEV === false`): strictly disables the
 *   debug provider and enforces real reCAPTCHA Enterprise or reCAPTCHA v3 attestation.
 */
export function ensureAppCheckInitialized(): AppCheck | null {
  if (appCheckInstance) {
    return appCheckInstance;
  }

  if (!isFirebaseConfigured) {
    currentState = {
      initialized: false,
      mode: 'unconfigured',
      provider: 'none',
      debugEnabled: false,
      error: firebaseConfigError || 'Firebase configuration is missing.',
    };
    notifyListeners();
    return null;
  }

  const isDevBuild = Boolean(import.meta.env.DEV && typeof window !== 'undefined');
  const providerType = resolveAppCheckProviderType();
  const siteKey = resolveAppCheckSiteKey();

  let useDebugProvider = false;
  if (isDevBuild) {
    const debugSetting = normalizeDebugTokenSetting(import.meta.env.VITE_FIREBASE_APPCHECK_DEBUG_TOKEN);
    if (debugSetting !== false) {
      self.FIREBASE_APPCHECK_DEBUG_TOKEN = debugSetting;
      useDebugProvider = true;
    }
  } else if (typeof window !== 'undefined' && 'FIREBASE_APPCHECK_DEBUG_TOKEN' in self) {
    // Defense in depth: never allow debug mode in production builds
    delete self.FIREBASE_APPCHECK_DEBUG_TOKEN;
  }

  if (!useDebugProvider && !siteKey) {
    const providerLabel =
      providerType === 'recaptcha_v3' ? 'reCAPTCHA v3' : 'reCAPTCHA Enterprise';
    currentState = {
      initialized: false,
      mode: 'unconfigured',
      provider: 'none',
      debugEnabled: false,
      error: `Missing ${providerLabel} site key. Set VITE_FIREBASE_APPCHECK_SITE_KEY for Firebase project ${typedFirebaseConfig.projectId} (App ID ${typedFirebaseConfig.appId}).`,
    };
    notifyListeners();
    return null;
  }

  try {
    // When Firebase App Check debug mode is active in development, Firebase SDK
    // automatically intercepts and uses DebugProvider instead of invoking reCAPTCHA.
    const effectiveSiteKey = siteKey || 'firebase-app-check-debug-provider';
    appCheckInstance = initializeAppCheck(firebaseApp, {
      provider: createAttestationProvider(providerType, effectiveSiteKey),
      isTokenAutoRefreshEnabled: true,
    });

    currentState = {
      initialized: true,
      mode: useDebugProvider ? 'debug' : providerType,
      provider: useDebugProvider ? 'debug' : providerType,
      debugEnabled: useDebugProvider,
    };
    notifyListeners();
    return appCheckInstance;
  } catch (err) {
    currentState = {
      initialized: false,
      mode: 'unconfigured',
      provider: 'none',
      debugEnabled: useDebugProvider,
      error:
        err instanceof Error
          ? err.message
          : 'Failed to initialize Firebase App Check.',
    };
    notifyListeners();
    return null;
  }
}

/**
 * Ensures App Check is initialized AND returns a valid (non-dummy) App Check token
 * from cache or Firebase App Check exchange, throwing a clear diagnostic error on failure
 * so Firebase AI Logic never silently sends a dummy error token resulting in HTTP 401/403.
 */
export async function ensureValidAppCheckToken(forceRefresh = false): Promise<string> {
  const instance = ensureAppCheckInitialized();
  if (!instance) {
    throw new Error(
      currentState.error ||
        `Firebase App Check is not initialized for project ${typedFirebaseConfig.projectId || 'unknown'}.`
    );
  }

  try {
    const result = await getToken(instance, forceRefresh);
    if (!result.token || isDummyErrorToken(result.token)) {
      throw new Error(
        currentState.debugEnabled
          ? `Firebase App Check debug token exchange failed. Confirm the debug token for this browser is registered in Firebase Console -> App Check -> Apps -> Manage debug tokens for project ${typedFirebaseConfig.projectId}.`
          : `Firebase App Check returned an invalid placeholder token. Verify ${resolveAppCheckProviderType() === 'recaptcha_v3' ? 'reCAPTCHA v3' : 'reCAPTCHA Enterprise'} domain authorization and App Check Web App registration.`
      );
    }
    const masked = `${result.token.slice(0, 10)}...${result.token.slice(-6)}`;
    currentState = {
      ...currentState,
      initialized: true,
      tokenPreview: masked,
      error: undefined,
    };
    notifyListeners();
    return result.token;
  } catch (err) {
    const formatted = formatAppCheckFailure(err);
    currentState = {
      ...currentState,
      error: formatted,
    };
    notifyListeners();
    throw new Error(formatted);
  }
}

/**
 * Fetches/refreshes an App Check token on demand so users can verify runtime attestation.
 */
export async function verifyAppCheckToken(): Promise<AppCheckState> {
  try {
    await ensureValidAppCheckToken(false);
  } catch {
    // Error details are already stored in currentState and broadcast to subscribers
  }
  return getAppCheckState();
}

// Initialize immediately on module load so Firebase App Check is registered before getAI(), getFirestore(), getAuth(), or getRemoteConfig().
ensureAppCheckInitialized();
