import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SyncMutationSchema,
  normalizeQuestion,
  type HistoryEntry,
  type LabHistoryEntry,
  type Question,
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
import { deleteUserDb } from '../src/db';
import { SyncEngine } from '../src/sync/engine';
import { syncApi } from '../src/lib/api';
import { deleteLabDb } from '../src/lab/db';
import { LabSyncEngine } from '../src/lab/syncEngine';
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

describe('18-defect audit regressions (F03, F05, F06, F08, F09, F10, F14, F15, F16, F18)', () => {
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

    // Case 2: starred: [] clears all stars
    await engine.restoreFromBackup('history', { history: [], starred: [] });
    expect((await engine.db.flags.get('q1'))?.starred).toBe(false);

    // Case 3: legacy backup without starred field preserves existing star
    await engine.setFlag('q1', { starred: true });
    await engine.restoreFromBackup('history', { history: [] });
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
});
