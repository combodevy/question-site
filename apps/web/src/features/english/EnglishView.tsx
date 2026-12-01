import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  Clock,
  Eraser,
  ExternalLink,
  Flag,
  Highlighter,
  History as HistoryIcon,
  KeyRound,
  Pause,
  Play,
  RotateCcw,
  Search,
  Send,
  Timer,
  TrendingUp,
  Underline,
  X,
} from 'lucide-react';
import type { LiveStudySnapshot } from '@/sync/hooks';
import { getSyncEngine } from '@/sync/engine';
import { useUiStore } from '@/store/useUiStore';
import { useBi } from '@/i18n/useBi';
import { isEditableEventTarget } from '@/lib/sidebar';
import {
  appendPaperAttemptHistory,
  buildWordUsageMap,
  findNextTargetQuestion,
  formatTimerSeconds,
  lookupEnglishWord,
  readEnglishFontSize,
  readPaperAttemptHistory,
  readPaperFlags,
  readPaperHighlights,
  saveEnglishFontSize,
  savePaperFlags,
  savePaperHighlights,
  type EnglishAttemptRecord,
  type EnglishSectionScore,
  type PassageHighlight,
  type WordLookupResult,
} from '@/lib/englishUtils';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';

type EngCat = 'cet4' | 'cet6' | 'kaoyan';
type TimerMode = 'off' | 'up' | 'down';

interface PaperMeta {
  id: string;
  title: string;
  file: string;
  qCount: number;
}

interface RawPaperSection {
  label?: string;
  passage?: string;
  words?: string[];
}

interface RawPaperQuestion {
  no: number;
  sec: string;
  q: string;
  o?: string[];
}

interface RawPaperJson {
  sections?: Record<string, RawPaperSection>;
  questions?: RawPaperQuestion[];
}

interface PaperQuestionItem {
  no: number;
  sec: string;
  stem: string;
  rawStem: string;
  o: string[];
}

interface ActiveSession {
  id: string;
  title: string;
  secOrder: string[];
  sections: Record<string, RawPaperSection>;
  secPassages: Record<string, string>;
  clozeSecs: string[];
  questions: PaperQuestionItem[];
  allQuestions: PaperQuestionItem[];
  answers: Record<string, string>;
  graded: boolean;
  result: {
    correct: number;
    total: number;
    selfCheck?: boolean;
    partial?: boolean;
    ts: number;
    elapsedSec?: number;
    sectionScores?: EnglishSectionScore[];
    attempts?: EnglishAttemptRecord[];
  } | null;
  curSec: string;
  retryWrongOnly?: boolean;
}

const CATS: Array<{ key: EngCat; zh: string; en: string }> = [
  { key: 'cet4', zh: '四级真题', en: 'CET-4' },
  { key: 'cet6', zh: '六级真题', en: 'CET-6' },
  { key: 'kaoyan', zh: '考研英语', en: 'Graduate' },
];

const CUSTOM_KEYS_STORAGE = 'qs_eng_answers';

function cleanWord(s: unknown): string {
  return String(s ?? '')
    .split('\n')[0]
    .replace(/^[A-O][).]\s*/, '')
    .replace(/\s*[0-9A-O][).]\s*[A-Za-z].*$/, '')
    .trim();
}

function cleanSectionLabel(label?: string): string {
  return String(label || '').replace(/\u00b7/g, '/').replace(/\s+\/\s+/g, ' / ').trim();
}

function reflowPassage(text: string): string {
  let t = String(text || '').replace(/\r/g, '');
  t = t.replace(/^\s*Questions?\s+\d+\s+to\s+\d+[^\n]*$/gim, '');
  const markerStart = /^(\[[A-O]\]|[A-O][).]\s+\S|\d{1,2}[.\s]\s*[A-Z“]|(Section|Part|Passage)\b)/i;
  const paras = t.split(/\n{2,}/);
  const outParas: string[] = [];
  for (const para of paras) {
    const lines = para
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (!lines.length) continue;
    let out = '';
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      if (li === 0) out = line;
      else if (markerStart.test(line)) out += '\n\n' + line;
      else out += ' ' + line;
    }
    outParas.push(out);
  }
  return outParas.join('\n\n');
}

function parseKeyText(text: string): Record<string, string> {
  const res: Record<string, string> = {};
  const range = /(\d{1,3})\s*[-–—~]\s*(\d{1,3})\s*[,，:：]?\s*([A-Oa-o][A-Oa-o\s]*)/g;
  let m: RegExpExecArray | null;
  while ((m = range.exec(text)) !== null) {
    const a = parseInt(m[1], 10);
    const b = parseInt(m[2], 10);
    const letters = m[3].replace(/\s+/g, '').toUpperCase().split('');
    if (b >= a && b - a + 1 === letters.length) {
      for (let i = 0; i < letters.length; i++) res[String(a + i)] = letters[i];
    }
  }
  const single = /(\d{1,3})\s*[.、)）:：]?\s*([A-Oa-o])(?![A-Za-z])/g;
  while ((m = single.exec(text)) !== null) {
    const no = parseInt(m[1], 10);
    if (!(String(no) in res) && no >= 1 && no <= 99) res[String(no)] = m[2].toUpperCase();
  }
  return res;
}

function readCustomKeys(): Record<string, Record<string, string>> {
  try {
    return JSON.parse(localStorage.getItem(CUSTOM_KEYS_STORAGE) || '{}') as Record<
      string,
      Record<string, string>
    >;
  } catch {
    return {};
  }
}

function applyPassageAnnotations(
  text: string,
  highlights: PassageHighlight[],
  keyPrefix: string,
): React.ReactNode {
  if (!highlights.length || !text) return text;
  const escaped = highlights
    .map((h) => h.text.trim())
    .filter((t) => t.length >= 2)
    .sort((a, b) => b.length - a.length)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!escaped.length) return text;

  const styleByText = new Map<string, 'highlight' | 'underline'>();
  for (const h of highlights) {
    styleByText.set(h.text.trim().toLowerCase(), h.style);
  }
  const re = new RegExp(`(${escaped.join('|')})`, 'gi');
  const parts = text.split(re);
  return parts.map((seg, idx) => {
    const style = styleByText.get(seg.toLowerCase());
    if (!style) return <React.Fragment key={`${keyPrefix}-${idx}`}>{seg}</React.Fragment>;
    return (
      <mark
        key={`${keyPrefix}-${idx}`}
        className={style === 'highlight' ? 'eng-hl-mark text-inherit' : 'eng-ul-mark bg-transparent text-inherit'}
      >
        {seg}
      </mark>
    );
  });
}

export const EnglishView: React.FC<{
  data: LiveStudySnapshot;
  onExamModeChange?: (active: boolean) => void;
}> = ({ data, onExamModeChange }) => {
  const { bi } = useBi();
  const { confirm, pushToast, sidebarCollapsed, setSidebarCollapsed } = useUiStore();

  const [cat, setCat] = useState<EngCat>('cet4');
  const [builtinKeys, setBuiltinKeys] = useState<Record<string, Record<string, string>> | null>(null);
  const [indexCache, setIndexCache] = useState<Partial<Record<EngCat, PaperMeta[]>>>({});
  const [loadingList, setLoadingList] = useState(false);
  const [customKeys, setCustomKeys] = useState<Record<string, Record<string, string>>>(() => readCustomKeys());

  const [sess, setSess] = useState<ActiveSession | null>(null);
  const [activeQNo, setActiveQNo] = useState<number | null>(null);
  const [flaggedNos, setFlaggedNos] = useState<Set<number>>(new Set());
  const [showResultReport, setShowResultReport] = useState(false);

  // Reading preferences & helpers
  const [psgFont, setPsgFont] = useState<number>(() => readEnglishFontSize(15));
  const [psgMobileOpen, setPsgMobileOpen] = useState(false);
  const [highlightsMap, setHighlightsMap] = useState<Record<string, PassageHighlight[]>>({});
  const [selectionPopup, setSelectionPopup] = useState<{
    text: string;
    isSingleWord: boolean;
  } | null>(null);
  const [wordLookup, setWordLookup] = useState<{
    word: string;
    loading: boolean;
    data: WordLookupResult | null;
  } | null>(null);

  // Passage scroll fade & flash linkage
  const passageScrollRef = useRef<HTMLDivElement | null>(null);
  const rightPaneRef = useRef<HTMLDivElement | null>(null);
  const [passageHasMoreBelow, setPassageHasMoreBelow] = useState(false);
  const [flashedPara, setFlashedPara] = useState<string | null>(null);
  const flashTimerRef = useRef<number | null>(null);

  // Timer state
  const [timerMode, setTimerMode] = useState<TimerMode>('off');
  const [timerRunning, setTimerRunning] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [countdownLimitSec, setCountdownLimitSec] = useState(40 * 60);
  const [countdownAlerted, setCountdownAlerted] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);

  // Custom answer key modal
  const [keyModalPaper, setKeyModalPaper] = useState<PaperMeta | null>(null);
  const [keyInputText, setKeyInputText] = useState('');

  // Auto-collapse sidebar while taking an exam, restore on exit
  const prevSidebarCollapsedRef = useRef<boolean | null>(null);
  useEffect(() => {
    const active = Boolean(sess);
    onExamModeChange?.(active);
    if (active) {
      if (prevSidebarCollapsedRef.current === null) {
        prevSidebarCollapsedRef.current = sidebarCollapsed;
      }
      if (!sidebarCollapsed) {
        setSidebarCollapsed(true);
      }
    } else if (prevSidebarCollapsedRef.current !== null) {
      setSidebarCollapsed(prevSidebarCollapsedRef.current);
      prevSidebarCollapsedRef.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(sess)]);

  useEffect(() => {
    return () => {
      onExamModeChange?.(false);
      if (prevSidebarCollapsedRef.current !== null) {
        setSidebarCollapsed(prevSidebarCollapsedRef.current);
        prevSidebarCollapsedRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist font size
  const changeFontSize = (delta: number) => {
    setPsgFont((prev) => {
      const next = Math.max(12, Math.min(22, prev + delta));
      saveEnglishFontSize(next);
      return next;
    });
  };

  // Timer tick
  useEffect(() => {
    if (!sess || sess.graded || timerMode === 'off' || !timerRunning) return;
    const id = window.setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [sess, timerMode, timerRunning]);

  // Countdown reached 0 gentle notice
  useEffect(() => {
    if (timerMode !== 'down' || !timerRunning || countdownAlerted) return;
    if (elapsedSec >= countdownLimitSec) {
      setCountdownAlerted(true);
      setTimerRunning(false);
      pushToast(bi('倒计时已结束，可以检查并交卷。', 'Countdown finished. Ready to submit.'), 'warning');
    }
  }, [timerMode, timerRunning, countdownAlerted, elapsedSec, countdownLimitSec, bi, pushToast]);

  // Load keys.json
  useEffect(() => {
    if (builtinKeys !== null) return;
    let cancelled = false;
    void fetch('/english/keys.json')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((json: unknown) => {
        if (!cancelled && json && typeof json === 'object') {
          setBuiltinKeys(json as Record<string, Record<string, string>>);
        }
      })
      .catch(() => {
        if (!cancelled) {
          pushToast(bi('内置答案库加载失败，当前试卷可按自测模式作答', 'Failed to load answer keys'), 'warning');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [builtinKeys, bi, pushToast]);

  // Load index for selected category
  useEffect(() => {
    if (indexCache[cat]) return;
    let cancelled = false;
    setLoadingList(true);
    void fetch(`/english/index-${cat}.json`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((list: PaperMeta[]) => {
        if (!cancelled) {
          setIndexCache((prev) => ({ ...prev, [cat]: Array.isArray(list) ? list : [] }));
        }
      })
      .catch(() => {
        if (!cancelled) pushToast(bi('试卷目录加载失败', 'Failed to load paper index'), 'error');
      })
      .finally(() => {
        if (!cancelled) setLoadingList(false);
      });
    return () => {
      cancelled = true;
    };
  }, [cat, indexCache, bi, pushToast]);

  const effectiveKey = useCallback(
    (paperId: string): Record<string, string> => {
      const b = builtinKeys?.[paperId] || {};
      const m = customKeys[paperId] || {};
      return { ...b, ...m };
    },
    [builtinKeys, customKeys],
  );

  const persistSession = useCallback(
    (nextSess: ActiveSession, skipRemoteSync = false) => {
      setSess(nextSess);
      if (!skipRemoteSync && !nextSess.retryWrongOnly) {
        setLastSavedAt(Date.now());
        void getSyncEngine()?.saveEnglishProgress(nextSess.id, {
          answers: nextSess.answers,
          graded: nextSess.graded,
          result: nextSess.result as Record<string, unknown> | null,
        });
      }
    },
    [],
  );

  // Measure passage scroll overflow for bottom gradient mask
  const updatePassageOverflow = useCallback(() => {
    const el = passageScrollRef.current;
    if (!el) {
      setPassageHasMoreBelow(false);
      return;
    }
    setPassageHasMoreBelow(el.scrollTop + el.clientHeight < el.scrollHeight - 8);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(updatePassageOverflow, 60);
    return () => window.clearTimeout(timer);
  }, [sess?.curSec, psgFont, showResultReport, updatePassageOverflow]);

  const scrollToBlank = useCallback((no: number) => {
    window.requestAnimationFrame(() => {
      const el = passageScrollRef.current?.querySelector(`[data-eng-blank="${no}"]`) as HTMLElement | null;
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
  }, []);

  const flashParagraph = useCallback((letter: string) => {
    const upper = letter.toUpperCase();
    setFlashedPara(upper);
    if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => setFlashedPara(null), 1500);
    window.requestAnimationFrame(() => {
      const el = passageScrollRef.current?.querySelector(`[data-eng-para="${upper}"]`) as HTMLElement | null;
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
  }, []);

  const scrollToRightQuestion = useCallback((no: number) => {
    window.requestAnimationFrame(() => {
      const el = rightPaneRef.current?.querySelector(`[data-eng-qcard="${no}"]`) as HTMLElement | null;
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
  }, []);

  const openPaper = async (meta: PaperMeta) => {
    try {
      const res = await fetch(`/english/${meta.file}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw = (await res.json()) as RawPaperJson;
      const sections: Record<string, RawPaperSection> = {};
      for (const [k, s] of Object.entries(raw.sections || {})) {
        sections[k] = {
          ...s,
          label: cleanSectionLabel(s.label),
          words: Array.isArray(s.words) ? s.words.map(cleanWord) : undefined,
        };
      }

      const questions: PaperQuestionItem[] = (raw.questions || [])
        .slice()
        .sort((a, b) => a.no - b.no)
        .map((q) => {
          const sec = sections[q.sec] || {};
          const bank = sec.words && sec.words.length ? sec.words : null;
          return {
            no: q.no,
            sec: q.sec,
            stem: q.q.replace(/\s*\n\s*/g, ' ').trim(),
            rawStem: q.q,
            o: bank
              ? bank.slice()
              : (q.o || []).map((x) => String(x).replace(/^[A-O][).]\s*/, '')),
          };
        });

      const secOrder: string[] = [];
      for (const q of questions) if (!secOrder.includes(q.sec)) secOrder.push(q.sec);

      const secPassages: Record<string, string> = {};
      for (const sec of secOrder) {
        const p = sections[sec]?.passage;
        if (p) secPassages[sec] = reflowPassage(p);
      }

      const clozeSecs = secOrder.filter((sec) => {
        const sm = sections[sec] || {};
        if (!secPassages[sec]) return false;
        if (!questions.some((q) => q.sec === sec)) return false;
        const hasBank = Array.isArray(sm.words) && sm.words.length > 0;
        return hasBank || /选词填空|完形|cloze/i.test(String(sm.label || ''));
      });

      const saved = data.englishProgressMap.get(meta.id);
      const firstSec = secOrder[0] || '';
      const firstQ = questions.find((q) => q.sec === firstSec)?.no ?? questions[0]?.no ?? null;

      setSess({
        id: meta.id,
        title: meta.title,
        secOrder,
        sections,
        secPassages,
        clozeSecs,
        questions,
        allQuestions: questions,
        answers: saved?.answers ? { ...saved.answers } : {},
        graded: Boolean(saved?.graded),
        result: (saved?.result as ActiveSession['result']) || null,
        curSec: firstSec,
      });
      setActiveQNo(firstQ);
      setFlaggedNos(new Set(readPaperFlags(meta.id)));
      setHighlightsMap(readPaperHighlights(meta.id));
      setShowResultReport(Boolean(saved?.graded && saved?.result));
      setSelectionPopup(null);
      setWordLookup(null);
      setPsgMobileOpen(false);
      setTimerMode('off');
      setTimerRunning(false);
      setElapsedSec(0);
      setCountdownAlerted(false);
      setLastSavedAt(saved?.updatedAt ?? null);
    } catch {
      pushToast(bi('试卷加载失败，请重试', 'Failed to open paper'), 'error');
    }
  };

  const toggleFlag = (no: number) => {
    if (!sess) return;
    setFlaggedNos((prev) => {
      const next = new Set(prev);
      if (next.has(no)) next.delete(no);
      else next.add(no);
      savePaperFlags(sess.id, Array.from(next));
      return next;
    });
  };

  const selectQuestion = useCallback(
    (no: number, opts?: { switchSec?: boolean; scrollPassage?: boolean; scrollRight?: boolean }) => {
      if (!sess) return;
      const targetQ = sess.questions.find((q) => q.no === no);
      if (!targetQ) return;
      if (opts?.switchSec && targetQ.sec !== sess.curSec) {
        setSess((prev) => (prev ? { ...prev, curSec: targetQ.sec } : prev));
      }
      setActiveQNo(no);
      if (opts?.scrollRight !== false) scrollToRightQuestion(no);
      if (opts?.scrollPassage !== false) {
        if (sess.clozeSecs.includes(targetQ.sec)) {
          scrollToBlank(no);
        } else {
          const picked = sess.answers[String(no)];
          const letterOnly = targetQ.o.length > 4 && targetQ.o.every((x) => x.length <= 2);
          if (picked && letterOnly) flashParagraph(picked);
        }
      }
    },
    [sess, scrollToBlank, scrollToRightQuestion, flashParagraph],
  );

  const assignAnswer = useCallback(
    (no: number, letter: string, opts?: { autoAdvance?: boolean; toggleIfSame?: boolean }) => {
      if (!sess || sess.graded) return;
      const q = sess.questions.find((x) => x.no === no);
      if (!q) return;
      const nextAnswers = { ...sess.answers };
      const key = String(no);
      const isSame = nextAnswers[key] === letter;
      if (isSame && opts?.toggleIfSame) {
        delete nextAnswers[key];
      } else {
        nextAnswers[key] = letter;
      }
      persistSession({ ...sess, answers: nextAnswers });

      // Paragraph linkage for Section B matching
      const letterOnly = q.o.length > 4 && q.o.every((x) => x.length <= 2);
      if (letterOnly && nextAnswers[key]) {
        flashParagraph(letter);
      }

      if (opts?.autoAdvance && nextAnswers[key]) {
        const secNos = sess.questions.filter((x) => x.sec === q.sec).map((x) => x.no);
        const nextNo = findNextTargetQuestion(secNos, no, nextAnswers);
        setActiveQNo(nextNo);
        if (sess.clozeSecs.includes(q.sec)) {
          scrollToBlank(nextNo);
        } else {
          scrollToRightQuestion(nextNo);
        }
      }
    },
    [sess, persistSession, flashParagraph, scrollToBlank, scrollToRightQuestion],
  );

  const clearBlank = useCallback(
    (no: number) => {
      if (!sess || sess.graded) return;
      if (!sess.answers[String(no)]) return;
      const nextAnswers = { ...sess.answers };
      delete nextAnswers[String(no)];
      persistSession({ ...sess, answers: nextAnswers });
    },
    [sess, persistSession],
  );

  // Keyboard answering (A-O, Arrow keys / Tab, Backspace / Delete)
  useEffect(() => {
    if (!sess || sess.graded || showResultReport || keyModalPaper) return;
    const secQs = sess.questions.filter((q) => q.sec === sess.curSec);
    if (!secQs.length) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableEventTarget(e.target)) return;

      const curNo =
        activeQNo !== null && secQs.some((q) => q.no === activeQNo)
          ? activeQNo
          : secQs[0].no;
      const curIdx = secQs.findIndex((q) => q.no === curNo);
      const curQ = secQs[curIdx];
      if (!curQ) return;

      if (e.key === 'ArrowDown' || e.key === 'ArrowRight' || (e.key === 'Tab' && !e.shiftKey)) {
        e.preventDefault();
        const next = secQs[(curIdx + 1) % secQs.length];
        selectQuestion(next.no);
        return;
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowLeft' || (e.key === 'Tab' && e.shiftKey)) {
        e.preventDefault();
        const prev = secQs[(curIdx - 1 + secQs.length) % secQs.length];
        selectQuestion(prev.no);
        return;
      }
      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        clearBlank(curQ.no);
        return;
      }
      if (/^[a-oA-O]$/.test(e.key)) {
        const upper = e.key.toUpperCase();
        const idx = upper.charCodeAt(0) - 65;
        if (idx >= 0 && idx < curQ.o.length) {
          e.preventDefault();
          assignAnswer(curQ.no, upper, { autoAdvance: true, toggleIfSame: false });
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sess, showResultReport, keyModalPaper, activeQNo, selectQuestion, clearBlank, assignAnswer]);

  const handleExitPaper = async () => {
    if (!sess) return;
    const answered = Object.keys(sess.answers).length;
    if (!sess.graded && answered > 0) {
      const ok = await confirm({
        title: bi('退出当前作答', 'Leave Current Paper'),
        message: bi(
          `当前已作答 ${answered}/${sess.questions.length} 题，进度已自动保存。确定返回真题列表吗？`,
          `${answered}/${sess.questions.length} answered (auto-saved). Return to paper list?`,
        ),
        confirmText: bi('保存并返回', 'Save & Leave'),
        cancelText: bi('继续作答', 'Keep Practicing'),
      });
      if (!ok) return;
    }
    setSess(null);
    setShowResultReport(false);
    setWordLookup(null);
    setSelectionPopup(null);
  };

  const submitPaper = async () => {
    if (!sess || sess.graded) return;
    const answeredNos = new Set(Object.keys(sess.answers).map((k) => Number(k)));
    if (answeredNos.size === 0) {
      pushToast(bi('尚未作答任何题目', 'No answers selected'), 'warning');
      return;
    }
    const unansweredNos = sess.questions
      .filter((q) => !answeredNos.has(q.no))
      .map((q) => q.no);

    if (unansweredNos.length > 0) {
      const previewList = unansweredNos
        .slice(0, 12)
        .map((n) => `Q${n}`)
        .join(', ');
      const suffix = unansweredNos.length > 12 ? bi(` 等共 ${unansweredNos.length} 题`, ` (+${unansweredNos.length - 12} more)`) : '';
      const ok = await confirm({
        title: bi('确认交卷', 'Submit Paper'),
        message: bi(
          `还有 ${unansweredNos.length} 题未作答（${previewList}${suffix}），确定现在交卷吗？`,
          `${unansweredNos.length} unanswered (${previewList}${suffix}). Submit anyway?`,
        ),
        confirmText: bi('确认交卷', 'Submit'),
        cancelText: bi('返回检查', 'Review'),
      });
      if (!ok) return;
    }

    setTimerRunning(false);
    const paperKey = effectiveKey(sess.id);
    const keyed = sess.questions.filter((q) => paperKey[String(q.no)]);
    const nowTs = Date.now();

    if (!keyed.length) {
      const attemptRec: EnglishAttemptRecord = {
        ts: nowTs,
        correct: 0,
        total: sess.questions.length,
        answeredCount: answeredNos.size,
        elapsedSec: timerMode !== 'off' ? elapsedSec : undefined,
        selfCheck: true,
      };
      const attempts = appendPaperAttemptHistory(sess.id, attemptRec, sess.result as Record<string, unknown> | null);
      persistSession({
        ...sess,
        graded: true,
        result: {
          correct: 0,
          total: sess.questions.length,
          selfCheck: true,
          ts: nowTs,
          elapsedSec: attemptRec.elapsedSec,
          attempts,
        },
      });
      setShowResultReport(true);
      pushToast(bi('当前试卷无标准答案，已记录为自测完成', 'Completed in self-check mode'), 'info');
      return;
    }

    let correct = 0;
    const sectionScores: EnglishSectionScore[] = sess.secOrder.map((sec) => {
      const secKeyed = keyed.filter((q) => q.sec === sec);
      let secRight = 0;
      for (const q of secKeyed) {
        if ((sess.answers[String(q.no)] || '') === (paperKey[String(q.no)] || '').toUpperCase()) {
          secRight++;
          correct++;
        }
      }
      return {
        sec,
        label: sess.sections[sec]?.label || sec,
        correct: secRight,
        total: secKeyed.length,
      };
    });

    const attemptRec: EnglishAttemptRecord = {
      ts: nowTs,
      correct,
      total: keyed.length,
      answeredCount: answeredNos.size,
      elapsedSec: timerMode !== 'off' ? elapsedSec : undefined,
      partial: keyed.length < sess.questions.length,
      sectionScores,
    };

    const attempts = sess.retryWrongOnly
      ? readPaperAttemptHistory(sess.id, sess.result as Record<string, unknown> | null)
      : appendPaperAttemptHistory(sess.id, attemptRec, sess.result as Record<string, unknown> | null);

    const result = {
      correct,
      total: keyed.length,
      partial: keyed.length < sess.questions.length,
      ts: nowTs,
      elapsedSec: attemptRec.elapsedSec,
      sectionScores,
      attempts,
    };
    persistSession({ ...sess, graded: true, result }, Boolean(sess.retryWrongOnly));
    setShowResultReport(true);
    pushToast(bi(`判分完成：正确 ${correct}/${keyed.length}`, `Score: ${correct}/${keyed.length}`), 'success');
  };

  const redoPaper = async () => {
    if (!sess) return;
    const ok = await confirm({
      title: bi('重做整套试卷', 'Reset Full Paper'),
      message: bi('确定清空本卷作答进度并重做吗？（历史成绩记录会保留）', 'Clear current answers and restart? Attempt history is kept.'),
      danger: true,
    });
    if (!ok) return;
    const allQs = sess.allQuestions;
    const secOrder: string[] = [];
    for (const q of allQs) if (!secOrder.includes(q.sec)) secOrder.push(q.sec);
    const firstSec = secOrder[0] || '';
    const firstQ = allQs.find((q) => q.sec === firstSec)?.no ?? null;
    const historyAttempts = readPaperAttemptHistory(sess.id, sess.result as Record<string, unknown> | null);

    persistSession({
      ...sess,
      questions: allQs,
      secOrder,
      curSec: firstSec,
      answers: {},
      graded: false,
      retryWrongOnly: false,
      result: historyAttempts.length
        ? {
            ...(sess.result || { correct: 0, total: 0, ts: Date.now() }),
            attempts: historyAttempts,
          }
        : null,
    });
    setActiveQNo(firstQ);
    setShowResultReport(false);
    setElapsedSec(0);
    setCountdownAlerted(false);
  };

  const startRedoWrongOnly = () => {
    if (!sess || !sess.graded) return;
    const paperKey = effectiveKey(sess.id);
    const wrongQs = sess.questions.filter((q) => {
      const target = (paperKey[String(q.no)] || '').toUpperCase();
      if (!target) return false;
      return (sess.answers[String(q.no)] || '') !== target;
    });
    if (!wrongQs.length) {
      pushToast(bi('本套卷已全部答对，无需错题重做', 'All answers correct!'), 'success');
      return;
    }
    const secOrder: string[] = [];
    for (const q of wrongQs) if (!secOrder.includes(q.sec)) secOrder.push(q.sec);
    const firstSec = secOrder[0] || '';
    setSess({
      ...sess,
      questions: wrongQs,
      secOrder,
      curSec: firstSec,
      answers: {},
      graded: false,
      retryWrongOnly: true,
    });
    setActiveQNo(wrongQs[0].no);
    setShowResultReport(false);
    setElapsedSec(0);
    setCountdownAlerted(false);
    pushToast(bi(`已进入错题重做模式（共 ${wrongQs.length} 题）`, `Retrying ${wrongQs.length} missed items`), 'info');
  };

  // Reading helper: text selection in passage
  const handlePassageMouseUp = () => {
    const sel = window.getSelection?.();
    const text = sel?.toString().trim() || '';
    if (!text || text.length < 2 || text.length > 260) {
      setSelectionPopup(null);
      return;
    }
    const isSingleWord = /^[A-Za-z][A-Za-z'-]{1,28}$/.test(text);
    setSelectionPopup({ text, isSingleWord });
  };

  const handlePassageDoubleClick = () => {
    const sel = window.getSelection?.()?.toString().trim() || '';
    if (/^[A-Za-z][A-Za-z'-]{1,28}$/.test(sel)) {
      void triggerWordLookup(sel);
    }
  };

  const triggerWordLookup = async (word: string) => {
    setSelectionPopup(null);
    setWordLookup({ word, loading: true, data: null });
    const res = await lookupEnglishWord(word);
    setWordLookup({ word: res.word || word, loading: false, data: res });
  };

  const addPassageAnnotation = (style: 'highlight' | 'underline') => {
    if (!sess || !selectionPopup) return;
    const curList = highlightsMap[sess.curSec] || [];
    const text = selectionPopup.text.trim();
    const filtered = curList.filter((h) => h.text.toLowerCase() !== text.toLowerCase());
    const nextMap = {
      ...highlightsMap,
      [sess.curSec]: [...filtered, { id: `${Date.now()}`, text, style }].slice(-40),
    };
    setHighlightsMap(nextMap);
    savePaperHighlights(sess.id, nextMap);
    setSelectionPopup(null);
    window.getSelection?.()?.removeAllRanges();
  };

  const clearSectionAnnotations = () => {
    if (!sess) return;
    const nextMap = { ...highlightsMap };
    delete nextMap[sess.curSec];
    setHighlightsMap(nextMap);
    savePaperHighlights(sess.id, nextMap);
  };

  const groupedPapers = useMemo(() => {
    const list = indexCache[cat] || [];
    const groups: Array<{ year: string; items: PaperMeta[] }> = [];
    for (const p of list) {
      const year = p.id.split('-')[1] || 'Other';
      let g = groups.find((x) => x.year === year);
      if (!g) {
        g = { year, items: [] };
        groups.push(g);
      }
      g.items.push(p);
    }
    return groups;
  }, [indexCache, cat]);

  const engSummary = useMemo(() => {
    const entries = Array.from(data.englishProgressMap.values()).filter((x) => x.graded && x.result);
    const graded = entries.filter((x) => {
      const r = x.result as { selfCheck?: boolean; correct?: number; total?: number } | null;
      return r && !r.selfCheck && (r.total || 0) > 0;
    });
    const avg = graded.length
      ? Math.round(
          (graded.reduce((acc, x) => {
            const r = x.result as { correct: number; total: number };
            return acc + r.correct / r.total;
          }, 0) /
            graded.length) *
            100,
        )
      : null;
    return { done: entries.length, avg };
  }, [data.englishProgressMap]);

  // Render passage with interactive cloze blanks OR clickable/flashable A-O paragraphs + highlights
  const renderPassageContent = () => {
    if (!sess) return null;
    const psg = sess.secPassages[sess.curSec] || '';
    if (!psg) return null;
    const isCloze = sess.clozeSecs.includes(sess.curSec);
    const secQs = sess.allQuestions.filter((q) => q.sec === sess.curSec);
    const keyMap = effectiveKey(sess.id);
    const curHighlights = highlightsMap[sess.curSec] || [];

    if (isCloze && secQs.length) {
      const nosDesc = secQs.map((q) => q.no).sort((a, b) => b - a);
      const re = new RegExp(`(?<!\\w)(${nosDesc.join('|')})(?!\\w)(?!\\.\\d)`, 'g');
      const parts: React.ReactNode[] = [];
      let last = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(psg)) !== null) {
        if (m.index > last) {
          parts.push(applyPassageAnnotations(psg.slice(last, m.index), curHighlights, `c-${last}`));
        }
        const no = parseInt(m[1], 10);
        const letter = sess.answers[String(no)];
        const qItem = secQs.find((x) => x.no === no);
        const word = letter && qItem ? qItem.o[letter.charCodeAt(0) - 65] || '' : '';
        const target = (keyMap[String(no)] || '').toUpperCase();
        const isCurrent = activeQNo === no;
        const gradeCls = sess.graded && target ? (letter === target ? ' ok' : ' bad') : '';
        const activeCls = isCurrent ? ' active-blank' : '';
        parts.push(
          <button
            key={`${no}-${m.index}`}
            type="button"
            data-eng-blank={no}
            onClick={() => selectQuestion(no, { scrollPassage: false })}
            className={`eng-blank-slot${letter ? ' filled' : ''}${gradeCls}${activeCls}`}
            title={letter ? `Q${no}: ${letter}. ${word}` : `Q${no}`}
          >
            {letter ? (
              <>
                <span className="font-semibold">{word}</span>
                <span className="text-[10px] opacity-65 font-mono">{no}</span>
              </>
            ) : (
              <span className="font-mono">{no}</span>
            )}
          </button>,
        );
        last = m.index + m[0].length;
      }
      if (last < psg.length) {
        parts.push(applyPassageAnnotations(psg.slice(last), curHighlights, `c-end`));
      }
      return parts;
    }

    // Split by paragraphs so Section B [A] / A. paragraphs can be individually scrolled & highlighted
    const paragraphs = psg.split(/\n{2,}/);
    return (
      <div className="space-y-3.5">
        {paragraphs.map((para, pIdx) => {
          const match = para.match(/^(\[?([A-O])\]?[.)])\s+([\s\S]*)$/);
          if (match) {
            const badgeText = match[1];
            const paraLetter = match[2].toUpperCase();
            const body = match[3];
            const isFlashed = flashedPara === paraLetter;
            return (
              <p
                key={`p-${pIdx}`}
                data-eng-para={paraLetter}
                className={`px-1.5 py-1 -mx-1.5 transition-colors ${isFlashed ? 'eng-para-flash' : ''}`}
              >
                <span className="inline-block px-1.5 py-0.5 mr-2 rounded bg-accent-soft text-accent font-sans font-semibold text-xs align-baseline">
                  {badgeText}
                </span>
                {applyPassageAnnotations(body, curHighlights, `p-${pIdx}`)}
              </p>
            );
          }
          return (
            <p key={`p-${pIdx}`}>
              {applyPassageAnnotations(para, curHighlights, `p-${pIdx}`)}
            </p>
          );
        })}
      </div>
    );
  };

  // Exam Workspace OR Graded Result Report
  if (sess) {
    const keyMap = effectiveKey(sess.id);
    const curSecMeta = sess.sections[sess.curSec] || {};
    const curPsg = sess.secPassages[sess.curSec] || '';
    const isCloze = sess.clozeSecs.includes(sess.curSec);
    const secQs = sess.questions.filter((q) => q.sec === sess.curSec);
    const answeredTotal = Object.keys(sess.answers).length;
    const currentActiveNo =
      activeQNo !== null && secQs.some((q) => q.no === activeQNo)
        ? activeQNo
        : secQs[0]?.no ?? null;

    const wordUsageMap = isCloze
      ? buildWordUsageMap(sess.answers, secQs.map((q) => q.no))
      : new Map<string, number[]>();

    const attemptHistory = readPaperAttemptHistory(sess.id, sess.result as Record<string, unknown> | null);
    const wrongCountInPaper = sess.graded
      ? sess.questions.filter((q) => {
          const t = (keyMap[String(q.no)] || '').toUpperCase();
          return Boolean(t) && (sess.answers[String(q.no)] || '') !== t;
        }).length
      : 0;

    const timerDisplay =
      timerMode === 'down'
        ? formatTimerSeconds(Math.max(0, countdownLimitSec - elapsedSec))
        : formatTimerSeconds(elapsedSec);
    const timerDanger = timerMode === 'down' && countdownLimitSec - elapsedSec <= 300;

    const curSecHighlightsCount = (highlightsMap[sess.curSec] || []).length;

    const jumpFromReportToQuestion = (no: number) => {
      const targetQ = sess.questions.find((q) => q.no === no);
      if (!targetQ) return;
      setShowResultReport(false);
      setSess((prev) => (prev ? { ...prev, curSec: targetQ.sec } : prev));
      setActiveQNo(no);
      window.setTimeout(() => {
        if (sess.clozeSecs.includes(targetQ.sec)) {
          scrollToBlank(no);
        } else {
          const targetAns = (keyMap[String(no)] || sess.answers[String(no)] || '').toUpperCase();
          const letterOnly = targetQ.o.length > 4 && targetQ.o.every((x) => x.length <= 2);
          if (targetAns && letterOnly) flashParagraph(targetAns);
        }
        scrollToRightQuestion(no);
      }, 120);
    };

    // Dedicated Graded Result Report Page (Item I.8)
    if (sess.graded && sess.result && showResultReport) {
      const pct = sess.result.total > 0 ? Math.round((sess.result.correct / sess.result.total) * 100) : 0;
      const sectionScores: EnglishSectionScore[] =
        sess.result.sectionScores ||
        sess.secOrder.map((sec) => {
          const qs = sess.questions.filter((q) => q.sec === sec && keyMap[String(q.no)]);
          const right = qs.filter(
            (q) => (sess.answers[String(q.no)] || '') === (keyMap[String(q.no)] || '').toUpperCase(),
          ).length;
          return {
            sec,
            label: sess.sections[sec]?.label || sec,
            correct: right,
            total: qs.length,
          };
        });

      const prevAttempt = attemptHistory.length >= 2 ? attemptHistory[attemptHistory.length - 2] : null;
      const prevPct =
        prevAttempt && prevAttempt.total > 0
          ? Math.round((prevAttempt.correct / prevAttempt.total) * 100)
          : null;
      const deltaPct = prevPct !== null ? pct - prevPct : null;

      return (
        <div className="space-y-5 anim-page-in max-w-5xl mx-auto" data-testid="eng-result-report">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <Button variant="outline" size="sm" onClick={() => void handleExitPaper()}>
                <ArrowLeft className="w-4 h-4" />
                {bi('返回列表', 'Back')}
              </Button>
              <div className="min-w-0">
                <h1 className="text-base sm:text-lg font-semibold text-ink truncate">
                  {sess.title}
                  {sess.retryWrongOnly && (
                    <span className="ml-2 text-xs font-medium text-accent">
                      ({bi('错题重做', 'Wrong Retry')})
                    </span>
                  )}
                </h1>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowResultReport(false)}
                data-testid="eng-review-paper-btn"
              >
                <BookOpen className="w-3.5 h-3.5" />
                {bi('查看原卷核对', 'Review Paper')}
              </Button>
              {wrongCountInPaper > 0 && (
                <Button
                  size="sm"
                  variant="primary"
                  onClick={startRedoWrongOnly}
                  data-testid="eng-redo-wrong-btn"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  {bi(`只重做错题 (${wrongCountInPaper})`, `Retry Missed (${wrongCountInPaper})`)}
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={() => void redoPaper()}>
                {bi('重做整套', 'Redo Full')}
              </Button>
            </div>
          </div>

          {/* Score Hero */}
          <Card padding="lg" className="grid grid-cols-1 md:grid-cols-12 gap-5 items-center">
            <div className="md:col-span-5 space-y-2">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-5 h-5 text-accent" />
                <span className="text-xs font-medium text-ink-muted">
                  {sess.result.selfCheck ? bi('自测完成', 'Self-check Done') : bi('本次模拟成绩', 'Mock Exam Score')}
                </span>
                {deltaPct !== null && !sess.result.selfCheck && (
                  <Badge tone={deltaPct >= 0 ? 'success' : 'warning'}>
                    <TrendingUp className="w-3 h-3" />
                    {deltaPct >= 0 ? `+${deltaPct}%` : `${deltaPct}%`} {bi('较上次', 'vs prev')}
                  </Badge>
                )}
              </div>
              {sess.result.selfCheck ? (
                <div className="text-2xl font-semibold text-ink">
                  {bi(`已作答 ${answeredTotal} / ${sess.questions.length} 题`, `${answeredTotal}/${sess.questions.length} answered`)}
                </div>
              ) : (
                <div className="flex items-baseline gap-3 tabular-nums">
                  <span className="text-4xl font-bold text-ink">{pct}%</span>
                  <span className="text-base font-medium text-ink-muted">
                    {sess.result.correct} / {sess.result.total} {bi('题正确', 'correct')}
                  </span>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-3 text-xs text-ink-muted tabular-nums">
                {typeof sess.result.elapsedSec === 'number' && sess.result.elapsedSec > 0 && (
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5" />
                    {bi(`用时 ${formatTimerSeconds(sess.result.elapsedSec)}`, `Time ${formatTimerSeconds(sess.result.elapsedSec)}`)}
                  </span>
                )}
                <span>{new Date(sess.result.ts).toLocaleString()}</span>
              </div>
            </div>

            {/* Section Breakdown */}
            <div className="md:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {sectionScores.map((s) => {
                const sPct = s.total > 0 ? Math.round((s.correct / s.total) * 100) : 0;
                return (
                  <div key={s.sec} className="p-3 rounded-xl bg-canvas border border-line/80 space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-ink truncate">{s.label}</span>
                      <span className="tabular-nums font-semibold text-ink">
                        {s.correct}/{s.total} <span className="text-ink-muted font-normal">({sPct}%)</span>
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-surface-muted overflow-hidden">
                      <div
                        className="h-full rounded-full bg-accent transition-[width] duration-300"
                        style={{ width: `${sPct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>

          {/* Per-question Correct / Wrong Breakdown (click to jump back to passage!) */}
          <Card padding="md" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-ink">{bi('逐题对错明细', 'Question Breakdown')}</h2>
                <p className="text-xs text-ink-muted mt-0.5">
                  {bi('点击任意题号直接跳回原文对应位置核对', 'Click any question number to jump to its passage location')}
                </p>
              </div>
              <div className="flex items-center gap-3 text-[11px] text-ink-muted">
                <span className="inline-flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500/20 border border-emerald-500" />
                  {bi('正确', 'Correct')}
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-sm bg-red-500/20 border border-red-500" />
                  {bi('错误 / 未答', 'Missed')}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-6 gap-2">
              {sess.questions.map((q) => {
                const picked = sess.answers[String(q.no)] || '';
                const target = (keyMap[String(q.no)] || '').toUpperCase();
                const isCorrect = Boolean(target) && picked === target;
                const toneCls = !target
                  ? 'border-line bg-canvas text-ink'
                  : isCorrect
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
                    : 'border-red-500/40 bg-red-500/10 text-red-800 dark:text-red-300';
                return (
                  <button
                    key={q.no}
                    type="button"
                    data-testid={`eng-report-q-${q.no}`}
                    onClick={() => jumpFromReportToQuestion(q.no)}
                    className={`p-2 rounded-xl border text-left transition-all hover:scale-[1.02] cursor-pointer ${toneCls}`}
                  >
                    <div className="flex items-center justify-between text-[11px] font-mono font-semibold">
                      <span>Q{q.no}</span>
                      <span>{picked || '-'}</span>
                    </div>
                    {target && !isCorrect && (
                      <div className="text-[10px] mt-0.5 font-mono text-emerald-700 dark:text-emerald-400">
                        {bi('正解', 'Key')} {target}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </Card>

          {/* Historical Score Comparison for Same Paper */}
          {attemptHistory.length > 0 && (
            <Card padding="md" className="space-y-3">
              <div className="flex items-center gap-2">
                <HistoryIcon className="w-4 h-4 text-accent" />
                <h2 className="text-sm font-semibold text-ink">
                  {bi(`本套卷历史成绩对比（共 ${attemptHistory.length} 次）`, `Score History (${attemptHistory.length} attempts)`)}
                </h2>
              </div>
              <div className="space-y-2">
                {attemptHistory
                  .slice()
                  .reverse()
                  .map((att, idx) => {
                    const aPct = att.total > 0 ? Math.round((att.correct / att.total) * 100) : 0;
                    return (
                      <div
                        key={att.ts}
                        className="flex flex-wrap items-center justify-between gap-3 px-3 py-2 rounded-xl bg-canvas border border-line/70 text-xs"
                      >
                        <div className="flex items-center gap-2">
                          <Badge tone={idx === 0 ? 'accent' : 'neutral'}>
                            {idx === 0 ? bi('最新', 'Latest') : `#${attemptHistory.length - idx}`}
                          </Badge>
                          <span className="text-ink-muted tabular-nums">
                            {new Date(att.ts).toLocaleString()}
                          </span>
                        </div>
                        <div className="flex items-center gap-3 tabular-nums">
                          {typeof att.elapsedSec === 'number' && att.elapsedSec > 0 && (
                            <span className="text-ink-muted">{formatTimerSeconds(att.elapsedSec)}</span>
                          )}
                          <div className="w-24 h-1.5 rounded-full bg-surface-muted overflow-hidden hidden sm:block">
                            <div className="h-full rounded-full bg-accent" style={{ width: `${aPct}%` }} />
                          </div>
                          <span className="font-semibold text-ink w-24 text-right">
                            {att.selfCheck
                              ? bi('自测完成', 'Self-check')
                              : `${att.correct}/${att.total} (${aPct}%)`}
                          </span>
                        </div>
                      </div>
                    );
                  })}
              </div>
            </Card>
          )}
        </div>
      );
    }

    // Main Split-Pane Exam Workspace (fixed desktop height, dual independent scroll)
    return (
      <div
        data-testid="eng-exam-workspace"
        className="flex flex-col gap-3 md:h-[calc(100vh-2.25rem)] md:overflow-hidden anim-page-in"
      >
        {/* Top Exam Header Bar */}
        <div className="flex-shrink-0 flex flex-wrap items-center justify-between gap-2 pb-1">
          <div className="flex items-center gap-2 min-w-0">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void handleExitPaper()}
              title={bi('返回真题列表', 'Back to list')}
              data-testid="eng-back-btn"
            >
              <ArrowLeft className="w-4 h-4" />
            </Button>
            <span className="text-sm font-semibold text-ink truncate">{sess.title}</span>
            {sess.retryWrongOnly && <Badge tone="warning">{bi('错题重做', 'Retry Missed')}</Badge>}
            {lastSavedAt && !sess.graded && (
              <span className="hidden lg:inline text-[11px] text-ink-muted">
                {bi('已自动保存', 'Auto-saved')}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Optional Timer Control */}
            {!sess.graded && (
              <div
                data-testid="eng-timer-bar"
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-xl border text-xs ${
                  timerDanger
                    ? 'border-red-500/50 bg-red-500/10 text-red-700 dark:text-red-300'
                    : 'border-line bg-surface text-ink'
                }`}
              >
                <Timer className="w-3.5 h-3.5 text-ink-muted flex-shrink-0" />
                {timerMode === 'off' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setTimerMode('up');
                        setElapsedSec(0);
                        setTimerRunning(true);
                      }}
                      className="px-1.5 py-0.5 rounded-md hover:bg-surface-muted text-ink-muted hover:text-ink transition-colors cursor-pointer"
                    >
                      {bi('正计时', 'Stopwatch')}
                    </button>
                    <span className="text-line">|</span>
                    <button
                      type="button"
                      onClick={() => {
                        setTimerMode('down');
                        setCountdownLimitSec(40 * 60);
                        setElapsedSec(0);
                        setCountdownAlerted(false);
                        setTimerRunning(true);
                      }}
                      className="px-1.5 py-0.5 rounded-md hover:bg-surface-muted text-ink-muted hover:text-ink transition-colors cursor-pointer"
                    >
                      {bi('倒计时 40分', '40m Timer')}
                    </button>
                  </>
                ) : (
                  <>
                    <span className="font-mono font-semibold tabular-nums px-1">{timerDisplay}</span>
                    {timerMode === 'down' && (
                      <select
                        aria-label={bi('倒计时长', 'Countdown duration')}
                        value={Math.round(countdownLimitSec / 60)}
                        onChange={(e) => {
                          setCountdownLimitSec(Number(e.target.value) * 60);
                          setElapsedSec(0);
                          setCountdownAlerted(false);
                        }}
                        className="bg-transparent text-[11px] text-ink-muted outline-none cursor-pointer"
                      >
                        <option value={30}>30m</option>
                        <option value={40}>40m</option>
                        <option value={60}>60m</option>
                        <option value={120}>120m</option>
                      </select>
                    )}
                    <button
                      type="button"
                      onClick={() => setTimerRunning((r) => !r)}
                      title={timerRunning ? bi('暂停', 'Pause') : bi('继续', 'Resume')}
                      className="p-1 rounded hover:bg-surface-muted text-ink-muted hover:text-ink cursor-pointer"
                    >
                      {timerRunning ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTimerMode('off');
                        setTimerRunning(false);
                        setElapsedSec(0);
                      }}
                      title={bi('关闭计时', 'Disable timer')}
                      className="p-1 rounded hover:bg-surface-muted text-ink-muted hover:text-ink cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </>
                )}
              </div>
            )}

            <span className="text-xs text-ink-muted tabular-nums">
              {bi(`已答 ${answeredTotal}/${sess.questions.length}`, `${answeredTotal}/${sess.questions.length}`)}
            </span>

            {sess.graded ? (
              <>
                <Button size="sm" variant="primary" onClick={() => setShowResultReport(true)}>
                  {bi('成绩报告', 'Score Report')}
                </Button>
                {wrongCountInPaper > 0 && (
                  <Button size="sm" variant="outline" onClick={startRedoWrongOnly}>
                    {bi(`重做错题 (${wrongCountInPaper})`, `Retry (${wrongCountInPaper})`)}
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={() => void redoPaper()}>
                  <RotateCcw className="w-3.5 h-3.5" />
                  {bi('重做', 'Reset')}
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                variant="primary"
                onClick={() => void submitPaper()}
                data-testid="eng-submit-btn"
              >
                <Send className="w-3.5 h-3.5" />
                {bi('交卷', 'Submit')}
              </Button>
            )}
          </div>
        </div>

        {/* Unified Section Tabs (same pill-in-tray style as LibraryView!) + Question Navigator Strip */}
        <div className="flex-shrink-0 flex flex-wrap items-center justify-between gap-2.5">
          <div
            data-testid="eng-section-tabs"
            className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-surface-muted/85 border border-line"
          >
            {sess.secOrder.map((sec) => {
              const totalS = sess.questions.filter((q) => q.sec === sec).length;
              const doneS = sess.questions.filter((q) => q.sec === sec && sess.answers[String(q.no)]).length;
              const on = sec === sess.curSec;
              return (
                <button
                  key={sec}
                  type="button"
                  data-testid={`eng-sec-tab-${sec}`}
                  onClick={() => {
                    const firstInSec = sess.questions.find((q) => q.sec === sec)?.no ?? null;
                    setSess({ ...sess, curSec: sec });
                    setActiveQNo(firstInSec);
                    setSelectionPopup(null);
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all inline-flex items-center gap-1.5 cursor-pointer ${
                    on ? 'bg-surface text-ink shadow-sm' : 'text-[#52525B] dark:text-[#94A3B8] hover:text-ink'
                  }`}
                >
                  <span>{sess.sections[sec]?.label || sec}</span>
                  <span className={`text-[11px] tabular-nums ${on ? 'text-accent font-semibold' : 'opacity-75'}`}>
                    {doneS}/{totalS}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Question Number Navigator Strip (answered / unanswered / flagged) */}
          <div
            data-testid="eng-q-navigator"
            className="flex flex-wrap items-center gap-1"
            aria-label={bi('题号导航条', 'Question navigator')}
          >
            {secQs.map((q) => {
              const ans = sess.answers[String(q.no)];
              const target = (keyMap[String(q.no)] || '').toUpperCase();
              const flagged = flaggedNos.has(q.no);
              const isCur = currentActiveNo === q.no;

              let cls = 'bg-canvas border-line text-ink-muted hover:text-ink hover:border-accent/50';
              if (sess.graded && target) {
                cls =
                  ans === target
                    ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-700 dark:text-emerald-300'
                    : 'bg-red-500/15 border-red-500/50 text-red-700 dark:text-red-300';
              } else if (flagged) {
                cls = 'bg-amber-500/15 border-amber-500/60 text-amber-700 dark:text-amber-300 font-semibold';
              } else if (ans) {
                cls = 'bg-accent-soft border-accent/40 text-accent font-semibold';
              }

              return (
                <button
                  key={q.no}
                  type="button"
                  data-testid={`eng-nav-q-${q.no}`}
                  onClick={() => selectQuestion(q.no)}
                  title={
                    flagged
                      ? bi(`Q${q.no}（待定）`, `Q${q.no} (Flagged)`)
                      : ans
                        ? bi(`Q${q.no}：已选 ${ans}`, `Q${q.no}: ${ans}`)
                        : bi(`Q${q.no}：未答`, `Q${q.no}: Unanswered`)
                  }
                  className={`relative h-7 min-w-[28px] px-1.5 rounded-lg border text-[11px] font-mono tabular-nums transition-all cursor-pointer ${cls} ${
                    isCur ? 'ring-2 ring-accent ring-offset-1 ring-offset-canvas' : ''
                  }`}
                >
                  {q.no}
                </button>
              );
            })}
          </div>
        </div>

        {/* Fixed-Height Split-Pane Workspace */}
        <div
          className={`flex-1 min-h-0 ${
            curPsg ? 'grid grid-cols-1 md:grid-cols-12 gap-4' : 'flex flex-col'
          }`}
        >
          {/* Left Column: Full-Height Passage Only (Word Bank moved to Right Column!) */}
          {curPsg && (
            <>
              <div className="md:hidden">
                <Button variant="secondary" className="w-full" onClick={() => setPsgMobileOpen(true)}>
                  <BookOpen className="w-4 h-4" />
                  {bi('展开阅读文章 / 选词空位', 'Open Reading Passage')}
                </Button>
              </div>
              <Card
                padding="md"
                className="hidden md:flex md:col-span-6 flex-col h-full min-h-0 relative overflow-hidden"
              >
                <div className="flex-shrink-0 flex items-center justify-between gap-2 pb-2.5 mb-2.5 border-b border-line">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-ink-muted">
                      {bi('文章 Passage', 'Passage')}
                    </span>
                    <span className="text-[11px] text-ink-muted hidden xl:inline">
                      {bi('划词可高亮/下划线，双击单词查释义', 'Select to highlight, double-click word for lookup')}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    {curSecHighlightsCount > 0 && (
                      <button
                        type="button"
                        onClick={clearSectionAnnotations}
                        title={bi('清除本篇划线标注', 'Clear annotations')}
                        className="px-2 py-0.5 rounded border border-line text-[11px] text-ink-muted hover:text-ink inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Eraser className="w-3 h-3" />
                        {bi('清标注', 'Clear')}
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="eng-font-dec"
                      onClick={() => changeFontSize(-1)}
                      title={bi('缩小字号（自动记忆）', 'Decrease font size')}
                      className="px-2 py-0.5 rounded border border-line text-xs text-ink-muted hover:text-ink cursor-pointer"
                    >
                      A-
                    </button>
                    <span className="text-[11px] text-ink-muted tabular-nums w-6 text-center">{psgFont}</span>
                    <button
                      type="button"
                      data-testid="eng-font-inc"
                      onClick={() => changeFontSize(1)}
                      title={bi('放大字号（自动记忆）', 'Increase font size')}
                      className="px-2 py-0.5 rounded border border-line text-xs text-ink-muted hover:text-ink cursor-pointer"
                    >
                      A+
                    </button>
                  </div>
                </div>

                {/* Selection Floating Bar (Highlight / Underline / Dictionary) */}
                {selectionPopup && (
                  <div
                    data-testid="eng-selection-toolbar"
                    className="flex-shrink-0 mb-2 px-2.5 py-1.5 rounded-xl bg-canvas border border-accent/35 flex flex-wrap items-center justify-between gap-2 text-xs anim-slide-down"
                  >
                    <span className="truncate max-w-[180px] text-ink-muted">
                      "{selectionPopup.text}"
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => addPassageAnnotation('highlight')}
                        className="px-2 py-1 rounded-lg bg-amber-400/20 text-amber-800 dark:text-amber-300 hover:bg-amber-400/30 inline-flex items-center gap-1 font-medium cursor-pointer"
                      >
                        <Highlighter className="w-3 h-3" />
                        {bi('高亮', 'Highlight')}
                      </button>
                      <button
                        type="button"
                        onClick={() => addPassageAnnotation('underline')}
                        className="px-2 py-1 rounded-lg bg-accent-soft text-accent hover:bg-accent hover:text-accent-fg inline-flex items-center gap-1 font-medium cursor-pointer"
                      >
                        <Underline className="w-3 h-3" />
                        {bi('划线', 'Underline')}
                      </button>
                      {selectionPopup.isSingleWord && (
                        <button
                          type="button"
                          onClick={() => void triggerWordLookup(selectionPopup.text)}
                          className="px-2 py-1 rounded-lg border border-line bg-surface text-ink hover:border-accent inline-flex items-center gap-1 font-medium cursor-pointer"
                        >
                          <Search className="w-3 h-3" />
                          {bi('查词', 'Define')}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setSelectionPopup(null)}
                        className="p-1 text-ink-muted hover:text-ink cursor-pointer"
                        aria-label="Close"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}

                {/* Inline Word Lookup Popover (with Collins & Youdao links) */}
                {wordLookup && (
                  <div
                    data-testid="eng-word-lookup-card"
                    className="flex-shrink-0 mb-2.5 p-3 rounded-xl bg-canvas border border-accent/40 shadow-sm space-y-2 text-xs anim-slide-down"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-baseline gap-2">
                        <span className="text-sm font-bold text-ink">{wordLookup.word}</span>
                        {wordLookup.data?.phonetic && (
                          <span className="font-mono text-ink-muted">{wordLookup.data.phonetic}</span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <a
                          href={`https://www.collinsdictionary.com/dictionary/english/${encodeURIComponent(wordLookup.word)}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-accent hover:underline font-medium"
                        >
                          Collins
                          <ExternalLink className="w-3 h-3" />
                        </a>
                        <a
                          href={`https://dict.youdao.com/result?word=${encodeURIComponent(wordLookup.word)}&lang=en`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-ink-muted hover:text-ink hover:underline"
                        >
                          {bi('有道', 'Youdao')}
                          <ExternalLink className="w-3 h-3" />
                        </a>
                        <button
                          type="button"
                          onClick={() => setWordLookup(null)}
                          className="p-0.5 text-ink-muted hover:text-ink cursor-pointer"
                          aria-label="Close lookup"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    {wordLookup.loading ? (
                      <div className="text-ink-muted">{bi('正在查询释义…', 'Looking up definition…')}</div>
                    ) : wordLookup.data && wordLookup.data.meanings.length > 0 ? (
                      <div className="space-y-1">
                        {wordLookup.data.meanings.map((m, i) => (
                          <div key={i} className="leading-relaxed text-ink">
                            {m.partOfSpeech && (
                              <span className="italic text-accent mr-1.5">{m.partOfSpeech}</span>
                            )}
                            <span>{m.definition}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="text-ink-muted">
                        {bi('未能拉取在线词典释义，可直接点击右侧 Collins 或有道查看详尽释义。', 'Offline or entry not found; open Collins or Youdao above.')}
                      </div>
                    )}
                  </div>
                )}

                {/* Passage Body (Internal Scroll) */}
                <div className="relative flex-1 min-h-0">
                  <div
                    ref={passageScrollRef}
                    onScroll={updatePassageOverflow}
                    onMouseUp={handlePassageMouseUp}
                    onDoubleClick={handlePassageDoubleClick}
                    className="h-full overflow-y-auto custom-scroll font-serif leading-relaxed whitespace-pre-line text-ink pr-2 pb-8"
                    style={{ fontSize: `${psgFont}px` }}
                  >
                    {renderPassageContent()}
                  </div>
                  {/* Bottom Gradient Fade Mask indicating more text below */}
                  <div
                    aria-hidden="true"
                    data-testid="eng-passage-fade"
                    className={`pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-surface via-surface/85 to-transparent transition-opacity duration-200 ${
                      passageHasMoreBelow ? 'opacity-100' : 'opacity-0'
                    }`}
                  />
                </div>
              </Card>
            </>
          )}

          {/* Right Column: Independent Internal Scroll */}
          <div
            ref={rightPaneRef}
            className={`${curPsg ? 'md:col-span-6' : ''} h-full min-h-0 overflow-y-auto custom-scroll pr-1 space-y-3`}
          >
            {isCloze ? (
              /* Cloze Right Pane: Q26-Q35 Slots on Top + Word Bank Directly Below! */
              <div className="space-y-3">
                <Card padding="sm" className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
                    <span>
                      {currentActiveNo !== null
                        ? bi(`当前空位：Q${currentActiveNo}（点选下方词库或按键盘 A–O 填入）`, `Active: Q${currentActiveNo} (click word or press A-O)`)
                        : bi('点击题号选择空位', 'Select a blank')}
                    </span>
                    <span className="text-[11px] hidden sm:inline">
                      {bi('方向键/Tab 切题，Backspace 清空', 'Arrows/Tab move, Backspace clear')}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5" data-testid="eng-cloze-qgrid">
                    {secQs.map((q) => {
                      const letter = sess.answers[String(q.no)] || '';
                      const keyAns = (keyMap[String(q.no)] || '').toUpperCase();
                      const word = letter ? q.o[letter.charCodeAt(0) - 65] || '' : '';
                      const isCur = currentActiveNo === q.no;
                      const flagged = flaggedNos.has(q.no);

                      let cls = 'border-line bg-canvas text-ink hover:border-accent/50';
                      if (sess.graded && keyAns) {
                        cls =
                          letter === keyAns
                            ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
                            : 'border-red-500/50 bg-red-500/10 text-red-800 dark:text-red-300';
                      } else if (isCur) {
                        cls = 'border-accent bg-accent-soft/70 text-ink ring-1 ring-accent';
                      } else if (letter) {
                        cls = 'border-accent/35 bg-surface text-ink';
                      }

                      return (
                        <div
                          key={q.no}
                          data-eng-qcard={q.no}
                          data-testid={`eng-cloze-slot-${q.no}`}
                          onClick={() => selectQuestion(q.no)}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              selectQuestion(q.no);
                            }
                          }}
                          className={`flex items-center justify-between gap-1.5 px-2.5 py-2 rounded-xl border text-xs transition-all cursor-pointer ${cls}`}
                        >
                          <span className="font-mono font-semibold text-[11px] text-ink-muted flex-shrink-0">
                            Q{q.no}
                          </span>
                          <span className="truncate flex-1 text-left font-medium">
                            {letter ? (
                              <>
                                <span className="font-mono text-accent mr-1">{letter}</span>
                                {word}
                              </>
                            ) : (
                              <span className="text-ink-muted/70">{bi('未填', 'Empty')}</span>
                            )}
                          </span>
                          {sess.graded && keyAns && letter !== keyAns && (
                            <span className="font-mono font-semibold text-emerald-600 dark:text-emerald-400 flex-shrink-0">
                              {keyAns}
                            </span>
                          )}
                          {!sess.graded && (
                            <div className="flex items-center gap-0.5 flex-shrink-0">
                              {letter && (
                                <button
                                  type="button"
                                  title={bi('清空此空', 'Clear blank')}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    clearBlank(q.no);
                                  }}
                                  className="p-0.5 rounded hover:bg-surface-muted text-ink-muted hover:text-ink cursor-pointer"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              )}
                              <button
                                type="button"
                                title={flagged ? bi('取消待定', 'Unflag') : bi('标记待定', 'Flag unsure')}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleFlag(q.no);
                                }}
                                className={`p-0.5 rounded hover:bg-surface-muted cursor-pointer ${
                                  flagged ? 'text-amber-500' : 'text-ink-muted/60 hover:text-ink'
                                }`}
                              >
                                <Flag className={`w-3 h-3 ${flagged ? 'fill-current' : ''}`} />
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </Card>

                {/* Word Bank Directly Below Q-Slots (Reusable, Shows Used Q Numbers) */}
                {curSecMeta.words && curSecMeta.words.length > 0 && (
                  <Card padding="sm" className="space-y-2" data-testid="eng-word-bank">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-ink">
                        {bi('备选词库', 'Word Bank')}
                      </span>
                      <span className="text-[11px] text-ink-muted">
                        {bi('允许重复选用，右侧数字表示已选用于哪些题', 'Reusable; badges show assigned questions')}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                      {curSecMeta.words.map((word, idx) => {
                        const letter = String.fromCharCode(65 + idx);
                        const usedNos = wordUsageMap.get(letter) || [];
                        const isPickedByActive =
                          currentActiveNo !== null && sess.answers[String(currentActiveNo)] === letter;
                        return (
                          <button
                            key={letter}
                            type="button"
                            disabled={sess.graded}
                            data-testid={`eng-word-${letter}`}
                            onClick={() => {
                              if (currentActiveNo !== null) {
                                assignAnswer(currentActiveNo, letter, {
                                  autoAdvance: true,
                                  toggleIfSame: false,
                                });
                              }
                            }}
                            className={`flex items-center justify-between gap-1.5 px-2.5 py-2 rounded-xl border text-left text-xs transition-all cursor-pointer ${
                              isPickedByActive
                                ? 'border-accent bg-accent text-accent-fg font-semibold shadow-sm'
                                : usedNos.length > 0
                                  ? 'border-accent/35 bg-accent-soft/45 text-ink hover:border-accent'
                                  : 'border-line bg-canvas text-ink hover:border-accent/60 hover:bg-surface-muted/60'
                            }`}
                          >
                            <span className="truncate flex items-center gap-1.5 min-w-0">
                              <span
                                className={`font-mono font-semibold flex-shrink-0 ${
                                  isPickedByActive ? 'text-accent-fg' : 'text-accent'
                                }`}
                              >
                                {letter}
                              </span>
                              <span className="truncate">{word}</span>
                            </span>
                            {usedNos.length > 0 && (
                              <span
                                data-testid={`eng-word-used-${letter}`}
                                title={bi(`已用于 ${usedNos.map((n) => `Q${n}`).join(', ')}`, `Used in ${usedNos.map((n) => `Q${n}`).join(', ')}`)}
                                className={`px-1.5 py-0.5 rounded-md text-[10px] font-mono tabular-nums flex-shrink-0 ${
                                  isPickedByActive
                                    ? 'bg-white/20 text-accent-fg'
                                    : 'bg-surface border border-line text-ink-muted'
                                }`}
                              >
                                {usedNos.join(',')}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </Card>
                )}
              </div>
            ) : (
              /* Section B (Compact 2-Row Matching Cards) & Section C (Careful Reading) */
              <div className="space-y-2 pb-4">
                {!sess.graded && (
                  <div className="flex items-center justify-between px-1 text-[11px] text-ink-muted">
                    <span>
                      {bi('键盘快捷键：按选项字母直接作答，方向键 / Tab 切题', 'Keyboard: press option letter to answer, Arrows/Tab to navigate')}
                    </span>
                  </div>
                )}
                {secQs.map((q) => {
                  const picked = sess.answers[String(q.no)] || '';
                  const keyAns = (keyMap[String(q.no)] || '').toUpperCase();
                  const letterOnly = q.o.length > 4 && q.o.every((x) => x.length <= 2);
                  const isCur = currentActiveNo === q.no;
                  const flagged = flaggedNos.has(q.no);

                  return (
                    <Card
                      key={q.no}
                      padding={letterOnly ? 'sm' : 'md'}
                      data-eng-qcard={q.no}
                      data-testid={`eng-qcard-${q.no}`}
                      onClick={() => setActiveQNo(q.no)}
                      className={`transition-all ${letterOnly ? 'space-y-2' : 'space-y-2.5'} ${
                        isCur && !sess.graded ? 'border-accent ring-1 ring-accent/35' : ''
                      }`}
                    >
                      {/* Row 1: Q Number + Compact Stem + Flag Toggle */}
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2 min-w-0 flex-1">
                          <span className="mt-0.5 px-1.5 py-0.5 rounded-md bg-surface-muted text-ink font-mono font-semibold text-[11px] flex-shrink-0 tabular-nums">
                            Q{q.no}
                          </span>
                          <div
                            className={`text-ink leading-snug ${
                              letterOnly ? 'text-[13px] font-medium' : 'text-[13.5px] font-semibold'
                            }`}
                          >
                            {q.stem}
                          </div>
                        </div>
                        {!sess.graded && (
                          <button
                            type="button"
                            data-testid={`eng-flag-${q.no}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleFlag(q.no);
                            }}
                            title={flagged ? bi('取消待定标记', 'Remove flag') : bi('标记为待定', 'Flag as unsure')}
                            className={`px-1.5 py-0.5 rounded-lg text-[11px] inline-flex items-center gap-1 flex-shrink-0 transition-colors cursor-pointer ${
                              flagged
                                ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 font-medium'
                                : 'text-ink-muted hover:text-ink hover:bg-surface-muted'
                            }`}
                          >
                            <Flag className={`w-3 h-3 ${flagged ? 'fill-current' : ''}`} />
                            <span className="hidden sm:inline">{bi('待定', 'Flag')}</span>
                          </button>
                        )}
                      </div>

                      {/* Row 2: Compact Letter Row (Section B) OR Standard Options (Section C) */}
                      <div className={letterOnly ? 'flex flex-wrap items-center gap-1' : 'space-y-1.5'}>
                        {q.o.map((opt, idx) => {
                          const letter = String.fromCharCode(65 + idx);
                          const sel = picked === letter;
                          let cls = 'border-line bg-canvas text-ink hover:border-accent/60 hover:bg-surface-muted/60';
                          if (sess.graded && keyAns) {
                            if (letter === keyAns) {
                              cls = 'border-emerald-500 bg-emerald-500 text-white font-bold';
                            } else if (sel) {
                              cls = 'border-red-500 bg-red-500/15 text-red-700 dark:text-red-300 font-semibold';
                            }
                          } else if (sel) {
                            // Unmistakable high-contrast solid accent selection state!
                            cls = 'border-accent bg-accent text-accent-fg font-bold shadow-sm';
                          }

                          return (
                            <button
                              key={letter}
                              type="button"
                              disabled={sess.graded}
                              data-testid={`eng-opt-${q.no}-${letter}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                setActiveQNo(q.no);
                                assignAnswer(q.no, letter, {
                                  autoAdvance: false,
                                  toggleIfSame: true,
                                });
                              }}
                              className={`${
                                letterOnly
                                  ? 'h-7 min-w-[28px] px-2 rounded-lg border text-xs font-mono inline-flex items-center justify-center'
                                  : 'w-full text-left px-3 py-2 rounded-xl border text-xs flex items-start gap-2'
                              } transition-all cursor-pointer ${cls}`}
                            >
                              <span className="font-mono font-semibold">{letter}</span>
                              {opt !== letter && <span>{opt}</span>}
                            </button>
                          );
                        })}
                      </div>

                      {sess.graded && keyAns && picked !== keyAns && (
                        <div className="flex items-center justify-between text-xs text-emerald-700 dark:text-emerald-400">
                          <span>
                            {bi('正确答案：', 'Answer: ')}
                            <b>{keyAns}</b>
                          </span>
                          {letterOnly && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                flashParagraph(keyAns);
                              }}
                              className="text-accent hover:underline cursor-pointer"
                            >
                              {bi(`定位段落 ${keyAns}`, `Jump to ${keyAns}`)}
                            </button>
                          )}
                        </div>
                      )}
                    </Card>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Mobile Passage Drawer */}
        {curPsg && psgMobileOpen && (
          <div className="fixed inset-0 z-50 md:hidden flex flex-col bg-surface">
            <div className="px-4 py-3 border-b border-line flex items-center justify-between">
              <span className="text-sm font-semibold text-ink">{bi('文章 Passage', 'Passage')}</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => changeFontSize(-1)}
                  className="px-2 py-0.5 rounded border border-line text-xs text-ink-muted"
                >
                  A-
                </button>
                <button
                  type="button"
                  onClick={() => changeFontSize(1)}
                  className="px-2 py-0.5 rounded border border-line text-xs text-ink-muted"
                >
                  A+
                </button>
                <button type="button" onClick={() => setPsgMobileOpen(false)} className="p-1 text-ink-muted">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            <div
              className="flex-1 overflow-y-auto p-4 font-serif leading-relaxed whitespace-pre-line text-ink"
              style={{ fontSize: `${psgFont}px` }}
            >
              {renderPassageContent()}
            </div>
          </div>
        )}
      </div>
    );
  }

  // Paper Directory List View
  return (
    <div className="space-y-6 anim-page-in">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-ink">
            {bi('英语历年真题', 'English Past Papers')}
          </h1>
          <p className="text-xs text-ink-muted mt-0.5">
            {bi('独立模考空间，交卷成绩计入今日刷题进度，不混入题库错题本', 'Dedicated mock exams; submitted sets count toward daily progress without mixing into bank mistakes')}
          </p>
        </div>

        <div className="flex items-center gap-4 text-xs text-ink-muted tabular-nums">
          <span>
            {bi('已完成', 'Completed')} <b className="text-ink">{engSummary.done}</b> {bi('套', '')}
          </span>
          {engSummary.avg !== null && (
            <span>
              {bi('平均正确率', 'Avg Accuracy')}{' '}
              <b className="text-emerald-600 dark:text-emerald-400">{engSummary.avg}%</b>
            </span>
          )}
        </div>
      </div>

      {/* Unified Category Tabs */}
      <div className="inline-flex p-1 rounded-xl bg-surface-muted/85 border border-line">
        {CATS.map((c) => (
          <button
            key={c.key}
            type="button"
            onClick={() => setCat(c.key)}
            className={`px-4 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer ${
              cat === c.key ? 'bg-surface text-ink shadow-sm' : 'text-[#52525B] dark:text-[#94A3B8] hover:text-ink'
            }`}
          >
            {bi(c.zh, c.en)}
          </button>
        ))}
      </div>

      {loadingList ? (
        <div className="text-xs text-ink-muted py-12 text-center">{bi('正在加载试卷目录…', 'Loading index…')}</div>
      ) : (
        <div className="space-y-5">
          {groupedPapers.map((g) => (
            <div key={g.year} className="space-y-2">
              <h3 className="text-xs font-semibold text-ink-muted px-1">{g.year}</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {g.items.map((p) => {
                  const eff = effectiveKey(p.id);
                  const keyedCount = Object.keys(eff).length;
                  const prog = data.englishProgressMap.get(p.id);
                  const res = prog?.result as
                    | { selfCheck?: boolean; correct?: number; total?: number }
                    | undefined;
                  const answeredN = prog ? Object.keys(prog.answers || {}).length : 0;
                  const attemptsCount = readPaperAttemptHistory(p.id, prog?.result || null).length;

                  const isDone = Boolean(prog?.graded && res);
                  const isInProgress = !isDone && answeredN > 0;
                  const scorePct =
                    isDone && res && !res.selfCheck && (res.total || 0) > 0
                      ? Math.round(((res.correct || 0) / (res.total || 1)) * 100)
                      : null;

                  return (
                    <Card key={p.id} padding="sm" className="flex items-center justify-between gap-3 card-hover">
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium text-ink line-clamp-2 leading-snug">{p.title}</div>
                        <div className="flex flex-wrap items-center gap-2 mt-1.5">
                          {isDone ? (
                            res?.selfCheck ? (
                              <Badge tone="accent">{bi('已完成（自测）', 'Self-checked')}</Badge>
                            ) : (
                              <Badge tone="success">
                                {bi(`得分 ${res?.correct}/${res?.total} (${scorePct}%)`, `Score ${res?.correct}/${res?.total} (${scorePct}%)`)}
                              </Badge>
                            )
                          ) : isInProgress ? (
                            <Badge tone="warning">
                              {bi(`进行中 ${answeredN}/${p.qCount}`, `In Progress ${answeredN}/${p.qCount}`)}
                            </Badge>
                          ) : (
                            <Badge tone="neutral">{bi('未做', 'Not Started')}</Badge>
                          )}

                          <span className="text-[11px] text-ink-muted tabular-nums">
                            {p.qCount} {bi('题', 'Q')}
                          </span>
                          {!isDone && keyedCount >= p.qCount && (
                            <span className="text-[11px] text-ink-muted">
                              {bi('含标准答案', 'Keyed')}
                            </span>
                          )}
                          {attemptsCount > 1 && (
                            <span className="text-[11px] text-ink-muted tabular-nums">
                              {bi(`已考 ${attemptsCount} 次`, `${attemptsCount} attempts`)}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            const cur = customKeys[p.id] || {};
                            setKeyInputText(
                              Object.keys(cur)
                                .sort((a, b) => Number(a) - Number(b))
                                .map((no) => `${no}. ${cur[no]}`)
                                .join('  '),
                            );
                            setKeyModalPaper(p);
                          }}
                          title={bi('自定义答案速录', 'Custom Answer Key')}
                        >
                          <KeyRound className="w-3.5 h-3.5" />
                        </Button>
                        <Button size="sm" variant="primary" onClick={() => void openPaper(p)}>
                          {isInProgress
                            ? bi('继续', 'Resume')
                            : isDone
                              ? bi('查看', 'Review')
                              : bi('开始', 'Open')}
                        </Button>
                      </div>
                    </Card>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Custom Key Modal */}
      <Modal
        open={Boolean(keyModalPaper)}
        onClose={() => setKeyModalPaper(null)}
        title={bi('答案速录（本地覆盖层）', 'Custom Answer Key')}
        subtitle={keyModalPaper?.title}
        size="sm"
        footer={
          keyModalPaper && (
            <>
              <Button
                size="sm"
                variant="ghost"
                className="text-red-500"
                onClick={() => {
                  const next = { ...customKeys };
                  delete next[keyModalPaper.id];
                  setCustomKeys(next);
                  try {
                    localStorage.setItem(CUSTOM_KEYS_STORAGE, JSON.stringify(next));
                  } catch {
                    // ignore
                  }
                  setKeyModalPaper(null);
                  pushToast(bi('已清除自定义答案', 'Cleared custom keys'), 'info');
                }}
              >
                {bi('清除', 'Clear')}
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  const parsed = parseKeyText(keyInputText);
                  if (!Object.keys(parsed).length) {
                    pushToast(bi('未识别到有效题号与字母（例如 26-30 CADBE 或 26. A）', 'No valid keys recognized'), 'warning');
                    return;
                  }
                  const next = { ...customKeys, [keyModalPaper.id]: parsed };
                  setCustomKeys(next);
                  try {
                    localStorage.setItem(CUSTOM_KEYS_STORAGE, JSON.stringify(next));
                  } catch {
                    // ignore
                  }
                  setKeyModalPaper(null);
                  pushToast(bi(`已保存 ${Object.keys(parsed).length} 条答案`, 'Saved custom keys'), 'success');
                }}
              >
                {bi('保存', 'Save')}
              </Button>
            </>
          )
        }
      >
        <div className="space-y-2">
          <p className="text-xs text-ink-muted">
            {bi('支持 "26-30 CADBE" 与 "26. A" 格式混排。', 'Supports "26-30 CADBE" and "26. A".')}
          </p>
          <textarea
            rows={5}
            value={keyInputText}
            onChange={(e) => setKeyInputText(e.target.value)}
            placeholder="26-30 CADBE&#10;31-35 DACBD"
            className="w-full p-3 rounded-xl bg-canvas border border-line font-mono text-xs text-ink outline-none focus:border-accent"
          />
        </div>
      </Modal>
    </div>
  );
};
