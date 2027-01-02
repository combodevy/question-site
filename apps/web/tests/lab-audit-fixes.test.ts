import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LabHistoryEntry } from '@qs/shared';
import { authApi, labSyncApi } from '../src/lib/api';
import { deleteLabDb, type LabQuestion } from '../src/lab/db';
import {
  LabSyncEngine,
  getLabSyncEngine,
  startLabSyncEngine,
  stopLabSyncEngine,
} from '../src/lab/syncEngine';
import { useLabAuthStore } from '../src/lab/useLabAuthStore';
import {
  clearUnfinishedLabSnapshot,
  readUnfinishedLabSnapshot,
  useLabQuizStore,
} from '../src/lab/useLabQuizStore';
import { useUiStore } from '../src/store/useUiStore';

function makeJwt(sub: string, username: string, role = 'user'): string {
  const b64url = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
  return `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ sub, username, role })}.sig`;
}

function makeQuestion(id: string): LabQuestion {
  return {
    id,
    type: 'tf',
    q: `Question ${id}`,
    o: [],
    a: 'T',
    sub: 'Bio',
    chap: 'Ch1',
    d: '',
    version: 1,
    deletedAt: null,
    updatedAt: 1,
  };
}

describe('Science Lab audit fixes', () => {
  const uidA = 'lab-audit-user-a';
  const uidB = 'lab-audit-user-b';

  beforeEach(async () => {
    localStorage.clear();
    useUiStore.setState({ dialog: null });
    stopLabSyncEngine();
    useLabQuizStore.getState().detachSession();
    useLabAuthStore.setState({
      status: 'unauthenticated',
      user: null,
      sessionExpired: false,
      savedAccounts: [],
      switchingAccount: false,
    });
    await deleteLabDb(uidA);
    await deleteLabDb(uidB);
  });

  afterEach(async () => {
    stopLabSyncEngine();
    useLabQuizStore.getState().detachSession();
    clearUnfinishedLabSnapshot(uidA);
    clearUnfinishedLabSnapshot(uidB);
    await deleteLabDb(uidA);
    await deleteLabDb(uidB);
    vi.restoreAllMocks();
  });

  it('P0-01: enforces writesPaused across LabSyncEngine mutators and blocks unsafe logout until empty', async () => {
    vi.spyOn(labSyncApi, 'push').mockResolvedValue({
      ok: true,
      cursor: 1,
      version: 1,
      results: [],
    });
    vi.spyOn(labSyncApi, 'pull').mockResolvedValue({
      ok: true,
      cursor: 1,
      bankCursor: 1,
      version: 1,
      historyResetRequired: false,
      meta: { bankName: null, lastPracticeTime: null },
      settings: useLabQuizStore.getState().settings,
      questions: [],
      history: [],
      flags: [],
    });
    const logoutApiSpy = vi.spyOn(authApi, 'logout').mockResolvedValue({ ok: true });

    const engine = startLabSyncEngine(uidA);
    useLabAuthStore.setState({
      status: 'authenticated',
      user: { id: uidA, username: 'alice', isAdmin: false },
      sessionExpired: false,
    });

    // pauseWrites blocks every Lab write method
    engine.pauseWrites();
    await expect(
      engine.appendHistory([{ rid: 'p1', id: 'q1', r: true, t: 100 }]),
    ).rejects.toThrow(/暂停写入/);
    await expect(engine.updateHistoryEntry('p1', { conf: 1 })).rejects.toThrow(/暂停写入/);
    await expect(engine.clearHistory()).rejects.toThrow(/暂停写入/);
    await expect(engine.setFlag('q1', { starred: true })).rejects.toThrow(/暂停写入/);
    await expect(engine.restoreHiddenMistakes()).rejects.toThrow(/暂停写入/);
    await expect(engine.updateSettings(useLabQuizStore.getState().settings)).rejects.toThrow(
      /暂停写入/,
    );
    expect((await engine.discardQuarantinedOp('x')).ok).toBe(false);
    expect((await engine.splitAndRetryQuarantinedOp('x')).status).toBe('failed');

    engine.resumeWrites();

    // Pending outbox blocks safe logout and resumes writes cleanly
    await engine.setFlag('q-pending', { starred: true });
    const blockedPending = await useLabAuthStore
      .getState()
      .logout(true, false, { requireEmptyOutbox: true });
    expect(blockedPending).toEqual({
      ok: false,
      reason: 'PENDING_DETECTED',
      pendingCount: 1,
      quarantinedCount: 0,
    });
    expect(logoutApiSpy).not.toHaveBeenCalled();

    // Writes still work after refused logout
    await engine.setFlag('q-after', { starred: true });
    await engine.db.outbox.clear();

    // Quarantined op also blocks safe logout even when outbox is empty
    await engine.db.meta.put({
      key: 'labQuarantinedOps',
      value: [
        {
          opId: 'q-op-1',
          op: 'lab_append_history',
          reason: 'conflict',
          mutation: { opId: 'q-op-1', op: 'lab_append_history', entries: [] },
          quarantinedAt: 1,
        },
      ],
    });
    const blockedQuarantine = await useLabAuthStore
      .getState()
      .logout(true, false, { requireEmptyOutbox: true });
    expect(blockedQuarantine).toEqual({
      ok: false,
      reason: 'PENDING_DETECTED',
      pendingCount: 0,
      quarantinedCount: 1,
    });
    expect(logoutApiSpy).not.toHaveBeenCalled();

    // IDB query failure fails closed as OUTBOX_UNKNOWN
    vi.spyOn(engine.db.outbox, 'count').mockRejectedValueOnce(new Error('IDB_LOCKED'));
    const blockedUnknown = await useLabAuthStore
      .getState()
      .logout(true, false, { requireEmptyOutbox: true });
    expect(blockedUnknown).toEqual({
      ok: false,
      reason: 'OUTBOX_UNKNOWN',
      pendingCount: null,
      quarantinedCount: null,
    });
    expect(logoutApiSpy).not.toHaveBeenCalled();

    // When both outbox & quarantine are empty, safe logout clears DB + unfinished snapshot
    await engine.db.meta.put({ key: 'labQuarantinedOps', value: [] });
    useLabQuizStore.getState().setUserId(uidA);
    useLabQuizStore.getState().startSession({
      mode: 'smart_interleave',
      questions: [makeQuestion('q1')],
      title: 'Test',
      settings: useLabQuizStore.getState().settings,
    });
    useLabQuizStore.getState().setDraft(useLabQuizStore.getState().queue[0].instanceId, 'draft');
    expect(readUnfinishedLabSnapshot(uidA)).not.toBeNull();

    const okRes = await useLabAuthStore
      .getState()
      .logout(true, false, { requireEmptyOutbox: true });
    expect(okRes).toEqual({ ok: true });
    expect(logoutApiSpy).toHaveBeenCalledTimes(1);
    expect(readUnfinishedLabSnapshot(uidA)).toBeNull();
  });

  it('P1-09: pull merge only applies pending lab_update_history patches matching (questionId, answeredAt)', async () => {
    const engine = new LabSyncEngine(uidA);
    vi.spyOn(labSyncApi, 'push').mockResolvedValue({
      ok: true,
      cursor: 5,
      version: 1,
      results: [],
    });

    let releasePull!: () => void;
    vi.spyOn(labSyncApi, 'pull').mockImplementationOnce(async () => {
      await new Promise<void>((r) => {
        releasePull = r;
      });
      return {
        ok: true,
        cursor: 50,
        bankCursor: 1,
        version: 2,
        historyResetRequired: false,
        meta: { bankName: null, lastPracticeTime: 100 },
        settings: useLabQuizStore.getState().settings,
        questions: [],
        history: [
          {
            rid: 'r-shared',
            id: 'q1',
            r: true,
            t: 100,
            conf: 3,
            syncSeq: 50,
          },
          {
            rid: 'r-match',
            id: 'q1',
            r: true,
            t: 111,
            conf: 3,
            syncSeq: 50,
          },
        ],
        flags: [],
      };
    });

    const syncPromise = engine.syncNow({ quiet: true });
    await new Promise((r) => setTimeout(r, 15));

    // Seed two pending updates while pull is paused:
    // 1) Mismatched target (q2 @ t=200) sharing rid='r-shared' -> MUST NOT overwrite pulled q1 @ t=100!
    // 2) Matching target (q1 @ t=111) at rid='r-match' -> MUST apply conf=2!
    await engine.db.outbox.bulkAdd([
      {
        opId: 'upd-mismatch',
        op: 'lab_update_history',
        mutation: {
          opId: 'upd-mismatch',
          op: 'lab_update_history',
          rid: 'r-shared',
          conf: 1,
          questionId: 'q2',
          answeredAt: 200,
        },
        createdAt: Date.now(),
      },
      {
        opId: 'upd-match',
        op: 'lab_update_history',
        mutation: {
          opId: 'upd-match',
          op: 'lab_update_history',
          rid: 'r-match',
          conf: 2,
          questionId: 'q1',
          answeredAt: 111,
        },
        createdAt: Date.now(),
      },
    ]);

    releasePull();
    await syncPromise;

    const q1Shared = await engine.db.history.get('r-shared');
    const q1Matched = await engine.db.history.get('r-match');
    expect(q1Shared).toMatchObject({ id: 'q1', t: 100, conf: 3 });
    expect(q1Matched).toMatchObject({ id: 'q1', t: 111, conf: 2 });

    engine.destroy();
  });

  it('P1-06: stale authApi.me() response never clobbers a switched or logged-out user', async () => {
    let resolveMeA!: (val: {
      ok: true;
      user: { id: string; username: string; isAdmin: boolean; createdAt: string };
    }) => void;
    vi.spyOn(authApi, 'me').mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolveMeA = r;
        }),
    );

    useLabAuthStore.setState({
      status: 'authenticated',
      user: { id: uidA, username: 'alice', isAdmin: false },
      sessionExpired: false,
    });
    const staleRefresh = useLabAuthStore.getState().refreshMe();

    // Switch to User B before User A's me() resolves
    useLabAuthStore.setState({
      status: 'authenticated',
      user: { id: uidB, username: 'bob', isAdmin: false },
      sessionExpired: false,
    });

    resolveMeA({
      ok: true,
      user: { id: uidA, username: 'alice-stale', isAdmin: false, createdAt: '' },
    });
    await staleRefresh;

    expect(useLabAuthStore.getState().user?.id).toBe(uidB);
    expect(useLabAuthStore.getState().user?.username).toBe('bob');

    // Now test logout during in-flight refreshMe
    let resolveMeB!: (val: {
      ok: true;
      user: { id: string; username: string; isAdmin: boolean; createdAt: string };
    }) => void;
    vi.spyOn(authApi, 'me').mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolveMeB = r;
        }),
    );
    const staleRefreshB = useLabAuthStore.getState().refreshMe();
    useLabAuthStore.setState({ status: 'unauthenticated', user: null, sessionExpired: false });
    resolveMeB({
      ok: true,
      user: { id: uidB, username: 'bob-stale', isAdmin: false, createdAt: '' },
    });
    await staleRefreshB;

    expect(useLabAuthStore.getState().status).toBe('unauthenticated');
    expect(useLabAuthStore.getState().user).toBeNull();
  });

  it('P2: submitDelayedExam refuses mismatched engine.userId and ignores completion after detachSession', async () => {
    vi.spyOn(labSyncApi, 'push').mockResolvedValue({
      ok: true,
      cursor: 1,
      version: 1,
      results: [],
    });
    vi.spyOn(labSyncApi, 'pull').mockResolvedValue({
      ok: true,
      cursor: 1,
      bankCursor: 1,
      version: 1,
      historyResetRequired: false,
      meta: { bankName: null, lastPracticeTime: null },
      settings: useLabQuizStore.getState().settings,
      questions: [],
      history: [],
      flags: [],
    });

    // Engine belongs to uidB while quiz belongs to uidA -> must refuse without clearing snapshot
    const engineB = startLabSyncEngine(uidB);
    useLabQuizStore.getState().setUserId(uidA);
    useLabQuizStore.getState().startSession({
      mode: 'smart_interleave',
      questions: [makeQuestion('q-delay')],
      title: 'Delayed Exam',
      settings: { ...useLabQuizStore.getState().settings, delayedFeedback: true },
    });
    const instId = useLabQuizStore.getState().queue[0].instanceId;
    useLabQuizStore.getState().recordAnswer(instId, {
      answered: true,
      userAns: 'T',
      ok: true,
      durationMs: 1000,
      blindUsed: false,
      hintsUsed: 0,
      recordedAt: 500,
    });

    const wrongOwnerRes = await useLabQuizStore.getState().submitDelayedExam();
    expect(wrongOwnerRes).toBe(false);
    expect(readUnfinishedLabSnapshot(uidA)).not.toBeNull();
    expect(await engineB.db.history.count()).toBe(0);

    // Matching engine uidA, but detachSession happens while appendHistory is in flight
    const engineA = startLabSyncEngine(uidA);
    let releaseAppend!: () => void;
    vi.spyOn(engineA, 'appendHistory').mockImplementationOnce(
      () =>
        new Promise<void>((r) => {
          releaseAppend = r;
        }),
    );

    const submitPromise = useLabQuizStore.getState().submitDelayedExam();
    expect(useLabQuizStore.getState().submittingDelayed).toBe(true);
    useLabQuizStore.getState().detachSession();
    releaseAppend();

    const detachedRes = await submitPromise;
    expect(detachedRes).toBe(false);
    expect(useLabQuizStore.getState().active).toBe(false);
    expect(useLabQuizStore.getState().finished).toBe(false);
    expect(useLabQuizStore.getState().delayedGraded).toBe(false);
    // Snapshot was not wiped by the stale detached callback
    expect(readUnfinishedLabSnapshot(uidA)).not.toBeNull();
  });

  it('P2: syncAndConfirmOps runs follow-up push when joining an in-flight sync that rejected an unrelated op', async () => {
    const engine = new LabSyncEngine(uidA);
    await engine.db.outbox.add({
      opId: 'unrelated-bad-op',
      op: 'lab_append_history',
      mutation: {
        opId: 'unrelated-bad-op',
        op: 'lab_append_history',
        entries: [{ rid: 'bad-rid', id: 'qx', r: false, t: 10 }],
      },
      createdAt: 1,
    });

    let pushCount = 0;
    let pullCount = 0;
    let releasePull1!: () => void;
    const appliedOpIds: string[] = [];

    vi.spyOn(labSyncApi, 'push').mockImplementation(async (mutations) => {
      pushCount += 1;
      return {
        ok: true,
        cursor: 10 + pushCount,
        version: pushCount,
        results: mutations.map((m) => {
          if (m.opId === 'unrelated-bad-op') {
            return {
              opId: m.opId,
              op: m.op,
              status: 'conflict' as const,
              error: 'unrelated conflict',
            };
          }
          appliedOpIds.push(m.opId);
          return { opId: m.opId, op: m.op, status: 'applied' as const };
        }),
      };
    });

    vi.spyOn(labSyncApi, 'pull').mockImplementation(async () => {
      pullCount += 1;
      if (pullCount === 1) {
        await new Promise<void>((r) => {
          releasePull1 = r;
        });
      }
      return {
        ok: true,
        cursor: 10 + pullCount,
        bankCursor: 1,
        version: pullCount,
        historyResetRequired: false,
        meta: { bankName: null, lastPracticeTime: null },
        settings: useLabQuizStore.getState().settings,
        questions: [],
        history: [],
        flags: [],
      };
    });

    // Start sync #1 which quarantines unrelated-bad-op and pauses on pull #1
    const firstSync = engine.syncNow({ quiet: true });
    for (let i = 0; i < 40 && pullCount < 1; i += 1) {
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(pullCount).toBe(1);

    // Enqueue a healthy op while sync #1 is paused on pull #1
    const healthyOpId = 'healthy-follow-up-op';
    await engine.db.outbox.add({
      opId: healthyOpId,
      op: 'lab_append_history',
      mutation: {
        opId: healthyOpId,
        op: 'lab_append_history',
        entries: [{ rid: 'good-rid', id: 'q1', r: true, t: 20 }] as LabHistoryEntry[],
      },
      createdAt: 2,
    });

    const confirmPromise = engine.syncAndConfirmOps([healthyOpId], { quiet: true });
    releasePull1();

    const [firstOk, confirmRes] = await Promise.all([firstSync, confirmPromise]);
    expect(firstOk).toBe(false);
    expect(confirmRes).toEqual({
      confirmed: true,
      confirmedCount: 1,
      pendingCount: 0,
      quarantinedCount: 0,
      dependentConfirmedCount: 0,
      dependentPendingCount: 0,
      dependentQuarantinedCount: 0,
    });
    expect(appliedOpIds).toEqual([healthyOpId]);
    engine.destroy();
  });

  it('P2: same-user re-auth via login() preserves active quiz and sync engine; different-user login detaches & closes dialog', async () => {
    vi.spyOn(labSyncApi, 'push').mockResolvedValue({
      ok: true,
      cursor: 1,
      version: 1,
      results: [],
    });
    vi.spyOn(labSyncApi, 'pull').mockResolvedValue({
      ok: true,
      cursor: 1,
      bankCursor: 1,
      version: 1,
      historyResetRequired: false,
      meta: { bankName: null, lastPracticeTime: null },
      settings: useLabQuizStore.getState().settings,
      questions: [],
      history: [],
      flags: [],
    });
    vi.spyOn(authApi, 'me').mockResolvedValue({
      ok: true,
      user: { id: uidA, username: 'alice', isAdmin: false, createdAt: '' },
    });
    vi.spyOn(authApi, 'accounts').mockResolvedValue({ ok: true, accounts: [] });

    const originalEngine = startLabSyncEngine(uidA);
    useLabAuthStore.setState({
      status: 'authenticated',
      user: { id: uidA, username: 'alice', isAdmin: false },
      sessionExpired: true,
    });
    useLabQuizStore.getState().setUserId(uidA);
    useLabQuizStore.getState().startSession({
      mode: 'smart_interleave',
      questions: [makeQuestion('q-keep')],
      title: 'In Progress',
      settings: useLabQuizStore.getState().settings,
    });

    vi.spyOn(authApi, 'login').mockResolvedValueOnce({
      ok: true,
      token: makeJwt(uidA, 'alice'),
      user: { id: uidA, username: 'alice', isAdmin: false },
    });

    await useLabAuthStore.getState().login('alice', 'secret');
    expect(useLabAuthStore.getState().sessionExpired).toBe(false);
    expect(useLabQuizStore.getState().active).toBe(true);
    expect(useLabQuizStore.getState().queue[0]?.questionId).toBe('q-keep');
    expect(getLabSyncEngine()).toBe(originalEngine);

    // Switching to user B via login() closes open confirm dialog, detaches quiz, and swaps engine
    let dialogResult: boolean | undefined;
    const dialogPromise = useUiStore
      .getState()
      .confirm({ message: 'Still open?' })
      .then((res) => {
        dialogResult = res;
      });

    vi.spyOn(authApi, 'login').mockResolvedValueOnce({
      ok: true,
      token: makeJwt(uidB, 'bob'),
      user: { id: uidB, username: 'bob', isAdmin: false },
    });
    vi.spyOn(authApi, 'me').mockResolvedValueOnce({
      ok: true,
      user: { id: uidB, username: 'bob', isAdmin: false, createdAt: '' },
    });

    await useLabAuthStore.getState().login('bob', 'secret');
    await dialogPromise;

    expect(dialogResult).toBe(false);
    expect(useUiStore.getState().dialog).toBeNull();
    expect(useLabQuizStore.getState().active).toBe(false);
    expect(getLabSyncEngine()?.userId).toBe(uidB);
  });
});
