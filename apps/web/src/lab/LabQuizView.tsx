import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  Clock,
  Eye,
  Grid3X3,
  Highlighter,
  Lightbulb,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Star,
  X,
  XCircle,
} from 'lucide-react';
import {
  formatFillAnswerDisplay,
  gradeFillBlanks,
  parseFillBlanks,
  previewFsrsIntervals,
  type FsrsRating,
  type LabConfidence,
  type LabHistoryEntry,
} from '@qs/shared';
import type { LabQuestion } from '@/lab/db';
import type { LiveLabSnapshot, LabStats } from '@/lab/hooks';
import { useLabAuthStore } from '@/lab/useLabAuthStore';
import { useLabQuizStore } from '@/lab/useLabQuizStore';
import { getLabSyncEngine } from '@/lab/syncEngine';
import {
  findNextUnansweredIndex,
  hasMeaningfulDraft,
  shouldIgnoreQuizKeydown,
} from '@/lib/keyboard';
import { getUnreferencedMedia } from '@/lib/text';
import { useUiStore } from '@/store/useUiStore';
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
import { useAnimatedPresence } from '@/hooks/useAnimatedPresence';
import { lockBodyScroll } from '@/lib/scrollLock';
import { useHorizontalSwipe } from '@/hooks/useHorizontalSwipe';

interface LabQuizViewProps {
  data: LiveLabSnapshot;
  stats: LabStats;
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

function formatLabTimer(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function mapOrigLettersToDisplay(origLetters: string, optionOrder: number[]): string {
  const letters = origLetters.toUpperCase().replace(/[^A-Z]/g, '').split('');
  if (!letters.length || !optionOrder.length) return origLetters;
  const mapped = letters.map((ch) => {
    const origIdx = ch.charCodeAt(0) - 65;
    const visIdx = optionOrder.indexOf(origIdx);
    return visIdx >= 0 ? String.fromCharCode(65 + visIdx) : ch;
  });
  return mapped.length > 1 ? mapped.sort().join('') : mapped.join('');
}

function formatChoiceWithOptionText(
  question: LabQuestion,
  origLetters: string | undefined,
  optionOrder: number[],
): string {
  if (!origLetters) return '';
  const letters = origLetters.toUpperCase().replace(/[^A-Z]/g, '').split('');
  if (!letters.length) return origLetters;
  const items = letters.map((ch) => {
    const origIdx = ch.charCodeAt(0) - 65;
    const visIdx = optionOrder.indexOf(origIdx);
    const disp = visIdx >= 0 ? String.fromCharCode(65 + visIdx) : ch;
    const rawText = (question.o[origIdx] || '').trim();
    const snippet = rawText.length > 48 ? `${rawText.slice(0, 48)}...` : rawText;
    return snippet ? `${disp}. ${snippet}` : disp;
  });
  return items.join(' / ');
}

function renderPassageWithHighlights(text: string, highlights: string[]) {
  if (!highlights.length) return text;
  let segments: Array<{ text: string; mark: boolean }> = [{ text, mark: false }];
  for (const snippet of highlights) {
    if (!snippet) continue;
    const next: Array<{ text: string; mark: boolean }> = [];
    for (const seg of segments) {
      if (seg.mark) {
        next.push(seg);
        continue;
      }
      const idx = seg.text.indexOf(snippet);
      if (idx === -1) {
        next.push(seg);
        continue;
      }
      if (idx > 0) next.push({ text: seg.text.slice(0, idx), mark: false });
      next.push({ text: snippet, mark: true });
      if (idx + snippet.length < seg.text.length) {
        next.push({ text: seg.text.slice(idx + snippet.length), mark: false });
      }
    }
    segments = next;
  }
  return segments.map((s, i) =>
    s.mark ? (
      <mark key={i} className="bg-amber-300/60 dark:bg-amber-500/35 text-ink rounded px-0.5">
        {s.text}
      </mark>
    ) : (
      <React.Fragment key={i}>{s.text}</React.Fragment>
    ),
  );
}

export const LabQuizView: React.FC<LabQuizViewProps> = ({ data, stats, anyModalOpen }) => {
  const { bi } = useBi();
  const user = useLabAuthStore((s) => s.user);
  const { confirm, pushToast } = useUiStore();
  const {
    sessionId,
    queue,
    idx,
    answers,
    drafts,
    settings,
    mode,
    title,
    startedAt,
    qStartedAt,
    delayedGraded,
    submittingDelayed,
    finished,
    setIndex,
    setDraft,
    recordAnswer,
    patchAnswerConfidence,
    requeueQuestionLater,
    retryCurrentItem,
    finishSession,
    exitSession,
    retryWrong,
  } = useLabQuizStore();

  const [sheetOpen, setSheetOpen] = useState(false);
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const [delayedExitOpen, setDelayedExitOpen] = useState(false);
  const [psgOpenMobile, setPsgOpenMobile] = useState(false);
  const { mounted: psgMobileMounted, phase: psgMobilePhase } = useAnimatedPresence(psgOpenMobile, 210);
  const [psgFontSize, setPsgFontSize] = useState(15);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [timerOverride, setTimerOverride] = useState<boolean | null>(null);
  const [multiDraft, setMultiDraft] = useState<Set<string>>(new Set());
  const [confidence, setConfidence] = useState<LabConfidence | undefined>(undefined);
  const [confHighlight, setConfHighlight] = useState(false);
  const [optionsRevealed, setOptionsRevealed] = useState(false);
  const [qaRevealed, setQaRevealed] = useState(false);
  const [hintsUsed, setHintsUsed] = useState(0);
  const [hintCooldownUntil, setHintCooldownUntil] = useState(0);
  const [requeueNotice, setRequeueNotice] = useState(false);
  const [highlightsMap, setHighlightsMap] = useState<Record<string, string[]>>(() => {
    try {
      const raw = localStorage.getItem(`qs_lab_highlights_${user?.id || 'anon'}`);
      return raw ? (JSON.parse(raw) as Record<string, string[]>) : {};
    } catch {
      return {};
    }
  });

  const fillInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const passageContainerRef = useRef<HTMLDivElement | null>(null);
  const mobilePassageContainerRef = useRef<HTMLDivElement | null>(null);
  const lastPassageSelectionRef = useRef<string>('');
  const finishedAtRef = useRef<number | null>(null);

  const item = queue[idx];
  const q: LabQuestion | undefined = useMemo(() => {
    if (!item) return undefined;
    return data.questions.find((dq) => dq.id === item.questionId) || item.question;
  }, [item, data.questions]);

  const saved = item ? answers[item.instanceId] : undefined;
  const isAnswered = Boolean(saved?.answered);
  const isStarred = q ? Boolean(data.flagsMap.get(q.id)?.starred) : false;

  useEffect(() => {
    if (finished) {
      if (finishedAtRef.current === null) finishedAtRef.current = Date.now();
    } else {
      finishedAtRef.current = null;
    }
  }, [finished, sessionId]);

  useEffect(() => {
    if (!psgOpenMobile) return;
    return lockBodyScroll();
  }, [psgOpenMobile]);

  const swipeHandlers = useHorizontalSwipe({
    enabled: !finished && !sheetOpen && !toolsMenuOpen && !delayedExitOpen && !psgOpenMobile && !anyModalOpen,
    onSwipeLeft: () => {
      if (idx < queue.length - 1) setIndex(idx + 1);
    },
    onSwipeRight: () => {
      if (idx > 0) setIndex(idx - 1);
    },
  });

  useEffect(() => {
    if (!q?.psg || typeof document === 'undefined') {
      lastPassageSelectionRef.current = '';
      return;
    }
    const onSelectionChange = () => {
      const sel = window.getSelection?.();
      const text = sel?.toString().trim() || '';
      if (!text || text.length < 2) return;
      const anchor = sel?.anchorNode;
      const inDesktop = anchor && passageContainerRef.current?.contains(anchor);
      const inMobile = anchor && mobilePassageContainerRef.current?.contains(anchor);
      if ((inDesktop || inMobile) && q.psg?.includes(text.slice(0, 180))) {
        lastPassageSelectionRef.current = text.slice(0, 180);
      }
    };
    document.addEventListener('selectionchange', onSelectionChange);
    return () => document.removeEventListener('selectionchange', onSelectionChange);
  }, [q?.id, q?.psg]);

  // Reset transient item state when current instance or session changes
  useEffect(() => {
    fillInputRefs.current = [];
    lastPassageSelectionRef.current = '';
    setQaRevealed(false);
    setHintsUsed(0);
    setRequeueNotice(false);
    setConfHighlight(false);
    setPsgOpenMobile(false);

    if (!item || !q) return;
    setConfidence(saved?.conf);
    const shouldHideOpts =
      settings.blindRecall &&
      (q.type === 'mcq' || q.type === 'multi') &&
      !saved?.answered;
    setOptionsRevealed(!shouldHideOpts);

    if (saved?.answered && q.type === 'multi') {
      setMultiDraft(new Set(saved.userAns.split('').filter(Boolean)));
    } else if (q.type === 'multi') {
      setMultiDraft(new Set((drafts[item.instanceId] || '').split('').filter(Boolean)));
    } else {
      setMultiDraft(new Set());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, item?.instanceId]);

  const showLiveTimer = timerOverride ?? !settings.hideTimer;

  useEffect(() => {
    if (finished || isAnswered || !qStartedAt || !showLiveTimer) {
      setElapsedSec(0);
      return;
    }
    const tick = () => setElapsedSec(Math.max(0, Math.floor((Date.now() - qStartedAt) / 1000)));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [qStartedAt, isAnswered, finished, showLiveTimer]);

  const existingRecordsForQ = useMemo(() => {
    if (!q) return [];
    return data.history.filter((h) => h.id === q.id);
  }, [data.history, q]);

  const qaIntervalPreview = useMemo(() => {
    if (!q || q.type !== 'qa') return null;
    return previewFsrsIntervals(existingRecordsForQ, {
      desiredRetention: settings.desiredRetention,
      medianDurationMs: stats.medianDurationMs,
    });
  }, [q, existingRecordsForQ, settings.desiredRetention, stats.medianDurationMs]);

  const eliminatedOrigIndex = useMemo(() => {
    if (!q || hintsUsed < 1 || q.type !== 'mcq' || q.o.length < 3) return -1;
    const correctIdx = q.a.toUpperCase().charCodeAt(0) - 65;
    for (const origIdx of item?.optionOrder || []) {
      if (origIdx !== correctIdx) return origIdx;
    }
    return -1;
  }, [q, hintsUsed, item]);

  const savePassageHighlight = () => {
    if (!q || !q.psg || typeof window === 'undefined') return;
    const liveSel = window.getSelection()?.toString().trim() || '';
    const sel = liveSel.length >= 2 ? liveSel : lastPassageSelectionRef.current;
    if (!sel || sel.length < 2) {
      pushToast(bi('请先选中短文中的关键句再点击标亮', 'Select key text in the passage first'), 'info');
      return;
    }
    const snippet = sel.slice(0, 180);
    if (!q.psg.includes(snippet)) {
      pushToast(bi('请仅选中阅读短文中的文本进行标亮', 'Please select text from within the passage'), 'info');
      return;
    }
    const alreadyExists = (highlightsMap[q.id] || []).includes(snippet);
    if (!alreadyExists) {
      setHighlightsMap((prev) => {
        const existing = prev[q.id] || [];
        if (existing.includes(snippet)) return prev;
        const next = { ...prev, [q.id]: [...existing, snippet] };
        try {
          localStorage.setItem(`qs_lab_highlights_${user?.id || 'anon'}`, JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
      pushToast(bi('已标注关键依据句', 'Highlighted evidence sentence'), 'success');
    }
    lastPassageSelectionRef.current = '';
    window.getSelection()?.removeAllRanges();
  };

  const clearPassageHighlights = () => {
    if (!q) return;
    setHighlightsMap((prev) => {
      const next = { ...prev };
      delete next[q.id];
      try {
        localStorage.setItem(`qs_lab_highlights_${user?.id || 'anon'}`, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const handleRequestHint = () => {
    if (!q || isAnswered || hintsUsed >= 2) return;
    const now = Date.now();
    if (now < hintCooldownUntil) {
      pushToast(bi('请先独立思考几秒再看下一级提示', 'Wait a moment before next scaffold hint'), 'info');
      return;
    }
    setHintsUsed((v) => Math.min(2, v + 1));
    setHintCooldownUntil(now + 3000);
  };

  const commitAnswer = (
    userAnsRaw: string,
    ok: boolean,
    explicitRating?: FsrsRating,
  ) => {
    if (!item || !q || isAnswered) return;

    // Require confidence if enabled and not an explicit QA 4-tier rating
    if (settings.confidenceMode === 'required' && !explicitRating && !confidence) {
      setConfHighlight(true);
      pushToast(bi('请先选择本次把握度（Z / X / C）', 'Select confidence level first (Z / X / C)'), 'warning');
      return;
    }

    const rawDuration = Math.max(200, Date.now() - (qStartedAt || Date.now()));
    const capped = rawDuration > MAX_QUESTION_MS;
    const durationMs = Math.min(rawDuration, MAX_QUESTION_MS);
    const now = Date.now();
    const rid = `${q.id}::lab::${now}::${Math.random().toString(36).slice(2, 6)}`;
    const blindUsed = Boolean(settings.blindRecall && (q.type === 'mcq' || q.type === 'multi'));

    const chosenConf = q.type === 'qa' ? undefined : confidence;
    recordAnswer(item.instanceId, {
      answered: true,
      userAns: userAnsRaw,
      ok,
      conf: chosenConf,
      rating: explicitRating,
      durationMs,
      blindUsed,
      hintsUsed,
      recordedAt: now,
      historyRid: rid,
    });

    if (!settings.delayedFeedback) {
      const entry: LabHistoryEntry = {
        rid,
        id: q.id,
        r: ok,
        t: now,
        d: durationMs,
        ...(capped ? { capped: true } : {}),
        ...(chosenConf ? { conf: chosenConf } : {}),
        ...(explicitRating ? { rating: explicitRating } : {}),
        mode,
        ...(blindUsed ? { blind: true } : {}),
        ...(item.isRequeued ? { requeued: true } : {}),
      };
      void getLabSyncEngine()?.appendHistory([entry]);

      if (!ok && settings.requeueWrong) {
        const queued = requeueQuestionLater(item.instanceId, 4);
        if (queued) setRequeueNotice(true);
      }
    }
  };

  const submitChoice = (origLetter: string) => {
    if (!item || !q || isAnswered) return;
    if (q.type === 'mcq' || q.type === 'tf') {
      const ok = origLetter.toUpperCase() === q.a.toUpperCase();
      commitAnswer(origLetter.toUpperCase(), ok);
    } else if (q.type === 'multi') {
      const next = new Set(multiDraft);
      if (next.has(origLetter)) next.delete(origLetter);
      else next.add(origLetter);
      setMultiDraft(next);
      setDraft(item.instanceId, Array.from(next).sort().join(''));
    }
  };

  const submitMulti = () => {
    if (!q || isAnswered || q.type !== 'multi') return;
    if (multiDraft.size === 0) {
      pushToast(bi('请先选择至少一个选项', 'Select at least one option'), 'warning');
      return;
    }
    const sorted = Array.from(multiDraft).sort().join('');
    const target = q.a.toUpperCase().split('').sort().join('');
    commitAnswer(sorted, sorted === target);
  };

  const submitFill = () => {
    if (!item || !q || isAnswered || q.type !== 'fill') return;
    const expectedBlanks = parseFillBlanks(q.a);
    const blankCount = Math.max(1, expectedBlanks.length);
    const inputs = parseFillDraftValues(drafts[item.instanceId], blankCount).map((s) => s.trim());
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

  const handleQaRate = (rating: FsrsRating) => {
    if (!item || !q || isAnswered) return;
    const ok = rating >= 2;
    const summaryText = (drafts[item.instanceId] || '').trim() || `FSRS-${rating}`;
    commitAnswer(summaryText, ok, rating);
  };

  const handleMarkAsLuckyGuess = () => {
    if (!item || !saved || !saved.answered || !saved.ok) return;
    const targetInstanceId = item.instanceId;
    const targetQuestionId = item.questionId;
    const snap = useLabQuizStore.getState();
    const capturedUserId = snap.userId;
    const capturedSessionId = snap.sessionId;
    const capturedAttemptSeq = snap.attemptSeq[targetInstanceId] || 0;
    const capturedRid = saved.historyRid;
    const capturedRecordedAt = saved.recordedAt;

    void (async () => {
      let ok = false;
      try {
        ok = await patchAnswerConfidence(targetInstanceId, 1);
      } catch {
        ok = false;
      }
      const nowSt = useLabQuizStore.getState();
      const nowItem = nowSt.queue.find((it) => it.instanceId === targetInstanceId);
      const nowAns = nowSt.answers[targetInstanceId];
      const stillSameAttempt =
        nowSt.active &&
        !nowSt.finished &&
        nowSt.userId === capturedUserId &&
        nowSt.sessionId === capturedSessionId &&
        Boolean(nowItem && nowItem.questionId === targetQuestionId) &&
        (nowSt.attemptSeq[targetInstanceId] || 0) === capturedAttemptSeq &&
        Boolean(nowAns?.answered) &&
        nowAns?.historyRid === capturedRid &&
        nowAns?.recordedAt === capturedRecordedAt;

      if (!stillSameAttempt) {
        return;
      }
      if (!ok) {
        pushToast(
          bi(
            '本次把握度标记未生效（目标作答记录已被冲突或远端同步替换），原记录已保留',
            'Confidence update rejected: target attempt no longer matches local history; original record preserved',
          ),
          'warning',
        );
        return;
      }
      if (nowSt.queue[nowSt.idx]?.instanceId === targetInstanceId) {
        setConfidence(1);
      }
      pushToast(
        bi('已标记为低自信蒙对，FSRS 将在 1-2 天内安排确认复测', 'Marked lucky guess; review scheduled in 1-2 days'),
        'info',
      );
    })();
  };

  const toggleStar = () => {
    if (!q) return;
    void getLabSyncEngine()?.setFlag(q.id, { starred: !isStarred });
  };

  const handleFinishSession = async () => {
    const st = useLabQuizStore.getState();
    const unanswered = st.queue.filter((it) => !st.answers[it.instanceId]?.answered);
    if (unanswered.length > 0 && st.queue.length > 0) {
      const capturedUserId = st.userId;
      const capturedSessionId = st.sessionId;
      const okConfirm = await confirm({
        title: st.settings.delayedFeedback
          ? bi('尚有题目未作答，确认交卷？', 'Submit Exam With Unanswered Items?')
          : bi('提前结算本次练习', 'Finish Session Early'),
        message: bi(
          `还有 ${unanswered.length} / ${st.queue.length} 题未作答。确定直接${st.settings.delayedFeedback ? '交卷' : '结算'}吗？`,
          `${unanswered.length} of ${st.queue.length} questions are still unanswered. ${st.settings.delayedFeedback ? 'Submit' : 'Finish'} anyway?`,
        ),
        confirmText: st.settings.delayedFeedback
          ? bi('仍然交卷', 'Submit Now')
          : bi('仍然结算', 'Finish Now'),
        cancelText: bi('去补答', 'Keep Answering'),
      });
      const cur = useLabQuizStore.getState();
      if (!cur.active || cur.finished || cur.userId !== capturedUserId || cur.sessionId !== capturedSessionId) {
        return;
      }
      if (!okConfirm) {
        setDelayedExitOpen(false);
        const nextUnanswered = findNextUnansweredIndex(
          cur.queue,
          (it) => it.instanceId,
          cur.answers,
          cur.idx,
        );
        if (nextUnanswered !== -1 && nextUnanswered !== cur.idx) {
          cur.setIndex(nextUnanswered);
        }
        return;
      }
    }

    const ok = await finishSession();
    if (!ok && settings.delayedFeedback && !delayedGraded) {
      pushToast(
        bi('交卷保存失败，会话与草稿已保留，请重试。', 'Failed to save submission; your answers are still intact.'),
        'error',
      );
    } else if (ok && settings.delayedFeedback) {
      setDelayedExitOpen(false);
    }
  };

  const handleExit = async () => {
    const answeredCount = Object.values(answers).filter((a) => a.answered).length;
    const hasDraft = Object.values(drafts).some((v) => hasMeaningfulDraft(v));

    if (!finished && settings.delayedFeedback && !delayedGraded && (answeredCount > 0 || hasDraft)) {
      setDelayedExitOpen(true);
      return;
    }

    if (!finished && answeredCount < queue.length && (answeredCount > 0 || hasDraft)) {
      const ok = await confirm({
        title: bi('退出科学精练', 'Exit Lab Session'),
        message: bi(
          `已完成 ${answeredCount} / ${queue.length} 题（已作答记录已保存）。确定提前退出吗？`,
          `Completed ${answeredCount}/${queue.length}. Answered records are saved. Exit now?`,
        ),
      });
      if (!ok) return;
    }
    exitSession();
  };

  const handleRetryCurrent = () => {
    retryCurrentItem();
    setMultiDraft(new Set());
    setQaRevealed(false);
    setHintsUsed(0);
    setRequeueNotice(false);
    setConfidence(undefined);
    setConfHighlight(false);
    if (q && settings.blindRecall && (q.type === 'mcq' || q.type === 'multi')) {
      setOptionsRevealed(false);
    }
  };

  // Keyboard shortcuts (strictly guarded against modifiers, IME, inputs, and open overlays)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const ui = useUiStore.getState();
      if (
        finished ||
        sheetOpen ||
        delayedExitOpen ||
        psgOpenMobile ||
        anyModalOpen ||
        ui.dialog ||
        !item ||
        !q ||
        (typeof document !== 'undefined' &&
          Boolean(document.querySelector('[role="dialog"][aria-modal="true"]')))
      ) {
        return;
      }
      if (shouldIgnoreQuizKeydown(e, { blockRepeat: true })) {
        return;
      }

      if (e.key === 'ArrowLeft' && idx > 0) {
        e.preventDefault();
        setIndex(idx - 1);
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (idx < queue.length - 1) setIndex(idx + 1);
        else void handleFinishSession();
        return;
      }
      if (e.key.toLowerCase() === 's') {
        e.preventDefault();
        toggleStar();
        return;
      }

      // Confidence hotkeys Z/X/C
      if (!isAnswered && settings.confidenceMode !== 'off' && q.type !== 'qa') {
        const k = e.key.toLowerCase();
        if (k === 'z') {
          e.preventDefault();
          setConfidence(3);
          setConfHighlight(false);
          return;
        }
        if (k === 'x') {
          e.preventDefault();
          setConfidence(2);
          setConfHighlight(false);
          return;
        }
        if (k === 'c') {
          e.preventDefault();
          setConfidence(1);
          setConfHighlight(false);
          return;
        }
      }

      // G to flag lucky guess right after immediate correct answer
      if (
        isAnswered &&
        !settings.delayedFeedback &&
        saved?.ok &&
        saved.conf !== 1 &&
        q.type !== 'qa' &&
        e.key.toLowerCase() === 'g'
      ) {
        e.preventDefault();
        handleMarkAsLuckyGuess();
        return;
      }

      // Space reveals blind options or QA reference answer
      if (e.key === ' ') {
        if (!optionsRevealed && (q.type === 'mcq' || q.type === 'multi')) {
          e.preventDefault();
          setOptionsRevealed(true);
          return;
        }
        if (q.type === 'qa' && !qaRevealed && !isAnswered) {
          e.preventDefault();
          setQaRevealed(true);
          return;
        }
      }

      if (e.key === 'Enter') {
        e.preventDefault();
        if (isAnswered) {
          if (idx < queue.length - 1) setIndex(idx + 1);
          else void handleFinishSession();
        } else if (q.type === 'multi' && optionsRevealed && multiDraft.size > 0) {
          submitMulti();
        }
        return;
      }

      if (!isAnswered && optionsRevealed && (q.type === 'mcq' || q.type === 'multi')) {
        let visIdx = -1;
        if (/^[1-9]$/.test(e.key)) visIdx = parseInt(e.key, 10) - 1;
        else if (/^[a-iA-I]$/.test(e.key)) visIdx = e.key.toUpperCase().charCodeAt(0) - 65;
        if (visIdx >= 0 && visIdx < item.optionOrder.length) {
          const origIdx = item.optionOrder[visIdx];
          if (origIdx === eliminatedOrigIndex) return;
          e.preventDefault();
          submitChoice(String.fromCharCode(65 + origIdx));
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
    const answeredList = queue.map((it) => ({ it, state: answers[it.instanceId] }));
    const totalAnswered = answeredList.filter((x) => x.state?.answered).length;
    const correctCount = answeredList.filter((x) => x.state?.answered && x.state.ok).length;
    const wrongItems = answeredList.filter((x) => x.state?.answered && !x.state.ok);
    const hyperItems = wrongItems.filter((x) => x.state?.conf === 3);
    const guessOkItems = answeredList.filter((x) => x.state?.answered && x.state.ok && x.state.conf === 1);
    const acc = totalAnswered > 0 ? Math.round((correctCount / totalAnswered) * 100) : 0;
    const endTs = finishedAtRef.current ?? Date.now();
    const totalSec = Math.max(1, Math.round((endTs - (startedAt || endTs)) / 1000));

    return (
      <div className="max-w-3xl mx-auto space-y-6 py-4 anim-page-in" data-testid="lab-session-summary">
        <Card padding="lg" className="text-center space-y-4 anim-modal-in">
          <div className="inline-flex items-center justify-center w-20 h-20 rounded-full border-4 border-accent/25 bg-accent-soft text-accent text-2xl font-semibold tabular-nums">
            {acc}%
          </div>
          <div>
            <h2 className="text-xl font-semibold text-ink">
              {settings.delayedFeedback
                ? bi('交卷结算完成', 'Exam Grading Complete')
                : bi('本次练习完成', 'Practice Complete')}
            </h2>
            <p className="text-sm text-ink-muted mt-1 tabular-nums">
              {bi(
                `作答 ${totalAnswered} / ${queue.length} 题 | 答对 ${correctCount} 题 | 用时 ${totalSec} 秒`,
                `Answered ${totalAnswered}/${queue.length} | ${correctCount} correct | ${totalSec}s`,
              )}
            </p>
          </div>

          {(hyperItems.length > 0 || guessOkItems.length > 0) && (
            <div className="flex flex-wrap items-center justify-center gap-2 text-xs">
              {hyperItems.length > 0 && (
                <Badge tone="danger">
                  {bi(`易混错题 ${hyperItems.length} 题（4 天内优先复测）`, `${hyperItems.length} High-Conf Errors (<=4d)`)}
                </Badge>
              )}
              {guessOkItems.length > 0 && (
                <Badge tone="warning">
                  {bi(`蒙对 ${guessOkItems.length} 题（1-2 天内复测）`, `${guessOkItems.length} Lucky Guesses (1-2d)`)}
                </Badge>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
            {wrongItems.length > 0 && (
              <Button variant="primary" onClick={() => retryWrong()}>
                <RotateCcw className="w-4 h-4" />
                {bi(`重练错题 (${wrongItems.length})`, `Retry Wrong (${wrongItems.length})`)}
              </Button>
            )}
            <Button variant="outline" onClick={exitSession}>
              {bi('返回概览', 'Back to Overview')}
            </Button>
          </div>
        </Card>

        {wrongItems.length > 0 && (
          <Card className="space-y-3 anim-stagger" style={{ '--stagger-i': 1 } as React.CSSProperties}>
            <h3 className="text-sm font-semibold text-ink">
              {bi(`错题与解析 (${wrongItems.length})`, `Wrong Items & Explanations (${wrongItems.length})`)}
            </h3>
            <div className="divide-y divide-line">
              {wrongItems.map(({ it, state }) => {
                const liveQ = data.questions.find((dq) => dq.id === it.questionId) || it.question;
                const formatAns = (ans: string | undefined) => {
                  if (!ans) return '-';
                  if (liveQ.type === 'tf') {
                    return ans.toUpperCase() === 'T' ? bi('正确', 'True') : bi('错误', 'False');
                  }
                  if (liveQ.type === 'mcq' || liveQ.type === 'multi') {
                    return formatChoiceWithOptionText(liveQ, ans, it.optionOrder);
                  }
                  return ans;
                };
                return (
                  <div key={it.instanceId} className="py-3 first:pt-0 last:pb-0 space-y-1.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Badge tone="neutral" className="max-w-full">
                        <span className="truncate">{liveQ.sub} / {liveQ.chap}</span>
                      </Badge>
                      {state?.conf === 3 && (
                        <Badge tone="danger">{bi('易混错题', 'High-Conf Error')}</Badge>
                      )}
                    </div>
                    <div className="text-sm font-bold text-ink">
                      <MediaContent
                        text={liveQ.q}
                        media={liveQ.media}
                        extraMedia={getUnreferencedMedia(liveQ)}
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-xs">
                      <span className="text-red-600 dark:text-red-400">
                        {bi('你的作答：', 'Yours: ')}
                        <b>
                          {liveQ.type === 'fill'
                            ? formatUserFillDisplay(state?.userAns, parseFillBlanks(liveQ.a).length)
                            : formatAns(state?.userAns)}
                        </b>
                      </span>
                      <span className="text-emerald-600 dark:text-emerald-400">
                        {bi('正确答案：', 'Answer: ')}
                        {liveQ.type === 'qa' ? (
                          <span className="inline-block align-top font-semibold text-emerald-700 dark:text-emerald-300">
                            <MediaContent text={liveQ.a} media={liveQ.media} compact />
                          </span>
                        ) : (
                          <b className="whitespace-pre-wrap">
                            {liveQ.type === 'fill'
                              ? formatFillAnswerDisplay(liveQ.a)
                              : formatAns(liveQ.a)}
                          </b>
                        )}
                      </span>
                    </div>
                    {liveQ.d && (
                      <div className="text-xs text-ink-muted leading-relaxed">
                        <MediaContent text={liveQ.d} media={liveQ.media} compact />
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

  if (!item || !q) return null;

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
    ? parseFillDraftValues(isAnswered ? saved?.userAns : drafts[item.instanceId], fillBlankCount)
    : [];
  const fillGrade = q.type === 'fill' && isAnswered ? gradeFillBlanks(fillValues, q.a) : null;
  const currentHighlights = highlightsMap[q.id] || [];

  const canShowFeedbackNow = isAnswered && !settings.delayedFeedback;

  return (
    <div className="space-y-4 sm:space-y-5 pb-24 sm:pb-4" {...swipeHandlers}>
      {/* Top Focus Header (Clean 2-tier mobile layout + single-row desktop bar) */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2 sm:gap-3">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <Button
              variant="ghost"
              size="icon"
              onClick={handleExit}
              aria-label={bi('退出精练', 'Exit session')}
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
              <div className="text-sm font-semibold text-ink truncate flex items-center gap-1.5 leading-tight">
                <span className="truncate">{title || `${q.sub} / ${q.chap}`}</span>
                {item.isRequeued && (
                  <Badge tone="warning" className="flex-shrink-0">{bi('错题再测', 'Retest')}</Badge>
                )}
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
                {settings.delayedFeedback && (
                  <>
                    <span className="text-line" aria-hidden="true">|</span>
                    <span className="text-accent font-medium">{bi('交卷出分', 'Exam')}</span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 flex-shrink-0">
            {/* Mobile: Combined Timer + Combo-Style Tools Dropdown Trigger */}
            <QuizToolsMenu
              className="sm:hidden"
              testId="lab-live-timer"
              sheetTestId="lab-mobile-tools-sheet"
              label={
                showLiveTimer
                  ? isAnswered
                    ? `${Math.round((saved?.durationMs || 0) / 100) / 10}s`
                    : formatLabTimer(elapsedSec)
                  : bi('工具', 'Tools')
              }
              title={bi('精练工具', 'Practice Tools')}
              subtitle={
                showLiveTimer
                  ? isAnswered
                    ? `${Math.round((saved?.durationMs || 0) / 100) / 10}s`
                    : formatLabTimer(elapsedSec)
                  : undefined
              }
              ariaLabel={bi('计时与精练菜单', 'Timer and lab tools menu')}
              muted={isAnswered}
              hasIndicator={isStarred}
              onOpenChange={setToolsMenuOpen}
              topSection={<QuizFontSheetControl />}
              items={[
                {
                  key: 'star',
                  label: isStarred ? bi('已收藏本题', 'Starred') : bi('收藏本题', 'Star Question'),
                  hint: bi('加入本模式收藏夹便于重点巩固', 'Bookmark in this practice mode'),
                  icon: <Star className={isStarred ? 'fill-current' : ''} />,
                  active: isStarred,
                  tone: 'amber',
                  badgeText: isStarred ? bi('已藏', 'Saved') : undefined,
                  onSelect: toggleStar,
                },
                {
                  key: 'hint',
                  label:
                    hintsUsed === 0
                      ? bi('查看提示 1', 'Show Hint 1')
                      : hintsUsed === 1
                        ? bi('查看提示 2', 'Show Hint 2')
                        : bi('解题提示已用完', 'All Hints Used'),
                  hint: bi('卡壳时分步排除错误选项或查看思路线索', 'Step-by-step scaffold hints'),
                  icon: <Lightbulb />,
                  disabled: isAnswered || hintsUsed >= 2,
                  tone: 'amber',
                  badgeText: hintsUsed > 0 ? `${hintsUsed}/2` : undefined,
                  onSelect: handleRequestHint,
                },
                {
                  key: 'timer',
                  label: showLiveTimer ? bi('隐藏实时计时', 'Hide Live Timer') : bi('显示实时计时', 'Show Live Timer'),
                  hint: bi('按需开关顶部单题读秒显示', 'Toggle live timer display in header'),
                  icon: <Clock />,
                  active: showLiveTimer,
                  tone: 'accent',
                  badgeText: showLiveTimer ? bi('已显示', 'ON') : bi('已隐藏', 'OFF'),
                  onSelect: () => setTimerOverride(!showLiveTimer),
                },
                ...(settings.delayedFeedback
                  ? [
                      {
                        key: 'submit-exam',
                        label: bi('交卷并查看精析', 'Submit & Grade All'),
                        hint: bi(`当前已作答 ${answeredCount} / ${queue.length} 题`, `${answeredCount} / ${queue.length} answered`),
                        icon: <Check />,
                        active: true,
                        tone: 'accent' as const,
                        disabled: submittingDelayed,
                        onSelect: () => void handleFinishSession(),
                      },
                    ]
                  : []),
              ]}
            />

            {/* Desktop: Timer Pill + Inline Action Buttons */}
            {showLiveTimer && (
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
                    : formatLabTimer(elapsedSec)}
                </span>
              </span>
            )}

            <div className="hidden sm:flex items-center gap-1.5">
              <QuizFontDesktopPopover />
              {!isAnswered && hintsUsed < 2 && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleRequestHint}
                  data-testid="lab-hint-btn"
                  title={bi('查看解题提示', 'Show hint')}
                >
                  <Lightbulb className="w-3.5 h-3.5 text-amber-500" />
                  <span>
                    {hintsUsed === 0 ? bi('提示 1', 'Hint 1') : bi('提示 2', 'Hint 2')}
                  </span>
                </Button>
              )}
              <Button
                variant="outline"
                size="icon-sm"
                onClick={toggleStar}
                className={isStarred ? 'text-amber-600 border-amber-400/50 bg-amber-500/10' : ''}
                title={bi('科学精练收藏 (S)', 'Lab Star (S)')}
                aria-label={bi('科学精练收藏', 'Lab Star')}
              >
                <Star className={`w-4 h-4 ${isStarred ? 'fill-current' : ''}`} />
              </Button>
              <Button variant="outline" size="sm" onClick={() => setSheetOpen(true)}>
                <Grid3X3 className="w-3.5 h-3.5" />
                <span>{bi('答题卡', 'Map')}</span>
              </Button>
              {settings.delayedFeedback && (
                <Button
                  variant="primary"
                  size="sm"
                  loading={submittingDelayed}
                  disabled={submittingDelayed}
                  onClick={() => void handleFinishSession()}
                  data-testid="lab-delayed-submit-btn"
                  className="whitespace-nowrap"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{bi('交卷看精析', 'Grade All')}</span>
                </Button>
              )}
            </div>
          </div>
        </div>

        {/* Slim progress hairline */}
        <div className="h-1.5 w-full rounded-full bg-surface-muted overflow-hidden">
          <div className="h-full bg-accent transition-all duration-500 ease-out" style={{ width: `${pct}%` }} />
        </div>
      </div>

      <div
        key={`${sessionId}::${item.instanceId}`}
        className={`${q.psg ? 'grid grid-cols-1 md:grid-cols-12 gap-5 items-start' : 'max-w-3xl mx-auto'} anim-question-in`}
      >
        {/* Reading Passage Split-Pane with Highlight Tools */}
        {q.psg && (
          <>
            <div className="md:hidden">
              <Button variant="secondary" className="w-full" onClick={() => setPsgOpenMobile(true)}>
                <BookOpen className="w-4 h-4" />
                {bi('展开阅读短文', 'Read Passage')}
              </Button>
            </div>
            <Card className="hidden md:flex md:col-span-6 flex-col max-h-[72vh] sticky top-6">
              <div className="flex items-center justify-between pb-3 mb-3 border-b border-line gap-2">
                <span className="text-xs font-semibold text-ink-muted">{bi('阅读材料', 'Passage')}</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={savePassageHighlight}
                    title={bi('高亮选中依据句', 'Highlight selection')}
                    className="px-2 py-0.5 rounded border border-line text-xs text-ink-muted hover:text-ink inline-flex items-center gap-1"
                  >
                    <Highlighter className="w-3 h-3 text-amber-500" />
                    {bi('标亮', 'Mark')}
                  </button>
                  {currentHighlights.length > 0 && (
                    <button
                      type="button"
                      onClick={clearPassageHighlights}
                      className="px-2 py-0.5 rounded border border-line text-xs text-ink-muted hover:text-ink"
                    >
                      {bi('清除', 'Clear')}
                    </button>
                  )}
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
                ref={passageContainerRef}
                className="flex-1 overflow-y-auto custom-scroll font-serif leading-relaxed whitespace-pre-wrap text-ink pr-1"
                style={{ fontSize: `${psgFontSize}px` }}
              >
                {renderPassageWithHighlights(q.psg, currentHighlights)}
              </div>
            </Card>
          </>
        )}

        <div className={q.psg ? 'md:col-span-6 space-y-4' : 'space-y-4'}>
          <Card padding="none" className="p-4 sm:p-6 space-y-3.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5">
                <Badge tone="accent">{typeLabelMap[q.type] || q.type}</Badge>
                {settings.shuffleOptions && (q.type === 'mcq' || q.type === 'multi') && (
                  <Badge tone="neutral">{bi('选项已乱序', 'Shuffled')}</Badge>
                )}
              </div>
              <span className="text-xs text-ink-muted truncate">{q.sub} / {q.chap}</span>
            </div>

            <div className="quiz-text-stem font-bold text-ink">
              <MediaContent text={q.q} media={q.media} extraMedia={getUnreferencedMedia(q)} />
            </div>

            {/* Hint Panel */}
            {hintsUsed > 0 && !canShowFeedbackNow && (
              <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-800 dark:text-amber-200 space-y-1 anim-slide-down">
                <div className="font-semibold flex items-center gap-1.5">
                  <Lightbulb className="w-3.5 h-3.5" />
                  {bi('解题提示', 'Hint')}
                </div>
                {hintsUsed >= 1 && (
                  <div>
                    {q.type === 'mcq' && eliminatedOrigIndex >= 0
                      ? bi('提示 1：已帮你排除一个错误选项（已置灰）。', 'Hint 1: One incorrect choice is dimmed below.')
                      : q.type === 'fill'
                      ? bi(`提示 1：共有 ${fillBlankCount} 个空位，注意核心概念词。`, `Hint 1: Expecting ${fillBlankCount} blank(s).`)
                      : bi(`提示 1：本题所属章节为 ${q.sub} / ${q.chap}。`, `Hint 1: Section ${q.sub} / ${q.chap}.`)}
                  </div>
                )}
                {hintsUsed >= 2 && (
                  <div>
                    {q.d
                      ? bi(`提示 2：${q.d.slice(0, 80)}${q.d.length > 80 ? '...' : ''}`, `Hint 2: ${q.d.slice(0, 80)}`)
                      : q.type === 'fill'
                      ? bi(`提示 2：首空开头为 "${parseFillBlanks(q.a)[0]?.[0]?.slice(0, 2) || ''}..."`, `Hint 2: Starts with "${parseFillBlanks(q.a)[0]?.[0]?.slice(0, 2) || ''}..."`)
                      : bi('提示 2：对照题干限定条件再核验一次边界情况。', 'Hint 2: Check key conditions in the question stem.')}
                  </div>
                )}
              </div>
            )}
          </Card>

          {/* Confidence Selector Strip */}
          {settings.confidenceMode !== 'off' && q.type !== 'qa' && !isAnswered && (
            <div
              className={`p-2.5 rounded-2xl border transition-all duration-200 flex flex-wrap items-center justify-between gap-2 anim-fade-in ${
                confHighlight
                  ? 'border-amber-500 bg-amber-500/10 ring-1 ring-amber-500/40 anim-shake'
                  : 'border-line bg-surface'
              }`}
              data-testid="lab-confidence-strip"
            >
              <span className="text-xs font-medium text-ink-muted">
                {settings.confidenceMode === 'required'
                  ? bi('选择把握度（必选）：', 'Confidence (Required):')
                  : bi('把握度：', 'Confidence:')}
              </span>
              <div className="grid grid-cols-3 sm:flex items-center gap-1.5 w-full sm:w-auto">
                {(
                  [
                    { val: 3 as LabConfidence, shortLabel: bi('很确定', 'Certain'), keyHint: 'Z', cls: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' },
                    { val: 2 as LabConfidence, shortLabel: bi('不确定', 'Unsure'), keyHint: 'X', cls: 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300' },
                    { val: 1 as LabConfidence, shortLabel: bi('蒙的', 'Guess'), keyHint: 'C', cls: 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300' },
                  ] as const
                ).map((c) => {
                  const active = confidence === c.val;
                  return (
                    <button
                      key={c.val}
                      type="button"
                      data-testid={`lab-conf-${c.val}`}
                      onClick={() => {
                        setConfidence(active ? undefined : c.val);
                        setConfHighlight(false);
                      }}
                      className={`min-h-10 sm:min-h-0 px-2 sm:px-2.5 py-2 sm:py-1 rounded-xl sm:rounded-lg border text-xs font-medium transition-all text-center active:scale-95 ${
                        active
                          ? `${c.cls} ring-1 ring-current font-semibold`
                          : 'border-line bg-canvas text-ink-muted hover:text-ink'
                      }`}
                    >
                      <span>{c.shortLabel}</span>
                      <span className="hidden sm:inline ml-1 opacity-75">[{c.keyHint}]</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Answer Controls: MCQ / MULTI */}
          {(q.type === 'mcq' || q.type === 'multi') && (
            !optionsRevealed ? (
              <Card className="space-y-3 text-center py-6 anim-pop-in" data-testid="lab-blind-cover">
                <p className="text-xs text-ink-muted">
                  {bi(
                    '请先在心里回忆答案，再展开选项进行核对。',
                    'Recall the answer mentally before revealing the options.',
                  )}
                </p>
                <div className="flex justify-center">
                  <Button
                    variant="primary"
                    onClick={() => setOptionsRevealed(true)}
                    data-testid="lab-blind-reveal-btn"
                  >
                    <Eye className="w-4 h-4" />
                    {bi('展开选项 [Space]', 'Show Options [Space]')}
                  </Button>
                </div>
              </Card>
            ) : (
              <div className="space-y-2.5 anim-pop-in">
                {item.optionOrder.map((origIdx, visIdx) => {
                  const optText = q.o[origIdx] ?? '';
                  const origLetter = String.fromCharCode(65 + origIdx);
                  const displayLetter = String.fromCharCode(65 + visIdx);
                  const selected =
                    q.type === 'multi'
                      ? multiDraft.has(origLetter)
                      : saved?.userAns === origLetter;
                  const isCorrectOpt = q.a.toUpperCase().includes(origLetter);
                  const isEliminated = !canShowFeedbackNow && origIdx === eliminatedOrigIndex;

                  let boxCls = 'bg-surface border-line hover:border-accent/60';
                  let badgeCls = 'bg-surface-muted text-ink-muted border-transparent';

                  if (canShowFeedbackNow) {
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
                  } else if (isEliminated) {
                    boxCls = 'bg-surface/40 border-line opacity-40 line-through';
                  }

                  const optDisabled = isAnswered || isEliminated;
                  return (
                    <div
                      key={`${origIdx}-${visIdx}`}
                      role="button"
                      tabIndex={optDisabled ? -1 : 0}
                      aria-disabled={optDisabled}
                      data-testid={`lab-opt-${visIdx}`}
                      data-orig-letter={origLetter}
                      onClick={() => {
                        if (!optDisabled) submitChoice(origLetter);
                      }}
                      onKeyDown={(e) => {
                        if (optDisabled) return;
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          submitChoice(origLetter);
                        }
                      }}
                      style={{ '--stagger-i': visIdx } as React.CSSProperties}
                      className={`anim-stagger w-full min-h-[54px] text-left p-3.5 sm:p-4 rounded-2xl border transition-all duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                        !optDisabled
                          ? 'cursor-pointer hover:translate-x-0.5 active:scale-[0.985]'
                          : 'cursor-default'
                      } flex items-start gap-3 sm:gap-3.5 ${boxCls}`}
                    >
                      <span
                        className={`w-7 h-7 mt-0.5 rounded-lg border text-xs font-mono font-semibold flex items-center justify-center flex-shrink-0 transition-colors ${badgeCls}`}
                      >
                        {displayLetter}
                      </span>
                      <span className="quiz-text-option text-ink pt-0.5 flex-1 min-w-0">
                        <MediaContent text={optText} media={q.media} compact />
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
                      className="w-full sm:w-auto min-h-11 sm:min-h-9 whitespace-nowrap"
                    >
                      <Check className="w-4 h-4" />
                      {bi('确认多选答案', 'Submit Multi')}
                    </Button>
                  </div>
                )}
              </div>
            )
          )}

          {/* TF */}
          {q.type === 'tf' && (
            <div className="grid grid-cols-2 gap-3">
              {(['T', 'F'] as const).map((v) => {
                const isSelected = saved?.userAns === v;
                const isCorrectOpt = q.a.toUpperCase() === v;
                let cls = 'bg-surface border-line hover:border-accent/60 text-ink';
                if (canShowFeedbackNow) {
                  if (isCorrectOpt) cls = 'bg-emerald-500/10 border-emerald-500 text-emerald-700 dark:text-emerald-300';
                  else if (isSelected) cls = 'bg-red-500/10 border-red-500 text-red-700 dark:text-red-300';
                  else cls = 'bg-surface/60 border-line text-ink-muted opacity-60';
                } else if (isSelected) {
                  cls = 'bg-accent-soft/60 border-accent text-accent';
                }
                return (
                  <button
                    key={v}
                    type="button"
                    disabled={isAnswered}
                    onClick={() => submitChoice(v)}
                    className={`min-h-14 py-3 rounded-2xl border font-semibold quiz-text-answer inline-flex items-center justify-center gap-2 transition-all duration-200 ${
                      !isAnswered ? 'hover:-translate-y-0.5 active:scale-[0.98]' : ''
                    } ${cls}`}
                  >
                    <TrueFalseMark ok={v === 'T'} className="w-4 h-4" />
                    <span>{v === 'T' ? bi('正确', 'True') : bi('错误', 'False')}</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* FILL */}
          {q.type === 'fill' && (
            <Card className="space-y-3">
              <div className="space-y-2.5">
                {Array.from({ length: fillBlankCount }, (_, blankIdx) => {
                  const val = fillValues[blankIdx] || '';
                  const blankOk = fillGrade?.results[blankIdx];
                  let inputStateCls = 'border-line bg-canvas text-ink focus:border-accent';
                  if (canShowFeedbackNow) {
                    if (saved?.ok || blankOk) {
                      inputStateCls = 'border-emerald-500/60 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200';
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
                        value={val}
                        onChange={(e) => {
                          const next = [...fillValues];
                          next[blankIdx] = e.target.value;
                          setDraft(item.instanceId, serializeFillDraftValues(next, fillBlankCount));
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !isAnswered) {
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
                      className="w-full sm:w-auto min-h-11 sm:min-h-9"
                    >
                      {bi('提交答案', 'Submit')}
                    </Button>
                  </div>
                )}
              </div>
            </Card>
          )}

          {/* QA 4-Tier FSRS Self-Rating */}
          {q.type === 'qa' && (
            <Card className="space-y-4">
              {!isAnswered && (
                <div>
                  <label className="block text-xs font-medium text-ink-muted mb-1.5">
                    {bi('先主动写下或默想关键要点', 'Recall key points before checking')}
                  </label>
                  <textarea
                    rows={4}
                    value={drafts[item.instanceId] || ''}
                    onChange={(e) => setDraft(item.instanceId, e.target.value)}
                    placeholder={bi('写下核心关键词后再核对参考答案…', 'Jot down keywords before revealing…')}
                    className="w-full p-3 rounded-xl bg-canvas border border-line quiz-text-input text-ink outline-none focus:border-accent resize-y"
                  />
                </div>
              )}

              {!isAnswered && !qaRevealed ? (
                <div className="flex justify-end">
                  <Button
                    variant="primary"
                    onClick={() => setQaRevealed(true)}
                    data-testid="lab-qa-reveal-btn"
                    className="w-full sm:w-auto min-h-11 sm:min-h-9"
                  >
                    {bi('查看参考答案', 'Reveal Answer')}
                    <span className="hidden sm:inline">[Space]</span>
                  </Button>
                </div>
              ) : (
                <div className="space-y-3 anim-slide-down">
                  <div className="p-3.5 rounded-xl bg-surface-muted/70 border border-line space-y-1.5">
                    <div className="text-xs font-semibold text-accent">{bi('参考答案', 'Reference Answer')}</div>
                    <div className="quiz-text-answer font-medium text-ink whitespace-pre-wrap">
                      <MediaContent text={q.a} media={q.media} />
                    </div>
                  </div>

                  {!isAnswered && (
                    <div className="space-y-2 pt-1">
                      <div className="text-xs text-ink-muted">
                        {bi('按掌握程度自评（自动安排下次复习）：', 'Rate your mastery for next review:')}
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        {(
                          [
                            {
                              r: 1 as FsrsRating,
                              label: bi('完全不会', 'Again'),
                              cls: 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300 hover:bg-red-500/20',
                            },
                            {
                              r: 2 as FsrsRating,
                              label: bi('有遗漏', 'Hard'),
                              cls: 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20',
                            },
                            {
                              r: 3 as FsrsRating,
                              label: bi('基本掌握', 'Good'),
                              cls: 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300 hover:bg-sky-500/20',
                            },
                            {
                              r: 4 as FsrsRating,
                              label: bi('很熟练', 'Easy'),
                              cls: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20',
                            },
                          ] as const
                        ).map((opt) => {
                          const days = qaIntervalPreview?.[opt.r] ?? 1;
                          return (
                            <button
                              key={opt.r}
                              type="button"
                              data-testid={`lab-qa-rate-${opt.r}`}
                              onClick={() => handleQaRate(opt.r)}
                              className={`p-2.5 rounded-xl border text-center transition-all duration-150 hover:-translate-y-0.5 active:scale-95 ${opt.cls}`}
                            >
                              <div className="text-xs font-semibold">{opt.label}</div>
                              <div className="text-[10px] opacity-80 tabular-nums mt-0.5">
                                {opt.r === 1 ? bi('稍后复测', 'Soon / 1d') : bi(`${days} 天后`, `${days}d`)}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </Card>
          )}

          {/* Delayed Mode Saved Notice (before grading) */}
          {isAnswered && settings.delayedFeedback && (
            <Card className="border-accent/40 bg-accent-soft/30 flex flex-wrap items-center justify-between gap-2 text-xs anim-slide-down">
              <span className="text-ink font-medium">
                {bi('已记录本题作答，交卷后统一核对答案与解析。', 'Answer saved. Full grading shows upon submission.')}
              </span>
              {idx < queue.length - 1 ? (
                <Button size="sm" variant="primary" onClick={() => setIndex(idx + 1)}>
                  {bi('下一题', 'Next')}
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="primary"
                  loading={submittingDelayed}
                  disabled={submittingDelayed}
                  onClick={() => void handleFinishSession()}
                >
                  {bi('交卷看精析', 'Grade All')}
                </Button>
              )}
            </Card>
          )}

          {/* Immediate Feedback Card */}
          {canShowFeedbackNow && (
            <Card
              data-testid="lab-immediate-feedback"
              className={`space-y-2.5 ${
                saved?.ok
                  ? 'border-emerald-500/40 bg-emerald-500/5 anim-pop-in'
                  : saved?.conf === 3
                  ? 'border-amber-500/60 bg-amber-500/10 anim-shake'
                  : 'border-red-500/40 bg-red-500/5 anim-shake'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold text-sm flex-wrap">
                  {saved?.ok ? (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                      <span className="text-emerald-700 dark:text-emerald-300">
                        {saved.conf === 1
                          ? bi('已记为蒙对（1-2 天内复测）', 'Lucky Guess Recorded (1-2d review)')
                          : bi('回答正确', 'Correct')}
                      </span>
                    </>
                  ) : (
                    <>
                      {saved?.conf === 3 ? (
                        <ShieldAlert className="w-4 h-4 text-amber-500" />
                      ) : (
                        <XCircle className="w-4 h-4 text-red-500" />
                      )}
                      <span
                        className={
                          saved?.conf === 3
                            ? 'text-amber-800 dark:text-amber-300'
                            : 'text-red-700 dark:text-red-300'
                        }
                      >
                        {q.type === 'qa'
                          ? bi('已记为待巩固，系统将缩短复习间隔', 'Scheduled for soon review')
                          : bi(
                              `${saved?.conf === 3 ? '易混错题 | ' : '回答有误 | '}正确答案：${
                                q.type === 'fill'
                                  ? formatFillAnswerDisplay(q.a)
                                  : q.type === 'tf'
                                    ? q.a.toUpperCase() === 'T'
                                      ? '正确'
                                      : '错误'
                                    : q.type === 'mcq' || q.type === 'multi'
                                      ? mapOrigLettersToDisplay(q.a, item.optionOrder)
                                      : q.a
                              }`,
                              `${saved?.conf === 3 ? 'High-Conf Error | ' : 'Incorrect | '}Answer: ${
                                q.type === 'fill'
                                  ? formatFillAnswerDisplay(q.a)
                                  : q.type === 'tf'
                                    ? q.a.toUpperCase() === 'T'
                                      ? 'True'
                                      : 'False'
                                    : q.type === 'mcq' || q.type === 'multi'
                                      ? mapOrigLettersToDisplay(q.a, item.optionOrder)
                                      : q.a
                              }`,
                            )}
                      </span>
                    </>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  {saved?.ok && saved.conf !== 1 && q.type !== 'qa' && (
                    <Button
                      size="sm"
                      variant="outline"
                      data-testid="lab-mark-lucky-guess-btn"
                      onClick={handleMarkAsLuckyGuess}
                    >
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />
                      {bi('我是蒙对的 [G]', 'Lucky Guess [G]')}
                    </Button>
                  )}
                  <span className="text-[11px] font-mono text-ink-muted tabular-nums">
                    {Math.round((saved?.durationMs || 0) / 100) / 10}s
                  </span>
                  <Button size="sm" variant="ghost" onClick={handleRetryCurrent}>
                    <RotateCcw className="w-3.5 h-3.5" />
                    {bi('重做', 'Retry')}
                  </Button>
                </div>
              </div>

              {!saved?.ok && saved?.conf === 3 && (
                <div className="px-3 py-2 rounded-xl bg-amber-500/15 border border-amber-500/30 text-xs text-amber-900 dark:text-amber-200 anim-slide-down">
                  {bi(
                    '提示：本题你选择“很确定”但答错了，系统已安排在 4 天内优先复测。',
                    'Note: you felt certain yet missed this item; prioritized for review within 4 days.',
                  )}
                </div>
              )}

              {requeueNotice && (
                <div className="px-3 py-2 rounded-xl bg-accent-soft/60 border border-accent/25 text-xs text-accent flex items-center gap-1.5 anim-slide-down">
                  <RefreshCw className="w-3.5 h-3.5 flex-shrink-0" />
                  <span>
                    {bi('已安排在 4 题后重新测验一次。', 'Scheduled to re-test 4 items later.')}
                  </span>
                </div>
              )}

              {q.d && (
                <div className="quiz-text-explain text-ink pt-1">
                  <MediaContent text={q.d} media={q.media} />
                </div>
              )}
            </Card>
          )}

          {/* Bottom Nav: Sticky Thumb-Zone Bar on Mobile, Inline on Tablet/Desktop */}
          <div
            data-testid="lab-bottom-bar"
            className="fixed bottom-0 inset-x-0 z-30 bg-surface/95 backdrop-blur-md border-t border-line px-3 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] shadow-[0_-4px_16px_rgba(0,0,0,0.06)] sm:static sm:bg-transparent sm:backdrop-blur-none sm:border-t-0 sm:shadow-none sm:px-0 sm:pt-2 sm:pb-0 flex items-center justify-between gap-2"
          >
            <Button
              variant="outline"
              disabled={idx === 0}
              onClick={() => setIndex(idx - 1)}
              className="min-h-11 sm:min-h-9 px-3.5 sm:px-4 flex-shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>{bi('上一题', 'Prev')}</span>
            </Button>

            {/* Mobile Thumb-Zone Question Map Shortcut */}
            <button
              type="button"
              onClick={() => setSheetOpen(true)}
              data-testid="lab-mobile-map-btn"
              className="sm:hidden h-11 px-3 rounded-xl border border-line bg-canvas text-ink text-xs font-mono font-semibold tabular-nums inline-flex items-center justify-center gap-1.5 active:scale-95 transition-transform flex-shrink-0"
              aria-label={bi('打开答题卡', 'Open Question Map')}
            >
              <Grid3X3 className="w-4 h-4 text-accent flex-shrink-0" />
              <span>{idx + 1}/{queue.length}</span>
            </button>

            <span className="hidden md:inline text-[11px] text-ink-muted">
              {bi('快捷键：Z/X/C 把握度 | Space 展开 | Enter 下一题 | S 收藏', 'Keys: Z/X/C conf | Space reveal | Enter next | S star')}
            </span>

            {idx < queue.length - 1 ? (
              <Button
                variant="primary"
                onClick={() => setIndex(idx + 1)}
                data-testid="lab-next-btn"
                className="flex-1 sm:flex-none min-h-11 sm:min-h-9"
              >
                <span>{bi('下一题', 'Next')}</span>
                <ArrowRight className="w-4 h-4" />
              </Button>
            ) : (
              <Button
                variant="primary"
                loading={submittingDelayed}
                disabled={submittingDelayed}
                onClick={() => void handleFinishSession()}
                data-testid="lab-finish-btn"
                className="flex-1 sm:flex-none min-h-11 sm:min-h-9"
              >
                <Check className="w-4 h-4" />
                <span>{settings.delayedFeedback ? bi('交卷看精析', 'Submit Exam') : bi('完成结算', 'Finish')}</span>
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Mobile Passage Drawer */}
      {q.psg &&
        psgMobileMounted &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={bi('阅读材料', 'Passage')}
            className={`lab-theme fixed inset-0 z-50 md:hidden flex flex-col bg-surface ${
              psgMobilePhase === 'exit' ? 'anim-sheet-out pointer-events-none' : 'anim-sheet-in'
            }`}
          >
            <div className="px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 border-b border-line flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-ink">{bi('阅读材料', 'Passage')}</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={savePassageHighlight}
                  className="px-2 py-1 rounded border border-line text-xs text-ink-muted inline-flex items-center gap-1"
                >
                  <Highlighter className="w-3 h-3 text-amber-500" />
                  {bi('标亮', 'Mark')}
                </button>
                {currentHighlights.length > 0 && (
                  <button
                    type="button"
                    onClick={clearPassageHighlights}
                    className="px-2 py-1 rounded border border-line text-xs text-ink-muted hover:text-ink"
                  >
                    {bi('清除', 'Clear')}
                  </button>
                )}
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
                <button
                  type="button"
                  onClick={() => setPsgOpenMobile(false)}
                  className="p-1 text-ink-muted hover:text-ink transition-transform duration-200 hover:rotate-90 active:scale-90"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            <div
              ref={mobilePassageContainerRef}
              className="flex-1 overflow-y-auto overscroll-contain p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] font-serif leading-relaxed whitespace-pre-wrap text-ink"
              style={{ fontSize: `${psgFontSize}px` }}
            >
              {renderPassageWithHighlights(q.psg, currentHighlights)}
            </div>
          </div>,
          document.body,
        )}

      {/* Map Sheet */}
      <Modal
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        title={bi('答题卡', 'Question Map')}
        subtitle={bi(`共 ${queue.length} 题，已作答 ${answeredCount} 题`, `${answeredCount} / ${queue.length} answered`)}
        size="md"
        footer={
          <Button
            variant="primary"
            size="sm"
            loading={submittingDelayed}
            disabled={submittingDelayed}
            onClick={() => {
              setSheetOpen(false);
              void handleFinishSession();
            }}
          >
            {settings.delayedFeedback ? bi('交卷结算', 'Grade All') : bi('结束并结算', 'Finish')}
          </Button>
        }
      >
        <div className="grid grid-cols-6 sm:grid-cols-8 gap-2">
          {queue.map((it, i) => {
            const st = answers[it.instanceId];
            const isCurrent = i === idx;
            let cls = 'bg-canvas border-line text-ink-muted';
            if (st?.answered) {
              if (settings.delayedFeedback) {
                cls = 'bg-accent-soft border-accent/50 text-accent';
              } else {
                cls = st.ok
                  ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-700 dark:text-emerald-300'
                  : 'bg-red-500/15 border-red-500/50 text-red-700 dark:text-red-300';
              }
            }
            return (
              <button
                key={it.instanceId}
                type="button"
                onClick={() => {
                  setIndex(i);
                  setSheetOpen(false);
                }}
                className={`h-9 rounded-xl border text-xs font-mono font-semibold tabular-nums transition-all ${cls} ${
                  isCurrent ? 'ring-2 ring-accent ring-offset-1 ring-offset-surface' : ''
                }`}
              >
                {i + 1}{it.isRequeued ? '*' : ''}
              </button>
            );
          })}
        </div>
      </Modal>
      {/* Delayed Exam Exit Confirmation Modal */}
      <Modal
        open={delayedExitOpen}
        onClose={() => setDelayedExitOpen(false)}
        title={bi('本场模拟考尚未交卷', 'Exam Not Submitted Yet')}
        size="sm"
      >
        <div className="space-y-4 text-xs text-ink">
          <p className="leading-relaxed text-ink-muted">
            {bi(
              `当前已作答 ${answeredCount} / ${queue.length} 题，模拟考模式下只有在点击交卷后才会写入学习记录。直接放弃将丢失本场全部作答。`,
              `You have answered ${answeredCount} / ${queue.length} items. In delayed exam mode, answers are only recorded upon submission. Discarding will lose all answers in this session.`,
            )}
          </p>
          <div className="flex flex-col sm:flex-row sm:justify-end gap-2 pt-1">
            <Button
              size="sm"
              variant="ghost"
              className="text-red-500 hover:bg-red-500/10"
              disabled={submittingDelayed}
              onClick={() => {
                setDelayedExitOpen(false);
                exitSession();
              }}
              data-testid="lab-delayed-discard-btn"
            >
              {bi('放弃本场', 'Discard Session')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={submittingDelayed}
              onClick={() => setDelayedExitOpen(false)}
            >
              {bi('继续作答', 'Keep Answering')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              loading={submittingDelayed}
              disabled={submittingDelayed}
              onClick={() => void handleFinishSession()}
              data-testid="lab-delayed-submit-exit-btn"
            >
              {bi('交卷并结算', 'Submit & Grade')}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
