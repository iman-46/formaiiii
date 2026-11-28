import { initializeApp, getApps, getApp, type FirebaseApp } from 'firebase/app';

export interface FirebaseAppConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  measurementId?: string;
}

export interface FirebaseConfigValidation {
  isValid: boolean;
  missingKeys: string[];
  error?: string;
}

function cleanEnvValue(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().replace(/^["']|["']$/g, '').trim();
  if (!trimmed) return '';
  if (/^((MY|YOUR|REPLACE|PLACEHOLDER|ENTER|TODO)[_-]|<.*>)/i.test(trimmed)) {
    return '';
  }
  return trimmed;
}

const rawEnv = import.meta.env;

const apiKey = cleanEnvValue(rawEnv.VITE_FIREBASE_API_KEY);
const authDomain = cleanEnvValue(rawEnv.VITE_FIREBASE_AUTH_DOMAIN);
const projectId = cleanEnvValue(rawEnv.VITE_FIREBASE_PROJECT_ID);
const appId = cleanEnvValue(rawEnv.VITE_FIREBASE_APP_ID);
const storageBucket = cleanEnvValue(rawEnv.VITE_FIREBASE_STORAGE_BUCKET) || undefined;
const messagingSenderId = cleanEnvValue(rawEnv.VITE_FIREBASE_MESSAGING_SENDER_ID) || undefined;
const measurementId = cleanEnvValue(rawEnv.VITE_FIREBASE_MEASUREMENT_ID) || undefined;
const firestoreDatabaseId =
  cleanEnvValue(rawEnv.VITE_FIREBASE_FIRESTORE_DATABASE_ID) || '(default)';

const missingKeys: string[] = [];
if (!apiKey) missingKeys.push('VITE_FIREBASE_API_KEY');
if (!authDomain) missingKeys.push('VITE_FIREBASE_AUTH_DOMAIN');
if (!projectId) missingKeys.push('VITE_FIREBASE_PROJECT_ID');
if (!appId) missingKeys.push('VITE_FIREBASE_APP_ID');

export const firebaseConfigValidation: FirebaseConfigValidation =
  missingKeys.length === 0
    ? { isValid: true, missingKeys: [] }
    : {
        isValid: false,
        missingKeys,
        error: `Missing required Firebase configuration environment variables: ${missingKeys.join(', ')}. Define them in .env.local (development) or your deployment environment.`,
      };

export const isFirebaseConfigured = firebaseConfigValidation.isValid;
export const firebaseConfigError = firebaseConfigValidation.error ?? null;

export const typedFirebaseConfig: FirebaseAppConfig = {
  apiKey,
  authDomain,
  projectId,
  appId,
  firestoreDatabaseId,
  ...(storageBucket ? { storageBucket } : {}),
  ...(messagingSenderId ? { messagingSenderId } : {}),
  ...(measurementId ? { measurementId } : {}),
};

export function assertFirebaseConfigured(): void {
  if (!isFirebaseConfigured) {
    throw new Error(
      firebaseConfigError ||
        'Firebase is not configured. Provide VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID, and VITE_FIREBASE_APP_ID.'
    );
  }
}

function createFirebaseApp(): FirebaseApp {
  if (getApps().length > 0) {
    return getApp();
  }

  // Only pass real configuration values when present. If env vars are missing,
  // initialize with non-routable local placeholder values so the UI mounts and
  // every service guard surfaces the exact configuration error via assertFirebaseConfigured().
  if (!isFirebaseConfigured) {
    return initializeApp({
      apiKey: 'unconfigured-firebase-api-key',
      authDomain: 'unconfigured.invalid',
      projectId: 'unconfigured-firebase-project',
      appId: '1:0:web:unconfigured',
    });
  }

  return initializeApp({
    apiKey: typedFirebaseConfig.apiKey,
    authDomain: typedFirebaseConfig.authDomain,
    projectId: typedFirebaseConfig.projectId,
    appId: typedFirebaseConfig.appId,
    ...(typedFirebaseConfig.storageBucket
      ? { storageBucket: typedFirebaseConfig.storageBucket }
      : {}),
    ...(typedFirebaseConfig.messagingSenderId
      ? { messagingSenderId: typedFirebaseConfig.messagingSenderId }
      : {}),
    ...(typedFirebaseConfig.measurementId
      ? { measurementId: typedFirebaseConfig.measurementId }
      : {}),
  });
}

export const firebaseApp: FirebaseApp = createFirebaseApp();
