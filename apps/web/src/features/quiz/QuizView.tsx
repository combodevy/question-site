import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  Clock,
  Edit3,
  Grid3X3,
  History,
  RotateCcw,
  Star,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import {
  formatFillAnswerDisplay,
  gradeFillBlanks,
  parseFillBlanks,
  type HistoryEntry,
} from '@qs/shared';
import type { LocalQuestion } from '@/db';
import type { LiveStudySnapshot } from '@/sync/hooks';
import { useQuizStore } from '@/store/useQuizStore';
import { useUiStore } from '@/store/useUiStore';
import { getSyncEngine } from '@/sync/engine';
import { findNextUnansweredIndex, shouldIgnoreQuizKeydown } from '@/lib/keyboard';
import { getUnreferencedMedia } from '@/lib/text';
import { useBi } from '@/i18n/useBi';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { RollingNumber } from '@/components/ui/RollingNumber';
import { MediaContent } from '@/components/ui/MediaContent';
import { Modal } from '@/components/ui/Modal';
import { TrueFalseMark } from '@/components/ui/TrueFalseMark';
import { QuizToolsMenu } from '@/components/ui/QuizToolsMenu';
import { QuizFontDesktopPopover, QuizFontSheetControl } from '@/components/ui/AppearanceControls';
import { lockBodyScroll } from '@/lib/scrollLock';
import { useHorizontalSwipe } from '@/hooks/useHorizontalSwipe';

interface QuizViewProps {
  data: LiveStudySnapshot;
  onEditQuestion: (q: LocalQuestion) => void;
  onInspectQuestion: (q: LocalQuestion) => void;
  anyModalOpen: boolean;
}

const MAX_QUESTION_MS = 300_000;

function parseFillDraftValues(raw: string | undefined, blankCount: number): string[] {
  const count = Math.max(1, blankCount);
  if (count === 1) return [raw || ''];
  if (raw && raw.startsWith('[')) {
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        return Array.from({ length: count }, (_, i) => String(arr[i] ?? ''));
      }
    } catch {
      // fall through
    }
  }
  const parts = raw ? raw.split(';;') : [];
  return Array.from({ length: count }, (_, i) => parts[i] ?? '');
}

function serializeFillDraftValues(vals: string[], blankCount: number): string {
  return blankCount <= 1 ? vals[0] || '' : JSON.stringify(vals);
}

function formatUserFillDisplay(userAns: string | undefined, blankCount: number): string {
  if (!userAns) return '';
  if (blankCount <= 1) return userAns;
  return parseFillDraftValues(userAns, blankCount)
    .map((v, i) => `(${i + 1}) ${v}`)
    .join('   ');
}

function formatQuizTimer(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const QuizView: React.FC<QuizViewProps> = ({
  data,
  onEditQuestion,
  onInspectQuestion,
  anyModalOpen,
}) => {
  const { bi } = useBi();
  const { confirm, pushToast, autoNextOnCorrect, setAutoNextOnCorrect } = useUiStore();
  const {
    sessionId,
    queue,
    idx,
    answers,
    drafts,
    finished,
    startedAt,
    qStartedAt,
    title,
    setIndex,
    setDraft,
    recordAnswer,
    applySelfOverride,
    retryCurrentQuestion,
    finishSession,
    exitSession,
    retryWrong,
  } = useQuizStore();

  const [sheetOpen, setSheetOpen] = useState(false);
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const [psgOpenMobile, setPsgOpenMobile] = useState(false);
  const [psgFontSize, setPsgFontSize] = useState(15);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [multiDraft, setMultiDraft] = useState<Set<string>>(new Set());
  const [qaRevealed, setQaRevealed] = useState(false);
  const [autoAdvancing, setAutoAdvancing] = useState(false);
  const autoNextTimerRef = useRef<number | null>(null);
  const fillInputRefs = useRef<Array<HTMLInputElement | null>>([]);

  const clearAutoNext = useCallback(() => {
    if (autoNextTimerRef.current !== null) {
      window.clearTimeout(autoNextTimerRef.current);
      autoNextTimerRef.current = null;
    }
    setAutoAdvancing(false);
  }, []);

  useEffect(() => {
    return () => clearAutoNext();
  }, [clearAutoNext]);

  // Always resolve latest live question record from Dexie snapshot (so live edits reflect immediately)
  const rawQ = queue[idx];
  const q = useMemo(() => {
    if (!rawQ) return undefined;
    return data.questions.find((item) => item.id === rawQ.id) || rawQ;
  }, [rawQ, data.questions]);

  const saved = q ? answers[q.id] : undefined;
  const isAnswered = Boolean(saved?.answered);
  const isStarred = q ? Boolean(data.flagsMap.get(q.id)?.starred) : false;

  // Sync multiDraft whenever question index changes
  useEffect(() => {
    clearAutoNext();
    setQaRevealed(false);
    fillInputRefs.current = [];
    if (!q) return;
    if (saved?.answered && q.type === 'multi') {
      setMultiDraft(new Set(saved.userAns.split('').filter(Boolean)));
    } else if (q.type === 'multi') {
      setMultiDraft(new Set((drafts[q.id] || '').split('').filter(Boolean)));
    } else {
      setMultiDraft(new Set());
    }
    setPsgOpenMobile(false);
  }, [q?.id, sessionId, clearAutoNext]); // eslint-disable-line react-hooks/exhaustive-deps

  const goToIndex = useCallback(
    (nextIdx: number) => {
      clearAutoNext();
      setIndex(nextIdx);
    },
    [clearAutoNext, setIndex],
  );

  const handleFinishSession = useCallback(async () => {
    clearAutoNext();
    const st = useQuizStore.getState();
    const capturedUid = st.userId;
    const capturedSessionId = st.sessionId;
    const unanswered = st.queue.filter((item) => !st.answers[item.id]?.answered);
    if (unanswered.length > 0 && st.queue.length > 0) {
      const ok = await confirm({
        title: bi('提前结算本次练习', 'Finish Session Early'),
        message: bi(
          `还有 ${unanswered.length} / ${st.queue.length} 题未作答。确定直接结算吗？`,
          `${unanswered.length} of ${st.queue.length} questions are still unanswered. Finish anyway?`,
        ),
        confirmText: bi('仍然结算', 'Finish Now'),
        cancelText: bi('去补答', 'Keep Answering'),
      });
      const after = useQuizStore.getState();
      if (!after.active || after.userId !== capturedUid || after.sessionId !== capturedSessionId) {
        return;
      }
      if (!ok) {
        const nextUnanswered = findNextUnansweredIndex(
          after.queue,
          (item) => item.id,
          after.answers,
          after.idx,
        );
        if (nextUnanswered !== -1 && nextUnanswered !== after.idx) {
          after.setIndex(nextUnanswered);
        }
        return;
      }
    }
    const latest = useQuizStore.getState();
    if (!latest.active || latest.userId !== capturedUid || latest.sessionId !== capturedSessionId) {
      return;
    }
    finishSession();
  }, [clearAutoNext, finishSession, confirm, bi]);

  const scheduleAutoNext = useCallback(
    (targetQ: LocalQuestion, expectedIdx: number) => {
      if (!useUiStore.getState().autoNextOnCorrect) return;
      const snap = useQuizStore.getState();
      const expectedStartedAt = snap.startedAt;
      const expectedSessionId = snap.sessionId;
      const expectedUserId = snap.userId;
      const expectedAttemptSeq = snap.attemptSeq[targetQ.id] || 0;
      clearAutoNext();
      setAutoAdvancing(true);
      const hasRichContext = Boolean((targetQ.media && targetQ.media.length > 0) || targetQ.psg);
      const delay = hasRichContext ? 1000 : 650;
      autoNextTimerRef.current = window.setTimeout(() => {
        autoNextTimerRef.current = null;
        setAutoAdvancing(false);
        const st = useQuizStore.getState();
        if (
          !st.active ||
          st.finished ||
          st.userId !== expectedUserId ||
          st.sessionId !== expectedSessionId ||
          st.startedAt !== expectedStartedAt ||
          st.idx !== expectedIdx ||
          st.queue[st.idx]?.id !== targetQ.id ||
          (st.attemptSeq[targetQ.id] || 0) !== expectedAttemptSeq ||
          !st.answers[targetQ.id]?.answered ||
          !useUiStore.getState().autoNextOnCorrect
        ) {
          return;
        }
        const nextUnanswered = findNextUnansweredIndex(
          st.queue,
          (item) => item.id,
          st.answers,
          st.idx,
        );
        if (nextUnanswered !== -1) {
          st.setIndex(nextUnanswered);
        } else {
          st.finishSession();
        }
      }, delay);
    },
    [clearAutoNext],
  );

  // Cancel pending auto-advance when user opens modals/sheets or toggles off auto-next
  useEffect(() => {
    if (sheetOpen || toolsMenuOpen || anyModalOpen || !autoNextOnCorrect) {
      clearAutoNext();
    }
  }, [sheetOpen, toolsMenuOpen, anyModalOpen, autoNextOnCorrect, clearAutoNext]);

  useEffect(() => {
    if (!psgOpenMobile) return;
    return lockBodyScroll();
  }, [psgOpenMobile]);

  const swipeHandlers = useHorizontalSwipe({
    enabled: !finished && !sheetOpen && !toolsMenuOpen && !psgOpenMobile && !anyModalOpen,
    onSwipeLeft: () => {
      if (idx < queue.length - 1) goToIndex(idx + 1);
    },
    onSwipeRight: () => {
      if (idx > 0) goToIndex(idx - 1);
    },
  });

  // Elapsed timer per unanswered question
  useEffect(() => {
    if (finished || isAnswered || !qStartedAt) {
      setElapsedSec(0);
      return;
    }
    const tick = () => setElapsedSec(Math.max(0, Math.floor((Date.now() - qStartedAt) / 1000)));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [qStartedAt, isAnswered, finished]);

  const commitAnswer = (userAnsRaw: string, ok: boolean, selfCheck?: boolean) => {
    if (!q || isAnswered || autoAdvancing) return;
    const rawDuration = Math.max(200, Date.now() - (qStartedAt || Date.now()));
    const capped = rawDuration > MAX_QUESTION_MS;
    const durationMs = Math.min(rawDuration, MAX_QUESTION_MS);

    const now = Date.now();
    const rid = `${q.id}::${now}::${Math.random().toString(36).slice(2, 6)}`;
    recordAnswer(q.id, {
      answered: true,
      userAns: userAnsRaw,
      ok,
      selfCheck,
      durationMs,
      historyRid: rid,
      recordedAt: now,
    });

    const entry: HistoryEntry = {
      rid,
      id: q.id,
      r: ok,
      t: now,
      d: durationMs,
      ...(capped ? { capped: true } : {}),
    };
    void getSyncEngine()?.appendHistory([entry]);

    if (ok) {
      scheduleAutoNext(q, idx);
    }
  };

  const submitChoice = (val: string) => {
    if (!q || isAnswered || autoAdvancing) return;
    if (q.type === 'mcq' || q.type === 'tf') {
      const ok = val.toUpperCase() === q.a.toUpperCase();
      commitAnswer(val.toUpperCase(), ok);
    } else if (q.type === 'multi') {
      const next = new Set(multiDraft);
      if (next.has(val)) next.delete(val);
      else next.add(val);
      setMultiDraft(next);
      setDraft(q.id, Array.from(next).sort().join(''));
    }
  };

  const submitMulti = () => {
    if (!q || isAnswered || autoAdvancing || q.type !== 'multi') return;
    if (multiDraft.size === 0) {
      pushToast(bi('请先选择至少一个选项', 'Select at least one option'), 'warning');
      return;
    }
    const sorted = Array.from(multiDraft).sort().join('');
    const target = q.a.toUpperCase().split('').sort().join('');
    commitAnswer(sorted, sorted === target);
  };

  const submitFill = () => {
    if (!q || isAnswered || autoAdvancing || q.type !== 'fill') return;
    const expectedBlanks = parseFillBlanks(q.a);
    const blankCount = Math.max(1, expectedBlanks.length);
    const inputs = parseFillDraftValues(drafts[q.id], blankCount).map((s) => s.trim());
    if (inputs.some((v) => !v)) {
      pushToast(
        blankCount > 1
          ? bi('请填写全部空位后再提交', 'Fill in all blanks before submitting')
          : bi('请填写答案后再提交', 'Enter an answer first'),
        'warning',
      );
      return;
    }
    const { allOk } = gradeFillBlanks(inputs, q.a);
    commitAnswer(serializeFillDraftValues(inputs, blankCount), allOk);
  };

  const handleSelfOverride = (markCorrect: boolean) => {
    if (!q || !saved) return;
    const targetQ = q;
    const targetIdx = idx;
    const snap = useQuizStore.getState();
    const capturedUserId = snap.userId;
    const capturedSessionId = snap.sessionId;
    const capturedAttemptSeq = snap.attemptSeq[targetQ.id] || 0;

    void (async () => {
      let outcome: Awaited<ReturnType<typeof applySelfOverride>>;
      try {
        outcome = await applySelfOverride(targetQ.id, markCorrect);
      } catch {
        pushToast(
          bi('改判同步失败，请稍后重试', 'Failed to apply override, please try again'),
          'error',
        );
        return;
      }
      if (outcome === 'stale') {
        return;
      }
      if (outcome === 'rejected') {
        pushToast(
          bi(
            '本次改判未生效（目标作答记录已被冲突或远端同步替换），原记录已保留',
            'Override rejected: target attempt no longer matches local history; original record preserved',
          ),
          'warning',
        );
        return;
      }

      pushToast(
        markCorrect
          ? bi('已按自测标记为答对', 'Marked correct via self-check')
          : bi('已标记为答错', 'Marked wrong'),
        markCorrect ? 'success' : 'info',
      );
      if (markCorrect) {
        const nowSt = useQuizStore.getState();
        if (
          nowSt.active &&
          !nowSt.finished &&
          nowSt.userId === capturedUserId &&
          nowSt.sessionId === capturedSessionId &&
          nowSt.idx === targetIdx &&
          nowSt.queue[targetIdx]?.id === targetQ.id &&
          (nowSt.attemptSeq[targetQ.id] || 0) === capturedAttemptSeq
        ) {
          scheduleAutoNext(targetQ, targetIdx);
        }
      }
    })();
  };

  const handleRetryCurrent = () => {
    clearAutoNext();
    setMultiDraft(new Set());
    setQaRevealed(false);
    retryCurrentQuestion();
  };

  const toggleStar = () => {
    if (!q) return;
    void getSyncEngine()?.setFlag(q.id, { starred: !isStarred });
  };

  const handleExit = async () => {
    clearAutoNext();
    const st = useQuizStore.getState();
    const capturedUid = st.userId;
    const capturedSessionId = st.sessionId;
    const answeredCount = Object.values(answers).filter((a) => a.answered).length;
    if (!finished && answeredCount < queue.length && answeredCount > 0) {
      const ok = await confirm({
        title: bi('退出本次练习', 'Exit Session'),
        message: bi(
          `已完成 ${answeredCount} / ${queue.length} 题（已作答记录已实时保存）。确定提前退出吗？`,
          `Completed ${answeredCount}/${queue.length}. Answered items are already saved. Exit now?`,
        ),
      });
      const after = useQuizStore.getState();
      if (!ok || !after.active || after.userId !== capturedUid || after.sessionId !== capturedSessionId) {
        return;
      }
    }
    const latest = useQuizStore.getState();
    if (!latest.active || latest.userId !== capturedUid || latest.sessionId !== capturedSessionId) {
      return;
    }
    exitSession();
  };

  // Keyboard shortcuts (strictly guarded against modifiers, IME, inputs/textareas, and open modals)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const ui = useUiStore.getState();
      if (
        finished ||
        sheetOpen ||
        psgOpenMobile ||
        anyModalOpen ||
        ui.dialog ||
        Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'))
      ) {
        return;
      }
      if (shouldIgnoreQuizKeydown(e, { blockRepeat: true })) return;
      if (!q) return;

      if (e.key === 'ArrowLeft' && idx > 0) {
        e.preventDefault();
        goToIndex(idx - 1);
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (idx < queue.length - 1) goToIndex(idx + 1);
        else void handleFinishSession();
        return;
      }
      if (e.key.toLowerCase() === 's') {
        e.preventDefault();
        toggleStar();
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        if (isAnswered) {
          if (idx < queue.length - 1) goToIndex(idx + 1);
          else void handleFinishSession();
        } else if (q.type === 'multi' && multiDraft.size > 0) {
          submitMulti();
        }
        return;
      }

      if (!isAnswered && (q.type === 'mcq' || q.type === 'multi')) {
        let optIdx = -1;
        if (/^[1-9]$/.test(e.key)) optIdx = parseInt(e.key, 10) - 1;
        else if (/^[a-iA-I]$/.test(e.key)) optIdx = e.key.toUpperCase().charCodeAt(0) - 65;
        if (optIdx >= 0 && optIdx < q.o.length) {
          e.preventDefault();
          submitChoice(String.fromCharCode(65 + optIdx));
        }
      } else if (!isAnswered && q.type === 'tf') {
        if (e.key === '1' || e.key.toLowerCase() === 't') {
          e.preventDefault();
          submitChoice('T');
        } else if (e.key === '2' || e.key.toLowerCase() === 'f') {
          e.preventDefault();
          submitChoice('F');
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  if (finished) {
    const liveMap = new Map(data.questions.map((item) => [item.id, item]));
    const answeredList = queue.map((item) => ({
      item: liveMap.get(item.id) || item,
      state: answers[item.id],
    }));
    const totalAnswered = answeredList.filter((x) => x.state?.answered).length;
    const correctCount = answeredList.filter((x) => x.state?.answered && x.state.ok).length;
    const wrongItems = answeredList.filter((x) => x.state?.answered && !x.state.ok);
    const acc = totalAnswered > 0 ? Math.round((correctCount / totalAnswered) * 100) : 0;
    const endTs = useQuizStore.getState().finishedAt || Date.now();
    const totalSec = Math.max(1, Math.round((endTs - (startedAt || endTs)) / 1000));

    return (
      <div className="max-w-3xl mx-auto space-y-6 py-4 anim-page-in">
        <Card padding="lg" className="text-center space-y-4 anim-modal-in">
          <div className="inline-flex items-center justify-center w-20 h-20 rounded-full border-4 border-accent/25 bg-accent-soft text-accent text-2xl font-semibold tabular-nums">
            {acc}%
          </div>
          <div>
            <h2 className="text-xl font-semibold text-ink">{bi('本组练习完成', 'Session Complete')}</h2>
            <p className="text-sm text-ink-muted mt-1 tabular-nums">
              {bi(
                `作答 ${totalAnswered} / ${queue.length} 题 | 答对 ${correctCount} 题 | 耗时 ${totalSec} 秒`,
                `Answered ${totalAnswered}/${queue.length} | ${correctCount} correct | ${totalSec}s`,
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
            {wrongItems.length > 0 && (
              <Button variant="primary" onClick={() => retryWrong()}>
                <RotateCcw className="w-4 h-4" />
                {bi(`错题再练 (${wrongItems.length})`, `Retry Wrong (${wrongItems.length})`)}
              </Button>
            )}
            <Button variant="outline" onClick={exitSession}>
              {bi('返回概览', 'Back to Overview')}
            </Button>
          </div>
        </Card>

        {wrongItems.length > 0 && (
          <Card className="space-y-3">
            <h3 className="text-sm font-semibold text-ink">
              {bi(`错题速览 (${wrongItems.length})`, `Wrong Questions (${wrongItems.length})`)}
            </h3>
            <div className="divide-y divide-line">
              {wrongItems.map(({ item, state }) => {
                const fmtTf = (v?: string) =>
                  v === 'T' ? bi('正确', 'True') : v === 'F' ? bi('错误', 'False') : v || '-';
                return (
                  <div key={item.id} className="py-3 first:pt-0 last:pb-0 space-y-1.5">
                    <div className="text-sm font-bold text-ink">
                      <MediaContent text={item.q} media={item.media} extraMedia={getUnreferencedMedia(item)} />
                    </div>
                    <div className="flex flex-wrap items-baseline gap-3 text-xs">
                      <span className="text-red-600 dark:text-red-400">
                        {bi('你的作答：', 'Yours: ')}
                        <b>
                          {item.type === 'fill'
                            ? formatUserFillDisplay(state?.userAns, parseFillBlanks(item.a).length)
                            : item.type === 'tf'
                              ? fmtTf(state?.userAns)
                              : state?.userAns}
                        </b>
                      </span>
                      <span className="text-emerald-600 dark:text-emerald-400">
                        {bi('正确答案：', 'Answer: ')}
                        {item.type === 'qa' ? (
                          <div className="mt-1 text-ink font-normal">
                            <MediaContent text={item.a} media={item.media} compact />
                          </div>
                        ) : (
                          <b className="whitespace-pre-wrap">
                            {item.type === 'fill'
                              ? formatFillAnswerDisplay(item.a)
                              : item.type === 'tf'
                                ? fmtTf(item.a.toUpperCase())
                                : item.a}
                          </b>
                        )}
                      </span>
                    </div>
                    {item.d && (
                      <div className="text-xs text-ink-muted leading-relaxed">
                        <MediaContent text={item.d} media={item.media} compact />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </Card>
        )}
      </div>
    );
  }

  if (!q) return null;

  const answeredCount = Object.values(answers).filter((a) => a.answered).length;
  const pct = queue.length > 0 ? Math.round(((idx + 1) / queue.length) * 100) : 0;
  const typeLabelMap: Record<string, string> = {
    mcq: bi('单选题', 'Single Choice'),
    multi: bi('多选题', 'Multiple Choice'),
    tf: bi('判断题', 'True / False'),
    fill: bi('填空题', 'Fill in Blank'),
    qa: bi('问答题', 'Q&A'),
  };
  const fillBlanks = q.type === 'fill' ? parseFillBlanks(q.a) : [];
  const fillBlankCount = Math.max(1, fillBlanks.length);
  const fillValues = q.type === 'fill'
    ? parseFillDraftValues(isAnswered ? saved?.userAns : drafts[q.id], fillBlankCount)
    : [];
  const fillGrade = q.type === 'fill' && isAnswered
    ? gradeFillBlanks(fillValues, q.a)
    : null;

  return (
    <div className="space-y-4 sm:space-y-5 pb-24 sm:pb-4" {...swipeHandlers}>
      {/* Top Focus Header (Clean 2-tier mobile layout + sleek single-row desktop bar) */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2 sm:gap-3">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <Button
              variant="ghost"
              size="icon"
              onClick={handleExit}
              aria-label={bi('退出练习', 'Exit session')}
              title={bi('退出', 'Exit')}
              className="sm:hidden flex-shrink-0 -ml-1"
            >
              <ArrowLeft className="w-5 h-5" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={handleExit}
              className="hidden sm:inline-flex flex-shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>{bi('退出', 'Exit')}</span>
            </Button>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-ink truncate leading-tight">
                {title || `${q.sub} / ${q.chap}`}
              </div>
              <div className="text-xs text-ink-muted tabular-nums flex items-center gap-1.5 whitespace-nowrap mt-0.5">
                <span className="font-semibold text-ink/85 inline-flex items-baseline gap-0.5">
                  <RollingNumber value={idx + 1} speed="fast" />
                  <span>/</span>
                  <RollingNumber value={queue.length} />
                </span>
                <span className="text-line" aria-hidden="true">|</span>
                <span className="inline-flex items-baseline gap-1">
                  <span>{bi('已答', 'Done')}</span>
                  <RollingNumber value={answeredCount} speed="fast" />
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 flex-shrink-0">
            {/* Mobile: Combined Timer + Combo-Style Tools Dropdown Trigger */}
            <QuizToolsMenu
              className="sm:hidden"
              testId="quiz-live-timer"
              sheetTestId="quiz-mobile-tools-sheet"
              label={
                isAnswered
                  ? `${Math.round((saved?.durationMs || 0) / 100) / 10}s`
                  : formatQuizTimer(elapsedSec)
              }
              title={bi('题目操作', 'Question Tools')}
              subtitle={
                isAnswered
                  ? `${Math.round((saved?.durationMs || 0) / 100) / 10}s`
                  : formatQuizTimer(elapsedSec)
              }
              ariaLabel={bi('计时与题目菜单', 'Timer and question menu')}
              muted={isAnswered}
              hasIndicator={isStarred}
              onOpenChange={setToolsMenuOpen}
              topSection={<QuizFontSheetControl />}
              items={[
                {
                  key: 'star',
                  label: isStarred ? bi('已收藏本题', 'Starred') : bi('收藏本题', 'Star Question'),
                  hint: bi('加入收藏夹方便后续专项巩固', 'Bookmark for focused review'),
                  icon: <Star className={isStarred ? 'fill-current' : ''} />,
                  active: isStarred,
                  tone: 'amber',
                  badgeText: isStarred ? bi('已藏', 'Saved') : undefined,
                  onSelect: toggleStar,
                },
                {
                  key: 'autonext',
                  label: autoNextOnCorrect ? bi('自动切题', 'Auto Next') : bi('手动切题', 'Manual Next'),
                  hint: bi('答对后自动平滑跳转下一题', 'Advance automatically after correct answer'),
                  icon: <Zap />,
                  active: autoNextOnCorrect,
                  tone: 'accent',
                  badgeText: autoNextOnCorrect ? bi('已开启', 'ON') : bi('已关闭', 'OFF'),
                  onSelect: () => setAutoNextOnCorrect(!autoNextOnCorrect),
                },
                {
                  key: 'history',
                  label: bi('历史作答', 'Attempt History'),
                  hint: bi('查看本题过往做题轨迹与掌握曲线', 'Inspect past attempts and mastery'),
                  icon: <History />,
                  onSelect: () => onInspectQuestion(q),
                },
                {
                  key: 'edit',
                  label: bi('编辑题目', 'Edit Question'),
                  hint: bi('快速勘误题干、选项、答案或解析', 'Fix stem, options, answer, or notes'),
                  icon: <Edit3 />,
                  onSelect: () => onEditQuestion(q),
                },
              ]}
            />

            {/* Desktop: Timer Pill + Inline Action Buttons */}
            <span
              className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 h-8 rounded-xl border text-xs font-mono font-medium tabular-nums whitespace-nowrap flex-shrink-0 ${
                isAnswered
                  ? 'bg-surface-muted/70 border-line text-ink-muted'
                  : 'bg-surface border-line text-ink shadow-[0_1px_2px_rgba(0,0,0,0.03)]'
              }`}
              title={bi('本题计时', 'Question timer')}
            >
              <Clock className={`w-3.5 h-3.5 ${isAnswered ? 'text-ink-muted' : 'text-accent'}`} />
              <span>
                {isAnswered
                  ? `${Math.round((saved?.durationMs || 0) / 100) / 10}s`
                  : formatQuizTimer(elapsedSec)}
              </span>
            </span>

            <div className="hidden sm:flex items-center gap-1.5">
              <QuizFontDesktopPopover />
              <Button
                variant="outline"
                size="sm"
                onClick={() => setAutoNextOnCorrect(!autoNextOnCorrect)}
                className={autoNextOnCorrect ? 'text-accent border-accent/40 bg-accent-soft/50' : ''}
                title={bi('答对自动跳转下一题', 'Auto-next when correct')}
              >
                <Zap className="w-3.5 h-3.5" />
                <span className="hidden md:inline">
                  {autoNextOnCorrect ? bi('自动下一题', 'Auto Next') : bi('手动切题', 'Manual')}
                </span>
              </Button>
              <Button
                variant="outline"
                size="icon-sm"
                onClick={toggleStar}
                className={isStarred ? 'text-amber-600 border-amber-400/50 bg-amber-500/10' : ''}
                title={bi('收藏 (快捷键 S)', 'Star (S)')}
                aria-label={bi('收藏', 'Star')}
              >
                <Star className={`w-4 h-4 ${isStarred ? 'fill-current' : ''}`} />
              </Button>
              <Button
                variant="outline"
                size="icon-sm"
                onClick={() => onInspectQuestion(q)}
                title={bi('历史作答', 'Attempt history')}
                aria-label={bi('历史作答', 'Attempt history')}
              >
                <History className="w-4 h-4" />
              </Button>
              <Button
                variant="outline"
                size="icon-sm"
                onClick={() => onEditQuestion(q)}
                title={bi('快速勘误', 'Edit question')}
                aria-label={bi('快速勘误', 'Edit question')}
              >
                <Edit3 className="w-4 h-4" />
              </Button>
              <Button variant="outline" size="sm" onClick={() => setSheetOpen(true)}>
                <Grid3X3 className="w-3.5 h-3.5" />
                <span>{bi('答题卡', 'Map')}</span>
              </Button>
            </div>
          </div>
        </div>

        {/* Slim progress hairline */}
        <div className="h-1.5 w-full rounded-full bg-surface-muted overflow-hidden">
          <div className="h-full bg-accent transition-all duration-500 ease-out" style={{ width: `${pct}%` }} />
        </div>
      </div>

      {/* Main Question Workspace (auto split-pane when psg exists) */}
      <div key={q.id} className={`${q.psg ? 'grid grid-cols-1 md:grid-cols-12 gap-5 items-start' : 'max-w-3xl mx-auto'} anim-question-in`}>
        {q.psg && (
          <>
            <div className="md:hidden">
              <Button variant="secondary" className="w-full" onClick={() => setPsgOpenMobile(true)}>
                <BookOpen className="w-4 h-4" />
                {bi('展开阅读短文', 'Read Passage')}
              </Button>
            </div>
            <Card className="hidden md:flex md:col-span-6 flex-col max-h-[72vh] sticky top-6">
              <div className="flex items-center justify-between pb-3 mb-3 border-b border-line">
                <span className="text-xs font-semibold text-ink-muted">{bi('阅读材料 Passage', 'Passage')}</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setPsgFontSize((v) => Math.max(12, v - 1))}
                    className="px-2 py-0.5 rounded border border-line text-xs text-ink-muted hover:text-ink"
                  >
                    A-
                  </button>
                  <button
                    type="button"
                    onClick={() => setPsgFontSize((v) => Math.min(22, v + 1))}
                    className="px-2 py-0.5 rounded border border-line text-xs text-ink-muted hover:text-ink"
                  >
                    A+
                  </button>
                </div>
              </div>
              <div
                className="flex-1 overflow-y-auto custom-scroll font-serif leading-relaxed whitespace-pre-wrap text-ink pr-1"
                style={{ fontSize: `${psgFontSize}px` }}
              >
                <MediaContent text={q.psg} media={q.media} />
              </div>
            </Card>
          </>
        )}

        <div className={q.psg ? 'md:col-span-6 space-y-4' : 'space-y-4'}>
          <Card padding="none" className="p-4 sm:p-6 space-y-3.5 sm:space-y-4">
            <div className="flex items-center justify-between gap-2">
              <Badge tone="accent" className="flex-shrink-0">{typeLabelMap[q.type] || q.type}</Badge>
              <span className="text-xs text-ink-muted truncate">{q.sub} / {q.chap}</span>
            </div>

            <div className="quiz-text-stem font-bold text-ink">
              <MediaContent text={q.q} media={q.media} extraMedia={getUnreferencedMedia(q)} />
            </div>
          </Card>

          {/* Answer Controls */}
          {(q.type === 'mcq' || q.type === 'multi') && (
            <div className="space-y-2.5">
              {q.o.map((opt, i) => {
                const letter = String.fromCharCode(65 + i);
                const selected =
                  q.type === 'multi' ? multiDraft.has(letter) : saved?.userAns === letter;
                const isCorrectOpt = q.a.toUpperCase().includes(letter);

                let boxCls = 'bg-surface border-line hover:border-accent/60';
                let badgeCls = 'bg-surface-muted text-ink-muted border-transparent';

                if (isAnswered) {
                  if (isCorrectOpt) {
                    boxCls = 'bg-emerald-500/10 border-emerald-500/60';
                    badgeCls = 'bg-emerald-600 text-white border-emerald-600';
                  } else if (selected) {
                    boxCls = 'bg-red-500/10 border-red-500/60';
                    badgeCls = 'bg-red-600 text-white border-red-600';
                  } else {
                    boxCls = 'bg-surface/60 border-line opacity-70';
                  }
                } else if (selected) {
                  boxCls = 'bg-accent-soft/60 border-accent';
                  badgeCls = 'bg-accent text-accent-fg border-accent';
                }

                return (
                  <div
                    key={letter}
                    role="button"
                    tabIndex={isAnswered ? -1 : 0}
                    aria-disabled={isAnswered}
                    onClick={() => {
                      if (!isAnswered) submitChoice(letter);
                    }}
                    onKeyDown={(e) => {
                      if (!isAnswered && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        submitChoice(letter);
                      }
                    }}
                    className={`w-full min-h-[54px] text-left p-3.5 sm:p-4 rounded-2xl border transition-all duration-200 ${
                      !isAnswered
                        ? 'cursor-pointer hover:translate-x-0.5 active:scale-[0.985]'
                        : 'cursor-default'
                    } flex items-start gap-3 sm:gap-3.5 ${boxCls}`}
                  >
                    <span
                      className={`w-7 h-7 mt-0.5 rounded-lg border text-xs font-mono font-semibold flex items-center justify-center flex-shrink-0 transition-colors ${badgeCls}`}
                    >
                      {letter}
                    </span>
                    <span className="quiz-text-option text-ink pt-0.5 flex-1 min-w-0">
                      <MediaContent text={opt} media={q.media} compact />
                    </span>
                  </div>
                );
              })}

              {q.type === 'multi' && !isAnswered && (
                <div className="pt-1 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <span className="text-xs text-ink-muted">
                    {bi('可选择多项，完成后点击提交', 'Select multiple, then submit')}
                  </span>
                  <Button
                    variant="primary"
                    onClick={submitMulti}
                    className="w-full sm:w-auto min-h-11 sm:min-h-9 whitespace-nowrap flex-shrink-0"
                  >
                    <Check className="w-4 h-4" />
                    {bi('确认多选答案', 'Submit Multi')}
                  </Button>
                </div>
              )}
            </div>
          )}

          {q.type === 'tf' && (
            <div className="grid grid-cols-2 gap-3">
              {(['T', 'F'] as const).map((v) => {
                const isSelected = saved?.userAns === v;
                const isCorrectOpt = q.a.toUpperCase() === v;
                let cls = 'bg-surface border-line hover:border-accent/60 text-ink';
                if (isAnswered) {
                  if (isCorrectOpt) cls = 'bg-emerald-500/10 border-emerald-500 text-emerald-700 dark:text-emerald-300';
                  else if (isSelected) cls = 'bg-red-500/10 border-red-500 text-red-700 dark:text-red-300';
                  else cls = 'bg-surface/60 border-line text-ink-muted opacity-60';
                }
                return (
                  <button
                    key={v}
                    type="button"
                    disabled={isAnswered}
                    onClick={() => submitChoice(v)}
                    className={`min-h-14 py-3 rounded-2xl border font-semibold quiz-text-answer inline-flex items-center justify-center gap-2 transition-all duration-200 ${!isAnswered ? 'hover:-translate-y-0.5 active:scale-[0.98]' : ''} ${cls}`}
                  >
                    <TrueFalseMark ok={v === 'T'} className="w-4 h-4" />
                    <span>{v === 'T' ? bi('正确', 'True') : bi('错误', 'False')}</span>
                  </button>
                );
              })}
            </div>
          )}

          {q.type === 'fill' && (
            <Card className="space-y-3">
              <div className="space-y-2.5">
                {Array.from({ length: fillBlankCount }, (_, blankIdx) => {
                  const val = fillValues[blankIdx] || '';
                  const blankOk = fillGrade?.results[blankIdx];
                  let inputStateCls = 'border-line bg-canvas text-ink focus:border-accent';
                  if (isAnswered) {
                    if (saved?.ok || blankOk) {
                      inputStateCls =
                        'border-emerald-500/60 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200';
                    } else {
                      inputStateCls = 'border-red-500/60 bg-red-500/10 text-red-800 dark:text-red-200';
                    }
                  }
                  return (
                    <div key={blankIdx} className="flex items-center gap-2">
                      {fillBlankCount > 1 && (
                        <span className="px-2.5 h-10 rounded-xl bg-surface-muted border border-line text-xs font-mono font-semibold text-ink-muted inline-flex items-center flex-shrink-0">
                          {bi(`第 ${blankIdx + 1} 空`, `#${blankIdx + 1}`)}
                        </span>
                      )}
                      <input
                        ref={(el) => {
                          fillInputRefs.current[blankIdx] = el;
                        }}
                        type="text"
                        enterKeyHint={blankIdx < fillBlankCount - 1 ? 'next' : 'done'}
                        disabled={isAnswered}
                        data-testid={`fill-blank-input-${blankIdx}`}
                        value={val}
                        onChange={(e) => {
                          const next = [...fillValues];
                          next[blankIdx] = e.target.value;
                          setDraft(q.id, serializeFillDraftValues(next, fillBlankCount));
                        }}
                        onKeyDown={(e) => {
                          if (
                            e.key === 'Enter' &&
                            !isAnswered &&
                            !e.nativeEvent.isComposing &&
                            e.keyCode !== 229
                          ) {
                            e.preventDefault();
                            if (blankIdx < fillBlankCount - 1) {
                              fillInputRefs.current[blankIdx + 1]?.focus();
                            } else {
                              submitFill();
                            }
                          }
                        }}
                        placeholder={
                          fillBlankCount > 1
                            ? bi(`输入第 ${blankIdx + 1} 空答案…`, `Type blank #${blankIdx + 1}…`)
                            : bi('在此输入填空答案…', 'Type your answer…')
                        }
                        className={`flex-1 min-w-0 min-h-11 sm:min-h-10 py-2 px-3.5 rounded-xl border quiz-text-input outline-none transition-colors disabled:opacity-90 ${inputStateCls}`}
                      />
                    </div>
                  );
                })}
                {!isAnswered && (
                  <div className="flex justify-end pt-1">
                    <Button
                      variant="primary"
                      onClick={submitFill}
                      data-testid="fill-submit-btn"
                      className="w-full sm:w-auto min-h-11 sm:min-h-9"
                    >
                      {bi('提交答案', 'Submit')}
                    </Button>
                  </div>
                )}
              </div>
              {isAnswered && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs pt-2 border-t border-line/70">
                  <span className="text-ink-muted">
                    {bi('参考答案：', 'Accepted: ')}
                    <b className="text-emerald-600 dark:text-emerald-400 quiz-text-answer">
                      {formatFillAnswerDisplay(q.a)}
                    </b>
                  </span>
                  {!saved?.ok && (
                    <Button size="sm" variant="outline" onClick={() => handleSelfOverride(true)}>
                      {bi('语义一致，算我答对', 'Override: Mark Correct')}
                    </Button>
                  )}
                </div>
              )}
            </Card>
          )}

          {q.type === 'qa' && (
            <Card className="space-y-4">
              {!isAnswered && (
                <div>
                  <label className="block text-xs font-medium text-ink-muted mb-1.5">
                    {bi('你的思路或回答要点（可选）', 'Your draft / notes (optional)')}
                  </label>
                  <textarea
                    rows={4}
                    value={drafts[q.id] || ''}
                    onChange={(e) => setDraft(q.id, e.target.value)}
                    data-testid="qa-draft-input"
                    placeholder={bi('可先默写或列出要点，再核对参考答案…', 'Jot down key points before revealing the model answer…')}
                    className="w-full p-3 rounded-xl bg-canvas border border-line quiz-text-input text-ink outline-none focus:border-accent resize-y"
                  />
                </div>
              )}

              {!isAnswered && !qaRevealed ? (
                <div className="flex justify-end">
                  <Button
                    variant="primary"
                    onClick={() => setQaRevealed(true)}
                    data-testid="qa-reveal-btn"
                    className="w-full sm:w-auto min-h-11 sm:min-h-9"
                  >
                    {bi('查看参考答案', 'Reveal Reference Answer')}
                  </Button>
                </div>
              ) : (
                <div className="space-y-3 anim-slide-down">
                  <div className="p-3.5 rounded-xl bg-surface-muted/70 border border-line space-y-1.5">
                    <div className="text-xs font-semibold text-accent">{bi('参考答案', 'Reference Answer')}</div>
                    <div className="quiz-text-answer font-medium text-ink">
                      <MediaContent text={q.a} media={q.media} />
                    </div>
                  </div>

                  {!isAnswered && (
                    <div className="grid grid-cols-2 sm:flex sm:flex-wrap sm:items-center sm:justify-end gap-2.5 pt-1">
                      <Button
                        variant="outline"
                        data-testid="qa-self-wrong"
                        className="min-h-11 sm:min-h-9"
                        onClick={() =>
                          commitAnswer(
                            (drafts[q.id] || '').trim() || bi('未掌握', 'Need review'),
                            false,
                            true,
                          )
                        }
                      >
                        <XCircle className="w-4 h-4 text-red-500" />
                        {bi('未掌握', 'Need Review')}
                      </Button>
                      <Button
                        variant="primary"
                        data-testid="qa-self-correct"
                        className="min-h-11 sm:min-h-9"
                        onClick={() =>
                          commitAnswer(
                            (drafts[q.id] || '').trim() || bi('已掌握', 'Mastered'),
                            true,
                            true,
                          )
                        }
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        {bi('已掌握', 'Mastered')}
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </Card>
          )}

          {/* Feedback & Explanation */}
          {isAnswered && (
            <Card
              className={`space-y-2 ${
                saved?.ok
                  ? 'border-emerald-500/40 bg-emerald-500/5 anim-pop-in'
                  : 'border-red-500/40 bg-red-500/5 anim-shake'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold text-sm">
                  {saved?.ok ? (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                      <span className="text-emerald-700 dark:text-emerald-300">
                        {autoAdvancing
                          ? bi('回答正确，正在进入下一题…', 'Correct, advancing…')
                          : bi('回答正确', 'Correct')}
                      </span>
                    </>
                  ) : (
                    <>
                      <XCircle className="w-4 h-4 text-red-500" />
                      <span className="text-red-700 dark:text-red-300">
                        {q.type === 'qa'
                          ? bi('已标记为未掌握，已加入错题本', 'Marked for review')
                          : bi(
                              `回答有误 | 正确答案：${
                                q.type === 'fill'
                                  ? formatFillAnswerDisplay(q.a)
                                  : q.type === 'tf'
                                    ? q.a.toUpperCase() === 'T'
                                      ? '正确'
                                      : '错误'
                                    : q.a
                              }`,
                              `Incorrect | Correct: ${
                                q.type === 'fill'
                                  ? formatFillAnswerDisplay(q.a)
                                  : q.type === 'tf'
                                    ? q.a.toUpperCase() === 'T'
                                      ? 'True'
                                      : 'False'
                                    : q.a
                              }`,
                            )}
                      </span>
                    </>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-mono text-ink-muted tabular-nums">
                    {Math.round((saved?.durationMs || 0) / 100) / 10}s
                  </span>
                  <Button size="sm" variant="ghost" onClick={handleRetryCurrent} data-testid="quiz-retry-current">
                    <RotateCcw className="w-3.5 h-3.5" />
                    {bi('重做本题', 'Retry')}
                  </Button>
                </div>
              </div>
              {q.d && (
                <div className="quiz-text-explain text-ink pt-1">
                  <MediaContent text={q.d} media={q.media} />
                </div>
              )}
            </Card>
          )}

          {/* Bottom Nav Controls: Sticky Thumb-Zone Bar on Mobile, Inline on Tablet/Desktop */}
          <div
            data-testid="quiz-bottom-bar"
            className="fixed bottom-0 inset-x-0 z-30 bg-surface/95 backdrop-blur-md border-t border-line px-3 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] shadow-[0_-4px_16px_rgba(0,0,0,0.06)] sm:static sm:bg-transparent sm:backdrop-blur-none sm:border-t-0 sm:shadow-none sm:px-0 sm:pt-2 sm:pb-0 flex items-center justify-between gap-2"
          >
            <Button
              variant="outline"
              disabled={idx === 0}
              onClick={() => goToIndex(idx - 1)}
              className="min-h-11 sm:min-h-9 px-3.5 sm:px-4 flex-shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>{bi('上一题', 'Prev')}</span>
            </Button>

            {/* Mobile Thumb-Zone Question Map Shortcut */}
            <button
              type="button"
              onClick={() => setSheetOpen(true)}
              data-testid="quiz-mobile-map-btn"
              className="sm:hidden h-11 px-3 rounded-xl border border-line bg-canvas text-ink text-xs font-mono font-semibold tabular-nums inline-flex items-center justify-center gap-1.5 active:scale-95 transition-transform flex-shrink-0"
              aria-label={bi('打开答题卡', 'Open Question Map')}
            >
              <Grid3X3 className="w-4 h-4 text-accent flex-shrink-0" />
              <span>{idx + 1}/{queue.length}</span>
            </button>

            <span className="hidden md:inline text-[11px] text-ink-muted">
              {bi('快捷键：1-4 / A-D 作答 | Enter 下一题 | S 收藏', 'Shortcuts: 1-4 / A-D | Enter next | S star')}
            </span>

            {idx < queue.length - 1 ? (
              <Button
                variant="primary"
                onClick={() => goToIndex(idx + 1)}
                className="flex-1 sm:flex-none min-h-11 sm:min-h-9"
              >
                <span>{bi('下一题', 'Next')}</span>
                <ArrowRight className="w-4 h-4" />
              </Button>
            ) : (
              <Button
                variant="primary"
                onClick={() => void handleFinishSession()}
                className="flex-1 sm:flex-none min-h-11 sm:min-h-9"
              >
                <Check className="w-4 h-4" />
                <span>{bi('完成结算', 'Finish')}</span>
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Mobile Passage Drawer */}
      {q.psg &&
        psgOpenMobile &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={bi('阅读材料', 'Passage')}
            className="fixed inset-0 z-50 md:hidden flex flex-col bg-surface"
          >
            <div className="px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 border-b border-line flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-ink">{bi('阅读材料', 'Passage')}</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setPsgFontSize((v) => Math.max(12, v - 1))}
                  className="px-2 py-1 rounded border border-line text-xs text-ink-muted hover:text-ink"
                >
                  A-
                </button>
                <button
                  type="button"
                  onClick={() => setPsgFontSize((v) => Math.min(22, v + 1))}
                  className="px-2 py-1 rounded border border-line text-xs text-ink-muted hover:text-ink"
                >
                  A+
                </button>
                <button type="button" onClick={() => setPsgOpenMobile(false)} className="p-1.5 text-ink-muted hover:text-ink">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            <div
              className="flex-1 overflow-y-auto overscroll-contain p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] font-serif leading-relaxed whitespace-pre-wrap text-ink"
              style={{ fontSize: `${psgFontSize}px` }}
            >
              <MediaContent text={q.psg} media={q.media} />
            </div>
          </div>,
          document.body,
        )}

      {/* Question Card Sheet Modal */}
      <Modal
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        title={bi('答题卡导航', 'Question Map')}
        subtitle={bi(`共 ${queue.length} 题，已作答 ${answeredCount} 题`, `${answeredCount} / ${queue.length} answered`)}
        size="md"
        footer={
          <Button variant="primary" size="sm" onClick={() => { setSheetOpen(false); void handleFinishSession(); }}>
            {bi('交卷结算', 'Finish Session')}
          </Button>
        }
      >
        <div className="grid grid-cols-6 sm:grid-cols-8 gap-2">
          {queue.map((item, i) => {
            const st = answers[item.id];
            const isCurrent = i === idx;
            let cls = 'bg-canvas border-line text-ink-muted';
            if (st?.answered) {
              cls = st.ok
                ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-700 dark:text-emerald-300'
                : 'bg-red-500/15 border-red-500/50 text-red-700 dark:text-red-300';
            }
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  goToIndex(i);
                  setSheetOpen(false);
                }}
                className={`h-9 rounded-xl border text-xs font-mono font-semibold tabular-nums transition-all ${cls} ${
                  isCurrent ? 'ring-2 ring-accent ring-offset-1 ring-offset-surface' : ''
                }`}
              >
                {i + 1}
              </button>
            );
          })}
        </div>
      </Modal>
    </div>
  );
};
