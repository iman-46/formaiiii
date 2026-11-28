import {
  initializeAppCheck,
  ReCaptchaEnterpriseProvider,
  getToken,
  type AppCheck,
} from 'firebase/app-check';
import { firebaseApp, typedFirebaseConfig } from './config';
import type { AppCheckState } from '../types';

declare global {
  interface Window {
    FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean | string;
  }
}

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
  // Valid reCAPTCHA Enterprise site keys are URL-safe alphanumeric/dash/underscore tokens (~40 chars),
  // never JS code snippets, whitespace, quotes, or punctuation.
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(trimmed)) {
    return '';
  }
  return trimmed;
}

export function resolveAppCheckSiteKey(): string {
  const envSiteKey = normalizeSiteKey(import.meta.env.VITE_FIREBASE_APPCHECK_SITE_KEY);
  if (envSiteKey) return envSiteKey;
  return normalizeSiteKey(typedFirebaseConfig.recaptchaSiteKey);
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

function formatAppCheckFailure(err: unknown): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const rawMessage = err instanceof Error ? err.message : String(err);

  if (code.includes('recaptcha-error')) {
    return `reCAPTCHA Enterprise attestation failed (${code}). Confirm VITE_FIREBASE_APPCHECK_SITE_KEY is a score-based reCAPTCHA Enterprise key for domain "${typeof window !== 'undefined' ? window.location.hostname : 'iman-46.github.io'}" in project ${typedFirebaseConfig.projectId}, and disable any script/ad blockers.`;
  }
  if (code.includes('fetch-status-error') || code.includes('initial-throttle') || code.includes('throttled')) {
    return `Firebase App Check token exchange rejected (${rawMessage}). Verify that the reCAPTCHA Enterprise site key configured in the app matches the Fraud Defense / reCAPTCHA Enterprise key registered for Web App ${typedFirebaseConfig.appId} in Firebase Console -> App Check, and that the Firebase App Check API & reCAPTCHA Enterprise API are enabled and allowed on API key.`;
  }
  if (code.includes('fetch-network-error')) {
    return `Network error while contacting Firebase App Check (${rawMessage}).`;
  }
  return rawMessage || 'Unable to obtain a valid Firebase App Check token.';
}

/**
 * Initializes Firebase App Check ONCE using ReCaptchaEnterpriseProvider BEFORE any
 * Firebase AI Logic, Firestore, Storage, Remote Config, or Auth calls execute.
 */
export function ensureAppCheckInitialized(): AppCheck | null {
  if (appCheckInstance) {
    return appCheckInstance;
  }

  // Debug tokens are strictly restricted to Vite local development (`vite` dev server).
  // Production builds (`import.meta.env.DEV === false`) always enforce real reCAPTCHA Enterprise attestation.
  const isDevServer = Boolean(import.meta.env.DEV && typeof window !== 'undefined');
  if (isDevServer) {
    self.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
  }

  const siteKey = resolveAppCheckSiteKey();
  if (!siteKey) {
    currentState = {
      initialized: false,
      mode: 'unconfigured',
      provider: 'none',
      debugEnabled: isDevServer,
      error: `Missing reCAPTCHA Enterprise site key. Set VITE_FIREBASE_APPCHECK_SITE_KEY at build time (or recaptchaSiteKey in firebase-applet-config.json) for Firebase project ${typedFirebaseConfig.projectId} (App ID ${typedFirebaseConfig.appId}).`,
    };
    notifyListeners();
    return null;
  }

  try {
    appCheckInstance = initializeAppCheck(firebaseApp, {
      provider: new ReCaptchaEnterpriseProvider(siteKey),
      isTokenAutoRefreshEnabled: true,
    });

    currentState = {
      initialized: true,
      mode: isDevServer ? 'debug' : 'recaptcha_enterprise',
      provider: 'recaptcha_enterprise',
      debugEnabled: isDevServer,
    };
    notifyListeners();
    return appCheckInstance;
  } catch (err) {
    currentState = {
      initialized: false,
      mode: 'unconfigured',
      provider: 'none',
      debugEnabled: isDevServer,
      error:
        err instanceof Error
          ? err.message
          : 'Failed to initialize Firebase App Check with ReCaptchaEnterpriseProvider.',
    };
    notifyListeners();
    return null;
  }
}

/**
 * Ensures App Check is initialized AND returns a valid (non-dummy) App Check token
 * from cache or Firebase App Check exchange, throwing a clear diagnostic error on failure
 * so Firebase AI Logic never silently sends a dummy error token resulting in HTTP 401.
 */
export async function ensureValidAppCheckToken(forceRefresh = false): Promise<string> {
  const instance = ensureAppCheckInitialized();
  if (!instance) {
    throw new Error(
      currentState.error ||
        `Firebase App Check is not initialized for project ${typedFirebaseConfig.projectId}.`
    );
  }

  try {
    const result = await getToken(instance, forceRefresh);
    if (!result.token || isDummyErrorToken(result.token)) {
      throw new Error(
        'Firebase App Check returned an invalid placeholder token. Verify reCAPTCHA Enterprise domain authorization and App Check Web App registration.'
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
