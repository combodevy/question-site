import { create } from 'zustand';
import type { LocalQuestion } from '@/db';
import { getSyncEngine } from '@/sync/engine';
import { hasRecoverableQuizProgress } from '@/lib/keyboard';

export type QuizMode = 'review' | 'random' | 'custom' | 'mistakes' | 'starred' | 'session_wrong' | 'filtered';

export interface QuizAnswerState {
  answered: boolean;
  userAns: string;
  ok: boolean;
  selfCheck?: boolean;
  durationMs: number;
  historyRid?: string;
  recordedAt?: number;
}

export interface QuizSessionConfig {
  mode: QuizMode;
  questions: LocalQuestion[];
  title?: string;
}

export interface UnfinishedQuizSnapshot {
  version: 1;
  mode: QuizMode;
  title: string;
  questionIds: string[];
  idx: number;
  answers: Record<string, QuizAnswerState>;
  drafts: Record<string, string>;
  startedAt: number;
  savedAt: number;
}

const UNFINISHED_KEY_PREFIX = 'qs_v2_unfinished_quiz_';

function snapshotKey(userId: string): string {
  return `${UNFINISHED_KEY_PREFIX}${userId || 'anon'}`;
}

export function readUnfinishedQuizSnapshot(userId?: string): UnfinishedQuizSnapshot | null {
  try {
    const raw = localStorage.getItem(snapshotKey(userId || ''));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UnfinishedQuizSnapshot;
    if (
      !parsed ||
      parsed.version !== 1 ||
      !Array.isArray(parsed.questionIds) ||
      parsed.questionIds.length === 0
    ) {
      return null;
    }
    if (!hasRecoverableQuizProgress(parsed.idx || 0, parsed.answers, parsed.drafts)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearUnfinishedQuizSnapshot(userId?: string): void {
  try {
    localStorage.removeItem(snapshotKey(userId || ''));
  } catch {
    // ignore
  }
}

function writeUnfinishedQuizSnapshot(userId: string, state: QuizStoreState): void {
  if (!state.active || state.finished || state.queue.length === 0) return;
  if (!hasRecoverableQuizProgress(state.idx, state.answers, state.drafts)) {
    clearUnfinishedQuizSnapshot(userId);
    return;
  }
  try {
    const snap: UnfinishedQuizSnapshot = {
      version: 1,
      mode: state.mode,
      title: state.title,
      questionIds: state.queue.map((q) => q.id),
      idx: state.idx,
      answers: state.answers,
      drafts: state.drafts,
      startedAt: state.startedAt,
      savedAt: Date.now(),
    };
    localStorage.setItem(snapshotKey(userId), JSON.stringify(snap));
  } catch {
    // ignore quota errors
  }
}

export type SelfOverrideOutcome = 'applied' | 'rejected' | 'stale';

interface QuizStoreState {
  userId: string;
  sessionId: number;
  active: boolean;
  mode: QuizMode;
  title: string;
  queue: LocalQuestion[];
  idx: number;
  answers: Record<string, QuizAnswerState>;
  attemptSeq: Record<string, number>;
  drafts: Record<string, string>;
  finished: boolean;
  finishedAt: number | null;
  startedAt: number;
  qStartedAt: number;
  setUserId: (uid: string) => void;
  startSession: (cfg: QuizSessionConfig) => void;
  resumeFromSnapshot: (snap: UnfinishedQuizSnapshot, availableQuestions: LocalQuestion[]) => boolean;
  setIndex: (idx: number) => void;
  setDraft: (qid: string, val: string) => void;
  recordAnswer: (qid: string, state: QuizAnswerState) => void;
  applySelfOverride: (qid: string, markCorrect: boolean) => Promise<SelfOverrideOutcome>;
  retryCurrentQuestion: () => void;
  finishSession: () => void;
  exitSession: () => void;
  detachSession: () => void;
  retryWrong: () => boolean;
}

export const useQuizStore = create<QuizStoreState>((set, get) => ({
  userId: '',
  sessionId: 0,
  active: false,
  mode: 'random',
  title: '',
  queue: [],
  idx: 0,
  answers: {},
  attemptSeq: {},
  drafts: {},
  finished: false,
  finishedAt: null,
  startedAt: 0,
  qStartedAt: 0,

  setUserId: (uid) =>
    set((s) => (s.userId === uid ? {} : { userId: uid, sessionId: s.sessionId + 1 })),

  startSession: ({ mode, questions, title }) => {
    const now = Date.now();
    clearUnfinishedQuizSnapshot(get().userId);
    set((s) => ({
      sessionId: s.sessionId + 1,
      active: true,
      mode,
      title: title || '',
      queue: questions,
      idx: 0,
      answers: {},
      attemptSeq: {},
      drafts: {},
      finished: false,
      finishedAt: null,
      startedAt: now,
      qStartedAt: now,
    }));
  },

  resumeFromSnapshot: (snap, availableQuestions) => {
    const byId = new Map(availableQuestions.map((q) => [q.id, q]));
    const resolvedQueue = snap.questionIds
      .map((id) => byId.get(id))
      .filter((q): q is LocalQuestion => Boolean(q));
    if (resolvedQueue.length === 0) {
      clearUnfinishedQuizSnapshot(get().userId);
      return false;
    }

    const filteredAnswers: Record<string, QuizAnswerState> = {};
    const filteredDrafts: Record<string, string> = {};
    for (const q of resolvedQueue) {
      if (snap.answers?.[q.id]) filteredAnswers[q.id] = snap.answers[q.id];
      if (snap.drafts?.[q.id]) filteredDrafts[q.id] = snap.drafts[q.id];
    }

    const targetIdAtIdx = snap.questionIds[snap.idx || 0];
    const resolvedTargetIdx = targetIdAtIdx
      ? resolvedQueue.findIndex((q) => q.id === targetIdAtIdx)
      : -1;
    let nextIdx =
      resolvedTargetIdx !== -1
        ? resolvedTargetIdx
        : Math.max(0, Math.min(snap.idx || 0, resolvedQueue.length - 1));
    if (filteredAnswers[resolvedQueue[nextIdx]?.id]?.answered) {
      const firstUnanswered = resolvedQueue.findIndex((q) => !filteredAnswers[q.id]?.answered);
      if (firstUnanswered !== -1) nextIdx = firstUnanswered;
    }

    set((s) => ({
      sessionId: s.sessionId + 1,
      active: true,
      mode: snap.mode,
      title: snap.title || '',
      queue: resolvedQueue,
      idx: nextIdx,
      answers: filteredAnswers,
      attemptSeq: {},
      drafts: filteredDrafts,
      finished: false,
      finishedAt: null,
      startedAt: snap.startedAt || Date.now(),
      qStartedAt: Date.now(),
    }));
    writeUnfinishedQuizSnapshot(get().userId, get());
    return true;
  },

  setIndex: (nextIdx) => {
    const { queue, userId } = get();
    if (nextIdx < 0 || nextIdx >= queue.length) return;
    set({ idx: nextIdx, qStartedAt: Date.now() });
    writeUnfinishedQuizSnapshot(userId, get());
  },

  setDraft: (qid, val) => {
    set((s) => ({ drafts: { ...s.drafts, [qid]: val } }));
    writeUnfinishedQuizSnapshot(get().userId, get());
  },

  recordAnswer: (qid, state) => {
    set((s) => ({
      answers: { ...s.answers, [qid]: state },
      attemptSeq: { ...s.attemptSeq, [qid]: (s.attemptSeq[qid] || 0) + 1 },
    }));
    writeUnfinishedQuizSnapshot(get().userId, get());
  },

  applySelfOverride: async (qid, markCorrect) => {
    const st = get();
    const targetSaved = st.answers[qid];
    if (
      !st.active ||
      st.finished ||
      !targetSaved ||
      !targetSaved.answered ||
      !st.queue.some((item) => item.id === qid)
    ) {
      return 'stale';
    }

    const capturedUserId = st.userId;
    const capturedSessionId = st.sessionId;
    const capturedAttemptSeq = st.attemptSeq[qid] || 0;
    const capturedRid = targetSaved.historyRid;
    const capturedRecordedAt = targetSaved.recordedAt;

    const isStillSameAttempt = (): boolean => {
      const cur = get();
      if (!cur.active || cur.finished) return false;
      if (cur.userId !== capturedUserId) return false;
      if (cur.sessionId !== capturedSessionId) return false;
      if (!cur.queue.some((item) => item.id === qid)) return false;
      if ((cur.attemptSeq[qid] || 0) !== capturedAttemptSeq) return false;
      const curAns = cur.answers[qid];
      if (!curAns || !curAns.answered) return false;
      if (curAns.historyRid !== capturedRid) return false;
      if (curAns.recordedAt !== capturedRecordedAt) return false;
      if (capturedRid === undefined && capturedRecordedAt === undefined && curAns !== targetSaved) {
        return false;
      }
      return true;
    };

    const commitGuarded = (patch: Partial<QuizAnswerState>): SelfOverrideOutcome => {
      if (!isStillSameAttempt()) return 'stale';
      const cur = get();
      const latestSaved = cur.answers[qid];
      if (!latestSaved) return 'stale';
      set((s) => ({
        answers: {
          ...s.answers,
          [qid]: { ...latestSaved, ok: markCorrect, selfCheck: true, ...patch },
        },
      }));
      writeUnfinishedQuizSnapshot(get().userId, get());
      return 'applied';
    };

    const engine = getSyncEngine();
    if (capturedRid && engine) {
      if (engine.userId !== capturedUserId) return 'stale';
      const res = await engine.updateHistoryEntry(capturedRid, {
        r: markCorrect,
        expectedQuestionId: qid,
        ...(typeof capturedRecordedAt === 'number'
          ? { expectedAnsweredAt: capturedRecordedAt }
          : {}),
      });
      if (!isStillSameAttempt()) return 'stale';
      if (!res.ok) return 'rejected';
      return commitGuarded({});
    }

    if (engine) {
      if (engine.userId !== capturedUserId) return 'stale';
      const legacyRid = await engine.findLatestHistoryRidForQuestion(qid, capturedRecordedAt);
      if (!isStillSameAttempt() || getSyncEngine()?.userId !== capturedUserId) return 'stale';
      if (legacyRid) {
        const res = await engine.updateHistoryEntry(legacyRid, {
          r: markCorrect,
          expectedQuestionId: qid,
        });
        if (!isStillSameAttempt()) return 'stale';
        if (!res.ok) return 'rejected';
        return commitGuarded({ historyRid: legacyRid });
      }
      const now = Date.now();
      const rid = `${qid}::self::${now}`;
      await engine.appendHistory([
        {
          rid,
          id: qid,
          r: markCorrect,
          t: now,
          d: targetSaved.durationMs || 1000,
        },
      ]);
      if (!isStillSameAttempt()) return 'stale';
      return commitGuarded({ historyRid: rid, recordedAt: now });
    }

    return commitGuarded({});
  },

  retryCurrentQuestion: () => {
    const { queue, idx, answers, attemptSeq, drafts, userId } = get();
    const q = queue[idx];
    if (!q) return;
    const nextAnswers = { ...answers };
    delete nextAnswers[q.id];
    const nextDrafts = { ...drafts };
    delete nextDrafts[q.id];
    set({
      answers: nextAnswers,
      attemptSeq: { ...attemptSeq, [q.id]: (attemptSeq[q.id] || 0) + 1 },
      drafts: nextDrafts,
      qStartedAt: Date.now(),
    });
    writeUnfinishedQuizSnapshot(userId, get());
  },

  finishSession: () => {
    clearUnfinishedQuizSnapshot(get().userId);
    set({ finished: true, finishedAt: Date.now() });
  },

  exitSession: () => {
    clearUnfinishedQuizSnapshot(get().userId);
    set((s) => ({
      sessionId: s.sessionId + 1,
      active: false,
      queue: [],
      idx: 0,
      answers: {},
      attemptSeq: {},
      drafts: {},
      finished: false,
      finishedAt: null,
    }));
  },

  detachSession: () => {
    set((s) => ({
      userId: '',
      sessionId: s.sessionId + 1,
      active: false,
      queue: [],
      idx: 0,
      answers: {},
      attemptSeq: {},
      drafts: {},
      finished: false,
      finishedAt: null,
    }));
  },

  retryWrong: () => {
    const { queue, answers, startSession } = get();
    const wrong = queue.filter((q) => {
      const a = answers[q.id];
      return a && a.answered && !a.ok;
    });
    if (!wrong.length) return false;
    startSession({ mode: 'session_wrong', questions: wrong, title: '错题再练' });
    return true;
  },
}));
