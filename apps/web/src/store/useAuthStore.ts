import { create } from 'zustand';
import {
  TOKEN_STORAGE_KEY,
  authApi,
  getStoredToken,
  onSessionExpired,
  parseJwtSub,
  setStoredToken,
  type AuthUserSummary,
  type SavedAccountItem,
} from '@/lib/api';
import { deleteUserDb } from '@/db';
import { getSyncEngine, startSyncEngine, stopSyncEngine } from '@/sync/engine';
import { useQuizStore } from '@/store/useQuizStore';

export type AuthStatus = 'booting' | 'authenticated' | 'unauthenticated';

export interface LogoutResult {
  ok: boolean;
  reason?: 'PENDING_DETECTED' | 'OUTBOX_UNKNOWN';
  pendingCount?: number | null;
  quarantinedCount?: number | null;
}

interface AuthState {
  status: AuthStatus;
  user: AuthUserSummary | null;
  sessionExpired: boolean;
  savedAccounts: SavedAccountItem[];
  switchingAccount: boolean;
  bootstrap: () => Promise<void>;
  login: (username: string, password: string) => Promise<void>;
  signup: (username: string, password: string) => Promise<void>;
  logout: (
    clearLocalDb?: boolean,
    logoutAll?: boolean,
    opts?: { requireEmptyOutbox?: boolean },
  ) => Promise<LogoutResult>;
  refreshMe: () => Promise<void>;
  fetchSavedAccounts: () => Promise<SavedAccountItem[]>;
  switchAccount: (targetUserId: string) => Promise<void>;
  removeSavedAccount: (targetUserId: string) => Promise<void>;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  status: 'booting',
  user: null,
  sessionExpired: false,
  savedAccounts: [],
  switchingAccount: false,

  bootstrap: async () => {
    const token = getStoredToken();
    const localClaims = token ? parseJwtSub(token) : null;

    if (localClaims) {
      // Offline-first boot: immediately hydrate local IndexedDB + UI while validating in background
      set({
        status: 'authenticated',
        sessionExpired: false,
        user: { id: localClaims.id, username: localClaims.username, isAdmin: localClaims.isAdmin },
      });
      startSyncEngine(localClaims.id);
      try {
        const res = await authApi.me();
        set({ user: res.user, sessionExpired: false });
      } catch {
        // Offline or expired (onSessionExpired sets sessionExpired=true if refresh failed)
      }
      void get().fetchSavedAccounts();
      return;
    }

    // No stored access token — try HttpOnly refresh cookie silently
    const refreshed = await authApi.refresh();
    if (refreshed?.ok && refreshed.token) {
      setStoredToken(refreshed.token);
      const claims = parseJwtSub(refreshed.token);
      if (claims) {
        set({
          status: 'authenticated',
          sessionExpired: false,
          user: { id: claims.id, username: claims.username, isAdmin: claims.isAdmin },
        });
        startSyncEngine(claims.id);
        void get().refreshMe();
        void get().fetchSavedAccounts();
        return;
      }
    }

    set({ status: 'unauthenticated', user: null, sessionExpired: false });
    void get().fetchSavedAccounts();
  },

  login: async (username, password) => {
    try {
      await getSyncEngine()?.syncNow({ quiet: true });
    } catch {
      // ignore flush error before switch
    }
    const res = await authApi.login(username, password);
    useQuizStore.getState().detachSession();
    stopSyncEngine();
    setStoredToken(res.token);
    const claims = parseJwtSub(res.token);
    const nextUser: AuthUserSummary = {
      id: res.user.id,
      username: res.user.username,
      isAdmin: claims?.isAdmin ?? Boolean(res.user.isAdmin),
    };
    set({ status: 'authenticated', user: nextUser, sessionExpired: false });
    startSyncEngine(res.user.id);
    void get().refreshMe();
    void get().fetchSavedAccounts();
  },

  signup: async (username, password) => {
    try {
      await getSyncEngine()?.syncNow({ quiet: true });
    } catch {
      // ignore flush error before switch
    }
    const res = await authApi.signup(username, password);
    useQuizStore.getState().detachSession();
    stopSyncEngine();
    setStoredToken(res.token);
    const claims = parseJwtSub(res.token);
    const nextUser: AuthUserSummary = {
      id: res.user.id,
      username: res.user.username,
      isAdmin: claims?.isAdmin ?? false,
    };
    set({ status: 'authenticated', user: nextUser, sessionExpired: false });
    startSyncEngine(res.user.id);
    void get().refreshMe();
    void get().fetchSavedAccounts();
  },

  logout: async (clearLocalDb = true, logoutAll = false, opts) => {
    const uid = get().user?.id;
    const engine = getSyncEngine();

    // R5+R7: Before clearing local DB under safe sign-out, pause new writes and re-verify
    // BOTH outbox count AND quarantined ops count. Quarantined items are NOT uploaded to cloud
    // and must NEVER be silently wiped. Never treat query failure as zero.
    if (clearLocalDb && opts?.requireEmptyOutbox) {
      if (!engine) {
        return { ok: false, reason: 'OUTBOX_UNKNOWN', pendingCount: null, quarantinedCount: null };
      }
      engine.pauseWrites();
      const status = await engine.getUnsyncedStatus();
      if (!status.ok) {
        engine.resumeWrites();
        return { ok: false, reason: 'OUTBOX_UNKNOWN', pendingCount: null, quarantinedCount: null };
      }
      if (status.pendingCount > 0 || status.quarantinedCount > 0) {
        engine.resumeWrites();
        return {
          ok: false,
          reason: 'PENDING_DETECTED',
          pendingCount: status.pendingCount,
          quarantinedCount: status.quarantinedCount,
        };
      }
    }

    useQuizStore.getState().detachSession();
    stopSyncEngine();
    setStoredToken(null);
    await authApi.logout(logoutAll);
    if (clearLocalDb && uid) {
      await deleteUserDb(uid).catch(() => undefined);
    }
    set({ status: 'unauthenticated', user: null, sessionExpired: false });
    void get().fetchSavedAccounts();
    return { ok: true };
  },

  refreshMe: async () => {
    try {
      const res = await authApi.me();
      set({ user: res.user, sessionExpired: false });
    } catch {
      // ignore
    }
  },

  fetchSavedAccounts: async () => {
    try {
      const res = await authApi.accounts();
      const list = Array.isArray(res.accounts) ? res.accounts : [];
      set({ savedAccounts: list });
      return list;
    } catch {
      return get().savedAccounts;
    }
  },

  switchAccount: async (targetUserId) => {
    set({ switchingAccount: true });
    try {
      try {
        await getSyncEngine()?.syncNow({ quiet: true });
      } catch {
        // ignore pre-switch flush failure
      }
      const res = await authApi.switchAccount(targetUserId);
      useQuizStore.getState().detachSession();
      stopSyncEngine();
      setStoredToken(res.token);
      const claims = parseJwtSub(res.token);
      const nextUser: AuthUserSummary = {
        id: res.user.id,
        username: res.user.username,
        isAdmin: claims?.isAdmin ?? Boolean(res.user.isAdmin),
      };
      set({ status: 'authenticated', user: nextUser, sessionExpired: false });
      startSyncEngine(res.user.id);
      void get().refreshMe();
      await get().fetchSavedAccounts();
    } finally {
      set({ switchingAccount: false });
    }
  },

  removeSavedAccount: async (targetUserId) => {
    await authApi.removeAccount(targetUserId);
    if (get().user?.id === targetUserId) {
      useQuizStore.getState().detachSession();
      stopSyncEngine();
      setStoredToken(null);
      set({ status: 'unauthenticated', user: null, sessionExpired: false });
    }
    await get().fetchSavedAccounts();
  },
}));

onSessionExpired(() => {
  const st = useAuthStore.getState();
  if (st.status === 'authenticated') {
    useAuthStore.setState({ sessionExpired: true });
  }
});

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (ev) => {
    if (ev.key !== TOKEN_STORAGE_KEY) return;
    const nextToken = ev.newValue;
    const st = useAuthStore.getState();
    if (!nextToken) {
      if (st.status === 'authenticated') {
        useQuizStore.getState().detachSession();
        stopSyncEngine();
        useAuthStore.setState({ status: 'unauthenticated', user: null, sessionExpired: false });
        void useAuthStore.getState().fetchSavedAccounts();
      }
      return;
    }
    const claims = parseJwtSub(nextToken);
    if (!claims) return;
    if (st.user?.id !== claims.id || st.status !== 'authenticated') {
      useQuizStore.getState().detachSession();
      stopSyncEngine();
      useAuthStore.setState({
        status: 'authenticated',
        user: { id: claims.id, username: claims.username, isAdmin: claims.isAdmin },
        sessionExpired: false,
      });
      startSyncEngine(claims.id);
      void useAuthStore.getState().refreshMe();
      void useAuthStore.getState().fetchSavedAccounts();
    } else if (st.sessionExpired) {
      useAuthStore.setState({ sessionExpired: false });
    }
  });
}
