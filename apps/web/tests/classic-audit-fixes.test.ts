import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryEntry } from '@qs/shared';
import { deleteUserDb } from '../src/db';
import { SyncEngine, startSyncEngine, stopSyncEngine } from '../src/sync/engine';
import {
  apiFetch,
  authApi,
  getStoredToken,
  parseJwtSub,
  setStoredToken,
  syncApi,
} from '../src/lib/api';
import { useAuthStore } from '../src/store/useAuthStore';
import { useUiStore } from '../src/store/useUiStore';
import {
  clearUnfinishedQuizSnapshot,
  readUnfinishedQuizSnapshot,
  useQuizStore,
} from '../src/store/useQuizStore';

function makeFakeJwt(payload: Record<string, unknown>): string {
  const toB64Url = (str: string) => {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };
  const header = toB64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = toB64Url(JSON.stringify(payload));
  return `${header}.${body}.sig`;
}

describe('Classic sync & auth audit fixes', () => {
  const uidA = 'classic-audit-user-a';
  const uidB = 'classic-audit-user-b';

  beforeEach(async () => {
    localStorage.clear();
    setStoredToken(null);
    useUiStore.getState().dismissDialog();
    useQuizStore.getState().detachSession();
    stopSyncEngine();
    useAuthStore.setState({
      status: 'unauthenticated',
      user: null,
      sessionExpired: false,
      savedAccounts: [],
      switchingAccount: false,
    });
    await deleteUserDb(uidA);
    await deleteUserDb(uidB);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    useUiStore.getState().dismissDialog();
    useQuizStore.getState().detachSession();
    stopSyncEngine();
    setStoredToken(null);
    clearUnfinishedQuizSnapshot(uidA);
    clearUnfinishedQuizSnapshot(uidB);
    await deleteUserDb(uidA);
    await deleteUserDb(uidB);
  });

  it('P1-03: parseJwtSub decodes UTF-8 Chinese usernames accurately', () => {
    const token = makeFakeJwt({ sub: 'u-zh-1', username: '张三同学', role: 'user' });
    const claims = parseJwtSub(token);
    expect(claims).toEqual({ id: 'u-zh-1', username: '张三同学', isAdmin: false });
  });

  it('P1-05: refreshAccessToken does not overwrite token after logout or account switch', async () => {
    const tokenA = makeFakeJwt({ sub: uidA, username: 'alice', role: 'user' });
    const tokenB = makeFakeJwt({ sub: uidB, username: 'bob', role: 'user' });
    const freshTokenA = makeFakeJwt({ sub: uidA, username: 'alice', role: 'user', v: 2 });

    setStoredToken(tokenA);

    let resolveRefresh!: (resp: Response) => void;
    const refreshPromise = new Promise<Response>((resolve) => {
      resolveRefresh = resolve;
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      if (url === '/api/auth/refresh') return refreshPromise;
      return Promise.resolve(new Response(JSON.stringify({ error: 'expired' }), { status: 401 }));
    });

    const reqPromise = apiFetch('/api/auth/me').catch(() => null);
    // Allow initial 401 to trigger refresh
    await new Promise((r) => setTimeout(r, 10));

    // Simulate logout while refresh is in flight
    setStoredToken(null);
    resolveRefresh(
      new Response(JSON.stringify({ ok: true, token: freshTokenA }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    await reqPromise;
    expect(getStoredToken()).toBeNull();

    // Now test account switch while refresh is in flight
    setStoredToken(tokenA);
    let resolveRefresh2!: (resp: Response) => void;
    const refreshPromise2 = new Promise<Response>((resolve) => {
      resolveRefresh2 = resolve;
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      if (url === '/api/auth/refresh') return refreshPromise2;
      return Promise.resolve(new Response(JSON.stringify({ error: 'expired' }), { status: 401 }));
    });

    const reqPromise2 = apiFetch('/api/auth/me').catch(() => null);
    await new Promise((r) => setTimeout(r, 10));
    setStoredToken(tokenB);
    resolveRefresh2(
      new Response(JSON.stringify({ ok: true, token: freshTokenA }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    await reqPromise2;
    expect(getStoredToken()).toBe(tokenB);
  });

  it('P1-04: SyncEngine enforces writesPaused across all mutation methods', async () => {
    const engine = new SyncEngine(uidA);
    engine.pauseWrites();

    await expect(engine.appendHistory([{ rid: 'r1', id: 'q1', r: true, t: 1000 }])).rejects.toThrow();
    await expect(engine.softDeleteQuestions(['q1'])).rejects.toThrow();
    await expect(engine.restoreQuestion('q1')).rejects.toThrow();
    await expect(engine.restoreQuestionsBatch(['q1'])).rejects.toThrow();
    await expect(engine.destroyQuestionsBatch(['q1'])).rejects.toThrow();
    await expect(engine.emptyTrash()).rejects.toThrow();
    await expect(engine.clearHistory()).rejects.toThrow();
    await expect(engine.clearBank()).rejects.toThrow();
    await expect(engine.setFlagsBatch(['q1'], { starred: true })).rejects.toThrow();
    await expect(engine.restoreHiddenMistakes()).rejects.toThrow();
    await expect(engine.updateMeta({ bankName: 'Test' })).rejects.toThrow();
    await expect(
      engine.saveEnglishProgress('p1', { answers: { '1': 'A' }, graded: false, result: null }),
    ).rejects.toThrow();

    const discardRes = await engine.discardQuarantinedOp('op-1');
    expect(discardRes.ok).toBe(false);

    expect(await engine.db.outbox.count()).toBe(0);
    engine.destroy();
  });

  it('P1-08: Step 0 oversized append_history split rebinds queued update_history.dependsOnOpId', async () => {
    const engine = new SyncEngine(uidA);
    const entries: HistoryEntry[] = Array.from({ length: 2005 }, (_, i) => ({
      rid: `rid-${i}`,
      id: `q-${i % 10}`,
      r: false,
      t: 1000 + i,
    }));

    const oldOpId = 'legacy-oversized-op';
    await engine.db.outbox.bulkAdd([
      {
        opId: oldOpId,
        op: 'append_history',
        mutation: { opId: oldOpId, op: 'append_history', entries, lastPracticeTime: 3005 },
        createdAt: 1000,
      },
      {
        opId: 'upd-in-chunk-2',
        op: 'update_history',
        mutation: {
          opId: 'upd-in-chunk-2',
          op: 'update_history',
          rid: 'rid-1500',
          r: true,
          questionId: 'q-0',
          answeredAt: 2500,
          dependsOnOpId: oldOpId,
        },
        createdAt: 1001,
      },
    ]);

    const pushedOps: Array<{ opId: string; op: string; dependsOnOpId?: string; rids?: string[] }> = [];
    vi.spyOn(syncApi, 'push').mockImplementation(async (mutations) => {
      for (const m of mutations) {
        if (m.op === 'append_history') {
          pushedOps.push({ opId: m.opId, op: m.op, rids: m.entries.map((e) => e.rid) });
        } else if (m.op === 'update_history') {
          pushedOps.push({ opId: m.opId, op: m.op, dependsOnOpId: m.dependsOnOpId });
        }
      }
      return {
        ok: true,
        cursor: 10,
        version: 2,
        results: mutations.map((m) => ({ opId: m.opId, op: m.op, status: 'applied' as const })),
      };
    });
    vi.spyOn(syncApi, 'pull').mockResolvedValue({
      ok: true,
      cursor: 10,
      version: 2,
      historyResetRequired: false,
      meta: { bankName: null, lastPracticeTime: null },
      questions: [],
      history: [],
      flags: [],
      englishProgress: [],
    });

    const ok = await engine.syncNow({ quiet: true });
    expect(ok).toBe(true);

    const chunkContaining1500 = pushedOps.find(
      (o) => o.op === 'append_history' && o.rids?.includes('rid-1500'),
    );
    const updOp = pushedOps.find((o) => o.op === 'update_history');
    expect(chunkContaining1500).toBeDefined();
    expect(updOp?.dependsOnOpId).toBe(chunkContaining1500?.opId);
    expect(updOp?.dependsOnOpId).not.toBe(oldOpId);
    engine.destroy();
  });

  it('P1-06: useAuthStore.refreshMe ignores stale response after account switch or logout', async () => {
    const tokenA = makeFakeJwt({ sub: uidA, username: 'alice', role: 'user' });
    setStoredToken(tokenA);
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: uidA, username: 'alice', isAdmin: false },
      sessionExpired: false,
    });
    startSyncEngine(uidA);

    let resolveMeA!: (val: {
      ok: true;
      user: { id: string; username: string; isAdmin: boolean; createdAt: string };
    }) => void;
    vi.spyOn(authApi, 'me').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveMeA = resolve;
        }),
    );

    const mePromise = useAuthStore.getState().refreshMe();
    // Switch active user to B while A's /me is still pending
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: uidB, username: 'bob', isAdmin: false },
      sessionExpired: false,
    });
    resolveMeA({
      ok: true,
      user: { id: uidA, username: 'alice', isAdmin: false, createdAt: '2026-01-01' },
    });
    await mePromise;

    expect(useAuthStore.getState().user?.id).toBe(uidB);
    expect(useAuthStore.getState().user?.username).toBe('bob');
    stopSyncEngine();
  });

  it('P1-07 & P2: logout dismisses open confirm dialog and clears unfinished quiz snapshot when clearLocalDb=true', async () => {
    const tokenA = makeFakeJwt({ sub: uidA, username: 'alice', role: 'user' });
    setStoredToken(tokenA);
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: uidA, username: 'alice', isAdmin: false },
      sessionExpired: false,
    });
    startSyncEngine(uidA);

    vi.spyOn(authApi, 'logout').mockResolvedValue({ ok: true });

    // Seed an unfinished quiz snapshot for uidA
    useQuizStore.getState().setUserId(uidA);
    useQuizStore.getState().startSession({
      mode: 'random',
      questions: [
        {
          id: 'q-snap',
          type: 'tf',
          q: 'Test?',
          o: [],
          a: 'T',
          sub: 'S',
          chap: 'C',
          d: '',
          version: 1,
          deletedAt: null,
          updatedAt: Date.now(),
        },
      ],
    });
    useQuizStore.getState().recordAnswer('q-snap', {
      answered: true,
      userAns: 'T',
      ok: true,
      durationMs: 500,
    });
    expect(readUnfinishedQuizSnapshot(uidA)).not.toBeNull();

    const confirmPromise = useUiStore.getState().confirm({ message: 'dangerous op?' });
    expect(useUiStore.getState().dialog).not.toBeNull();

    await useAuthStore.getState().logout(true);

    expect(await confirmPromise).toBe(false);
    expect(useUiStore.getState().dialog).toBeNull();
    expect(readUnfinishedQuizSnapshot(uidA)).toBeNull();
  });

  it('P0-01: ReauthModal uses logout(false) to preserve local IndexedDB', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const authGateSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/features/auth/AuthGate.tsx'),
      'utf8',
    );
    expect(authGateSrc).toContain('void logout(false);');
    expect(authGateSrc).not.toContain('void logout(true);');
  });

  it('P2: migrateLegacyEnglishLocalStorage removes migrated global keys so they do not leak across accounts', async () => {
    localStorage.setItem(
      'qs_eng_session_cet4-test',
      JSON.stringify({ answers: { '1': 'A' }, graded: false, result: null }),
    );

    const engineA = new SyncEngine(uidA);
    await engineA.migrateLegacyEnglishLocalStorage();
    expect(await engineA.db.englishProgress.get('cet4-test')).toBeDefined();
    expect(localStorage.getItem('qs_eng_session_cet4-test')).toBeNull();
    engineA.destroy();

    const engineB = new SyncEngine(uidB);
    await engineB.migrateLegacyEnglishLocalStorage();
    expect(await engineB.db.englishProgress.get('cet4-test')).toBeUndefined();
    engineB.destroy();
  });

  it('P2: pull merge preserves pending local bankName and max lastPracticeTime', async () => {
    const engine = new SyncEngine(uidA);
    await engine.updateMeta({ bankName: 'Local New Name', lastPracticeTime: 9999 });

    // Simulate in-flight pull returning older metadata while outbox still has update_meta
    vi.spyOn(syncApi, 'push').mockResolvedValue({
      ok: true,
      cursor: 5,
      version: 2,
      results: [], // leave op in outbox so pull sees it as stillPending
    });
    vi.spyOn(syncApi, 'pull').mockResolvedValue({
      ok: true,
      cursor: 5,
      version: 2,
      historyResetRequired: false,
      meta: { bankName: 'Stale Server Name', lastPracticeTime: 1000 },
      questions: [],
      history: [],
      flags: [],
      englishProgress: [],
    });

    await engine.syncNow({ quiet: true });
    expect((await engine.db.meta.get('bankName'))?.value).toBe('Local New Name');
    expect((await engine.db.meta.get('lastPracticeTime'))?.value).toBe(9999);
    engine.destroy();
  });
});
