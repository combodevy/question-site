import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SyncMutationSchema,
  normalizeQuestion,
  validateStrictQuestion,
  type HistoryEntry,
  type LabHistoryEntry,
  type Question,
  type SyncMutation,
} from '@qs/shared';
import { areQuestionsContentEqual, sanitizeImportedBank } from '../src/lib/parsers';
import {
  findNextUnansweredIndex,
  hasMeaningfulDraft,
  shouldIgnoreQuizKeydown,
} from '../src/lib/keyboard';
import {
  createEnglishClock,
  getEnglishClockElapsedSec,
  pauseEnglishClock,
  startEnglishClock,
} from '../src/lib/englishUtils';
import {
  computePendingAdminDeletes,
  parseRawQuestionsJson,
  reconcileAdminSaveResponse,
} from '../src/admin/bankEditorHelpers';
import { deleteUserDb } from '../src/db';
import {
  SyncEngine,
  startSyncEngine,
  stopSyncEngine,
  validateBackupRestorePayload,
} from '../src/sync/engine';
import { authApi, labSyncApi, syncApi } from '../src/lib/api';
import { deleteLabDb } from '../src/lab/db';
import { LabSyncEngine, startLabSyncEngine, stopLabSyncEngine } from '../src/lab/syncEngine';
import { useAuthStore } from '../src/store/useAuthStore';
import {
  clearUnfinishedQuizSnapshot,
  readUnfinishedQuizSnapshot,
  useQuizStore,
} from '../src/store/useQuizStore';
import {
  clearUnfinishedLabSnapshot,
  readUnfinishedLabSnapshot,
  useLabQuizStore,
} from '../src/lab/useLabQuizStore';

describe('Audit regressions (F03–F18 & R1–R8)', () => {
  const uid = 'defect-reg-user';
  let engine: SyncEngine;
  let labEngine: LabSyncEngine;

  beforeEach(async () => {
    localStorage.clear();
    await deleteUserDb(uid);
    await deleteLabDb(uid);
    engine = new SyncEngine(uid);
    labEngine = new LabSyncEngine(uid);
  });

  afterEach(async () => {
    stopSyncEngine();
    stopLabSyncEngine();
    engine.destroy();
    labEngine.destroy();
    await deleteUserDb(uid);
    await deleteLabDb(uid);
    clearUnfinishedQuizSnapshot(uid);
    clearUnfinishedLabSnapshot(uid);
    vi.restoreAllMocks();
  });

  it('F05: remaps choice answers when empty options are compacted and rejects empty targets or conflicting labels', () => {
    const san = sanitizeImportedBank([
      // Classic case: C ("4") shifts to B after empty slot removed
      { id: 'f05-1', type: 'mcq', sub: 'Math', chap: 'C1', q: '2+2=?', o: ['1', '', '4', '5'], a: 'C' },
      // Leading empty slot: B ("x") shifts to A
      { id: 'f05-2', type: 'mcq', sub: 'Math', chap: 'C1', q: 'Pick x', o: ['', 'x', 'y'], a: 'B' },
      // Multi-choice with empty middle slot: AC -> AB
      { id: 'f05-3', type: 'multi', sub: 'Math', chap: 'C1', q: 'Pick 1 and 4', o: ['1', '', '4', '5'], a: 'AC' },
      // Invalid: answer points to empty slot B
      { id: 'f05-bad1', type: 'mcq', sub: 'Math', chap: 'C1', q: 'Empty target', o: ['1', '', '4', '5'], a: 'B' },
      // Invalid: multi-choice includes empty slot B (must reject, not drop B)
      { id: 'f05-bad2', type: 'multi', sub: 'Math', chap: 'C1', q: 'Multi empty', o: ['1', '', '4', '5'], a: 'AB' },
      // Invalid: explicit label conflicts with slot position
      { id: 'f05-bad3', type: 'mcq', sub: 'Math', chap: 'C1', q: 'Label conflict', o: ['A. one', 'C. two'], a: 'C' },
    ]);

    expect(san.questions).toHaveLength(3);
    expect(san.questions[0].o).toEqual(['1', '4', '5']);
    expect(san.questions[0].a).toBe('B');
    expect(san.questions[0].o[san.questions[0].a.charCodeAt(0) - 65]).toBe('4');

    expect(san.questions[1].o).toEqual(['x', 'y']);
    expect(san.questions[1].a).toBe('A');

    expect(san.questions[2].o).toEqual(['1', '4', '5']);
    expect(san.questions[2].a).toBe('AB');

    expect(san.stats.invalidItems).toHaveLength(3);

    // Shared normalizeQuestion also preserves answer alignment when empty options exist
    const norm = normalizeQuestion({
      id: 'n1',
      type: 'mcq',
      q: '2+2=?',
      o: ['1', '', '4', '5'],
      a: 'C',
      sub: 'Math',
      chap: 'C1',
    });
    expect(norm?.o).toEqual(['1', '4', '5']);
    expect(norm?.a).toBe('B');
  });

  it('F03: chunks >2000 history entries into valid Zod mutations, self-heals oversized outbox ops, and reports sync failure on restore', async () => {
    const entries: HistoryEntry[] = Array.from({ length: 2501 }, (_, i) => ({
      rid: `r-${i}`,
      id: 'q1',
      r: i % 2 === 0,
      t: 1700000000000 + i * 1000,
    }));

    await engine.appendHistory(entries);
    const queued = await engine.db.outbox.orderBy('seq').toArray();
    expect(queued.length).toBe(3); // 1000 + 1000 + 501
    for (const row of queued) {
      const check = SyncMutationSchema.safeParse(row.mutation);
      expect(check.success).toBe(true);
    }

    // LabSyncEngine also chunks >2000 entries
    const labEntries: LabHistoryEntry[] = Array.from({ length: 2005 }, (_, i) => ({
      rid: `lr-${i}`,
      id: 'q1',
      r: true,
      t: 1700000000000 + i * 1000,
    }));
    await labEngine.appendHistory(labEntries);
    const labQueued = await labEngine.db.outbox.orderBy('seq').toArray();
    expect(labQueued.length).toBe(3);

    // restoreFromBackup propagates synced=false when push fails
    vi.spyOn(syncApi, 'push').mockRejectedValue(new Error('Offline'));
    const res = await engine.restoreFromBackup('history', {
      history: [{ rid: 'h1', id: 'q1', r: true, t: 1700000001000 }],
      starred: ['q1'],
    });
    expect(res.synced).toBe(false);
  });

  it('F16: restoreFromBackup replaces starred flags when starred array is present and preserves them when omitted', async () => {
    await engine.setFlagsBatch(['q1', 'q2'], { starred: true });
    vi.spyOn(syncApi, 'push').mockImplementation(async (mutations) => ({
      ok: true,
      cursor: 10,
      version: 2,
      results: mutations.map((m) => ({ opId: m.opId, op: m.op, status: 'applied' })),
    }));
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

    // Case 1: starred: ['q1'] removes star from q2
    const r1 = await engine.restoreFromBackup('history', { history: [], starred: ['q1'] });
    expect(r1.synced).toBe(true);
    expect((await engine.db.flags.get('q1'))?.starred).toBe(true);
    expect((await engine.db.flags.get('q2'))?.starred).toBe(false);

    // Case 2: starred: [] clears all stars (explicit empty backup requires allowEmpty: true with exact local count)
    await expect(
      engine.restoreFromBackup('history', { history: [], starred: [] }),
    ).rejects.toThrow(/清空当前本地 1 条收藏/);
    await engine.restoreFromBackup('history', { history: [], starred: [] }, { allowEmpty: true });
    expect((await engine.db.flags.get('q1'))?.starred).toBe(false);

    // Case 3: legacy backup without starred field preserves existing star
    await engine.setFlag('q1', { starred: true });
    await engine.restoreFromBackup('history', { history: [] }, { allowEmpty: true });
    expect((await engine.db.flags.get('q1'))?.starred).toBe(true);
  });

  it('F10: SyncEngine and LabSyncEngine update history records in-place without incrementing attempt count', async () => {
    await engine.appendHistory([{ rid: 'orig-1', id: 'q1', r: false, t: 1700000010000, d: 3500 }]);
    await engine.updateHistoryEntry('orig-1', { r: true });
    const allClassic = await engine.db.history.toArray();
    expect(allClassic).toHaveLength(1);
    expect(allClassic[0]).toMatchObject({ rid: 'orig-1', r: true, t: 1700000010000, d: 3500 });

    await labEngine.appendHistory([
      { rid: 'lab-orig-1', id: 'q1', r: true, t: 1700000020000, d: 5100, conf: 3 },
    ]);
    await labEngine.updateHistoryEntry('lab-orig-1', { conf: 1, rating: 2 });
    const allLab = await labEngine.db.history.toArray();
    expect(allLab).toHaveLength(1);
    expect(allLab[0]).toMatchObject({
      rid: 'lab-orig-1',
      r: true,
      t: 1700000020000,
      d: 5100,
      conf: 1,
      rating: 2,
    });
  });

  it('F08: Q1 draft is recoverable and retrying Q1 clears the stale snapshot cleanly (Classic & Lab)', () => {
    const q1 = {
      id: 'q1',
      type: 'fill' as const,
      q: 'Fill?',
      o: [],
      a: 'ans',
      sub: 'S',
      chap: 'C',
      d: '',
      version: 1,
      deletedAt: null,
      updatedAt: 1,
    };

    // Classic store
    useQuizStore.getState().setUserId(uid);
    useQuizStore.getState().startSession({ mode: 'random', questions: [q1], title: 'T' });
    useQuizStore.getState().setDraft('q1', 'my draft');
    const snap1 = readUnfinishedQuizSnapshot(uid);
    expect(snap1).not.toBeNull();
    expect(snap1?.drafts['q1']).toBe('my draft');

    // All-empty serialized multi-blank is NOT a meaningful draft
    expect(hasMeaningfulDraft('["","  "]')).toBe(false);
    expect(hasMeaningfulDraft('["","ok"]')).toBe(true);

    // Answer Q1 then retry Q1 -> snapshot must be cleared (no resurrection)
    useQuizStore.getState().recordAnswer('q1', { answered: true, userAns: 'ans', ok: true, durationMs: 500 });
    expect(readUnfinishedQuizSnapshot(uid)).not.toBeNull();
    useQuizStore.getState().retryCurrentQuestion();
    expect(readUnfinishedQuizSnapshot(uid)).toBeNull();

    // Lab store
    useLabQuizStore.getState().setUserId(uid);
    useLabQuizStore.getState().startSession({
      mode: 'smart_interleave',
      questions: [q1],
      title: 'Lab',
      settings: useLabQuizStore.getState().settings,
    });
    const instId = useLabQuizStore.getState().queue[0].instanceId;
    useLabQuizStore.getState().setDraft(instId, 'lab draft');
    expect(readUnfinishedLabSnapshot(uid)?.drafts[instId]).toBe('lab draft');
    useLabQuizStore.getState().recordAnswer(instId, {
      answered: true,
      userAns: 'ans',
      ok: true,
      durationMs: 500,
      blindUsed: false,
      hintsUsed: 0,
      recordedAt: Date.now(),
    });
    useLabQuizStore.getState().retryCurrentItem();
    expect(readUnfinishedLabSnapshot(uid)).toBeNull();
  });

  it('F09: findNextUnansweredIndex wraps to earlier unanswered questions before allowing finish', () => {
    const queue = [{ id: 'q1' }, { id: 'q2' }, { id: 'q3' }];
    // Answered Q3 (last) while Q1 and Q2 are still unanswered -> returns index 0
    expect(findNextUnansweredIndex(queue, (x) => x.id, { q3: { answered: true } }, 2)).toBe(0);
    // Answered Q1 and Q3 -> from Q3 returns index 1
    expect(
      findNextUnansweredIndex(queue, (x) => x.id, { q1: { answered: true }, q3: { answered: true } }, 2),
    ).toBe(1);
    // All answered -> returns -1
    expect(
      findNextUnansweredIndex(
        queue,
        (x) => x.id,
        { q1: { answered: true }, q2: { answered: true }, q3: { answered: true } },
        2,
      ),
    ).toBe(-1);
  });

  it('F14: areQuestionsContentEqual detects media image, table html, and selfCheck diffs', () => {
    const base: Question = {
      id: 'm1',
      type: 'mcq',
      q: 'Look at [img1]',
      o: ['A', 'B'],
      a: 'A',
      sub: 'S',
      chap: 'C',
      d: '',
      media: [{ type: 'img', key: 'img1', src: 'https://example.com/v1.png' }],
    };
    const sameCopy: Question = { ...base, media: [{ type: 'img', key: 'img1', src: 'https://example.com/v1.png' }] };
    const newImg: Question = { ...base, media: [{ type: 'img', key: 'img1', src: 'https://example.com/v2.png' }] };
    const selfCheckChanged: Question = { ...base, selfCheck: true };

    expect(areQuestionsContentEqual(base, sameCopy)).toBe(true);
    expect(areQuestionsContentEqual(base, newImg)).toBe(false);
    expect(areQuestionsContentEqual(base, selfCheckChanged)).toBe(false);
  });

  it('F15: shouldIgnoreQuizKeydown blocks Ctrl/Cmd/Alt shortcuts, IME composition, and repeat events', () => {
    const mk = (over: Partial<KeyboardEvent>) =>
      ({
        key: 'c',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        isComposing: false,
        defaultPrevented: false,
        repeat: false,
        target: null,
        ...over,
      }) as KeyboardEvent;

    expect(shouldIgnoreQuizKeydown(mk({ key: 'c', ctrlKey: true }))).toBe(true);
    expect(shouldIgnoreQuizKeydown(mk({ key: 'c', metaKey: true }))).toBe(true);
    expect(shouldIgnoreQuizKeydown(mk({ key: 'f', ctrlKey: true }))).toBe(true);
    expect(shouldIgnoreQuizKeydown(mk({ key: 'a', altKey: true }))).toBe(true);
    expect(shouldIgnoreQuizKeydown(mk({ key: 'a', isComposing: true }))).toBe(true);
    expect(shouldIgnoreQuizKeydown(mk({ key: 'a', repeat: true }), { blockRepeat: true })).toBe(true);
    expect(shouldIgnoreQuizKeydown(mk({ key: 'c' }))).toBe(false);
    expect(shouldIgnoreQuizKeydown(mk({ key: 'f' }))).toBe(false);
  });

  it('F18: monotonic English clock tracks wall-clock elapsed time across pauses without resetting', () => {
    let clock = createEnglishClock(0, null);
    clock = startEnglishClock(clock, 10_000);
    // Simulate rapid answer changes at 500ms intervals over 10 seconds
    expect(getEnglishClockElapsedSec(clock, 10_500)).toBe(0);
    expect(getEnglishClockElapsedSec(clock, 20_000)).toBe(10);

    // Pause for 3 seconds then resume for 2 seconds -> total 12 seconds
    clock = pauseEnglishClock(clock, 20_000);
    expect(getEnglishClockElapsedSec(clock, 23_000)).toBe(10);
    clock = startEnglishClock(clock, 23_000);
    expect(getEnglishClockElapsedSec(clock, 25_000)).toBe(12);
  });

  it('R1 & R2: normalizeQuestion, validateStrictQuestion, and parseRawQuestionsJson reject empty-option targets, [{}], and duplicate IDs', () => {
    // R2: normalizeQuestion must return null (NOT compacted options + stale 'B') when answer hits empty slot
    expect(
      normalizeQuestion({
        id: 'r2-bad',
        type: 'mcq',
        q: '2+2=?',
        o: ['1', '', '4', '5'],
        a: 'B',
        sub: 'Math',
        chap: 'C1',
      }),
    ).toBeNull();
    expect(
      normalizeQuestion({
        id: 'r2-bad-multi',
        type: 'multi',
        q: 'Pick',
        o: ['1', '', '4', '5'],
        a: 'AB',
        sub: 'Math',
        chap: 'C1',
      }),
    ).toBeNull();

    // Control: valid C ("4") remaps to B ("4")
    const strictOk = validateStrictQuestion(
      { id: 'r2-ok', type: 'mcq', q: '2+2=?', o: ['1', '', '4', '5'], a: 'C', sub: 'Math', chap: 'C1' },
      { requireId: true, strictLabels: true },
    );
    expect(strictOk.ok).toBe(true);
    if (strictOk.ok) {
      expect(strictOk.question.o).toEqual(['1', '4', '5']);
      expect(strictOk.question.a).toBe('B');
      expect(strictOk.question.o[strictOk.question.a.charCodeAt(0) - 65]).toBe('4');
    }

    // R1: Raw JSON parser rejects [{}], missing id, duplicate ids, empty-option answers
    expect(parseRawQuestionsJson('[{}]').ok).toBe(false);
    expect(
      parseRawQuestionsJson(
        JSON.stringify([
          { id: 'dup', type: 'tf', sub: 'S', chap: 'C', q: 'Q1', o: [], a: 'T' },
          { id: 'dup', type: 'tf', sub: 'S', chap: 'C', q: 'Q2', o: [], a: 'F' },
        ]),
      ).ok,
    ).toBe(false);
    expect(
      parseRawQuestionsJson(
        JSON.stringify([
          { id: 'q1', type: 'mcq', sub: 'S', chap: 'C', q: 'Q1', o: ['1', '', '4', '5'], a: 'B' },
        ]),
      ).ok,
    ).toBe(false);
  });

  it('R3: restoreFromBackup rejects invalid/missing-field/unconfirmed-empty backups without touching existing DB, flags, or outbox', async () => {
    await engine.upsertQuestions([
      { id: 'keep-1', type: 'tf', sub: 'S', chap: 'C', q: 'Existing Q', o: [], a: 'T', d: '' },
    ]);
    await engine.setFlag('keep-1', { starred: true });
    await engine.appendHistory([{ rid: 'hist-keep', id: 'keep-1', r: true, t: 1700000000000 }]);
    const outboxBefore = await engine.db.outbox.count();

    // 1. Bank backup containing 1 invalid question (answer points to empty option)
    await expect(
      engine.restoreFromBackup('bank', {
        S: { C: [{ id: 'bad1', type: 'mcq', q: '2+2=?', o: ['1', '', '4', '5'], a: 'B' }] },
      }),
    ).rejects.toThrow(/无效题目/);

    // 2. History backup missing `history` field entirely
    await expect(engine.restoreFromBackup('history', { starred: ['keep-1'] })).rejects.toThrow(
      /缺少 history 数组/,
    );

    // 3. Empty bank backup without explicit allowEmpty confirmation
    const emptyCheck = validateBackupRestorePayload('bank', {});
    expect(emptyCheck.ok).toBe(false);
    if (!emptyCheck.ok) expect(emptyCheck.needsEmptyConfirm).toBe(true);
    await expect(engine.restoreFromBackup('bank', {})).rejects.toThrow(/0 道题目/);

    // Existing questions, history, starred flags, and outbox MUST remain 100% untouched
    expect((await engine.db.questions.toArray()).map((q) => q.id)).toEqual(['keep-1']);
    expect((await engine.db.flags.get('keep-1'))?.starred).toBe(true);
    expect((await engine.db.history.toArray()).map((h) => h.rid)).toEqual(['hist-keep']);
    expect(await engine.db.outbox.count()).toBe(outboxBefore);
  });

  it('R4: reconcileAdminSaveResponse ignores responses for switched users and preserves newer concurrent drafts', () => {
    const qA1: Question = { id: 'a1', type: 'tf', sub: 'S', chap: 'C', q: 'A1', o: [], a: 'T', d: '' };
    const snapshot = {
      userId: 'user-A',
      setId: 101,
      loadSeq: 1,
      draftRev: 2,
      sentQuestions: [qA1],
      sentDeleteIds: [],
    };

    // Case 1: Switched to user-B while user-A save was in flight -> must ignore completely
    const switched = reconcileAdminSaveResponse({
      snapshot,
      currentLoadSeq: 2,
      currentSelectedUid: 'user-B',
      currentLoadedCtx: { userId: 'user-B', setId: 202, version: 5, bankName: 'B', serverQuestionIds: ['b1'] },
      currentDraftRev: 3,
      serverVersion: 6,
    });
    expect(switched.kind).toBe('ignore_stale_context');

    // Case 2: Same user-A continued editing while save was in flight (draftRev 2 -> 4)
    const newerDraft = reconcileAdminSaveResponse({
      snapshot,
      currentLoadSeq: 1,
      currentSelectedUid: 'user-A',
      currentLoadedCtx: { userId: 'user-A', setId: 101, version: 5, bankName: 'A', serverQuestionIds: ['a1'] },
      currentDraftRev: 4,
      serverVersion: 6,
    });
    expect(newerDraft.kind).toBe('apply_baseline_preserve_draft');
    if (newerDraft.kind === 'apply_baseline_preserve_draft') {
      expect(newerDraft.nextVersion).toBe(6);
      expect(newerDraft.nextServerQuestionIds).toEqual(['a1']);
    }

    // Case 3: Clean save with no concurrent edits
    const clean = reconcileAdminSaveResponse({
      snapshot,
      currentLoadSeq: 1,
      currentSelectedUid: 'user-A',
      currentLoadedCtx: { userId: 'user-A', setId: 101, version: 5, bankName: 'A', serverQuestionIds: ['a1'] },
      currentDraftRev: 2,
      serverVersion: 6,
    });
    expect(clean.kind).toBe('apply_clean');
  });

  it('R5: import enforces 200-char sub/chap limit upfront and quarantines legacy bad outbox ops so subsequent flags sync', async () => {
    const sub200 = 'S'.repeat(200);
    const sub201 = 'S'.repeat(201);
    const san = sanitizeImportedBank([
      { id: 'ok-200', type: 'tf', sub: sub200, chap: 'C1', q: 'Valid 200', o: [], a: 'T' },
      { id: 'bad-201', type: 'tf', sub: sub201, chap: 'C1', q: 'Invalid 201', o: [], a: 'T' },
    ]);
    expect(san.questions.map((q) => q.id)).toEqual(['ok-200']);
    expect(san.stats.ignored).toBe(1);
    expect(san.stats.invalidItems[0]?.reason).toContain('200');

    // Direct engine upsert also rejects >200-char sub before writing to IndexedDB/outbox
    await expect(
      engine.upsertQuestions([
        { id: 'direct-201', type: 'tf', sub: sub201, chap: 'C1', q: 'Direct bad', o: [], a: 'T', d: '' },
      ]),
    ).rejects.toThrow(/同步契约/);

    // Legacy stuck bad outbox op (seeded directly into outbox) gets quarantined, unblocking subsequent star op
    await engine.db.outbox.add({
      opId: 'legacy-bad-op',
      op: 'upsert_question',
      mutation: {
        opId: 'legacy-bad-op',
        op: 'upsert_question',
        question: { id: 'old-bad', type: 'tf', sub: sub201, chap: 'C1', q: 'Stuck', o: [], a: 'T', d: '' },
      } as SyncMutation,
      createdAt: Date.now(),
    });
    await engine.setFlag('ok-200', { starred: true });

    const pushedOps: string[] = [];
    vi.spyOn(syncApi, 'push').mockImplementation(async (mutations) => {
      for (const m of mutations) pushedOps.push(m.op);
      return {
        ok: true,
        cursor: 2,
        version: 2,
        results: mutations.map((m) => ({ opId: m.opId, op: m.op, status: 'applied' })),
      };
    });
    vi.spyOn(syncApi, 'pull').mockResolvedValue({
      ok: true,
      cursor: 2,
      version: 2,
      historyResetRequired: false,
      meta: { bankName: null, lastPracticeTime: null },
      questions: [],
      history: [],
      flags: [],
      englishProgress: [],
    });

    const synced = await engine.syncNow({ quiet: true });
    // P1: Sync run that quarantined bad ops MUST NOT return true as fully synced,
    // while healthy star op still pushed cleanly and outbox is drained!
    expect(synced).toBe(false);
    expect(pushedOps).toEqual(['set_flag']);
    expect(await engine.db.outbox.count()).toBe(0);
    const quarantined = await engine.getQuarantinedOps();
    expect(quarantined).toHaveLength(1);
    expect(quarantined[0].opId).toBe('legacy-bad-op');
  });

  it('R6: restoreFromBackup waits for its own ops to push even when an earlier syncNow is paused on pull', async () => {
    let resolveDelayedPull!: () => void;
    let pullCalls = 0;
    const pushBatches: string[][] = [];

    vi.spyOn(syncApi, 'push').mockImplementation(async (mutations) => {
      pushBatches.push(mutations.map((m) => m.op));
      return {
        ok: true,
        cursor: 10 + pushBatches.length,
        version: 2,
        results: mutations.map((m) => ({ opId: m.opId, op: m.op, status: 'applied' })),
      };
    });

    vi.spyOn(syncApi, 'pull').mockImplementation(async () => {
      pullCalls += 1;
      if (pullCalls === 1) {
        await new Promise<void>((r) => {
          resolveDelayedPull = r;
        });
      }
      return {
        ok: true,
        cursor: 10 + pullCalls,
        version: 2,
        historyResetRequired: false,
        meta: { bankName: null, lastPracticeTime: null },
        questions: [],
        history: [],
        flags: [],
        englishProgress: [],
      };
    });

    // Start first sync (no outbox yet) so it enters and pauses inside pull #1
    const firstSyncPromise = engine.syncNow({ quiet: true });
    await new Promise((r) => setTimeout(r, 15));
    expect(pullCalls).toBe(1);

    // Trigger restore while pull #1 is still in flight
    const restorePromise = engine.restoreFromBackup('bank', {
      S: { C: [{ id: 'r6-q1', type: 'tf', q: 'Restored', o: [], a: 'T' }] },
    });

    // Release delayed pull #1
    resolveDelayedPull();
    const [firstOk, restoreRes] = await Promise.all([firstSyncPromise, restorePromise]);
    expect(firstOk).toBe(true);
    expect(restoreRes.synced).toBe(true);
    // Restore ops MUST have actually been pushed in a follow-up round!
    expect(pushBatches.some((ops) => ops.includes('clear_bank') && ops.includes('upsert_question'))).toBe(true);
    expect(await engine.db.outbox.count()).toBe(0);
  });

  it('R7: getPendingCount returns null on query failure and safe logout refuses to clear DB when unknown or cross-tab op appears', async () => {
    // 1. Outbox query failure returns null (never 0)
    vi.spyOn(engine.db.outbox, 'count').mockRejectedValueOnce(new Error('IDB read error'));
    expect(await engine.getPendingCount()).toBeNull();

    // 2. Safe logout with active engine blocks clearing when another tab wrote a pending op
    const liveEngine = startSyncEngine(uid);
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: uid, username: 'tester', isAdmin: false },
      sessionExpired: false,
    });
    const logoutApiSpy = vi.spyOn(authApi, 'logout').mockResolvedValue({ ok: true });

    await liveEngine.setFlag('cross-tab-q', { starred: true });
    const blockedRes = await useAuthStore.getState().logout(true, false, { requireEmptyOutbox: true });
    expect(blockedRes).toEqual({
      ok: false,
      reason: 'PENDING_DETECTED',
      pendingCount: 1,
      quarantinedCount: 0,
    });
    expect(logoutApiSpy).not.toHaveBeenCalled();
    // Outbox entry is still safely preserved
    expect(await liveEngine.getPendingCount()).toBe(1);

    // 3. Safe logout also blocks when outbox count query throws (unknown state)
    vi.spyOn(liveEngine.db.outbox, 'count').mockRejectedValueOnce(new Error('Locked DB'));
    const unknownRes = await useAuthStore.getState().logout(true, false, { requireEmptyOutbox: true });
    expect(unknownRes).toEqual({
      ok: false,
      reason: 'OUTBOX_UNKNOWN',
      pendingCount: null,
      quarantinedCount: null,
    });
    expect(logoutApiSpy).not.toHaveBeenCalled();
  });

  it('R8 & F06: submitDelayedExam & finishSession preserve snapshot on missing engine or save error and retry idempotently with 1 record per question', async () => {
    const q1 = {
      id: 'lab-r8-1',
      type: 'tf' as const,
      q: 'Lab Q1',
      o: [],
      a: 'T',
      sub: 'S',
      chap: 'C',
      d: '',
      version: 1,
      deletedAt: null,
      updatedAt: 1,
    };

    // Start delayed exam session with 1 answered question
    stopLabSyncEngine();
    useLabQuizStore.getState().setUserId(uid);
    useLabQuizStore.getState().startSession({
      mode: 'smart_interleave',
      questions: [q1],
      title: 'Delayed Sim',
      settings: { ...useLabQuizStore.getState().settings, delayedFeedback: true },
    });
    const instId = useLabQuizStore.getState().queue[0].instanceId;
    useLabQuizStore.getState().recordAnswer(instId, {
      answered: true,
      userAns: 'T',
      ok: true,
      durationMs: 2200,
      blindUsed: false,
      hintsUsed: 0,
      recordedAt: 1700000050000,
    });
    expect(readUnfinishedLabSnapshot(uid)).not.toBeNull();

    // Case 1: No active LabSyncEngine -> finishSession / submitDelayedExam MUST return false and keep snapshot
    const noEngineOk = await useLabQuizStore.getState().finishSession();
    expect(noEngineOk).toBe(false);
    expect(useLabQuizStore.getState().submittingDelayed).toBe(false);
    expect(useLabQuizStore.getState().finished).toBe(false);
    expect(readUnfinishedLabSnapshot(uid)).not.toBeNull();

    // Case 2: Engine appendHistory throws on attempt 1 -> returns false, resets submittingDelayed, keeps snapshot
    const activeLab = startLabSyncEngine(uid);
    const appendSpy = vi
      .spyOn(activeLab, 'appendHistory')
      .mockRejectedValueOnce(new Error('QuotaExceededError'));
    const failOk = await useLabQuizStore.getState().submitDelayedExam();
    expect(failOk).toBe(false);
    expect(useLabQuizStore.getState().submittingDelayed).toBe(false);
    expect(useLabQuizStore.getState().delayedGraded).toBe(false);
    expect(readUnfinishedLabSnapshot(uid)).not.toBeNull();

    // Case 3: Retry succeeds -> clears snapshot and writes exactly 1 history entry per question
    appendSpy.mockRestore();
    const retryOk = await useLabQuizStore.getState().finishSession();
    expect(retryOk).toBe(true);
    expect(useLabQuizStore.getState().delayedGraded).toBe(true);
    expect(useLabQuizStore.getState().finished).toBe(true);
    expect(readUnfinishedLabSnapshot(uid)).toBeNull();
    const storedHist = await activeLab.db.history.toArray();
    expect(storedHist).toHaveLength(1);
    expect(storedHist[0].id).toBe('lab-r8-1');
  });

  it('F10 legacy snapshot compatibility: findLatestHistoryRidForQuestion resolves existing rid for in-place update', async () => {
    await engine.appendHistory([
      { rid: 'legacy-rid-1', id: 'q-legacy', r: false, t: 1700000001000, d: 1500 },
      { rid: 'legacy-rid-2', id: 'q-legacy', r: false, t: 1700000005000, d: 2100 },
    ]);
    const found = await engine.findLatestHistoryRidForQuestion('q-legacy');
    expect(found).toBe('legacy-rid-2');
    await engine.updateHistoryEntry(found!, { r: true });
    const all = await engine.db.history.toArray();
    expect(all).toHaveLength(2);
    expect(all.find((h) => h.rid === 'legacy-rid-2')?.r).toBe(true);
  });

  it('Round-4 R1: switching Raw JSON -> Visual never bypasses unified delete confirmation list', () => {
    const q1: Question = { id: 'q1', type: 'tf', sub: 'S', chap: 'C', q: 'Q1', o: [], a: 'T', d: '' };
    const serverQuestionIds = ['q1', 'q2'];

    // Route A: Direct Raw JSON save with only [q1] -> reports ['q2'] requiring confirmation
    expect(
      computePendingAdminDeletes({
        mode: 'json',
        serverQuestionIds,
        nextQuestions: [q1],
        explicitDeletedIds: [],
      }),
    ).toEqual(['q2']);

    // Route B: Switched Raw JSON -> Visual (so explicitDeletedIds has ['q2']) and saving in Visual mode
    // MUST STILL report ['q2'] so the SAME confirmation modal fires before any API write!
    expect(
      computePendingAdminDeletes({
        mode: 'visual',
        serverQuestionIds,
        nextQuestions: [q1],
        explicitDeletedIds: ['q2'],
      }),
    ).toEqual(['q2']);
  });

  it('Round-4 R3: rejects duplicate rids in history backup, rejects invalid starred elements ([5, null]), and guards field-level clears', async () => {
    await engine.appendHistory([
      { rid: 'existing-1', id: 'q1', r: true, t: 1000 },
      { rid: 'existing-2', id: 'q2', r: false, t: 2000 },
    ]);
    await engine.setFlag('q1', { starred: true });

    // 1. Duplicate rid within the same history backup -> must reject naming both rows and NOT clear old history
    const dupCheck = validateBackupRestorePayload('history', {
      history: [
        { rid: 'same', id: 'q1', r: true, t: 100 },
        { rid: 'same', id: 'q2', r: false, t: 200 },
      ],
    });
    expect(dupCheck.ok).toBe(false);
    if (!dupCheck.ok) {
      expect(dupCheck.error).toContain('第 1 条与第 2 条');
      expect(dupCheck.error).toContain('same');
    }
    await expect(
      engine.restoreFromBackup('history', {
        history: [
          { rid: 'same', id: 'q1', r: true, t: 100 },
          { rid: 'same', id: 'q2', r: false, t: 200 },
        ],
      }),
    ).rejects.toThrow(/重复记录标识/);
    expect((await engine.db.history.toArray()).map((h) => h.rid).sort()).toEqual([
      'existing-1',
      'existing-2',
    ]);

    // 2. Invalid starred array elements [5, null] -> MUST reject, NOT silently normalize into []
    const badStarCheck = validateBackupRestorePayload('history', {
      history: [{ rid: 'h-ok', id: 'q1', r: true, t: 100 }],
      starred: [5, null],
    });
    expect(badStarCheck.ok).toBe(false);
    if (!badStarCheck.ok) {
      expect(badStarCheck.error).toContain('starred');
    }
    expect((await engine.db.flags.get('q1'))?.starred).toBe(true);

    // 3. Field-level clear: { history: [], starred: ['q1'] } when local history has 2 records -> requires confirmation
    await expect(
      engine.restoreFromBackup('history', { history: [], starred: ['q1'] }),
    ).rejects.toThrow(/清空当前本地 2 条刷题记录/);
    // Still preserves existing 2 history records until explicitly confirmed with allowEmpty: true
    expect(await engine.db.history.count()).toBe(2);
  });

  it('Round-4 R5+R7: retains all 51+ quarantined ops without truncation and blocks safe sign-out until resolved or kept', async () => {
    const sub201 = 'X'.repeat(201);
    const liveEngine = startSyncEngine(uid);

    // Seed 51 distinct invalid ops + 1 valid star op
    for (let i = 1; i <= 51; i += 1) {
      await liveEngine.db.outbox.add({
        opId: `op-${i}`,
        op: 'upsert_question',
        mutation: {
          opId: `op-${i}`,
          op: 'upsert_question',
          question: {
            id: `bad-q-${i}`,
            type: 'tf',
            sub: sub201,
            chap: 'C1',
            q: `Bad ${i}`,
            o: [],
            a: 'T',
            d: '',
          },
        } as SyncMutation,
        createdAt: Date.now() + i,
      });
    }
    await liveEngine.setFlag('good-star-q', { starred: true });

    const pushedOps: Array<{ op: string; questionId?: string }> = [];
    vi.spyOn(syncApi, 'push').mockImplementation(async (mutations) => {
      for (const m of mutations) {
        pushedOps.push({
          op: m.op,
          ...(m.op === 'set_flag' ? { questionId: m.questionId } : {}),
        });
      }
      return {
        ok: true,
        cursor: 5,
        version: 2,
        results: mutations.map((m) => ({ opId: m.opId, op: m.op, status: 'applied' })),
      };
    });
    vi.spyOn(syncApi, 'pull').mockResolvedValue({
      ok: true,
      cursor: 5,
      version: 2,
      historyResetRequired: false,
      meta: { bankName: null, lastPracticeTime: null },
      questions: [],
      history: [],
      flags: [],
      englishProgress: [],
    });

    const synced = await liveEngine.syncNow({ quiet: true });
    // P1: Sync run with quarantined ops reports false (not fully synced), while healthy star still pushed
    expect(synced).toBe(false);
    // Healthy star op pushed cleanly despite 51 bad ops ahead of it
    expect(pushedOps).toEqual([{ op: 'set_flag', questionId: 'good-star-q' }]);
    // Normal outbox is now empty, YET all 51 quarantined ops (including op-1!) are retained without truncation
    expect(await liveEngine.db.outbox.count()).toBe(0);
    const quarantined = await liveEngine.getQuarantinedOps();
    expect(quarantined).toHaveLength(51);
    expect(quarantined[0].opId).toBe('op-1');
    expect(quarantined[50].opId).toBe('op-51');

    // R5+R7: Even with pendingCount === 0, having quarantinedCount === 51 MUST block safe DB-clearing sign-out!
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: uid, username: 'tester', isAdmin: false },
      sessionExpired: false,
    });
    const logoutApiSpy = vi.spyOn(authApi, 'logout').mockResolvedValue({ ok: true });
    const blocked = await useAuthStore.getState().logout(true, false, { requireEmptyOutbox: true });
    expect(blocked).toEqual({
      ok: false,
      reason: 'PENDING_DETECTED',
      pendingCount: 0,
      quarantinedCount: 51,
    });
    expect(logoutApiSpy).not.toHaveBeenCalled();

    // Choosing "keep local data & sign out" (logout(false)) preserves all 51 quarantined ops across re-login
    const keptSignOut = await useAuthStore.getState().logout(false);
    expect(keptSignOut).toEqual({ ok: true });
    const reopened = startSyncEngine(uid);
    const afterRelogin = await reopened.getQuarantinedOps();
    expect(afterRelogin).toHaveLength(51);
    expect(afterRelogin[0].opId).toBe('op-1');
  });

  it('Round-5 P1: moves server-rejected (invalid / rid-conflict) ops into quarantine atomically while letting healthy ops sync and blocking safe sign-out', async () => {
    const appliedOnServer: string[] = [];
    vi.spyOn(syncApi, 'push').mockImplementation(async (mutations) => ({
      ok: true,
      cursor: 12,
      version: 3,
      results: mutations.map((m) => {
        if (m.op === 'append_history') {
          return {
            opId: m.opId,
            op: m.op,
            status: 'conflict' as const,
            error: '同一批作答记录存在冲突的重复标识 rid: same',
          };
        }
        appliedOnServer.push(m.op);
        return { opId: m.opId, op: m.op, status: 'applied' as const };
      }),
    }));
    vi.spyOn(syncApi, 'pull').mockResolvedValue({
      ok: true,
      cursor: 12,
      version: 3,
      historyResetRequired: false,
      meta: { bankName: null, lastPracticeTime: null },
      questions: [],
      history: [],
      flags: [
        { questionId: 'star-healthy', starred: true, mistakeHidden: false, updatedAt: Date.now(), syncSeq: 12 },
      ],
      englishProgress: [],
    });

    const liveEngine = startSyncEngine(uid);
    // Let initial boot sync settle before enqueueing our test batch
    await liveEngine.syncNow({ quiet: true });

    // Enqueue 1 healthy star op + 1 structurally valid append_history that server rejects as conflict/invalid
    await liveEngine.setFlag('star-healthy', { starred: true });
    await liveEngine.appendHistory([
      { rid: 'same', id: 'q1', r: true, t: 100 },
      { rid: 'same', id: 'q2', r: false, t: 200 },
    ]);

    const ok = await liveEngine.syncNow({ quiet: true });
    // Rejected op MUST NOT count as fully synced
    expect(ok).toBe(false);
    // Healthy star op WAS applied on server
    expect(appliedOnServer).toEqual(['set_flag']);
    // Outbox is drained, rejected op is preserved in quarantine with original payload + reason
    expect(await liveEngine.db.outbox.count()).toBe(0);
    const quarantined = await liveEngine.getQuarantinedOps();
    expect(quarantined).toHaveLength(1);
    expect(quarantined[0].op).toBe('append_history');
    expect(quarantined[0].reason).toContain('rid: same');

    // Safe sign-out MUST be blocked because quarantinedCount === 1
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: uid, username: 'tester', isAdmin: false },
      sessionExpired: false,
    });
    const logoutSpy = vi.spyOn(authApi, 'logout').mockResolvedValue({ ok: true });
    const blocked = await useAuthStore.getState().logout(true, false, { requireEmptyOutbox: true });
    expect(blocked).toEqual({
      ok: false,
      reason: 'PENDING_DETECTED',
      pendingCount: 0,
      quarantinedCount: 1,
    });
    expect(logoutSpy).not.toHaveBeenCalled();
  });

  it('Round-5 P2: discardQuarantinedOp is transactional, preserves all items on read error, and only removes selected item on success', async () => {
    await engine.db.meta.put({
      key: 'quarantinedOps',
      value: [
        { opId: 'q-op-1', op: 'append_history', reason: 'bad 1', mutation: { opId: 'q-op-1' }, quarantinedAt: 1 },
        { opId: 'q-op-2', op: 'append_history', reason: 'bad 2', mutation: { opId: 'q-op-2' }, quarantinedAt: 2 },
      ],
    });

    // 1. Simulated read failure inside transaction MUST abort cleanly and preserve BOTH items!
    const getSpy = vi.spyOn(engine.db.meta, 'get').mockRejectedValueOnce(new Error('Transient IDB error'));
    const failedRes = await engine.discardQuarantinedOp('q-op-1');
    expect(failedRes.ok).toBe(false);
    getSpy.mockRestore();
    expect((await engine.getQuarantinedOps()).map((x) => x.opId)).toEqual(['q-op-1', 'q-op-2']);

    // 2. Normal discard removes ONLY the selected item
    const okRes = await engine.discardQuarantinedOp('q-op-1');
    expect(okRes).toEqual({ ok: true, removed: true });
    expect((await engine.getQuarantinedOps()).map((x) => x.opId)).toEqual(['q-op-2']);
  });

  it('Round-6 P1: LabSyncEngine quarantines rejected mixed batch, syncs independent star, survives reload, splits healthy record to upload once, and handles lost-response duplicate replay', async () => {
    const serverAppliedHistory: LabHistoryEntry[] = [];
    const serverAppliedFlags: string[] = [];
    const seenOpIds = new Set<string>();

    // Simulate server already having Q1 with rid 'r-conflict'
    serverAppliedHistory.push({ rid: 'r-conflict', id: 'q1', r: true, t: 100, conf: 3 });

    vi.spyOn(labSyncApi, 'push').mockImplementation(async (mutations) => ({
      ok: true,
      cursor: 20,
      version: 2,
      results: mutations.map((m) => {
        if (seenOpIds.has(m.opId)) {
          return { opId: m.opId, op: m.op, status: 'duplicate' as const };
        }
        if (m.op === 'lab_append_history') {
          const hasConflict = m.entries.some((e) =>
            serverAppliedHistory.some((ex) => ex.rid === e.rid && (ex.id !== e.id || ex.t !== e.t)),
          );
          if (hasConflict) {
            return {
              opId: m.opId,
              op: m.op,
              status: 'conflict' as const,
              error: '精练记录标识 rid "r-conflict" 与云端已有记录冲突',
            };
          }
          seenOpIds.add(m.opId);
          for (const e of m.entries) {
            if (!serverAppliedHistory.some((ex) => ex.rid === e.rid)) {
              serverAppliedHistory.push(e);
            }
          }
          return { opId: m.opId, op: m.op, status: 'applied' as const };
        }
        if (m.op === 'lab_set_flag') {
          seenOpIds.add(m.opId);
          serverAppliedFlags.push(m.questionId);
          return { opId: m.opId, op: m.op, status: 'applied' as const };
        }
        seenOpIds.add(m.opId);
        return { opId: m.opId, op: m.op, status: 'applied' as const };
      }),
    }));
    vi.spyOn(labSyncApi, 'pull').mockResolvedValue({
      ok: true,
      cursor: 20,
      bankCursor: 1,
      version: 2,
      historyResetRequired: false,
      meta: { bankName: null, lastPracticeTime: null },
      settings: useLabQuizStore.getState().settings,
      questions: [],
      history: [],
      flags: [],
    });

    const activeLab = startLabSyncEngine(uid);
    await activeLab.syncNow({ quiet: true });

    // Submit mixed batch (Q2 conflicting rid + Q3 healthy rid) + independent star op
    await activeLab.appendHistory([
      { rid: 'r-conflict', id: 'q2', r: false, t: 200, conf: 2 },
      { rid: 'r-healthy-q3', id: 'q3', r: true, t: 300, conf: 3 },
    ]);
    await activeLab.setFlag('lab-star-q', { starred: true });

    const firstSyncOk = await activeLab.syncNow({ quiet: true });
    expect(firstSyncOk).toBe(false); // Rejected batch must NOT report synced!
    expect(serverAppliedFlags).toEqual(['lab-star-q']); // Independent star synced cleanly
    expect(await activeLab.db.outbox.count()).toBe(0);

    // Reload simulation: stop and re-open LabSyncEngine -> quarantined batch survives!
    stopLabSyncEngine();
    const reloadedLab = startLabSyncEngine(uid);
    const quarantinedAfterReload = await reloadedLab.getQuarantinedOps();
    expect(quarantinedAfterReload).toHaveLength(1);
    expect(quarantinedAfterReload[0].op).toBe('lab_append_history');

    // Split & retry quarantined batch -> healthy Q3 uploads ONCE while conflicting Q2 stays quarantined alone
    const splitRes = await reloadedLab.splitAndRetryQuarantinedOp(quarantinedAfterReload[0].opId);
    expect(splitRes).toEqual({
      status: 'partial',
      confirmedCount: 1,
      pendingCount: 0,
      quarantinedCount: 1,
    });
    expect(serverAppliedHistory.filter((h) => h.id === 'q3')).toHaveLength(1);
    const remainingQuarantined = await reloadedLab.getQuarantinedOps();
    expect(remainingQuarantined).toHaveLength(1);
    expect(
      (remainingQuarantined[0].mutation as { entries: LabHistoryEntry[] }).entries.map((e) => e.id),
    ).toEqual(['q2']);

    // Lost-response replay of the SAME opId returning 'duplicate' cleanly drains outbox with synced=true
    const replayOpId = 'lost-resp-op-1';
    seenOpIds.add(replayOpId);
    await reloadedLab.db.outbox.add({
      opId: replayOpId,
      op: 'lab_set_flag',
      mutation: { opId: replayOpId, op: 'lab_set_flag', questionId: 'lab-star-q', starred: true },
      createdAt: Date.now(),
    });
    const replayOk = await reloadedLab.syncNow({ quiet: true });
    expect(replayOk).toBe(true);
    expect(await reloadedLab.db.outbox.count()).toBe(0);
  });

  it('Round-6 P1 & P2: updateHistoryEntry binds questionId/answeredAt/dependsOnOpId and not_found updates are quarantined without recreating deleted history (Classic & Lab)', async () => {
    // 1. Classic: append + immediate update attaches questionId, answeredAt, dependsOnOpId
    await engine.appendHistory([{ rid: 'bind-r1', id: 'q-bind', r: false, t: 555000 }]);
    await engine.updateHistoryEntry('bind-r1', { r: true });
    const classicOps = await engine.db.outbox.orderBy('seq').toArray();
    const appendOp = classicOps.find((o) => o.op === 'append_history')!;
    const updateOp = classicOps.find((o) => o.op === 'update_history')!;
    expect(updateOp.mutation).toMatchObject({
      op: 'update_history',
      rid: 'bind-r1',
      r: true,
      questionId: 'q-bind',
      answeredAt: 555000,
      dependsOnOpId: appendOp.opId,
    });

    // 2. Classic P2: Device B cleared history -> server returns not_found for update_history
    await engine.db.outbox.where('opId').equals(appendOp.opId).delete();
    vi.spyOn(syncApi, 'push').mockResolvedValueOnce({
      ok: true,
      cursor: 30,
      version: 4,
      results: [
        {
          opId: updateOp.opId,
          op: 'update_history',
          status: 'not_found',
          error: '目标作答记录在云端已不存在（可能已在其他设备清空）',
        },
      ],
    });
    vi.spyOn(syncApi, 'pull').mockResolvedValueOnce({
      ok: true,
      cursor: 30,
      version: 4,
      historyResetRequired: true,
      meta: { bankName: null, lastPracticeTime: null },
      questions: [],
      history: [],
      flags: [],
      englishProgress: [],
    });

    const classicNotFoundOk = await engine.syncNow({ quiet: true });
    expect(classicNotFoundOk).toBe(false);
    expect(await engine.db.history.count()).toBe(0); // Deleted history NOT recreated!
    const classicQ = await engine.getQuarantinedOps();
    expect(classicQ).toHaveLength(1);
    expect(classicQ[0].op).toBe('update_history');
    expect(classicQ[0].reason).toContain('不存在');

    // 3. Lab P1 & P2: append + update binds target metadata, and not_found quarantines without recreating history
    await labEngine.appendHistory([{ rid: 'lab-bind-1', id: 'lq1', r: true, t: 666000, conf: 3 }]);
    await labEngine.updateHistoryEntry('lab-bind-1', { conf: 1 });
    const labOps = await labEngine.db.outbox.orderBy('seq').toArray();
    const labAppend = labOps.find((o) => o.op === 'lab_append_history')!;
    const labUpdate = labOps.find((o) => o.op === 'lab_update_history')!;
    expect(labUpdate.mutation).toMatchObject({
      op: 'lab_update_history',
      rid: 'lab-bind-1',
      conf: 1,
      questionId: 'lq1',
      answeredAt: 666000,
      dependsOnOpId: labAppend.opId,
    });

    await labEngine.db.outbox.where('opId').equals(labAppend.opId).delete();
    vi.spyOn(labSyncApi, 'push').mockResolvedValueOnce({
      ok: true,
      cursor: 31,
      version: 5,
      results: [
        {
          opId: labUpdate.opId,
          op: 'lab_update_history',
          status: 'not_found',
          error: '目标精练作答记录在云端已不存在',
        },
      ],
    });
    vi.spyOn(labSyncApi, 'pull').mockResolvedValueOnce({
      ok: true,
      cursor: 31,
      bankCursor: 1,
      version: 5,
      historyResetRequired: true,
      meta: { bankName: null, lastPracticeTime: null },
      settings: useLabQuizStore.getState().settings,
      questions: [],
      history: [],
      flags: [],
    });

    const labNotFoundOk = await labEngine.syncNow({ quiet: true });
    expect(labNotFoundOk).toBe(false);
    expect(await labEngine.db.history.count()).toBe(0); // Deleted Lab history NOT recreated!
    const labQ = await labEngine.getQuarantinedOps();
    expect(labQ).toHaveLength(1);
    expect(labQ[0].op).toBe('lab_update_history');
    expect(labQ[0].reason).toContain('不存在');
  });

  it('Round-7 P1: Classic & Lab updateHistoryEntry reject overrides when local history row was replaced by pulled Q1, while legitimate Q1 overrides succeed', async () => {
    // 1. Classic: cloud pull placed Q1 at rid='r' (t=100, r=false)
    await engine.db.history.put({ rid: 'r', id: 'q1', r: false, t: 100 });

    // Quiz view still holding Q2 (t=200) tries to override rid='r' -> MUST be rejected without mutating Q1!
    const badClassic = await engine.updateHistoryEntry('r', {
      r: true,
      expectedQuestionId: 'q2',
      expectedAnsweredAt: 200,
    });
    expect(badClassic).toEqual({ ok: false, reason: 'target_mismatch' });
    expect((await engine.db.history.get('r'))?.r).toBe(false);
    expect(await engine.db.outbox.count()).toBe(0);

    // Legitimate override from Q1 session (id='q1', t=100) -> succeeds!
    const okClassic = await engine.updateHistoryEntry('r', {
      r: true,
      expectedQuestionId: 'q1',
      expectedAnsweredAt: 100,
    });
    expect(okClassic).toEqual({ ok: true });
    expect((await engine.db.history.get('r'))?.r).toBe(true);
    expect(await engine.db.outbox.count()).toBe(1);

    // 2. Lab: pulled Q1 at rid='r' (t=100, conf=3), while active Lab session holds Q2 (recordedAt=200)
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
    const activeLab = startLabSyncEngine(uid);
    await activeLab.syncNow({ quiet: true });
    await activeLab.db.history.put({ rid: 'r', id: 'q1', r: true, t: 100, conf: 3 });

    const q2Item = {
      id: 'q2',
      type: 'tf' as const,
      q: 'Q2',
      o: [],
      a: 'T',
      sub: 'S',
      chap: 'C',
      d: '',
      version: 1,
      deletedAt: null,
      updatedAt: 1,
    };
    useLabQuizStore.getState().setUserId(uid);
    useLabQuizStore.getState().startSession({
      mode: 'smart_interleave',
      questions: [q2Item],
      title: 'Lab',
      settings: { ...useLabQuizStore.getState().settings, delayedFeedback: false },
    });
    const q2InstId = useLabQuizStore.getState().queue[0].instanceId;
    useLabQuizStore.getState().recordAnswer(q2InstId, {
      answered: true,
      userAns: 'T',
      ok: true,
      durationMs: 1000,
      blindUsed: false,
      hintsUsed: 0,
      recordedAt: 200,
      historyRid: 'r',
      conf: 3,
    });

    const labMismatch = await useLabQuizStore.getState().patchAnswerConfidence(q2InstId, 1);
    expect(labMismatch).toBe(false);
    expect((await activeLab.db.history.get('r'))?.conf).toBe(3); // Q1 untouched!
    expect(await activeLab.db.outbox.count()).toBe(0);

    // Legitimate Lab update for Q1 (id='q1', t=100) -> succeeds!
    const labOk = await activeLab.updateHistoryEntry('r', {
      conf: 1,
      expectedQuestionId: 'q1',
      expectedAnsweredAt: 100,
    });
    expect(labOk).toEqual({ ok: true });
    expect((await activeLab.db.history.get('r'))?.conf).toBe(1);
  });

  it('Round-7 P1, P2 & Rebind: Lab split-retry preserves schema-invalid child (conf=4), waits past delayed pull via syncAndConfirmOps, and rebinds dependent update opId', async () => {
    const pushedEntries: LabHistoryEntry[] = [];
    const appliedOpIds = new Set<string>();
    let pullCalls = 0;
    let resolveDelayedPull!: () => void;

    vi.spyOn(labSyncApi, 'push').mockImplementation(async (mutations) => ({
      ok: true,
      cursor: 40,
      version: 2,
      results: mutations.map((m) => {
        if (m.op === 'lab_append_history') {
          for (const e of m.entries) pushedEntries.push(e);
          appliedOpIds.add(m.opId);
          return { opId: m.opId, op: m.op, status: 'applied' as const };
        }
        if (m.op === 'lab_update_history') {
          if (m.dependsOnOpId && !appliedOpIds.has(m.dependsOnOpId)) {
            return { opId: m.opId, op: m.op, status: 'conflict' as const, error: 'parent not applied' };
          }
          appliedOpIds.add(m.opId);
          return { opId: m.opId, op: m.op, status: 'applied' as const };
        }
        appliedOpIds.add(m.opId);
        return { opId: m.opId, op: m.op, status: 'applied' as const };
      }),
    }));
    vi.spyOn(labSyncApi, 'pull').mockImplementation(async () => {
      pullCalls += 1;
      if (pullCalls === 1) {
        await new Promise<void>((r) => {
          resolveDelayedPull = r;
        });
      }
      return {
        ok: true,
        cursor: 40 + pullCalls,
        bankCursor: 1,
        version: 2,
        historyResetRequired: false,
        meta: { bankName: null, lastPracticeTime: null },
        settings: useLabQuizStore.getState().settings,
        questions: [],
        history: [],
        flags: [],
      };
    });

    // Seed quarantined parent batch: 1 valid entry (conf=3) + 1 invalid entry (conf=4),
    // plus a dependent quarantined lab_update_history pointing at parentOpId!
    const parentOpId = 'parent-mixed-batch';
    const depUpdOpId = 'dep-update-q3';
    await labEngine.db.meta.put({
      key: 'labQuarantinedOps',
      value: [
        {
          opId: parentOpId,
          op: 'lab_append_history',
          reason: 'Invalid conf=4',
          mutation: {
            opId: parentOpId,
            op: 'lab_append_history',
            entries: [
              { rid: 'r-valid-q3', id: 'q3', r: true, t: 300, conf: 3 },
              { rid: 'r-invalid-conf', id: 'q4', r: true, t: 400, conf: 4 },
            ],
          },
          quarantinedAt: 1,
        },
        {
          opId: depUpdOpId,
          op: 'lab_update_history',
          reason: 'parent rejected',
          mutation: {
            opId: depUpdOpId,
            op: 'lab_update_history',
            rid: 'r-valid-q3',
            conf: 1,
            questionId: 'q3',
            answeredAt: 300,
            dependsOnOpId: parentOpId,
          },
          quarantinedAt: 2,
        },
      ],
    });

    // Start background sync #1 and pause it in pull #1 (Round-7 P2)
    const firstSync = labEngine.syncNow({ quiet: true });
    await new Promise((r) => setTimeout(r, 15));
    expect(pullCalls).toBe(1);

    // Trigger split-retry while pull #1 is still in flight
    const splitPromise = labEngine.splitAndRetryQuarantinedOp(parentOpId);
    resolveDelayedPull();
    const [, splitRes] = await Promise.all([firstSync, splitPromise]);

    // 1 valid entry confirmed AFTER follow-up push, 0 pending, 1 invalid child (conf=4) preserved!
    expect(splitRes).toEqual({
      status: 'partial',
      confirmedCount: 1,
      pendingCount: 0,
      quarantinedCount: 1,
    });
    expect(pushedEntries.map((e) => e.id)).toEqual(['q3']);
    expect(await labEngine.db.outbox.count()).toBe(0);

    // Invalid child (conf=4) MUST still be in quarantine with its raw conf=4 value!
    const qAfterSplit = await labEngine.getQuarantinedOps();
    const invalidChild = qAfterSplit.find((q) => q.op === 'lab_append_history');
    expect(invalidChild).toBeDefined();
    expect((invalidChild?.mutation as { entries: Array<{ conf: number }> }).entries[0].conf).toBe(4);

    // Dependent update for Q3 was automatically rebound to Q3's new applied child opId -> retrying it succeeds!
    const reboundDep = qAfterSplit.find((q) => q.opId === depUpdOpId)!;
    expect((reboundDep.mutation as { dependsOnOpId: string }).dependsOnOpId).not.toBe(parentOpId);
    const depRetryRes = await labEngine.splitAndRetryQuarantinedOp(depUpdOpId);
    expect(depRetryRes).toEqual({
      status: 'synced',
      confirmedCount: 1,
      pendingCount: 0,
      quarantinedCount: 0,
    });
  });
});
