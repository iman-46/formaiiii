import {
  getAuth,
  GoogleAuthProvider,
  browserLocalPersistence,
  setPersistence,
  signInWithPopup,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  sendEmailVerification,
  updateProfile,
  signOut,
  onAuthStateChanged,
  type User,
} from 'firebase/auth';
import './appCheck';
import {
  assertFirebaseConfigured,
  firebaseApp,
  isFirebaseConfigured,
  typedFirebaseConfig,
} from './config';

export const auth = getAuth(firebaseApp);

// Explicitly enforce persistent browser sessions across reloads and tabs.
const persistenceReady: Promise<void> =
  typeof window !== 'undefined' && isFirebaseConfigured
    ? setPersistence(auth, browserLocalPersistence).catch(() => {
        // Fallback to Firebase Auth default persistence if browser storage is restricted
      })
    : Promise.resolve();

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

function extractAuthErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as { code?: unknown }).code || '');
  }
  const msg = error instanceof Error ? error.message : String(error);
  const match = msg.match(/auth\/[a-z0-9-]+/i);
  return match ? match[0].toLowerCase() : '';
}

export function formatFirebaseAuthError(error: unknown): string {
  const code = extractAuthErrorCode(error);
  const rawMessage = error instanceof Error ? error.message : String(error);
  const hostname =
    typeof window !== 'undefined' && window.location?.hostname
      ? window.location.hostname
      : 'this domain';
  const projectLabel = typedFirebaseConfig.projectId || 'your Firebase project';

  switch (code) {
    case 'auth/unauthorized-domain':
      return `Sign-in blocked for domain "${hostname}" (auth/unauthorized-domain). Add "${hostname}" under Firebase Console -> Authentication -> Settings -> Authorized domains for project ${projectLabel}, then retry.`;
    case 'auth/operation-not-allowed':
      return `This sign-in provider is not enabled yet (auth/operation-not-allowed). Enable Google and Email/Password under Firebase Console -> Authentication -> Sign-in method for project ${projectLabel}.`;
    case 'auth/configuration-not-found':
      return `Firebase Authentication is not initialized yet for project ${projectLabel} (auth/configuration-not-found). Open Firebase Console -> Authentication -> Get started to enable it.`;
    case 'auth/invalid-api-key':
    case 'auth/app-not-authorized':
      return `Invalid or unauthorized Firebase Web configuration (${code}). Verify VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, and VITE_FIREBASE_APP_ID for project ${projectLabel}.`;
    case 'auth/firebase-app-check-token-is-invalid':
      return `Firebase App Check rejected the authentication request (${code}). Confirm your App Check debug token (in dev/preview) or reCAPTCHA site key (in production) is registered for project ${projectLabel}.`;
    case 'auth/popup-blocked':
      return 'Sign-in popup was blocked by your browser (auth/popup-blocked). Allow popups for this site and try again.';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Google sign-in popup was closed before completing authentication. Please try again.';
    case 'auth/network-request-failed':
      return 'Network error while contacting Firebase Authentication. Check your internet connection and retry.';
    case 'auth/email-already-in-use':
      return 'An account with this email address already exists. Try signing in or resetting your password.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Invalid email or password. Please check your credentials and try again.';
    case 'auth/weak-password':
      return 'Password is too weak. Please choose a stronger password with at least 6 characters.';
    case 'auth/too-many-requests':
      return 'Too many authentication attempts. Wait a moment and try again.';
    default:
      if (/\b403\b/.test(rawMessage) || /PERMISSION_DENIED/i.test(rawMessage)) {
        return `Authentication request was denied (403 PERMISSION_DENIED). Confirm App Check and Authentication are properly configured for project ${projectLabel}.`;
      }
      return rawMessage || 'Authentication failed.';
  }
}

export async function signInWithGooglePopup(): Promise<User> {
  assertFirebaseConfigured();
  await persistenceReady;
  const credential = await signInWithPopup(auth, googleProvider);
  return credential.user;
}

export async function registerWithEmail(
  email: string,
  password: string,
  displayName: string
): Promise<User> {
  assertFirebaseConfigured();
  await persistenceReady;
  const credential = await createUserWithEmailAndPassword(auth, email.trim(), password);
  if (displayName.trim()) {
    await updateProfile(credential.user, { displayName: displayName.trim().slice(0, 120) });
  }
  try {
    await sendEmailVerification(credential.user);
  } catch {
    // Non-fatal if verification email rate-limited
  }
  return credential.user;
}

export async function loginWithEmail(email: string, password: string): Promise<User> {
  assertFirebaseConfigured();
  await persistenceReady;
  const credential = await signInWithEmailAndPassword(auth, email.trim(), password);
  return credential.user;
}

export async function resetUserPassword(email: string): Promise<void> {
  assertFirebaseConfigured();
  await sendPasswordResetEmail(auth, email.trim());
}

export async function resendVerificationEmail(): Promise<void> {
  assertFirebaseConfigured();
  if (!auth.currentUser) {
    throw new Error('No authenticated user found.');
  }
  await sendEmailVerification(auth.currentUser);
}

export async function refreshCurrentUser(): Promise<User | null> {
  if (!isFirebaseConfigured || !auth.currentUser) return null;
  await auth.currentUser.reload();
  return auth.currentUser;
}

export async function updateUserDisplayName(displayName: string): Promise<void> {
  assertFirebaseConfigured();
  if (!auth.currentUser) {
    throw new Error('You must be signed in to update your profile.');
  }
  await updateProfile(auth.currentUser, { displayName: displayName.trim().slice(0, 120) });
}

export async function logoutUser(): Promise<void> {
  if (!isFirebaseConfigured) return;
  await signOut(auth);
}

export function subscribeToAuthState(callback: (user: User | null) => void): () => void {
  if (!isFirebaseConfigured) {
    callback(null);
    return () => {};
  }
  return onAuthStateChanged(auth, callback);
}
