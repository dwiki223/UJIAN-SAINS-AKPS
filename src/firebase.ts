import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  type User,
} from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

export const WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/spreadsheets',
] as const;

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

const provider = new GoogleAuthProvider();
for (const scope of WORKSPACE_SCOPES) {
  provider.addScope(scope);
}
provider.setCustomParameters({ prompt: 'select_account' });

export type FirebaseConnectionStatus = 'checking' | 'connected' | 'offline' | 'error';

export interface FirebaseConnectionState {
  status: FirebaseConnectionStatus;
  detail: string;
}

let connectionState: FirebaseConnectionState = {
  status: 'checking',
  detail: 'Memeriksa koneksi Firestore...',
};
const connectionListeners = new Set<(state: FirebaseConnectionState) => void>();

function setConnectionState(next: FirebaseConnectionState) {
  connectionState = next;
  for (const listener of connectionListeners) {
    listener(next);
  }
}

export function getFirebaseConnectionState(): FirebaseConnectionState {
  return connectionState;
}

export function subscribeFirebaseConnection(
  listener: (state: FirebaseConnectionState) => void
): () => void {
  connectionListeners.add(listener);
  listener(connectionState);
  return () => {
    connectionListeners.delete(listener);
  };
}

// Strict in-memory cache for Google Workspace OAuth access token (never localStorage/sessionStorage)
let isSigningIn = false;
let cachedAccessToken: string | null = null;

export function initAuth(
  onAuthSuccess?: (user: User, token: string | null) => void,
  onAuthFailure?: () => void
) {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      if (cachedAccessToken) {
        onAuthSuccess?.(user, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        onAuthSuccess?.(user, null);
      }
    } else {
      cachedAccessToken = null;
      onAuthFailure?.();
    }
  });
}

function mapFirebaseAuthError(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : '';
  const message = error instanceof Error ? error.message : String(error);

  if (code === 'auth/popup-blocked') {
    return 'Pop-up login Google diblokir oleh browser. Izinkan pop-up untuk situs ini atau buka aplikasi di tab baru lalu coba lagi.';
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Jendela login Google ditutup sebelum selesai. Silakan klik tombol Sign in with Google lagi.';
  }
  if (code === 'auth/unauthorized-domain') {
    return `Domain (${window.location.hostname}) belum diizinkan pada Firebase Authentication.`;
  }
  if (code === 'auth/network-request-failed') {
    return 'Koneksi ke layanan autentikasi Google gagal. Periksa koneksi internet Anda lalu coba lagi.';
  }
  if (code === 'auth/operation-not-allowed') {
    return 'Login Google belum diaktifkan di Firebase Authentication.';
  }
  if (code === 'auth/account-exists-with-different-credential') {
    return 'Akun sudah terdaftar dengan metode login lain.';
  }
  return message || 'Gagal masuk dengan akun Google.';
}

export async function googleSignIn(): Promise<{ user: User; accessToken: string | null }> {
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    cachedAccessToken = credential?.accessToken ?? null;
    return { user: result.user, accessToken: cachedAccessToken };
  } catch (error) {
    throw new Error(mapFirebaseAuthError(error));
  } finally {
    isSigningIn = false;
  }
}

export async function getAccessToken(): Promise<string | null> {
  return cachedAccessToken;
}

export function clearAccessToken(): void {
  cachedAccessToken = null;
}

export async function logoutGoogle(): Promise<void> {
  await auth.signOut();
  cachedAccessToken = null;
}

export async function testConnection(): Promise<FirebaseConnectionState> {
  setConnectionState({ status: 'checking', detail: 'Memeriksa koneksi Firestore...' });
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    const next: FirebaseConnectionState = {
      status: 'connected',
      detail: 'Terhubung ke Firestore',
    };
    setConnectionState(next);
    return next;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
      const next: FirebaseConnectionState = {
        status: 'offline',
        detail: 'Klien offline atau konfigurasi Firestore tidak terjangkau.',
      };
      setConnectionState(next);
      return next;
    }
    if (
      msg.toLowerCase().includes('permission') ||
      msg.toLowerCase().includes('missing or insufficient')
    ) {
      // Server responded with security rules enforcement, meaning Firestore network link is active
      const next: FirebaseConnectionState = {
        status: 'connected',
        detail: 'Terhubung ke Firestore',
      };
      setConnectionState(next);
      return next;
    }
    const next: FirebaseConnectionState = {
      status: 'error',
      detail: msg || 'Gagal menguji koneksi Firestore.',
    };
    setConnectionState(next);
    return next;
  }
}

void testConnection();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function formatFirestoreErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  try {
    const parsed = JSON.parse(raw) as Partial<FirestoreErrorInfo>;
    if (parsed && typeof parsed.error === 'string') {
      const target = parsed.path ? ` pada ${parsed.path}` : '';
      return `Gagal sinkronisasi Firebase (${parsed.operationType || 'operasi'}${target}): ${parsed.error}`;
    }
  } catch {
    // Plain error string
  }
  return raw || 'Gagal terhubung ke Firebase Firestore.';
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}
