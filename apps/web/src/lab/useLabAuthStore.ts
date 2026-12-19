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
import { deleteLabDb } from '@/lab/db';
import {
  getLabSyncEngine,
  startLabSyncEngine,
  stopLabSyncEngine,
} from '@/lab/syncEngine';
import { useLabQuizStore } from '@/lab/useLabQuizStore';

export type LabAuthStatus = 'booting' | 'authenticated' | 'unauthenticated';

interface LabAuthState {
  status: LabAuthStatus;
  user: AuthUserSummary | null;
  sessionExpired: boolean;
  savedAccounts: SavedAccountItem[];
  switchingAccount: boolean;
  bootstrap: () => Promise<void>;
  login: (username: string, password: string) => Promise<void>;
  signup: (username: string, password: string) => Promise<void>;
  logout: (clearLocalDb?: boolean, logoutAll?: boolean) => Promise<void>;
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
      set({
        status: 'authenticated',
        sessionExpired: false,
        user: { id: localClaims.id, username: localClaims.username, isAdmin: localClaims.isAdmin },
      });
      startLabSyncEngine(localClaims.id);
      try {
        const res = await authApi.me();
        set({ user: res.user, sessionExpired: false });
      } catch {
        // offline or handled by onSessionExpired
      }
      void get().fetchSavedAccounts();
      return;
    }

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
        startLabSyncEngine(claims.id);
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
      await getLabSyncEngine()?.syncNow({ quiet: true });
    } catch {
      // ignore flush error
    }
    const res = await authApi.login(username, password);
    useLabQuizStore.getState().detachSession();
    stopLabSyncEngine();
    setStoredToken(res.token);
    const claims = parseJwtSub(res.token);
    const nextUser: AuthUserSummary = {
      id: res.user.id,
      username: res.user.username,
      isAdmin: claims?.isAdmin ?? Boolean(res.user.isAdmin),
    };
    set({ status: 'authenticated', user: nextUser, sessionExpired: false });
    startLabSyncEngine(res.user.id);
    void get().refreshMe();
    void get().fetchSavedAccounts();
  },

  signup: async (username, password) => {
    try {
      await getLabSyncEngine()?.syncNow({ quiet: true });
    } catch {
      // ignore
    }
    const res = await authApi.signup(username, password);
    useLabQuizStore.getState().detachSession();
    stopLabSyncEngine();
    setStoredToken(res.token);
    const claims = parseJwtSub(res.token);
    const nextUser: AuthUserSummary = {
      id: res.user.id,
      username: res.user.username,
      isAdmin: claims?.isAdmin ?? false,
    };
    set({ status: 'authenticated', user: nextUser, sessionExpired: false });
    startLabSyncEngine(res.user.id);
    void get().refreshMe();
    void get().fetchSavedAccounts();
  },

  logout: async (clearLocalDb = true, logoutAll = false) => {
    const uid = get().user?.id;
    useLabQuizStore.getState().detachSession();
    stopLabSyncEngine();
    setStoredToken(null);
    await authApi.logout(logoutAll);
    if (clearLocalDb && uid) {
      await deleteLabDb(uid).catch(() => undefined);
    }
    set({ status: 'unauthenticated', user: null, sessionExpired: false });
    void get().fetchSavedAccounts();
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
        await getLabSyncEngine()?.syncNow({ quiet: true });
      } catch {
        // ignore
      }
      const res = await authApi.switchAccount(targetUserId);
      useLabQuizStore.getState().detachSession();
      stopLabSyncEngine();
      setStoredToken(res.token);
      const claims = parseJwtSub(res.token);
      const nextUser: AuthUserSummary = {
        id: res.user.id,
        username: res.user.username,
        isAdmin: claims?.isAdmin ?? Boolean(res.user.isAdmin),
      };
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
    if (ev.key !== TOKEN_STORAGE_KEY) return;
    const nextToken = ev.newValue;
    const st = useLabAuthStore.getState();
    if (!nextToken) {
      if (st.status === 'authenticated') {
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
    }
  });
}
