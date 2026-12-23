import {
  getApp,
  getApps,
  initializeApp,
  type FirebaseApp,
  type FirebaseOptions,
} from 'firebase/app';
import {
  GoogleAuthProvider,
  getAuth,
  linkWithPopup,
  signInAnonymously,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocsFromServer,
  getFirestore,
  limit,
  query,
  where,
} from 'firebase/firestore';
import { getFunctions } from 'firebase/functions';
import { getDownloadURL, getStorage, ref } from 'firebase/storage';

export const EXPECTED_FIREBASE_PROJECT_ID = 'palm-metric-app' as const;
export const EXPECTED_FIRESTORE_DATABASE_ID = '(default)' as const;

export class FirebaseProjectIdentityError extends Error {
  readonly code = 'firebase/invalid-project-identity';

  constructor(message: string) {
    super(message);
    this.name = 'FirebaseProjectIdentityError';
  }
}

export function assertExpectedFirebaseProjectId(
  projectId: unknown,
): asserts projectId is typeof EXPECTED_FIREBASE_PROJECT_ID {
  if (typeof projectId !== 'string' || projectId.trim().length === 0) {
    throw new FirebaseProjectIdentityError(
      `Firebase configuration error: projectId is missing or empty; expected "${EXPECTED_FIREBASE_PROJECT_ID}".`,
    );
  }
  if (projectId !== EXPECTED_FIREBASE_PROJECT_ID) {
    throw new FirebaseProjectIdentityError(
      `Firebase configuration error: unexpected projectId; expected "${EXPECTED_FIREBASE_PROJECT_ID}".`,
    );
  }
}

export interface FirebaseAppBootstrapAdapter {
  getApps: () => readonly FirebaseApp[];
  getApp: () => FirebaseApp;
  initializeApp: (config: FirebaseOptions) => FirebaseApp;
}

const defaultFirebaseAppBootstrapAdapter: FirebaseAppBootstrapAdapter = {
  getApps,
  getApp,
  initializeApp,
};

export function initializeVerifiedFirebaseApp(
  config: FirebaseOptions,
  adapter: FirebaseAppBootstrapAdapter = defaultFirebaseAppBootstrapAdapter,
): FirebaseApp {
  assertExpectedFirebaseProjectId(config?.projectId);

  const existingApps = adapter.getApps();
  const resolvedApp =
    existingApps.length > 0 ? adapter.getApp() : adapter.initializeApp(config);

  assertExpectedFirebaseProjectId(resolvedApp?.options?.projectId);
  return resolvedApp;
}

// Connected to the same Firebase project ("palm-metric-app") used by the Palm Metric Admin App
const firebaseConfig = {
  apiKey: 'AIzaSyBmmyvlE3GKl8PVc1LHNBZOsl_MkqCWPlo',
  authDomain: 'palm-metric-app.firebaseapp.com',
  projectId: EXPECTED_FIREBASE_PROJECT_ID,
  storageBucket: 'palm-metric-app.firebasestorage.app',
  messagingSenderId: '522581928710',
  appId: '1:522581928710:web:993ecee99d938707fc8c87',
  measurementId: 'G-2JWQ84KMLT',
};

const app = initializeVerifiedFirebaseApp(firebaseConfig);

export const activeProjectId = app.options.projectId as typeof EXPECTED_FIREBASE_PROJECT_ID;
export const activeFirestoreDatabaseId = EXPECTED_FIRESTORE_DATABASE_ID;
export const db = getFirestore(app);
export const auth = getAuth(app);
export const storage = getStorage(app);
const functionsRegion =
  import.meta.env?.VITE_FIREBASE_FUNCTIONS_REGION || 'us-central1';
export const functions = getFunctions(app, functionsRegion);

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

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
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
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocsFromServer(
      query(collection(db, 'menu'), where('inStock', '==', true), limit(1)),
    );
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();

export type GoogleAuthFlowErrorCode =
  | 'credential-already-in-use'
  | 'popup-cancelled'
  | 'configuration-error'
  | 'unauthorized-domain'
  | 'network-error'
  | 'unknown';

export class GoogleAuthFlowError extends Error {
  readonly code: string;
  readonly flowCode: GoogleAuthFlowErrorCode;

  constructor(code: string, message: string, flowCode: GoogleAuthFlowErrorCode) {
    super(message);
    this.name = 'GoogleAuthFlowError';
    this.code = code;
    this.flowCode = flowCode;
  }
}

export interface GoogleSignInAdapter {
  getCurrentUser: () => User | null;
  createProvider: () => GoogleAuthProvider;
  linkWithPopup: (user: User, provider: GoogleAuthProvider) => Promise<{ user: User }>;
  signInWithPopup: (provider: GoogleAuthProvider) => Promise<{ user: User }>;
}

const defaultGoogleSignInAdapter: GoogleSignInAdapter = {
  getCurrentUser: () => auth.currentUser,
  createProvider: () => {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    return provider;
  },
  linkWithPopup: (user, provider) => linkWithPopup(user, provider),
  signInWithPopup: (provider) => signInWithPopup(auth, provider),
};

function extractFirebaseAuthErrorCode(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const raw = (err as { code?: unknown }).code;
    if (typeof raw === 'string') return raw.trim();
  }
  return '';
}

function mapGoogleAuthError(err: unknown): GoogleAuthFlowError {
  if (err instanceof GoogleAuthFlowError) return err;
  const code = extractFirebaseAuthErrorCode(err) || 'auth/unknown';
  const rawMessage = err instanceof Error ? err.message : String(err);

  if (code === 'auth/credential-already-in-use') {
    return new GoogleAuthFlowError(
      code,
      'This Google account is already associated with an existing account. Your guest session and orders remain preserved.',
      'credential-already-in-use',
    );
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return new GoogleAuthFlowError(code, 'Google sign-in popup was cancelled.', 'popup-cancelled');
  }
  if (code === 'auth/configuration-not-found' || code === 'auth/operation-not-allowed') {
    return new GoogleAuthFlowError(code, rawMessage || 'Google Sign-In is disabled.', 'configuration-error');
  }
  if (code === 'auth/unauthorized-domain') {
    return new GoogleAuthFlowError(code, rawMessage || 'Unauthorized domain.', 'unauthorized-domain');
  }
  if (code === 'auth/network-request-failed') {
    return new GoogleAuthFlowError(code, 'Network error during Google sign-in.', 'network-error');
  }
  return new GoogleAuthFlowError(code, rawMessage || 'Unable to complete Google sign-in.', 'unknown');
}

export async function signInWithGooglePreservingGuest(
  adapter: GoogleSignInAdapter = defaultGoogleSignInAdapter,
): Promise<User> {
  const existingUser = adapter.getCurrentUser();
  const provider = adapter.createProvider();

  if (existingUser?.isAnonymous) {
    try {
      const linked = await adapter.linkWithPopup(existingUser, provider);
      return linked.user;
    } catch (err) {
      const code = extractFirebaseAuthErrorCode(err);
      if (code === 'auth/provider-already-linked') {
        // Guest UID is already linked; preserve existing identity safely.
        return adapter.getCurrentUser() ?? existingUser;
      }
      // Never fall back to signInWithPopup from an anonymous session:
      // switching UIDs would orphan guest-owned /orderRequests and /orders.
      throw mapGoogleAuthError(err);
    }
  }

  try {
    const cred = await adapter.signInWithPopup(provider);
    return cred.user;
  } catch (err) {
    throw mapGoogleAuthError(err);
  }
}

export async function signInWithGoogle(): Promise<User> {
  return signInWithGooglePreservingGuest();
}

let pendingGuestSignIn: Promise<{ user: User | null; errorCode?: string }> | null = null;

export async function ensureGuestFirebaseSession(): Promise<{
  user: User | null;
  errorCode?: string;
}> {
  if (auth.currentUser) {
    return { user: auth.currentUser };
  }
  if (pendingGuestSignIn) {
    return pendingGuestSignIn;
  }

  pendingGuestSignIn = (async () => {
    try {
      const cred = await signInAnonymously(auth);
      return { user: cred.user };
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : 'auth/unknown';
      console.warn('Anonymous guest auth unavailable in Firebase project:', code, err);
      return { user: null, errorCode: code };
    } finally {
      pendingGuestSignIn = null;
    }
  })();

  return pendingGuestSignIn;
}

export async function signInAsGuest(): Promise<User | null> {
  const result = await ensureGuestFirebaseSession();
  return result.user;
}

export async function signOutFirebase(): Promise<void> {
  await signOut(auth);
}

const mediaAssetPromiseCache = new Map<string, Promise<string>>();

function extractMediaAssetId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const patterns = [
    /^firestore-media:\/\/([a-zA-Z0-9_-]+)$/i,
    /^firestore-media\/([a-zA-Z0-9_-]+)$/i,
    /^\/?mediaAssets\/([a-zA-Z0-9_-]+)$/i,
  ];
  for (const rx of patterns) {
    const m = trimmed.match(rx);
    if (m?.[1]) return m[1];
  }
  return null;
}

function toDataUrl(payload: string, mimeType: string): string {
  const trimmed = payload.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('data:')) return trimmed;
  return `data:${mimeType || 'image/jpeg'};base64,${trimmed}`;
}

async function fetchMediaAssetChunk(
  assetId: string,
  index: number,
): Promise<{ index: number; data: string } | null> {
  const candidateIds = [String(index), `chunk_${index}`, `chunk-${index}`];
  for (const chunkId of candidateIds) {
    const snap = await getDoc(doc(db, 'mediaAssets', assetId, 'chunks', chunkId));
    if (snap.exists()) {
      const d = snap.data();
      return {
        index: typeof d.index === 'number' ? d.index : index,
        data: typeof d.data === 'string' ? d.data : '',
      };
    }
  }
  return null;
}

async function loadMediaAssetFromFirestore(assetId: string): Promise<string> {
  try {
    const assetSnap = await getDoc(doc(db, 'mediaAssets', assetId));
    if (!assetSnap.exists()) return '';

    const data = assetSnap.data();
    const mimeType = typeof data.mimeType === 'string' ? data.mimeType : 'image/jpeg';

    if (typeof data.inlineData === 'string' && data.inlineData.trim().length > 0) {
      return toDataUrl(data.inlineData, mimeType);
    }

    const chunkCount = typeof data.chunkCount === 'number' ? data.chunkCount : 0;
    if (chunkCount > 0) {
      const chunkIndices = Array.from({ length: chunkCount }, (_, idx) => idx);
      const chunks = await Promise.all(
        chunkIndices.map((idx) => fetchMediaAssetChunk(assetId, idx)),
      );
      const validChunks = chunks
        .filter((c): c is { index: number; data: string } => Boolean(c && c.data))
        .sort((a, b) => a.index - b.index);
      if (validChunks.length > 0) {
        const joined = validChunks.map((c) => c.data).join('');
        return toDataUrl(joined, mimeType);
      }
    }

    return '';
  } catch (error) {
    console.warn('Unable to load Firestore mediaAsset:', assetId, error);
    return '';
  }
}

export async function resolveStorageUrl(rawUrl: string | undefined | null): Promise<string> {
  if (!rawUrl) return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';

  const assetId = extractMediaAssetId(trimmed);
  if (assetId) {
    const cached = mediaAssetPromiseCache.get(assetId);
    if (cached) return cached;

    const pending = loadMediaAssetFromFirestore(assetId).then((url) => {
      if (!url) mediaAssetPromiseCache.delete(assetId);
      return url;
    });
    mediaAssetPromiseCache.set(assetId, pending);
    return pending;
  }

  if (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('data:') ||
    trimmed.startsWith('blob:')
  ) {
    return trimmed;
  }

  try {
    const storageRef = ref(storage, trimmed);
    return await getDownloadURL(storageRef);
  } catch (error) {
    console.warn('Unable to resolve Firebase Storage media path:', trimmed, error);
    return '';
  }
}
