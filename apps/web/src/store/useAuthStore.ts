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
import { purgeUserLocalData } from '@/lib/localCleanup';
import { getSyncEngine, startSyncEngine, stopSyncEngine } from '@/sync/engine';
import { useQuizStore } from '@/store/useQuizStore';
import { flushPendingUiPrefs, useUiStore } from '@/store/useUiStore';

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
      useUiStore.getState().bindAccountPrefs(localClaims.id);
      set({
        status: 'authenticated',
        sessionExpired: false,
        user: { id: localClaims.id, username: localClaims.username, isAdmin: localClaims.isAdmin },
      });
      startSyncEngine(localClaims.id);
      try {
        const res = await authApi.me(localClaims.id);
        const cur = get();
        if (cur.status === 'authenticated' && cur.user?.id === res.user.id && res.user.id === localClaims.id) {
          useUiStore.getState().bindAccountPrefs(res.user.id, res.user.uiPrefs ?? {});
          set({ user: res.user, sessionExpired: false });
        }
      } catch {
        // Offline or expired (onSessionExpired sets sessionExpired=true if refresh failed)
      }
      if (get().status === 'authenticated' && get().user?.id === localClaims.id) {
        void get().fetchSavedAccounts();
      }
      return;
    }

    // No stored access token — try HttpOnly refresh cookie silently
    const refreshed = await authApi.refresh();
    if (get().status !== 'booting') return;
    if (refreshed?.ok && refreshed.token) {
      setStoredToken(refreshed.token);
      const claims = parseJwtSub(refreshed.token);
      if (claims) {
        useUiStore.getState().bindAccountPrefs(claims.id, refreshed.user?.uiPrefs);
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

    if (get().status === 'booting') {
      set({ status: 'unauthenticated', user: null, sessionExpired: false });
      void get().fetchSavedAccounts();
    }
  },

  login: async (username, password) => {
    flushPendingUiPrefs();
    try {
      await getSyncEngine()?.syncNow({ quiet: true });
    } catch {
      // ignore flush error before switch
    }
    const res = await authApi.login(username, password);
    useUiStore.getState().dismissDialog();
    useQuizStore.getState().detachSession();
    stopSyncEngine();
    setStoredToken(res.token);
    const claims = parseJwtSub(res.token);
    const nextUser: AuthUserSummary = {
      id: res.user.id,
      username: res.user.username,
      isAdmin: claims?.isAdmin ?? Boolean(res.user.isAdmin),
      uiPrefs: res.user.uiPrefs,
    };
    useUiStore.getState().bindAccountPrefs(res.user.id, res.user.uiPrefs ?? {});
    set({ status: 'authenticated', user: nextUser, sessionExpired: false });
    startSyncEngine(res.user.id);
    void get().refreshMe();
    void get().fetchSavedAccounts();
  },

  signup: async (username, password) => {
    flushPendingUiPrefs();
    try {
      await getSyncEngine()?.syncNow({ quiet: true });
    } catch {
      // ignore flush error before switch
    }
    const res = await authApi.signup(username, password);
    useUiStore.getState().dismissDialog();
    useQuizStore.getState().detachSession();
    stopSyncEngine();
    setStoredToken(res.token);
    const claims = parseJwtSub(res.token);
    const nextUser: AuthUserSummary = {
      id: res.user.id,
      username: res.user.username,
      isAdmin: claims?.isAdmin ?? false,
      uiPrefs: res.user.uiPrefs,
    };
    useUiStore.getState().bindAccountPrefs(res.user.id, res.user.uiPrefs ?? {});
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

    flushPendingUiPrefs();
    useUiStore.getState().bindAccountPrefs(null);
    useUiStore.getState().dismissDialog();
    useQuizStore.getState().detachSession();
    stopSyncEngine();
    try {
      await authApi.logout(logoutAll);
    } finally {
      setStoredToken(null);
    }
    if (clearLocalDb) {
      await purgeUserLocalData(uid);
    }
    set({ status: 'unauthenticated', user: null, sessionExpired: false });
    void get().fetchSavedAccounts();
    return { ok: true };
  },

  refreshMe: async () => {
    const expectedUid = get().user?.id;
    if (!expectedUid || get().status !== 'authenticated') return;
    try {
      const res = await authApi.me(expectedUid);
      const cur = get();
      if (cur.status === 'authenticated' && cur.user?.id === expectedUid && res.user.id === expectedUid) {
        useUiStore.getState().bindAccountPrefs(res.user.id, res.user.uiPrefs ?? {});
        set({ user: res.user, sessionExpired: false });
      }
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
      flushPendingUiPrefs();
      try {
        await getSyncEngine()?.syncNow({ quiet: true });
      } catch {
        // ignore pre-switch flush failure
      }
      const res = await authApi.switchAccount(targetUserId);
      useUiStore.getState().dismissDialog();
      useQuizStore.getState().detachSession();
      stopSyncEngine();
      setStoredToken(res.token);
      const claims = parseJwtSub(res.token);
      const nextUser: AuthUserSummary = {
        id: res.user.id,
        username: res.user.username,
        isAdmin: claims?.isAdmin ?? Boolean(res.user.isAdmin),
        uiPrefs: res.user.uiPrefs,
      };
      useUiStore.getState().bindAccountPrefs(res.user.id, res.user.uiPrefs ?? {});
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
      useUiStore.getState().bindAccountPrefs(null);
      useUiStore.getState().dismissDialog();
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
    if (ev.key !== null && ev.key !== TOKEN_STORAGE_KEY) return;
    const nextToken = ev.key === null ? getStoredToken() : ev.newValue;
    const st = useAuthStore.getState();
    if (!nextToken) {
      if (st.status === 'authenticated') {
        useUiStore.getState().bindAccountPrefs(null);
        useUiStore.getState().dismissDialog();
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
      useUiStore.getState().bindAccountPrefs(claims.id);
      useUiStore.getState().dismissDialog();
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
      void getSyncEngine()?.syncNow({ quiet: true });
    }
  });
}
