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
import {
  getLabSyncEngine,
  startLabSyncEngine,
  stopLabSyncEngine,
} from '@/lab/syncEngine';
import { useLabQuizStore } from '@/lab/useLabQuizStore';
import { flushPendingUiPrefs, useUiStore } from '@/store/useUiStore';

export type LabAuthStatus = 'booting' | 'authenticated' | 'unauthenticated';

export interface LabLogoutResult {
  ok: boolean;
  reason?: 'PENDING_DETECTED' | 'OUTBOX_UNKNOWN';
  pendingCount?: number | null;
  quarantinedCount?: number | null;
}

function dismissOpenUiDialog(): void {
  const ui = useUiStore.getState();
  if (ui.dialog) {
    ui.closeDialog(ui.dialog.mode === 'prompt' ? null : false);
  }
}

interface LabAuthState {
  status: LabAuthStatus;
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
  ) => Promise<LabLogoutResult>;
  refreshMe: () => Promise<void>;
  fetchSavedAccounts: () => Promise<SavedAccountItem[]>;
  switchAccount: (targetUserId: string) => Promise<void>;
  removeSavedAccount: (targetUserId: string) => Promise<void>;
}

export const useLabAuthStore = create<LabAuthState>((set, get) => ({
  status: 'booting',
  user: null,
  sessionExpired: false,
  savedAccounts: [],
  switchingAccount: false,

  bootstrap: async () => {
    const token = getStoredToken();
    const localClaims = token ? parseJwtSub(token) : null;

    if (localClaims) {
      useUiStore.getState().bindAccountPrefs(localClaims.id);
      set({
        status: 'authenticated',
        sessionExpired: false,
        user: { id: localClaims.id, username: localClaims.username, isAdmin: localClaims.isAdmin },
      });
      startLabSyncEngine(localClaims.id);
      const expectedUid = localClaims.id;
      try {
        const res = await authApi.me(expectedUid);
        const cur = get();
        if (
          cur.status === 'authenticated' &&
          cur.user?.id === expectedUid &&
          res.user.id === expectedUid
        ) {
          useUiStore.getState().bindAccountPrefs(res.user.id, res.user.uiPrefs ?? {});
          set({ user: res.user, sessionExpired: false });
        }
      } catch {
        // offline or handled by onSessionExpired
      }
      void get().fetchSavedAccounts();
      return;
    }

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
        startLabSyncEngine(claims.id);
        void get().refreshMe();
        void get().fetchSavedAccounts();
        return;
      }
    }

    if (get().status !== 'booting') return;
    set({ status: 'unauthenticated', user: null, sessionExpired: false });
    void get().fetchSavedAccounts();
  },

  login: async (username, password) => {
    const prevUid = get().user?.id;
    const prevStatus = get().status;
    flushPendingUiPrefs();
    try {
      await getLabSyncEngine()?.syncNow({ quiet: true });
    } catch {
      // ignore flush error
    }
    const res = await authApi.login(username, password);
    const claims = parseJwtSub(res.token);
    const nextUser: AuthUserSummary = {
      id: res.user.id,
      username: res.user.username,
      isAdmin: claims?.isAdmin ?? Boolean(res.user.isAdmin),
      uiPrefs: res.user.uiPrefs,
    };
    const isSameUserReauth = prevStatus === 'authenticated' && prevUid === res.user.id;
    setStoredToken(res.token);
    useUiStore.getState().bindAccountPrefs(res.user.id, res.user.uiPrefs ?? {});
    if (isSameUserReauth) {
      // Same-user re-authentication preserves active quiz session & LabSyncEngine
      set({ status: 'authenticated', user: nextUser, sessionExpired: false });
      const activeEngine = getLabSyncEngine();
      if (activeEngine && activeEngine.userId === res.user.id) {
        void activeEngine.syncNow({ quiet: true });
      } else {
        startLabSyncEngine(res.user.id);
      }
      void get().refreshMe();
      void get().fetchSavedAccounts();
      return;
    }

    dismissOpenUiDialog();
    useLabQuizStore.getState().detachSession();
    stopLabSyncEngine();
    set({ status: 'authenticated', user: nextUser, sessionExpired: false });
    startLabSyncEngine(res.user.id);
    void get().refreshMe();
    void get().fetchSavedAccounts();
  },

  signup: async (username, password) => {
    flushPendingUiPrefs();
    try {
      await getLabSyncEngine()?.syncNow({ quiet: true });
    } catch {
      // ignore
    }
    const res = await authApi.signup(username, password);
    dismissOpenUiDialog();
    useLabQuizStore.getState().detachSession();
    stopLabSyncEngine();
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
    startLabSyncEngine(res.user.id);
    void get().refreshMe();
    void get().fetchSavedAccounts();
  },

  logout: async (clearLocalDb = true, logoutAll = false, opts) => {
    const uid = get().user?.id;
    const engine = getLabSyncEngine();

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
    dismissOpenUiDialog();
    useLabQuizStore.getState().detachSession();
    stopLabSyncEngine();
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
      if (
        cur.status === 'authenticated' &&
        cur.user?.id === expectedUid &&
        res.user.id === expectedUid
      ) {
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
        await getLabSyncEngine()?.syncNow({ quiet: true });
      } catch {
        // ignore
      }
      const res = await authApi.switchAccount(targetUserId);
      dismissOpenUiDialog();
      useLabQuizStore.getState().detachSession();
      stopLabSyncEngine();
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
      startLabSyncEngine(res.user.id);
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
      dismissOpenUiDialog();
      useLabQuizStore.getState().detachSession();
      stopLabSyncEngine();
      setStoredToken(null);
      set({ status: 'unauthenticated', user: null, sessionExpired: false });
    }
    await get().fetchSavedAccounts();
  },
}));

onSessionExpired(() => {
  const st = useLabAuthStore.getState();
  if (st.status === 'authenticated') {
    useLabAuthStore.setState({ sessionExpired: true });
  }
});

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (ev) => {
    if (ev.key !== null && ev.key !== TOKEN_STORAGE_KEY) return;
    const nextToken = ev.key === null ? getStoredToken() : ev.newValue;
    const st = useLabAuthStore.getState();
    if (!nextToken) {
      if (st.status === 'authenticated') {
        useUiStore.getState().bindAccountPrefs(null);
        dismissOpenUiDialog();
        useLabQuizStore.getState().detachSession();
        stopLabSyncEngine();
        useLabAuthStore.setState({ status: 'unauthenticated', user: null, sessionExpired: false });
        void useLabAuthStore.getState().fetchSavedAccounts();
      }
      return;
    }
    const claims = parseJwtSub(nextToken);
    if (!claims) return;
    if (st.user?.id !== claims.id || st.status !== 'authenticated') {
      useUiStore.getState().bindAccountPrefs(claims.id);
      dismissOpenUiDialog();
      useLabQuizStore.getState().detachSession();
      stopLabSyncEngine();
      useLabAuthStore.setState({
        status: 'authenticated',
        user: { id: claims.id, username: claims.username, isAdmin: claims.isAdmin },
        sessionExpired: false,
      });
      startLabSyncEngine(claims.id);
      void useLabAuthStore.getState().refreshMe();
      void useLabAuthStore.getState().fetchSavedAccounts();
    } else if (st.sessionExpired) {
      useLabAuthStore.setState({ sessionExpired: false });
      void getLabSyncEngine()?.syncNow({ quiet: true });
    }
  });
}
