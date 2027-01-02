import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eraser,
  ExternalLink,
  Flag,
  GripHorizontal,
  Highlighter,
  History as HistoryIcon,
  LayoutList,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  Search,
  Send,
  Strikethrough,
  Timer,
  TrendingUp,
  Underline,
  Volume2,
  X,
} from 'lucide-react';
import type { LiveStudySnapshot } from '@/sync/hooks';
import { getSyncEngine } from '@/sync/engine';
import { useAuthStore } from '@/store/useAuthStore';
import { useUiStore } from '@/store/useUiStore';
import { useBi } from '@/i18n/useBi';
import { isEditableEventTarget } from '@/lib/sidebar';
import {
  appendPaperAttemptHistory,
  buildWordUsageMap,
  createEnglishClock,
  extractWordAtClientPoint,
  findNextTargetQuestion,
  formatTimerSeconds,
  getEnglishClockElapsedSec,
  lookupEnglishWord,
  parseParagraphMarker,
  pauseEnglishClock,
  readEnglishFontSize,
  readPaperAttemptHistory,
  readPaperFlags,
  readPaperHighlights,
  resetEnglishClock,
  saveEnglishFontSize,
  savePaperFlags,
  savePaperHighlights,
  speakEnglishWord,
  startEnglishClock,
  type EnglishAttemptRecord,
  type EnglishClockState,
  type EnglishSectionScore,
  type PassageHighlight,
  type WordLookupResult,
} from '@/lib/englishUtils';
import { readNumericSelectMemory, writeSelectMemory } from '@/lib/selectMemory';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { CustomSelect } from '@/components/ui/CustomSelect';
import { ExperimentalMenu } from '@/components/ui/ExperimentalMenu';
import { RollingNumber } from '@/components/ui/RollingNumber';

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
    retryWrongOnly?: boolean;
  } | null;
  curSec: string;
  retryWrongOnly?: boolean;
}

const CATS: Array<{ key: EngCat; zh: string; en: string }> = [
  { key: 'cet4', zh: '四级真题', en: 'CET-4' },
  { key: 'cet6', zh: '六级真题', en: 'CET-6' },
  { key: 'kaoyan', zh: '考研英语', en: 'Graduate' },
];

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

const CLOZE_MONTH_PREFIX_RE = /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+$/i;
const CLOZE_PROSE_PREFIX_RE = /\b(?:about|around|nearly|within|approximately|roughly|over|under|almost|more\s+than|less\s+than|fewer\s+than|up\s+to|as\s+young\s+as|as\s+many\s+as|as\s+much\s+as|aged|ages?|between|some|two|three|four|five|six|seven|eight|nine|ten|by)\s+$/i;
const CLOZE_PROSE_UNIT_RE = /^\s*(?:percent\b|per\s+cent\b|million\b|billion\b|thousand\b|hundred\b|minutes?\b|hours?\b|seconds?\b|days?\b|weeks?\b|months?\b|years?\b|decades?\b|centuries\b|century\b|feet\b|foot\b|inch(?:es)?\b|meters?\b|metres?\b|kilometers?\b|kilometres?\b|miles?\b|pounds?\b|kilograms?\b|degrees?\b|dollars?\b|euros?\b|points?\b|buildings?\b|life\s+sentences?\b)/i;
const CLOZE_EXPLICIT_BEFORE_RE = /(?:\(\s*|_|-)$/;
const CLOZE_EXPLICIT_AFTER_RE = /^(?:\s*\)|_|-)/;
const CLOZE_HARD_UNIT_AFTER_RE = /^\s*(?:%|percent\b|per\s+cent\b)/i;

export function matchClozeBlankOffsets(
  passage: string,
  questionNos: number[],
): Map<number, { start: number; end: number }> {
  const sortedNos = Array.from(new Set(questionNos)).sort((a, b) => a - b);
  if (!passage || sortedNos.length === 0) return new Map();

  const nosSet = new Set(sortedNos);
  const candidatesByNo = new Map<number, Array<{ no: number; start: number; end: number; score: number }>>();
  for (const no of sortedNos) candidatesByNo.set(no, []);

  const re = /(?<![A-Za-z0-9,])(\d+)(?![A-Za-z0-9])(?!\.\d)(?!,\d{3})/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(passage)) !== null) {
    const no = Number.parseInt(m[1], 10);
    if (!nosSet.has(no)) continue;
    const start = m.index;
    const end = start + m[1].length;
    const before = passage.slice(Math.max(0, start - 28), start);
    const after = passage.slice(end, Math.min(passage.length, end + 28));

    if (CLOZE_HARD_UNIT_AFTER_RE.test(after)) continue;
    if (/\d\s*-\s*$/.test(before) || /^\s*-\s*\d/.test(after)) continue;
    if (CLOZE_MONTH_PREFIX_RE.test(before) && /^,\s*\d{4}\b/.test(after)) continue;
    if (before.slice(-1) === '$') continue;

    let score = 0;
    const explicitBlank =
      (/\(\s*$/.test(before) && /^\s*\)/.test(after)) ||
      (/-$/.test(before) && /^-/.test(after)) ||
      before.endsWith('_') ||
      after.startsWith('_') ||
      (CLOZE_EXPLICIT_BEFORE_RE.test(before) && CLOZE_EXPLICIT_AFTER_RE.test(after));
    if (explicitBlank) score += 100;
    else if (/\s{2,}$/.test(before) && /^\s{2,}/.test(after)) score += 25;

    if (CLOZE_PROSE_UNIT_RE.test(after)) score -= 45;
    if (CLOZE_PROSE_PREFIX_RE.test(before)) score -= 20;
    if (CLOZE_MONTH_PREFIX_RE.test(before)) score -= 30;
    if (/^\s*[,.;:?!](?!\s*\d{4}\b)/.test(after)) score += 8;

    candidatesByNo.get(no)?.push({ no, start, end, score });
  }

  interface DpState {
    matched: number;
    score: number;
    lastEnd: number;
    prev: DpState | null;
    picked: { no: number; start: number; end: number; score: number } | null;
  }

  const better = (a: DpState, b: DpState | undefined): boolean => {
    if (!b) return true;
    if (a.matched !== b.matched) return a.matched > b.matched;
    return a.score > b.score;
  };

  let states: DpState[] = [{ matched: 0, score: 0, lastEnd: -1, prev: null, picked: null }];
  for (const no of sortedNos) {
    const list = candidatesByNo.get(no) || [];
    const nextStates: DpState[] = [];
    for (const st of states) {
      nextStates.push({
        matched: st.matched,
        score: st.score,
        lastEnd: st.lastEnd,
        prev: st,
        picked: null,
      });
      for (const c of list) {
        if (c.start >= st.lastEnd) {
          nextStates.push({
            matched: st.matched + 1,
            score: st.score + c.score,
            lastEnd: c.end,
            prev: st,
            picked: c,
          });
        }
      }
    }
    const bestByEnd = new Map<number, DpState>();
    for (const s of nextStates) {
      const ex = bestByEnd.get(s.lastEnd);
      if (better(s, ex)) bestByEnd.set(s.lastEnd, s);
    }
    const ordered = Array.from(bestByEnd.values()).sort((a, b) => a.lastEnd - b.lastEnd);
    const pruned: DpState[] = [];
    for (const s of ordered) {
      let dominated = false;
      for (const p of pruned) {
        if (p.matched > s.matched || (p.matched === s.matched && p.score >= s.score)) {
          dominated = true;
          break;
        }
      }
      if (!dominated) pruned.push(s);
    }
    states = pruned;
  }

  let best = states[0];
  for (const s of states) {
    if (better(s, best)) best = s;
  }

  const out = new Map<number, { start: number; end: number }>();
  let cur: DpState | null = best;
  while (cur) {
    if (cur.picked) out.set(cur.picked.no, { start: cur.picked.start, end: cur.picked.end });
    cur = cur.prev;
  }
  return out;
}

function applyPassageAnnotations(
  text: string,
  highlights: PassageHighlight[],
  keyPrefix: string,
): React.ReactNode {
  if (!highlights.length || !text) return text;
  const bounded = highlights.slice(0, 200);
  const escaped = bounded
    .map((h) => String(h.text || '').trim().slice(0, 300))
    .filter((t) => t.length >= 2)
    .sort((a, b) => b.length - a.length)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!escaped.length) return text;

  const styleByText = new Map<string, 'highlight' | 'underline'>();
  for (const h of bounded) {
    const key = String(h.text || '').trim().slice(0, 300).toLowerCase();
    if (key.length >= 2) styleByText.set(key, h.style);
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
  const userId = useAuthStore((s) => s.user?.id);
  const { confirm, pushToast, sidebarCollapsed, setSidebarCollapsed } = useUiStore();

  const [cat, setCat] = useState<EngCat>('cet4');
  const [builtinKeys, setBuiltinKeys] = useState<Record<string, Record<string, string>> | null>(null);
  const [indexCache, setIndexCache] = useState<Partial<Record<EngCat, PaperMeta[]>>>({});
  const [indexStatus, setIndexStatus] = useState<Partial<Record<EngCat, 'loading' | 'loaded' | 'error'>>>({});
  const [indexRetryTick, setIndexRetryTick] = useState(0);

  const [sess, setSess] = useState<ActiveSession | null>(null);
  const [activeQNo, setActiveQNo] = useState<number | null>(null);
  const [flaggedNos, setFlaggedNos] = useState<Set<number>>(new Set());
  const [showResultReport, setShowResultReport] = useState(false);

  // Reading preferences & helpers
  const [psgFont, setPsgFont] = useState<number>(() => readEnglishFontSize(15));
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false,
  );
  const [mobileSplitPct, setMobileSplitPct] = useState<number>(52);
  const [mobileSplitMode, setMobileSplitMode] = useState<'split' | 'passage' | 'questions'>('split');
  const [mobileQuestionView, setMobileQuestionView] = useState<'single' | 'list'>('single');
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [tapLookupMode, setTapLookupMode] = useState(false);
  const [manualLookupInput, setManualLookupInput] = useState('');
  const [eliminatedOpts, setEliminatedOpts] = useState<Record<string, string[]>>({});
  const [mobileTimerPopover, setMobileTimerPopover] = useState(false);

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
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const navStripRef = useRef<HTMLDivElement | null>(null);
  const swipeTouchRef = useRef<{ x: number; y: number } | null>(null);
  const [passageHasMoreBelow, setPassageHasMoreBelow] = useState(false);
  const [flashedPara, setFlashedPara] = useState<string | null>(null);
  const flashTimerRef = useRef<number | null>(null);
  const lookupReqSeqRef = useRef(0);
  const openPaperSeqRef = useRef(0);
  const openPaperAbortRef = useRef<AbortController | null>(null);
  const submittingRef = useRef(false);
  const keysFetchPromiseRef = useRef<Promise<Record<string, Record<string, string>> | null> | null>(null);
  const prevUserIdRef = useRef<string | undefined>(userId);

  // Close open paper cleanly if account switches in another tab or session
  useEffect(() => {
    if (prevUserIdRef.current !== userId) {
      prevUserIdRef.current = userId;
      lookupReqSeqRef.current += 1;
      openPaperSeqRef.current += 1;
      openPaperAbortRef.current?.abort();
      openPaperAbortRef.current = null;
      setSess(null);
      setShowResultReport(false);
      setWordLookup(null);
      setSelectionPopup(null);
    }
  }, [userId]);

  // Track responsive mobile viewport (< 768px)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 767px)');
    const onChange = () => setIsMobileViewport(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Timer state (monotonic clock independent of sess object identity)
  const [timerMode, setTimerMode] = useState<TimerMode>('off');
  const [timerRunning, setTimerRunning] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const clockRef = useRef<EnglishClockState>(createEnglishClock(0, null));
  const [countdownLimitSec, setCountdownLimitSec] = useState(
    () => readNumericSelectMemory('english_countdown_min', 40, [30, 40, 60, 120]) * 60,
  );
  const [countdownAlerted, setCountdownAlerted] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);

  const syncElapsedFromClock = useCallback(() => {
    const sec = getEnglishClockElapsedSec(clockRef.current, Date.now());
    setElapsedSec((prev) => (prev === sec ? prev : sec));
    return sec;
  }, []);

  const resetTimerClock = useCallback((nextMode: TimerMode, running: boolean) => {
    clockRef.current = resetEnglishClock(running, Date.now());
    setTimerMode(nextMode);
    setTimerRunning(running);
    setElapsedSec(0);
    setCountdownAlerted(false);
  }, []);

  const toggleTimerRunning = useCallback(() => {
    setTimerRunning((prev) => {
      const now = Date.now();
      if (prev) {
        clockRef.current = pauseEnglishClock(clockRef.current, now);
        setElapsedSec(getEnglishClockElapsedSec(clockRef.current, now));
        return false;
      }
      clockRef.current = startEnglishClock(clockRef.current, now);
      return true;
    });
  }, []);

  // Auto-collapse sidebar while taking an exam without mutating persisted localStorage pref
  const prevSidebarCollapsedRef = useRef<boolean | null>(null);
  useEffect(() => {
    const active = Boolean(sess);
    onExamModeChange?.(active);
    if (active) {
      if (prevSidebarCollapsedRef.current === null) {
        prevSidebarCollapsedRef.current = sidebarCollapsed;
      }
      if (!sidebarCollapsed) {
        setSidebarCollapsed(true, { persist: false });
      }
    } else if (prevSidebarCollapsedRef.current !== null) {
      setSidebarCollapsed(prevSidebarCollapsedRef.current, { persist: false });
      prevSidebarCollapsedRef.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(sess)]);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current) {
        window.clearTimeout(flashTimerRef.current);
        flashTimerRef.current = null;
      }
      lookupReqSeqRef.current += 1;
      openPaperSeqRef.current += 1;
      openPaperAbortRef.current?.abort();
      openPaperAbortRef.current = null;
      onExamModeChange?.(false);
      if (prevSidebarCollapsedRef.current !== null) {
        setSidebarCollapsed(prevSidebarCollapsedRef.current, { persist: false });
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

  const hasOpenUngradedSess = Boolean(sess && !sess.graded);

  // Monotonic timer tick — NEVER depends on `sess` object reference so answering never resets the interval
  useEffect(() => {
    if (!hasOpenUngradedSess || timerMode === 'off' || !timerRunning) return;
    if (clockRef.current.runningSince === null) {
      clockRef.current = startEnglishClock(clockRef.current, Date.now());
    }
    syncElapsedFromClock();
    const id = window.setInterval(syncElapsedFromClock, 250);
    return () => window.clearInterval(id);
  }, [hasOpenUngradedSess, timerMode, timerRunning, syncElapsedFromClock]);

  // Countdown reached 0 gentle notice
  useEffect(() => {
    if (timerMode !== 'down' || !timerRunning || countdownAlerted) return;
    if (elapsedSec >= countdownLimitSec) {
      clockRef.current = pauseEnglishClock(clockRef.current, Date.now());
      setCountdownAlerted(true);
      setTimerRunning(false);
      pushToast(bi('倒计时已结束，可以检查并交卷。', 'Countdown finished. Ready to submit.'), 'warning');
    }
  }, [timerMode, timerRunning, countdownAlerted, elapsedSec, countdownLimitSec, bi, pushToast]);

  // Load keys.json via shared retryable promise
  const loadBuiltinKeys = useCallback(
    async (forceRetry = false): Promise<Record<string, Record<string, string>> | null> => {
      if (builtinKeys !== null) return builtinKeys;
      if (!forceRetry && keysFetchPromiseRef.current) {
        return keysFetchPromiseRef.current;
      }
      const p = fetch('/english/keys.json')
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((json: unknown) => {
          if (json && typeof json === 'object') {
            const parsed = json as Record<string, Record<string, string>>;
            setBuiltinKeys(parsed);
            return parsed;
          }
          keysFetchPromiseRef.current = null;
          return null;
        })
        .catch(() => {
          keysFetchPromiseRef.current = null;
          return null;
        });
      keysFetchPromiseRef.current = p;
      return p;
    },
    [builtinKeys],
  );

  useEffect(() => {
    if (builtinKeys !== null) return;
    let cancelled = false;
    void loadBuiltinKeys(false).then((loaded) => {
      if (!cancelled && !loaded) {
        pushToast(bi('内置答案库加载失败，交卷时将自动重试', 'Failed to load answer keys; will retry on submit'), 'warning');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [builtinKeys, loadBuiltinKeys, bi, pushToast]);

  // Load index for selected category (per-category status prevents stuck spinner on fast switch)
  const indexCatCached = Boolean(indexCache[cat]);
  useEffect(() => {
    if (indexCatCached) {
      setIndexStatus((prev) => (prev[cat] === 'loaded' ? prev : { ...prev, [cat]: 'loaded' }));
      return;
    }
    let cancelled = false;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    setIndexStatus((prev) => ({ ...prev, [cat]: 'loading' }));
    void fetch(`/english/index-${cat}.json`, controller ? { signal: controller.signal } : undefined)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((list: PaperMeta[]) => {
        if (!cancelled) {
          setIndexCache((prev) => ({ ...prev, [cat]: Array.isArray(list) ? list : [] }));
          setIndexStatus((prev) => ({ ...prev, [cat]: 'loaded' }));
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err && typeof err === 'object' && 'name' in err && (err as { name: string }).name === 'AbortError') {
          return;
        }
        setIndexStatus((prev) => ({ ...prev, [cat]: 'error' }));
        pushToast(bi('试卷目录加载失败', 'Failed to load paper index'), 'error');
      });
    return () => {
      cancelled = true;
      controller?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cat, indexCatCached, indexRetryTick]);

  const effectiveKey = useCallback(
    (paperId: string): Record<string, string> => builtinKeys?.[paperId] || {},
    [builtinKeys],
  );

  const persistSession = useCallback(
    (nextSess: ActiveSession, skipRemoteSync = false) => {
      setSess(nextSess);
      if (!skipRemoteSync && !nextSess.retryWrongOnly) {
        const expectedUid = userId;
        const engine = getSyncEngine();
        if (!engine || (expectedUid && engine.userId !== expectedUid)) return;
        setLastSavedAt(Date.now());
        void engine.saveEnglishProgress(nextSess.id, {
          answers: nextSess.answers,
          graded: nextSess.graded,
          result: nextSess.result as Record<string, unknown> | null,
        });
      }
    },
    [userId],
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
      el?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    });
  }, []);

  const flashParagraph = useCallback((letter: string) => {
    const upper = letter.toUpperCase();
    setFlashedPara(upper);
    if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => setFlashedPara(null), 1500);
    window.requestAnimationFrame(() => {
      const el = passageScrollRef.current?.querySelector(`[data-eng-para="${upper}"]`) as HTMLElement | null;
      el?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    });
  }, []);

  const scrollToRightQuestion = useCallback((no: number) => {
    window.requestAnimationFrame(() => {
      const el = rightPaneRef.current?.querySelector(`[data-eng-qcard="${no}"]`) as HTMLElement | null;
      el?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    });
  }, []);

  const openPaper = async (meta: PaperMeta) => {
    if (
      !meta.file ||
      meta.file.startsWith('/') ||
      meta.file.includes('..') ||
      !/^[a-zA-Z0-9._/-]+\.json$/.test(meta.file)
    ) {
      pushToast(bi('试卷路径无效', 'Invalid paper path'), 'error');
      return;
    }
    openPaperAbortRef.current?.abort();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    openPaperAbortRef.current = controller;
    const seq = ++openPaperSeqRef.current;

    try {
      const res = await fetch(
        `/english/${meta.file}`,
        controller ? { signal: controller.signal } : undefined,
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw = (await res.json()) as RawPaperJson;
      if (seq !== openPaperSeqRef.current) return;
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
      lookupReqSeqRef.current += 1;
      setActiveQNo(firstQ);
      setFlaggedNos(new Set(readPaperFlags(meta.id, userId)));
      setHighlightsMap(readPaperHighlights(meta.id, userId));
      setShowResultReport(Boolean(saved?.graded && saved?.result));
      setSelectionPopup(null);
      setWordLookup(null);
      setTapLookupMode(false);
      setEliminatedOpts({});
      setMobileSplitMode('split');
      setMobileSplitPct(clozeSecs.includes(firstSec) ? 55 : 50);
      setMobileQuestionView('single');
      setMobileTimerPopover(false);
      resetTimerClock('off', false);
      setLastSavedAt(saved?.updatedAt ?? null);
    } catch (err: unknown) {
      if (
        seq !== openPaperSeqRef.current ||
        (err && typeof err === 'object' && 'name' in err && (err as { name: string }).name === 'AbortError')
      ) {
        return;
      }
      pushToast(bi('试卷加载失败，请重试', 'Failed to open paper'), 'error');
    } finally {
      if (openPaperAbortRef.current === controller) {
        openPaperAbortRef.current = null;
      }
    }
  };

  const toggleFlag = (no: number) => {
    if (!sess) return;
    setFlaggedNos((prev) => {
      const next = new Set(prev);
      if (next.has(no)) next.delete(no);
      else next.add(no);
      savePaperFlags(sess.id, Array.from(next), userId);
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
    if (!sess || sess.graded || showResultReport) return;
    const secQs = sess.questions.filter((q) => q.sec === sess.curSec);
    if (!secQs.length) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableEventTarget(e.target)) return;
      const ui = useUiStore.getState();
      if (
        ui.dialog ||
        document.querySelector('[role="dialog"][aria-modal="true"]') ||
        document.querySelector('[data-select-open="true"]')
      ) {
        return;
      }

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
  }, [sess, showResultReport, activeQNo, selectQuestion, clearBlank, assignAnswer]);

  const handleExitPaper = async () => {
    if (!sess) return;
    const answered = Object.keys(sess.answers).length;
    if (!sess.graded && answered > 0) {
      const ok = await confirm({
        title: bi('退出当前作答', 'Leave Current Paper'),
        message: sess.retryWrongOnly
          ? bi(
              `当前错题重练已作答 ${answered}/${sess.questions.length} 题（重练进度不覆盖原卷成绩）。确定返回真题列表吗？`,
              `${answered}/${sess.questions.length} answered in wrong-only practice (does not overwrite full exam). Leave now?`,
            )
          : bi(
              `当前已作答 ${answered}/${sess.questions.length} 题，进度已自动保存。确定返回真题列表吗？`,
              `${answered}/${sess.questions.length} answered (auto-saved). Return to paper list?`,
            ),
        confirmText: sess.retryWrongOnly ? bi('退出返回', 'Leave') : bi('保存并返回', 'Save & Leave'),
        cancelText: bi('继续作答', 'Keep Practicing'),
      });
      if (!ok) return;
    }
    lookupReqSeqRef.current += 1;
    openPaperSeqRef.current += 1;
    openPaperAbortRef.current?.abort();
    openPaperAbortRef.current = null;
    setSess(null);
    setShowResultReport(false);
    setWordLookup(null);
    setSelectionPopup(null);
  };

  const submitPaper = async () => {
    if (!sess || sess.graded || submittingRef.current) return;
    const snapSess = sess;
    const snapPaperId = snapSess.id;
    const snapSeq = openPaperSeqRef.current;
    const snapUid = userId;
    const answeredNos = new Set(Object.keys(snapSess.answers).map((k) => Number(k)));
    if (answeredNos.size === 0) {
      pushToast(bi('尚未作答任何题目', 'No answers selected'), 'warning');
      return;
    }
    const unansweredNos = snapSess.questions
      .filter((q) => !answeredNos.has(q.no))
      .map((q) => q.no);

    submittingRef.current = true;
    try {
      if (unansweredNos.length > 0) {
        const previewList = unansweredNos
          .slice(0, 12)
          .map((n) => `Q${n}`)
          .join(', ');
        const suffix =
          unansweredNos.length > 12
            ? bi(` 等共 ${unansweredNos.length} 题`, ` (+${unansweredNos.length - 12} more)`)
            : '';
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

      if (openPaperSeqRef.current !== snapSeq || prevUserIdRef.current !== snapUid) return;

      clockRef.current = pauseEnglishClock(clockRef.current, Date.now());
      const finalElapsedSec = getEnglishClockElapsedSec(clockRef.current, Date.now());
      setElapsedSec(finalElapsedSec);
      setTimerRunning(false);
      const resolvedKeys = builtinKeys ?? (await loadBuiltinKeys(true));

      if (openPaperSeqRef.current !== snapSeq || prevUserIdRef.current !== snapUid) return;

      const paperKey = resolvedKeys?.[snapPaperId] || {};
      const keyed = snapSess.questions.filter((q) => paperKey[String(q.no)]);
      const nowTs = Date.now();

      if (!keyed.length) {
        const attemptRec: EnglishAttemptRecord = {
          ts: nowTs,
          correct: 0,
          total: snapSess.questions.length,
          answeredCount: answeredNos.size,
          elapsedSec: timerMode !== 'off' ? finalElapsedSec : undefined,
          selfCheck: true,
        };
        const attempts = snapSess.retryWrongOnly
          ? readPaperAttemptHistory(snapPaperId, snapSess.result as Record<string, unknown> | null, snapUid)
          : appendPaperAttemptHistory(snapPaperId, attemptRec, snapSess.result as Record<string, unknown> | null, snapUid);
        persistSession(
          {
            ...snapSess,
            graded: true,
            result: {
              correct: 0,
              total: snapSess.questions.length,
              selfCheck: true,
              ts: nowTs,
              elapsedSec: attemptRec.elapsedSec,
              attempts,
              ...(snapSess.retryWrongOnly ? { retryWrongOnly: true } : {}),
            },
          },
          Boolean(snapSess.retryWrongOnly),
        );
        setShowResultReport(true);
        pushToast(bi('当前试卷无标准答案，已记录为自测完成', 'Completed in self-check mode'), 'info');
        return;
      }

      let correct = 0;
      const sectionScores: EnglishSectionScore[] = snapSess.secOrder.map((sec) => {
        const secKeyed = keyed.filter((q) => q.sec === sec);
        let secRight = 0;
        for (const q of secKeyed) {
          if ((snapSess.answers[String(q.no)] || '') === (paperKey[String(q.no)] || '').toUpperCase()) {
            secRight++;
            correct++;
          }
        }
        return {
          sec,
          label: snapSess.sections[sec]?.label || sec,
          correct: secRight,
          total: secKeyed.length,
        };
      });

      const attemptRec: EnglishAttemptRecord = {
        ts: nowTs,
        correct,
        total: keyed.length,
        answeredCount: answeredNos.size,
        elapsedSec: timerMode !== 'off' ? finalElapsedSec : undefined,
        partial: keyed.length < snapSess.questions.length,
        sectionScores,
      };

      const attempts = snapSess.retryWrongOnly
        ? readPaperAttemptHistory(snapPaperId, snapSess.result as Record<string, unknown> | null, snapUid)
        : appendPaperAttemptHistory(snapPaperId, attemptRec, snapSess.result as Record<string, unknown> | null, snapUid);

      const result = {
        correct,
        total: keyed.length,
        partial: keyed.length < snapSess.questions.length,
        ts: nowTs,
        elapsedSec: attemptRec.elapsedSec,
        sectionScores,
        attempts,
        ...(snapSess.retryWrongOnly ? { retryWrongOnly: true } : {}),
      };
      persistSession({ ...snapSess, graded: true, result }, Boolean(snapSess.retryWrongOnly));
      setShowResultReport(true);
      pushToast(bi(`判分完成：正确 ${correct}/${keyed.length}`, `Score: ${correct}/${keyed.length}`), 'success');
    } finally {
      submittingRef.current = false;
    }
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
    const historyAttempts = readPaperAttemptHistory(sess.id, sess.result as Record<string, unknown> | null, userId);
    const lastFullAttempt = historyAttempts[historyAttempts.length - 1];

    persistSession({
      ...sess,
      questions: allQs,
      secOrder,
      curSec: firstSec,
      answers: {},
      graded: false,
      retryWrongOnly: false,
      result: lastFullAttempt
        ? {
            correct: lastFullAttempt.correct,
            total: lastFullAttempt.total,
            selfCheck: lastFullAttempt.selfCheck,
            partial: lastFullAttempt.partial,
            ts: lastFullAttempt.ts,
            elapsedSec: lastFullAttempt.elapsedSec,
            sectionScores: lastFullAttempt.sectionScores,
            attempts: historyAttempts,
          }
        : null,
    });
    setActiveQNo(firstQ);
    setShowResultReport(false);
    resetTimerClock(timerMode, timerMode !== 'off' && timerRunning);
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
    resetTimerClock(timerMode, timerMode !== 'off' && timerRunning);
    pushToast(bi(`已进入错题重做模式（共 ${wrongQs.length} 题）`, `Retrying ${wrongQs.length} missed items`), 'info');
  };

  // Reading helper: touch + desktop text selection via document selectionchange (works on iOS/Android/iPad!)
  const inspectPassageSelection = useCallback(() => {
    const sel = window.getSelection?.();
    const text = sel?.toString().trim() || '';
    if (!text || text.length < 2 || text.length > 260) {
      setSelectionPopup(null);
      return;
    }
    const anchor = sel?.anchorNode;
    if (anchor && passageScrollRef.current && !passageScrollRef.current.contains(anchor)) {
      return;
    }
    const isSingleWord = /^[A-Za-z][A-Za-z'-]{1,28}$/.test(text);
    setSelectionPopup({ text, isSingleWord });
  }, []);

  useEffect(() => {
    if (!sess || showResultReport) return;
    let timer: number | null = null;
    const onSelChange = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        inspectPassageSelection();
      }, 180);
    };
    document.addEventListener('selectionchange', onSelChange);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener('selectionchange', onSelChange);
    };
  }, [sess, showResultReport, inspectPassageSelection]);

  const handlePassageMouseUp = () => {
    inspectPassageSelection();
  };

  const handlePassageDoubleClick = () => {
    const sel = window.getSelection?.()?.toString().trim() || '';
    if (/^[A-Za-z][A-Za-z'-]{1,28}$/.test(sel)) {
      void triggerWordLookup(sel);
    }
  };

  const triggerWordLookup = useCallback(async (word: string) => {
    const clean = word.trim();
    if (!clean) return;
    const reqSeq = ++lookupReqSeqRef.current;
    setSelectionPopup(null);
    setManualLookupInput(clean);
    setWordLookup({ word: clean, loading: true, data: null });
    const res = await lookupEnglishWord(clean);
    if (lookupReqSeqRef.current !== reqSeq) return;
    setWordLookup({ word: res.word || clean, loading: false, data: res });
  }, []);

  const handleTapLookupClick = useCallback(
    (e: React.MouseEvent) => {
      if (!tapLookupMode) return;
      // Let explicit blank buttons or interactive controls handle themselves unless normal text
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, a, input')) return;
      const word = extractWordAtClientPoint(e.clientX, e.clientY);
      if (word) {
        e.preventDefault();
        e.stopPropagation();
        void triggerWordLookup(word);
      }
    },
    [tapLookupMode, triggerWordLookup],
  );

  const toggleEliminateOption = (qNo: number, letter: string) => {
    const key = String(qNo);
    setEliminatedOpts((prev) => {
      const list = prev[key] || [];
      const exists = list.includes(letter);
      return {
        ...prev,
        [key]: exists ? list.filter((x) => x !== letter) : [...list, letter],
      };
    });
  };

  // Smooth draggable vertical split handle on mobile (< md)
  const handleSplitPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('button')) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDraggingSplit(true);
    setMobileSplitMode('split');
  };

  const handleSplitPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingSplit || !splitContainerRef.current) return;
    const rect = splitContainerRef.current.getBoundingClientRect();
    if (rect.height <= 0) return;
    const relY = e.clientY - rect.top;
    const pct = Math.max(20, Math.min(78, Math.round((relY / rect.height) * 100)));
    setMobileSplitPct(pct);
  };

  const handleSplitPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingSplit) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    setIsDraggingSplit(false);
  };

  // Auto-scroll active question pill in horizontal navigator
  useEffect(() => {
    if (activeQNo === null || !navStripRef.current) return;
    const btn = navStripRef.current.querySelector(
      `[data-testid="eng-nav-q-${activeQNo}"]`,
    ) as HTMLElement | null;
    btn?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest', inline: 'center' });
  }, [activeQNo, sess?.curSec]);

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
    savePaperHighlights(sess.id, nextMap, userId);
    setSelectionPopup(null);
    window.getSelection?.()?.removeAllRanges();
  };

  const clearSectionAnnotations = () => {
    if (!sess) return;
    const nextMap = { ...highlightsMap };
    delete nextMap[sess.curSec];
    setHighlightsMap(nextMap);
    savePaperHighlights(sess.id, nextMap, userId);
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
      const retrySet = sess.retryWrongOnly ? new Set(sess.questions.map((x) => x.no)) : null;
      const matchedOffsets = matchClozeBlankOffsets(
        psg,
        secQs.map((q) => q.no),
      );
      const orderedHits = Array.from(matchedOffsets.entries())
        .map(([no, range]) => ({ no, ...range }))
        .sort((a, b) => a.start - b.start);

      const parts: React.ReactNode[] = [];
      let last = 0;
      for (const hit of orderedHits) {
        if (hit.start > last) {
          parts.push(applyPassageAnnotations(psg.slice(last, hit.start), curHighlights, `c-${last}`));
        }
        const no = hit.no;
        if (retrySet && !retrySet.has(no)) {
          parts.push(
            <span
              key={`${no}-${hit.start}`}
              data-eng-blank={no}
              aria-disabled="true"
              className="eng-blank-slot opacity-55 cursor-default pointer-events-none"
              title={bi(`Q${no}（本轮无需重做）`, `Q${no} (already correct)`)}
            >
              <span className="font-mono">{no}</span>
            </span>,
          );
          last = hit.end;
          continue;
        }
        const letter = sess.answers[String(no)];
        const qItem = secQs.find((x) => x.no === no);
        const word = letter && qItem ? qItem.o[letter.charCodeAt(0) - 65] || '' : '';
        const target = (keyMap[String(no)] || '').toUpperCase();
        const isCurrent = activeQNo === no;
        const gradeCls = sess.graded && target ? (letter === target ? ' ok' : ' bad') : '';
        const activeCls = isCurrent ? ' active-blank' : '';
        parts.push(
          <button
            key={`${no}-${hit.start}`}
            type="button"
            data-eng-blank={no}
            onClick={() => {
              if (tapLookupMode && word) {
                void triggerWordLookup(word);
                return;
              }
              selectQuestion(no, { scrollPassage: true });
              if (isMobileViewport && mobileSplitMode === 'passage') {
                setMobileSplitMode('split');
              }
            }}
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
        last = hit.end;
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
          const parsed = parseParagraphMarker(para);
          if (parsed) {
            const { badgeText, letter: paraLetter, body } = parsed;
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

    const attemptHistory = readPaperAttemptHistory(sess.id, sess.result as Record<string, unknown> | null, userId);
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
      setMobileSplitMode('split');
      setMobileSplitPct(sess.clozeSecs.includes(targetQ.sec) ? 55 : 50);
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

    // Detect paragraph letters [A]..[O] or A. / A) for Section B quick jump strip
    const paraLetters = curPsg
      ? Array.from(
          new Set(
            curPsg
              .split(/\n{2,}/)
              .map((p) => parseParagraphMarker(p)?.letter || '')
              .filter(Boolean),
          ),
        )
      : [];

    const curSecIndex = sess.secOrder.indexOf(sess.curSec);
    const nextSecKey = curSecIndex >= 0 && curSecIndex + 1 < sess.secOrder.length ? sess.secOrder[curSecIndex + 1] : null;
    const curSecDoneCount = secQs.filter((q) => Boolean(sess.answers[String(q.no)])).length;
    const curSecAllDone = secQs.length > 0 && curSecDoneCount === secQs.length;

    const currentActiveIdx = Math.max(
      0,
      secQs.findIndex((q) => q.no === currentActiveNo),
    );
    const activeQuestionObj = secQs[currentActiveIdx] || secQs[0] || null;

    const goPrevQuestion = () => {
      if (!secQs.length) return;
      const prevIdx = (currentActiveIdx - 1 + secQs.length) % secQs.length;
      selectQuestion(secQs[prevIdx].no);
    };

    const goNextQuestion = () => {
      if (!secQs.length) return;
      const nextIdx = (currentActiveIdx + 1) % secQs.length;
      selectQuestion(secQs[nextIdx].no);
    };

    const switchToSection = (sec: string) => {
      const firstInSec = sess.questions.find((q) => q.sec === sec)?.no ?? null;
      setSess({ ...sess, curSec: sec });
      setActiveQNo(firstInSec);
      setSelectionPopup(null);
      setMobileSplitMode('split');
      setMobileSplitPct(sess.clozeSecs.includes(sec) ? 55 : 50);
    };

    // Main Split-Pane Exam Workspace (100dvh immersive split on mobile + side-by-side on iPad/desktop)
    return (
      <div
        data-testid="eng-exam-workspace"
        className="flex flex-col gap-2 md:gap-3 flex-1 min-h-0 md:h-[calc(100dvh-1.5rem)] overflow-hidden anim-page-in"
      >
        {/* Top Exam Header Bar */}
        <div className="flex-shrink-0 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void handleExitPaper()}
              title={bi('返回真题列表', 'Back to list')}
              data-testid="eng-back-btn"
              className="flex-shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
            </Button>
            <span className="text-xs sm:text-sm font-semibold text-ink truncate">{sess.title}</span>
            {sess.retryWrongOnly && <Badge tone="warning">{bi('错题重做', 'Retry')}</Badge>}
            {lastSavedAt && !sess.graded && (
              <span className="hidden lg:inline text-[11px] text-ink-muted flex-shrink-0">
                {bi('已自动保存', 'Auto-saved')}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 flex-shrink-0">
            {/* Desktop/iPad Full Timer Bar */}
            {!sess.graded && (
              <div
                data-testid="eng-timer-bar"
                className={`hidden md:inline-flex items-center gap-1 px-2 py-1 rounded-xl border text-xs ${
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
                      onClick={() => resetTimerClock('up', true)}
                      className="px-1.5 py-0.5 rounded-md hover:bg-surface-muted text-ink-muted hover:text-ink transition-colors cursor-pointer"
                    >
                      {bi('正计时', 'Stopwatch')}
                    </button>
                    <span className="text-line">|</span>
                    <button
                      type="button"
                      onClick={() => resetTimerClock('down', true)}
                      className="px-1.5 py-0.5 rounded-md hover:bg-surface-muted text-ink-muted hover:text-ink transition-colors cursor-pointer"
                    >
                      {bi(`倒计时 ${Math.round(countdownLimitSec / 60)}分`, `${Math.round(countdownLimitSec / 60)}m Timer`)}
                    </button>
                  </>
                ) : (
                  <>
                    <span className="font-mono font-semibold tabular-nums px-1">{timerDisplay}</span>
                    {timerMode === 'down' && (
                      <CustomSelect
                        size="xs"
                        align="right"
                        ariaLabel={bi('倒计时长', 'Countdown duration')}
                        value={String(Math.round(countdownLimitSec / 60))}
                        onChange={(v) => {
                          writeSelectMemory('english_countdown_min', v);
                          setCountdownLimitSec(Number(v) * 60);
                          resetTimerClock('down', timerRunning);
                        }}
                        triggerClassName="border-none bg-transparent hover:bg-surface-muted px-1.5"
                        options={[
                          { value: '30', label: '30m' },
                          { value: '40', label: '40m' },
                          { value: '60', label: '60m' },
                          { value: '120', label: '120m' },
                        ]}
                      />
                    )}
                    <button
                      type="button"
                      onClick={toggleTimerRunning}
                      title={timerRunning ? bi('暂停', 'Pause') : bi('继续', 'Resume')}
                      className="p-1 rounded hover:bg-surface-muted text-ink-muted hover:text-ink cursor-pointer"
                    >
                      {timerRunning ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => resetTimerClock('off', false)}
                      title={bi('关闭计时', 'Disable timer')}
                      className="p-1 rounded hover:bg-surface-muted text-ink-muted hover:text-ink cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </>
                )}
              </div>
            )}

            {/* Mobile Compact Timer Toggle */}
            {!sess.graded && (
              <button
                type="button"
                onClick={() => setMobileTimerPopover((v) => !v)}
                className={`md:hidden h-8 px-2 rounded-lg border text-xs inline-flex items-center gap-1 cursor-pointer tabular-nums ${
                  timerDanger
                    ? 'border-red-500/50 bg-red-500/10 text-red-700 dark:text-red-300'
                    : timerMode !== 'off'
                      ? 'border-accent/40 bg-accent-soft text-accent font-mono font-semibold'
                      : 'border-line bg-surface text-ink-muted'
                }`}
                title={bi('计时器', 'Timer')}
              >
                <Timer className="w-3.5 h-3.5" />
                {timerMode !== 'off' && <span>{timerDisplay}</span>}
              </button>
            )}

            <span className="text-[11px] sm:text-xs text-ink-muted tabular-nums inline-flex items-baseline gap-0.5">
              <span className="hidden sm:inline">{bi('已答 ', '')}</span>
              <RollingNumber value={answeredTotal} speed="fast" />
              <span>/</span>
              <RollingNumber value={sess.questions.length} />
            </span>

            {sess.graded ? (
              <>
                <Button size="sm" variant="primary" onClick={() => setShowResultReport(true)}>
                  {bi('成绩', 'Report')}
                </Button>
                {wrongCountInPaper > 0 && (
                  <Button size="sm" variant="outline" onClick={startRedoWrongOnly} className="hidden sm:inline-flex">
                    {bi(`重做错题 (${wrongCountInPaper})`, `Retry (${wrongCountInPaper})`)}
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={() => void redoPaper()}>
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{bi('重做', 'Reset')}</span>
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

        {/* Mobile Expandable Timer Controls */}
        {!sess.graded && mobileTimerPopover && (
          <div className="md:hidden flex-shrink-0 px-2.5 py-1.5 rounded-xl bg-surface border border-line flex flex-wrap items-center justify-between gap-2 text-xs anim-slide-down">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  resetTimerClock('up', true);
                  setMobileTimerPopover(false);
                }}
                className={`px-2 py-1 rounded-lg border text-xs ${
                  timerMode === 'up' ? 'border-accent bg-accent-soft text-accent font-medium' : 'border-line bg-canvas text-ink'
                }`}
              >
                {bi('正计时', 'Stopwatch')}
              </button>
              <button
                type="button"
                onClick={() => {
                  resetTimerClock('down', true);
                  setMobileTimerPopover(false);
                }}
                className={`px-2 py-1 rounded-lg border text-xs ${
                  timerMode === 'down' ? 'border-accent bg-accent-soft text-accent font-medium' : 'border-line bg-canvas text-ink'
                }`}
              >
                {bi(`倒计时 ${Math.round(countdownLimitSec / 60)}分`, `${Math.round(countdownLimitSec / 60)}m`)}
              </button>
              {timerMode === 'down' && (
                <CustomSelect
                  size="xs"
                  ariaLabel={bi('倒计时长', 'Countdown duration')}
                  value={String(Math.round(countdownLimitSec / 60))}
                  onChange={(v) => {
                    writeSelectMemory('english_countdown_min', v);
                    setCountdownLimitSec(Number(v) * 60);
                    resetTimerClock('down', timerRunning);
                  }}
                  options={[
                    { value: '30', label: '30m' },
                    { value: '40', label: '40m' },
                    { value: '60', label: '60m' },
                    { value: '120', label: '120m' },
                  ]}
                />
              )}
            </div>
            {timerMode !== 'off' && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={toggleTimerRunning}
                  className="px-2 py-1 rounded-lg border border-line bg-canvas text-ink inline-flex items-center gap-1"
                >
                  {timerRunning ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                  {timerRunning ? bi('暂停', 'Pause') : bi('继续', 'Resume')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    resetTimerClock('off', false);
                    setMobileTimerPopover(false);
                  }}
                  className="px-2 py-1 rounded-lg border border-line bg-canvas text-ink-muted"
                >
                  {bi('关闭', 'Off')}
                </button>
              </div>
            )}
          </div>
        )}

        {/* Section Tabs + Desktop/iPad Padded Question Navigator (p-1 fixes ring clipping!) */}
        <div className="flex-shrink-0 flex flex-wrap items-center justify-between gap-2">
          <div
            data-testid="eng-section-tabs"
            className="w-full md:w-auto inline-flex flex-nowrap md:flex-wrap items-center gap-1 overflow-x-auto max-w-full custom-scroll p-1 rounded-xl bg-surface-muted/85 border border-line"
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
                  onClick={() => switchToSection(sec)}
                  className={`px-2.5 sm:px-3 py-1 sm:py-1.5 rounded-lg text-[11px] sm:text-xs font-medium transition-all inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap flex-shrink-0 ${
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

          {/* Desktop/iPad Question Number Navigator Strip (overflow-visible + p-1.5 prevents ring/border clipping) */}
          <div
            ref={navStripRef}
            data-testid="eng-q-navigator"
            className="hidden md:flex flex-wrap items-center gap-1.5 max-w-full p-1.5 overflow-visible"
            aria-label={bi('题号导航条', 'Question navigator')}
          >
            {secQs.map((q) => {
              const ans = sess.answers[String(q.no)];
              const target = (keyMap[String(q.no)] || '').toUpperCase();
              const flagged = flaggedNos.has(q.no);
              const isCur = currentActiveNo === q.no;

              let cls = isCur
                ? 'bg-canvas border-accent text-ink font-bold'
                : 'bg-canvas border-line text-ink-muted hover:text-ink hover:border-accent/50';
              if (sess.graded && target) {
                cls =
                  ans === target
                    ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-700 dark:text-emerald-300'
                    : 'bg-red-500/15 border-red-500/50 text-red-700 dark:text-red-300';
              } else if (flagged) {
                cls = 'bg-amber-500/15 border-amber-500/60 text-amber-700 dark:text-amber-300 font-semibold';
              } else if (ans) {
                cls = isCur
                  ? 'bg-accent-soft border-accent text-accent font-bold'
                  : 'bg-accent-soft border-accent/40 text-accent font-semibold';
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
                  className={`relative h-7 min-w-[30px] px-2 rounded-lg border text-[11px] font-mono tabular-nums transition-all cursor-pointer flex-shrink-0 ${cls} ${
                    isCur ? 'ring-2 ring-accent/40 shadow-sm' : ''
                  }`}
                >
                  {q.no}
                </button>
              );
            })}
          </div>
        </div>

        {/* Floating Dictionary Overlay Card (Floating sheet on Mobile so split-pane never collapses; inline on Desktop) */}
        {wordLookup && (
          <div
            data-testid="eng-word-lookup-card"
            className="fixed inset-x-2 bottom-[calc(0.5rem+env(safe-area-inset-bottom))] z-50 md:static md:inset-auto md:z-auto flex-shrink-0 p-3 rounded-2xl ios-glass-bar border border-accent/35 shadow-2xl md:shadow-none space-y-2 text-xs anim-slide-down max-h-[42dvh] md:max-h-56 overflow-y-auto overscroll-contain custom-scroll"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-sm font-bold text-ink truncate">
                  {wordLookup.word.trim() || bi('手动查词', 'Manual Word Lookup')}
                </span>
                {wordLookup.data?.matchedLemma && (
                  <span className="text-[11px] text-ink-muted">
                    ({wordLookup.data.matchedLemma})
                  </span>
                )}
                {wordLookup.data?.phonetic && (
                  <span className="font-mono text-ink-muted text-[11px]">{wordLookup.data.phonetic}</span>
                )}
                {wordLookup.word.trim() && (
                  <button
                    type="button"
                    onClick={() => speakEnglishWord(wordLookup.word, wordLookup.data?.audioUrl)}
                    title={bi('朗读发音', 'Pronounce')}
                    aria-label={bi('朗读发音', 'Pronounce')}
                    className="p-1 rounded-lg bg-accent-soft text-accent hover:bg-accent hover:text-accent-fg transition-colors cursor-pointer flex-shrink-0"
                  >
                    <Volume2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2 flex-shrink-0">
                {wordLookup.word.trim() && (
                  <>
                    <a
                      href={`https://dict.youdao.com/result?word=${encodeURIComponent(wordLookup.word)}&lang=en`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-0.5 text-accent hover:underline font-medium"
                    >
                      {bi('有道', 'Youdao')}
                      <ExternalLink className="w-3 h-3" />
                    </a>
                    <a
                      href={`https://www.collinsdictionary.com/dictionary/english/${encodeURIComponent(wordLookup.word)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-0.5 text-ink-muted hover:text-ink hover:underline"
                    >
                      Collins
                      <ExternalLink className="w-3 h-3" />
                    </a>
                    <a
                      href={`https://dictionary.cambridge.org/dictionary/english-chinese-simplified/${encodeURIComponent(wordLookup.word)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="hidden sm:inline-flex items-center gap-0.5 text-ink-muted hover:text-ink hover:underline"
                    >
                      {bi('剑桥', 'Cambridge')}
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => {
                    lookupReqSeqRef.current += 1;
                    setWordLookup(null);
                  }}
                  className="p-1 rounded-md text-ink-muted hover:text-ink hover:bg-surface-muted cursor-pointer"
                  aria-label="Close lookup"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {!wordLookup.word.trim() ? (
              <div className="text-ink-muted">
                {bi('在下方输入英文单词或短语后点击查词即可获取中英释义。', 'Enter an English word or phrase below to look up its definition.')}
              </div>
            ) : wordLookup.loading ? (
              <div className="text-ink-muted">{bi('正在查询中英释义…', 'Looking up definition…')}</div>
            ) : (
              <div className="space-y-1.5">
                {wordLookup.data?.zhMeaning && (
                  <div className="px-2.5 py-1.5 rounded-lg bg-accent-soft/65 text-ink font-medium text-[13px]">
                    {wordLookup.data.zhMeaning}
                  </div>
                )}
                {wordLookup.data && wordLookup.data.meanings.length > 0 ? (
                  <div className="space-y-1">
                    {wordLookup.data.meanings.map((m, i) => (
                      <div key={i} className="leading-relaxed text-ink/90">
                        {m.partOfSpeech && (
                          <span className="italic text-accent mr-1.5">{m.partOfSpeech}</span>
                        )}
                        <span>{m.definition}</span>
                      </div>
                    ))}
                  </div>
                ) : !wordLookup.data?.zhMeaning ? (
                  <div className="text-ink-muted">
                    {bi('未能拉取在线释义，可点击上方有道或 Collins 查看完整词条。', 'Entry unavailable offline; use Youdao or Collins above.')}
                  </div>
                ) : null}
              </div>
            )}

            {/* Quick Manual Lookup Bar inside Dictionary Card */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (manualLookupInput.trim()) void triggerWordLookup(manualLookupInput.trim());
              }}
              className="flex items-center gap-1.5 pt-1 border-t border-line/60"
            >
              <input
                type="text"
                value={manualLookupInput}
                onChange={(e) => setManualLookupInput(e.target.value)}
                placeholder={bi('输入其他英文单词或短语直接查词…', 'Type another word or phrase…')}
                className="flex-1 min-w-0 h-9 sm:h-7 px-2.5 rounded-lg bg-canvas border border-line text-base sm:text-xs text-ink outline-none focus:border-accent"
              />
              <button
                type="submit"
                className="h-9 sm:h-7 px-3 sm:px-2.5 rounded-lg bg-accent text-accent-fg text-xs font-medium cursor-pointer flex-shrink-0 whitespace-nowrap"
              >
                {bi('查词', 'Search')}
              </button>
            </form>
          </div>
        )}

        {/* Tap-to-Lookup Active Hint Banner */}
        {tapLookupMode && (
          <div
            data-testid="eng-tap-lookup-banner"
            className="flex-shrink-0 px-3 py-1.5 rounded-xl bg-accent-soft border border-accent/35 text-accent text-xs flex items-center justify-between gap-2 anim-slide-down"
          >
            <span className="truncate font-medium">
              {bi('点词查词已开启：轻点文章、题目或词库中任意英文单词即可查词', 'Tap Lookup ON: tap any English word to look it up')}
            </span>
            <div className="flex items-center gap-1.5 flex-shrink-0">
              <button
                type="button"
                onClick={() => {
                  lookupReqSeqRef.current += 1;
                  setWordLookup({ word: '', loading: false, data: null });
                }}
                className="px-2 py-0.5 rounded-md bg-surface border border-accent/30 text-accent text-[11px] font-medium cursor-pointer"
              >
                {bi('手动输入', 'Type')}
              </button>
              <button
                type="button"
                onClick={() => setTapLookupMode(false)}
                className="px-2 py-0.5 rounded-md bg-accent text-accent-fg text-[11px] font-medium cursor-pointer"
              >
                {bi('退出', 'Done')}
              </button>
            </div>
          </div>
        )}

        {/* Split-Pane Workspace: Mobile = Vertical Draggable Split, iPad/Desktop = Side-by-Side 12-Col */}
        <div
          ref={splitContainerRef}
          className={`flex-1 min-h-0 flex flex-col ${
            curPsg ? 'md:grid md:grid-cols-12 md:gap-4' : ''
          }`}
        >
          {/* Passage Pane (Top on Mobile, Left on iPad/Desktop) */}
          {curPsg && (
            <Card
              padding="none"
              style={
                isMobileViewport
                  ? {
                      height:
                        mobileSplitMode === 'passage'
                          ? 'calc(100% - 36px)'
                          : mobileSplitMode === 'questions'
                            ? '0px'
                            : `${mobileSplitPct}%`,
                    }
                  : undefined
              }
              className={`flex flex-col md:col-span-6 md:h-full min-h-0 relative overflow-hidden ${
                isMobileViewport && mobileSplitMode === 'questions'
                  ? 'border-0 opacity-0 pointer-events-none'
                  : 'p-2.5 sm:p-3.5 md:p-4'
              } ${isDraggingSplit ? '' : 'transition-[height] duration-150 ease-out'}`}
            >
              <div className="flex-shrink-0 flex items-center justify-between gap-2 pb-2 mb-2 border-b border-line">
                <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
                  <span className="text-xs font-semibold text-ink-muted flex-shrink-0">
                    {bi('文章', 'Passage')}
                  </span>
                  <button
                    type="button"
                    data-testid="eng-tap-lookup-toggle"
                    onClick={() => setTapLookupMode((v) => !v)}
                    title={bi('开启点词查词模式（轻点任意英文单词查释义）', 'Toggle Tap-to-Lookup mode')}
                    className={`h-7 px-2 rounded-lg border text-[11px] font-medium inline-flex items-center gap-1 transition-colors cursor-pointer flex-shrink-0 ${
                      tapLookupMode
                        ? 'border-accent bg-accent text-accent-fg shadow-xs'
                        : 'border-line bg-canvas text-ink-muted hover:text-ink hover:border-accent/50'
                    }`}
                  >
                    <Search className="w-3 h-3" />
                    <span>{tapLookupMode ? bi('查词中', 'Lookup ON') : bi('点词查词', 'Lookup')}</span>
                  </button>
                  <span className="text-[11px] text-ink-muted hidden xl:inline truncate">
                    {bi('划词可高亮/下划线，双击或点查词看中英释义', 'Select to highlight, double-click or Tap Lookup for dictionary')}
                  </span>
                </div>
                <div className="flex items-center gap-1 flex-shrink-0">
                  {curSecHighlightsCount > 0 && (
                    <button
                      type="button"
                      onClick={clearSectionAnnotations}
                      title={bi('清除本篇划线标注', 'Clear annotations')}
                      className="h-7 px-2 rounded-lg border border-line text-[11px] text-ink-muted hover:text-ink inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Eraser className="w-3 h-3" />
                      <span className="hidden sm:inline">{bi('清标注', 'Clear')}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="eng-font-dec"
                    onClick={() => changeFontSize(-1)}
                    title={bi('缩小字号（自动记忆）', 'Decrease font size')}
                    className="h-7 px-2 rounded-lg border border-line text-xs text-ink-muted hover:text-ink cursor-pointer"
                  >
                    A-
                  </button>
                  <span className="text-[11px] text-ink-muted tabular-nums w-5 text-center">{psgFont}</span>
                  <button
                    type="button"
                    data-testid="eng-font-inc"
                    onClick={() => changeFontSize(1)}
                    title={bi('放大字号（自动记忆）', 'Increase font size')}
                    className="h-7 px-2 rounded-lg border border-line text-xs text-ink-muted hover:text-ink cursor-pointer"
                  >
                    A+
                  </button>
                </div>
              </div>

              {/* Section B Paragraph Quick-Jump Bar */}
              {!isCloze && paraLetters.length >= 4 && (
                <div className="flex-shrink-0 flex items-center gap-1 overflow-x-auto pb-1.5 mb-1.5 border-b border-line/60 custom-scroll">
                  <span className="text-[10px] text-ink-muted flex-shrink-0 mr-0.5">
                    {bi('定位段', 'Para')}
                  </span>
                  {paraLetters.map((ltr) => (
                    <button
                      key={ltr}
                      type="button"
                      onClick={() => flashParagraph(ltr)}
                      className={`h-6 min-w-[24px] px-1.5 rounded-md border text-[11px] font-mono font-medium transition-colors cursor-pointer flex-shrink-0 ${
                        flashedPara === ltr
                          ? 'border-accent bg-accent text-accent-fg'
                          : 'border-line bg-canvas text-ink-muted hover:text-ink hover:border-accent/50'
                      }`}
                    >
                      {ltr}
                    </button>
                  ))}
                </div>
              )}

              {/* Selection Floating Bar (Highlight / Underline / Dictionary - works on touch via selectionchange!) */}
              {selectionPopup && (
                <div
                  data-testid="eng-selection-toolbar"
                  className="flex-shrink-0 mb-2 px-2.5 py-1.5 rounded-xl bg-canvas border border-accent/35 flex flex-wrap items-center justify-between gap-2 text-xs anim-slide-down"
                >
                  <span className="truncate max-w-[140px] sm:max-w-[180px] text-ink-muted">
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
                    <button
                      type="button"
                      onClick={() => void triggerWordLookup(selectionPopup.text)}
                      className="px-2 py-1 rounded-lg border border-line bg-surface text-ink hover:border-accent inline-flex items-center gap-1 font-medium cursor-pointer"
                    >
                      <Search className="w-3 h-3" />
                      {selectionPopup.isSingleWord ? bi('查词', 'Define') : bi('翻译', 'Translate')}
                    </button>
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

              {/* Passage Body (Internal Scroll + Tap-to-Lookup) */}
              <div className="relative flex-1 min-h-0">
                <div
                  ref={passageScrollRef}
                  onScroll={updatePassageOverflow}
                  onMouseUp={handlePassageMouseUp}
                  onDoubleClick={handlePassageDoubleClick}
                  onClick={handleTapLookupClick}
                  className={`h-full overflow-y-auto custom-scroll font-serif leading-relaxed whitespace-pre-line text-ink pr-1.5 sm:pr-2 pb-8 ${
                    tapLookupMode ? 'cursor-help' : ''
                  }`}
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
          )}

          {/* Mobile Draggable Split Divider Handle (Vertical Resize + Quick Snap Presets!) */}
          {curPsg && isMobileViewport && (
            <div
              data-testid="eng-mobile-split-handle"
              onPointerDown={handleSplitPointerDown}
              onPointerMove={handleSplitPointerMove}
              onPointerUp={handleSplitPointerUp}
              onPointerCancel={handleSplitPointerUp}
              className="md:hidden flex-shrink-0 h-9 my-0.5 px-2.5 rounded-xl bg-surface-muted/90 border border-line flex items-center justify-between gap-2 touch-none select-none cursor-row-resize"
            >
              <span className="text-[11px] font-semibold text-ink-muted tabular-nums truncate">
                {currentActiveNo !== null
                  ? isCloze
                    ? bi(`当前空位 Q${currentActiveNo}`, `Blank Q${currentActiveNo}`)
                    : bi(`Q${currentActiveNo} (${currentActiveIdx + 1}/${secQs.length})`, `Q${currentActiveNo} (${currentActiveIdx + 1}/${secQs.length})`)
                  : bi('拖动调节分屏', 'Drag to resize')}
              </span>
              <span className="inline-flex items-center gap-1 text-ink-muted" aria-hidden="true">
                <GripHorizontal className="w-4 h-4" />
              </span>
              <div className="flex items-center gap-1 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => setMobileSplitMode((m) => (m === 'passage' ? 'split' : 'passage'))}
                  title={mobileSplitMode === 'passage' ? bi('恢复分屏', 'Split view') : bi('全屏看文章', 'Full passage')}
                  className={`h-6 px-2 rounded-md text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer ${
                    mobileSplitMode === 'passage'
                      ? 'bg-accent text-accent-fg'
                      : 'bg-surface border border-line text-ink-muted'
                  }`}
                >
                  {mobileSplitMode === 'passage' ? <Minimize2 className="w-3 h-3" /> : <BookOpen className="w-3 h-3" />}
                  <span>{mobileSplitMode === 'passage' ? bi('分屏', 'Split') : bi('全文', 'Read')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMobileSplitMode((m) => (m === 'questions' ? 'split' : 'questions'))}
                  title={mobileSplitMode === 'questions' ? bi('恢复分屏', 'Split view') : bi('展开答题区', 'Expand questions')}
                  className={`h-6 px-2 rounded-md text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer ${
                    mobileSplitMode === 'questions'
                      ? 'bg-accent text-accent-fg'
                      : 'bg-surface border border-line text-ink-muted'
                  }`}
                >
                  {mobileSplitMode === 'questions' ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
                  <span>{mobileSplitMode === 'questions' ? bi('分屏', 'Split') : bi('答题', 'Quiz')}</span>
                </button>
              </div>
            </div>
          )}

          {/* Bottom Pane on Mobile / Right Pane on iPad & Desktop */}
          <div
            ref={rightPaneRef}
            className={`${
              curPsg
                ? `${
                    isMobileViewport && mobileSplitMode === 'passage' ? 'hidden' : 'flex'
                  } md:flex md:col-span-6`
                : 'flex'
            } flex-1 md:flex-none flex-col md:h-full min-h-0 overflow-hidden md:overflow-y-auto custom-scroll md:pr-1 pb-[env(safe-area-inset-bottom)] md:pb-0`}
          >
            {isCloze ? (
              isMobileViewport ? (
                /* Mobile Cloze Dock: Live Blank Switcher + Mini Q26-Q35 Strip + 3-Col Word Bank directly under Passage! */
                <Card
                  padding="none"
                  className="flex-1 min-h-0 flex flex-col overflow-hidden p-2.5 gap-2"
                  data-testid="eng-mobile-cloze-dock"
                >
                  {/* Active Blank Controls */}
                  {activeQuestionObj && (() => {
                    const q = activeQuestionObj;
                    const letter = sess.answers[String(q.no)] || '';
                    const keyAns = (keyMap[String(q.no)] || '').toUpperCase();
                    const word = letter ? q.o[letter.charCodeAt(0) - 65] || '' : '';
                    const flagged = flaggedNos.has(q.no);
                    return (
                      <div className="flex-shrink-0 flex items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1 min-w-0 flex-1">
                          <button
                            type="button"
                            onClick={goPrevQuestion}
                            aria-label={bi('上一空', 'Previous blank')}
                            className="w-7 h-7 rounded-lg border border-line bg-canvas text-ink-muted hover:text-ink inline-flex items-center justify-center flex-shrink-0 cursor-pointer"
                          >
                            <ChevronLeft className="w-4 h-4" />
                          </button>
                          <div className="min-w-0 flex-1 px-2 py-1 rounded-lg bg-accent-soft/60 border border-accent/30 flex items-center justify-between gap-1.5 text-xs">
                            <span className="font-mono font-bold text-accent flex-shrink-0">Q{q.no}</span>
                            <span className="truncate font-medium text-ink">
                              {letter
                                ? `${letter}. ${word}`
                                : curSecMeta.words && curSecMeta.words.length > 0
                                  ? bi('点下方单词填入', 'Tap a word below')
                                  : bi('选择下方选项', 'Tap an option below')}
                            </span>
                            {sess.graded && keyAns && letter !== keyAns && (
                              <span className="font-mono font-bold text-emerald-700 dark:text-emerald-400 flex-shrink-0">
                                {bi('解', 'Key')} {keyAns}
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={goNextQuestion}
                            aria-label={bi('下一空', 'Next blank')}
                            className="w-7 h-7 rounded-lg border border-line bg-canvas text-ink-muted hover:text-ink inline-flex items-center justify-center flex-shrink-0 cursor-pointer"
                          >
                            <ChevronRight className="w-4 h-4" />
                          </button>
                        </div>
                        {!sess.graded && (
                          <div className="flex items-center gap-1 flex-shrink-0">
                            {letter && (
                              <button
                                type="button"
                                onClick={() => clearBlank(q.no)}
                                title={bi('清空此空', 'Clear blank')}
                                className="h-7 px-2 rounded-lg border border-line bg-canvas text-[11px] text-ink-muted hover:text-ink cursor-pointer"
                              >
                                {bi('清空', 'Clear')}
                              </button>
                            )}
                            <button
                              type="button"
                              data-testid={`eng-flag-${q.no}`}
                              onClick={() => toggleFlag(q.no)}
                              title={flagged ? bi('取消待定', 'Unflag') : bi('标记待定', 'Flag')}
                              className={`w-7 h-7 rounded-lg border inline-flex items-center justify-center cursor-pointer ${
                                flagged
                                  ? 'border-amber-500/50 bg-amber-500/15 text-amber-600 dark:text-amber-400'
                                  : 'border-line bg-canvas text-ink-muted'
                              }`}
                            >
                              <Flag className={`w-3.5 h-3.5 ${flagged ? 'fill-current' : ''}`} />
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {/* Mini Horizontal Q26-Q35 Blank Strip (p-1 prevents ring clipping!) */}
                  <div
                    data-testid="eng-cloze-qgrid"
                    className="flex-shrink-0 flex items-center gap-1 overflow-x-auto p-1 -m-1 custom-scroll"
                  >
                    {secQs.map((q) => {
                      const letter = sess.answers[String(q.no)] || '';
                      const keyAns = (keyMap[String(q.no)] || '').toUpperCase();
                      const isCur = currentActiveNo === q.no;
                      const flagged = flaggedNos.has(q.no);

                      let pillCls = 'border-line bg-canvas text-ink-muted';
                      if (sess.graded && keyAns) {
                        pillCls =
                          letter === keyAns
                            ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : 'border-red-500/50 bg-red-500/15 text-red-700 dark:text-red-300';
                      } else if (flagged) {
                        pillCls = 'border-amber-500/60 bg-amber-500/15 text-amber-700 dark:text-amber-300 font-semibold';
                      } else if (letter) {
                        pillCls = 'border-accent/40 bg-accent-soft text-accent font-semibold';
                      }

                      return (
                        <button
                          key={q.no}
                          type="button"
                          data-eng-qcard={q.no}
                          data-testid={`eng-cloze-slot-${q.no}`}
                          onClick={() => selectQuestion(q.no, { scrollPassage: true })}
                          className={`h-7 px-2 rounded-lg border text-[11px] font-mono tabular-nums inline-flex items-center gap-1 flex-shrink-0 transition-all cursor-pointer ${pillCls} ${
                            isCur ? 'border-accent ring-2 ring-accent/40 font-bold' : ''
                          }`}
                        >
                          <span>{q.no}</span>
                          {letter && <span className="text-[10px] opacity-85">{letter}</span>}
                        </button>
                      );
                    })}
                  </div>

                  {/* Word Bank Grid (CET-4/6) OR Per-Question 4-Option Cloze Choices (Kaoyan Use of English) */}
                  {curSecMeta.words && curSecMeta.words.length > 0 ? (
                    <div
                      data-testid="eng-word-bank"
                      className="flex-1 min-h-0 overflow-y-auto custom-scroll pr-0.5"
                    >
                      <div className="grid grid-cols-2 min-[420px]:grid-cols-3 gap-1.5">
                        {curSecMeta.words.map((word, idx) => {
                          const letter = String.fromCharCode(65 + idx);
                          const usedNos = wordUsageMap.get(letter) || [];
                          const isPickedByActive =
                            currentActiveNo !== null && sess.answers[String(currentActiveNo)] === letter;
                          return (
                            <button
                              key={letter}
                              type="button"
                              disabled={sess.graded && !tapLookupMode}
                              data-testid={`eng-word-${letter}`}
                              onClick={() => {
                                if (tapLookupMode) {
                                  void triggerWordLookup(word);
                                  return;
                                }
                                if (currentActiveNo !== null && !sess.graded) {
                                  assignAnswer(currentActiveNo, letter, {
                                    autoAdvance: true,
                                    toggleIfSame: false,
                                  });
                                }
                              }}
                              className={`flex items-center justify-between gap-1 px-2 py-2 rounded-xl border text-left text-[11.5px] transition-all cursor-pointer active:scale-[0.98] ${
                                isPickedByActive
                                  ? 'border-accent bg-accent text-accent-fg font-semibold shadow-sm'
                                  : usedNos.length > 0
                                    ? 'border-accent/35 bg-accent-soft/45 text-ink'
                                    : 'border-line bg-canvas text-ink'
                              }`}
                            >
                              <span className="truncate flex items-center gap-1 min-w-0">
                                <span
                                  className={`font-mono font-bold flex-shrink-0 ${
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
                                  className={`px-1 py-0.5 rounded text-[9px] font-mono tabular-nums flex-shrink-0 ${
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

                      {curSecAllDone && nextSecKey && !sess.graded && (
                        <div className="pt-2.5 flex justify-center">
                          <Button size="sm" variant="primary" onClick={() => switchToSection(nextSecKey)}>
                            {bi('本部分已完成，前往下一部分', 'Section Done, Next Section')}
                            <ChevronRight className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      )}
                    </div>
                  ) : activeQuestionObj && activeQuestionObj.o.length > 0 ? (
                    <div
                      data-testid="eng-cloze-choices"
                      className="flex-1 min-h-0 overflow-y-auto custom-scroll pr-0.5 space-y-1.5"
                    >
                      <div className="grid grid-cols-2 gap-1.5">
                        {activeQuestionObj.o.map((optText, idx) => {
                          const letter = String.fromCharCode(65 + idx);
                          const chosen = sess.answers[String(activeQuestionObj.no)] || '';
                          const keyAns = (keyMap[String(activeQuestionObj.no)] || '').toUpperCase();
                          const isPicked = chosen === letter;
                          const isEliminated = (eliminatedOpts[String(activeQuestionObj.no)] || []).includes(letter);

                          let cls = 'border-line bg-canvas text-ink';
                          if (sess.graded && keyAns) {
                            if (letter === keyAns) {
                              cls = 'border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-semibold';
                            } else if (isPicked) {
                              cls = 'border-red-500 bg-red-500/15 text-red-700 dark:text-red-300 font-semibold';
                            }
                          } else if (isPicked) {
                            cls = 'border-accent bg-accent text-accent-fg font-semibold shadow-sm';
                          } else if (isEliminated) {
                            cls = 'border-line/60 bg-canvas/50 text-ink-muted line-through opacity-60';
                          }

                          return (
                            <div key={letter} className="flex items-stretch gap-1 min-w-0">
                              <button
                                type="button"
                                disabled={sess.graded && !tapLookupMode}
                                data-testid={`eng-cloze-opt-${letter}`}
                                onClick={() => {
                                  if (tapLookupMode) {
                                    void triggerWordLookup(optText);
                                    return;
                                  }
                                  if (!sess.graded) {
                                    assignAnswer(activeQuestionObj.no, letter, {
                                      autoAdvance: true,
                                      toggleIfSame: false,
                                    });
                                  }
                                }}
                                className={`flex-1 min-w-0 flex items-center gap-1.5 px-2.5 py-2.5 rounded-xl border text-left text-xs transition-all cursor-pointer active:scale-[0.98] ${cls}`}
                              >
                                <span
                                  className={`font-mono font-bold flex-shrink-0 ${
                                    isPicked && !sess.graded ? 'text-accent-fg' : 'text-accent'
                                  }`}
                                >
                                  {letter}
                                </span>
                                <span className="break-words min-w-0 flex-1">{optText}</span>
                              </button>
                              {!sess.graded && (
                                <button
                                  type="button"
                                  onClick={() => toggleEliminateOption(activeQuestionObj.no, letter)}
                                  title={bi('排除此项', 'Eliminate option')}
                                  aria-label={bi(`排除选项 ${letter}`, `Eliminate ${letter}`)}
                                  className={`w-7 rounded-xl border inline-flex items-center justify-center flex-shrink-0 cursor-pointer ${
                                    isEliminated
                                      ? 'border-accent/40 bg-accent-soft text-accent'
                                      : 'border-line bg-canvas text-ink-muted hover:text-ink'
                                  }`}
                                >
                                  <Strikethrough className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      {curSecAllDone && nextSecKey && !sess.graded && (
                        <div className="pt-2 flex justify-center">
                          <Button size="sm" variant="primary" onClick={() => switchToSection(nextSecKey)}>
                            {bi('本部分已完成，前往下一部分', 'Section Done, Next Section')}
                            <ChevronRight className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      )}
                    </div>
                  ) : null}
                </Card>
              ) : (
                /* Desktop & iPad Cloze Right Pane: Q26-Q35 Slots on Top + Word Bank Directly Below! */
                <div className="space-y-3 pb-4">
                  <Card padding="sm" className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
                      <span>
                        {currentActiveNo !== null
                          ? curSecMeta.words && curSecMeta.words.length > 0
                            ? bi(`当前空位：Q${currentActiveNo}（点选下方词库或按键盘 A–O 填入）`, `Active: Q${currentActiveNo} (click word or press A-O)`)
                            : bi(`当前空位：Q${currentActiveNo}（选择下方 A–D 或按键盘 A–D 填入）`, `Active: Q${currentActiveNo} (click A-D or press A-D)`)
                          : bi('点击题号选择空位', 'Select a blank')}
                      </span>
                      <span className="text-[11px] hidden lg:inline">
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

                  {/* Word Bank Directly Below Q-Slots (CET-4/6) OR Active Q 4-Option Cloze Card (Kaoyan Use of English) */}
                  {curSecMeta.words && curSecMeta.words.length > 0 ? (
                    <Card padding="sm" className="space-y-2" data-testid="eng-word-bank">
                      <div className="flex items-center justify-between text-xs gap-2">
                        <span className="font-semibold text-ink">
                          {bi('备选词库', 'Word Bank')}
                        </span>
                        <span className="text-[11px] text-ink-muted">
                          {tapLookupMode
                            ? bi('点词查词中：点击单词查看释义', 'Tap any word to look up')
                            : bi('允许重复选用，右侧数字表示已选用于哪些题', 'Reusable; badges show assigned questions')}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 xl:grid-cols-3 gap-1.5">
                        {curSecMeta.words.map((word, idx) => {
                          const letter = String.fromCharCode(65 + idx);
                          const usedNos = wordUsageMap.get(letter) || [];
                          const isPickedByActive =
                            currentActiveNo !== null && sess.answers[String(currentActiveNo)] === letter;
                          return (
                            <button
                              key={letter}
                              type="button"
                              disabled={sess.graded && !tapLookupMode}
                              data-testid={`eng-word-${letter}`}
                              onClick={() => {
                                if (tapLookupMode) {
                                  void triggerWordLookup(word);
                                  return;
                                }
                                if (currentActiveNo !== null && !sess.graded) {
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
                  ) : activeQuestionObj && activeQuestionObj.o.length > 0 ? (
                    <Card padding="sm" className="space-y-2.5" data-testid="eng-cloze-choices">
                      <div className="flex items-center justify-between text-xs gap-2">
                        <span className="font-semibold text-ink font-mono">
                          {bi(`Q${activeQuestionObj.no} 选项`, `Q${activeQuestionObj.no} Options`)}
                        </span>
                        <span className="text-[11px] text-ink-muted">
                          {tapLookupMode
                            ? bi('点词查词中：点击选项查看释义', 'Tap any option to look up')
                            : bi('点击选项或按键盘 A–D 作答', 'Click or press A-D')}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        {activeQuestionObj.o.map((optText, idx) => {
                          const letter = String.fromCharCode(65 + idx);
                          const chosen = sess.answers[String(activeQuestionObj.no)] || '';
                          const keyAns = (keyMap[String(activeQuestionObj.no)] || '').toUpperCase();
                          const isPicked = chosen === letter;
                          const isEliminated = (eliminatedOpts[String(activeQuestionObj.no)] || []).includes(letter);

                          let cls = 'border-line bg-canvas text-ink hover:border-accent/60 hover:bg-surface-muted/60';
                          if (sess.graded && keyAns) {
                            if (letter === keyAns) {
                              cls = 'border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-semibold';
                            } else if (isPicked) {
                              cls = 'border-red-500 bg-red-500/15 text-red-700 dark:text-red-300 font-semibold';
                            }
                          } else if (isPicked) {
                            cls = 'border-accent bg-accent text-accent-fg font-semibold shadow-sm';
                          } else if (isEliminated) {
                            cls = 'border-line/60 bg-canvas/50 text-ink-muted line-through opacity-60';
                          }

                          return (
                            <div key={letter} className="flex items-stretch gap-1 min-w-0">
                              <button
                                type="button"
                                disabled={sess.graded && !tapLookupMode}
                                data-testid={`eng-cloze-opt-${letter}`}
                                onClick={() => {
                                  if (tapLookupMode) {
                                    void triggerWordLookup(optText);
                                    return;
                                  }
                                  if (!sess.graded) {
                                    assignAnswer(activeQuestionObj.no, letter, {
                                      autoAdvance: true,
                                      toggleIfSame: false,
                                    });
                                  }
                                }}
                                className={`flex-1 min-w-0 flex items-center gap-2 px-3 py-2.5 rounded-xl border text-left text-xs transition-all cursor-pointer ${cls}`}
                              >
                                <span
                                  className={`font-mono font-semibold flex-shrink-0 ${
                                    isPicked && !sess.graded ? 'text-accent-fg' : 'text-accent'
                                  }`}
                                >
                                  {letter}
                                </span>
                                <span className="break-words min-w-0 flex-1">{optText}</span>
                              </button>
                              {!sess.graded && (
                                <button
                                  type="button"
                                  onClick={() => toggleEliminateOption(activeQuestionObj.no, letter)}
                                  title={bi('排除此项', 'Eliminate option')}
                                  aria-label={bi(`排除选项 ${letter}`, `Eliminate ${letter}`)}
                                  className={`w-8 rounded-xl border inline-flex items-center justify-center flex-shrink-0 cursor-pointer ${
                                    isEliminated
                                      ? 'border-accent/40 bg-accent-soft text-accent'
                                      : 'border-line bg-canvas text-ink-muted hover:text-ink'
                                  }`}
                                >
                                  <Strikethrough className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </Card>
                  ) : null}

                  {curSecAllDone && nextSecKey && !sess.graded && (
                    <div className="flex justify-end">
                      <Button size="sm" variant="primary" onClick={() => switchToSection(nextSecKey)}>
                        {bi('本部分已答完，前往下一部分', 'Next Section')}
                        <ChevronRight className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  )}
                </div>
              )
            ) : (
              /* Section B (Matching) & Section C (Careful Reading) */
              <div className="flex-1 min-h-0 flex flex-col gap-2">
                {/* Mobile Bottom Sheet Question Strip + Single/List Toggle */}
                {isMobileViewport && (
                  <div className="flex-shrink-0 flex items-center justify-between gap-1.5 px-0.5">
                    <div className="flex items-center gap-1 overflow-x-auto p-1 -m-1 custom-scroll flex-1">
                      {secQs.map((q) => {
                        const ans = sess.answers[String(q.no)];
                        const target = (keyMap[String(q.no)] || '').toUpperCase();
                        const flagged = flaggedNos.has(q.no);
                        const isCur = currentActiveNo === q.no;

                        let pillCls = 'border-line bg-surface text-ink-muted';
                        if (sess.graded && target) {
                          pillCls =
                            ans === target
                              ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                              : 'border-red-500/50 bg-red-500/15 text-red-700 dark:text-red-300';
                        } else if (flagged) {
                          pillCls = 'border-amber-500/60 bg-amber-500/15 text-amber-700 dark:text-amber-300 font-semibold';
                        } else if (ans) {
                          pillCls = 'border-accent/40 bg-accent-soft text-accent font-semibold';
                        }

                        return (
                          <button
                            key={q.no}
                            type="button"
                            onClick={() => selectQuestion(q.no)}
                            className={`h-7 min-w-[30px] px-1.5 rounded-lg border text-[11px] font-mono tabular-nums flex-shrink-0 cursor-pointer ${pillCls} ${
                              isCur ? 'border-accent ring-2 ring-accent/40 font-bold' : ''
                            }`}
                          >
                            {q.no}
                          </button>
                        );
                      })}
                    </div>
                    <button
                      type="button"
                      onClick={() => setMobileQuestionView((v) => (v === 'single' ? 'list' : 'single'))}
                      title={mobileQuestionView === 'single' ? bi('切换列表浏览全部题目', 'Show all questions') : bi('切换聚焦单题模式', 'Focus single question')}
                      className="h-7 px-2 rounded-lg border border-line bg-surface text-[11px] text-ink-muted hover:text-ink inline-flex items-center gap-1 flex-shrink-0 cursor-pointer"
                    >
                      <LayoutList className="w-3 h-3" />
                      <span>{mobileQuestionView === 'single' ? bi('列表', 'List') : bi('单题', 'Single')}</span>
                    </button>
                  </div>
                )}

                {!isMobileViewport && !sess.graded && (
                  <div className="hidden md:flex items-center justify-between px-1 text-[11px] text-ink-muted flex-shrink-0">
                    <span>
                      {bi('键盘快捷键：按选项字母直接作答，方向键 / Tab 切题；可点右侧横线划掉排除项', 'Keyboard: press option letter, Arrows/Tab move; strike icon crosses out distractors')}
                    </span>
                  </div>
                )}

                {/* Questions Scrollable Container (Single-Question Swipe on Mobile OR Full List) */}
                <div
                  className="flex-1 min-h-0 overflow-y-auto custom-scroll space-y-2 pb-2"
                  onTouchStart={(e) => {
                    if (!isMobileViewport || mobileQuestionView !== 'single' || e.touches.length !== 1) return;
                    swipeTouchRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
                  }}
                  onTouchEnd={(e) => {
                    if (!isMobileViewport || mobileQuestionView !== 'single' || !swipeTouchRef.current) return;
                    const touch = e.changedTouches[0];
                    const dx = touch.clientX - swipeTouchRef.current.x;
                    const dy = touch.clientY - swipeTouchRef.current.y;
                    swipeTouchRef.current = null;
                    if (window.getSelection?.()?.toString().trim()) return;
                    if (Math.abs(dx) > 54 && Math.abs(dx) > Math.abs(dy) * 1.4) {
                      if (dx < 0 && currentActiveIdx < secQs.length - 1) goNextQuestion();
                      else if (dx > 0 && currentActiveIdx > 0) goPrevQuestion();
                    }
                  }}
                >
                  {(isMobileViewport && mobileQuestionView === 'single' && activeQuestionObj
                    ? [activeQuestionObj]
                    : secQs
                  ).map((q) => {
                    const picked = sess.answers[String(q.no)] || '';
                    const keyAns = (keyMap[String(q.no)] || '').toUpperCase();
                    const letterOnly = q.o.length > 4 && q.o.every((x) => x.length <= 2);
                    const isCur = currentActiveNo === q.no;
                    const flagged = flaggedNos.has(q.no);
                    const qEliminated = eliminatedOpts[String(q.no)] || [];

                    return (
                      <Card
                        key={q.no}
                        padding={letterOnly || isMobileViewport ? 'sm' : 'md'}
                        data-eng-qcard={q.no}
                        data-testid={`eng-qcard-${q.no}`}
                        onClick={() => setActiveQNo(q.no)}
                        className={`transition-all ${letterOnly ? 'space-y-2' : 'space-y-2.5'} ${
                          isCur && !sess.graded && (!isMobileViewport || mobileQuestionView === 'list')
                            ? 'border-accent ring-1 ring-accent/35'
                            : ''
                        }`}
                      >
                        {/* Row 1: Q Number + Stem (Tap-to-Lookup enabled!) + Flag Toggle */}
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-start gap-2 min-w-0 flex-1">
                            <span className="mt-0.5 px-1.5 py-0.5 rounded-md bg-surface-muted text-ink font-mono font-semibold text-[11px] flex-shrink-0 tabular-nums">
                              Q{q.no}
                            </span>
                            <div
                              onClick={(e) => {
                                if (!tapLookupMode) return;
                                const word = extractWordAtClientPoint(e.clientX, e.clientY);
                                if (word) {
                                  e.stopPropagation();
                                  void triggerWordLookup(word);
                                }
                              }}
                              className={`text-ink leading-snug ${
                                letterOnly ? 'text-[13px] font-medium' : 'text-[13.5px] font-semibold'
                              } ${tapLookupMode ? 'cursor-help' : ''}`}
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

                        {/* Row 2: Compact Letter Grid (Section B) OR Standard Options with Elimination (Section C) */}
                        <div
                          className={
                            letterOnly
                              ? 'grid grid-cols-6 sm:flex sm:flex-wrap items-center gap-1.5 sm:gap-1'
                              : 'space-y-1.5'
                          }
                        >
                          {q.o.map((opt, idx) => {
                            const letter = String.fromCharCode(65 + idx);
                            const sel = picked === letter;
                            const eliminated = !letterOnly && qEliminated.includes(letter);
                            let cls = 'border-line bg-canvas text-ink hover:border-accent/60 hover:bg-surface-muted/60';
                            if (sess.graded && keyAns) {
                              if (letter === keyAns) {
                                cls = 'border-emerald-500 bg-emerald-500 text-white font-bold';
                              } else if (sel) {
                                cls = 'border-red-500 bg-red-500/15 text-red-700 dark:text-red-300 font-semibold';
                              }
                            } else if (sel) {
                              cls = 'border-accent bg-accent text-accent-fg font-bold shadow-sm';
                            } else if (eliminated) {
                              cls = 'border-line/60 bg-canvas/40 text-ink-muted/60 line-through opacity-60';
                            }

                            if (letterOnly) {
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
                                  className={`h-8 sm:h-7 sm:min-w-[28px] px-2 rounded-lg border text-xs font-mono inline-flex items-center justify-center transition-all cursor-pointer active:scale-95 ${cls}`}
                                >
                                  <span className="font-mono font-semibold">{letter}</span>
                                </button>
                              );
                            }

                            return (
                              <div key={letter} className="flex items-stretch gap-1">
                                <button
                                  type="button"
                                  disabled={sess.graded && !tapLookupMode}
                                  data-testid={`eng-opt-${q.no}-${letter}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (tapLookupMode) {
                                      const word = extractWordAtClientPoint(e.clientX, e.clientY);
                                      if (word) void triggerWordLookup(word);
                                      return;
                                    }
                                    if (sess.graded) return;
                                    setActiveQNo(q.no);
                                    assignAnswer(q.no, letter, {
                                      autoAdvance: false,
                                      toggleIfSame: true,
                                    });
                                  }}
                                  className={`flex-1 text-left px-3 py-2 rounded-xl border text-xs flex items-start gap-2 transition-all cursor-pointer ${
                                    tapLookupMode ? 'cursor-help' : ''
                                  } ${cls}`}
                                >
                                  <span className="font-mono font-semibold flex-shrink-0">{letter}</span>
                                  {opt !== letter && <span className="leading-snug">{opt}</span>}
                                </button>
                                {!sess.graded && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      toggleEliminateOption(q.no, letter);
                                    }}
                                    title={eliminated ? bi('取消排除', 'Restore option') : bi('划掉排除此项', 'Eliminate distractor')}
                                    aria-label={eliminated ? bi('取消排除', 'Restore option') : bi('排除选项', 'Eliminate option')}
                                    className={`w-7 rounded-xl border inline-flex items-center justify-center flex-shrink-0 transition-colors cursor-pointer ${
                                      eliminated
                                        ? 'border-accent/40 bg-accent-soft text-accent'
                                        : 'border-line/70 bg-canvas text-ink-muted/60 hover:text-ink hover:border-line'
                                    }`}
                                  >
                                    <Strikethrough className="w-3 h-3" />
                                  </button>
                                )}
                              </div>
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

                  {!isMobileViewport && curSecAllDone && nextSecKey && !sess.graded && (
                    <div className="pt-1 flex justify-end">
                      <Button size="sm" variant="primary" onClick={() => switchToSection(nextSecKey)}>
                        {bi('本部分已答完，前往下一部分', 'Next Section')}
                        <ChevronRight className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  )}
                </div>

                {/* Mobile Single-Question Bottom Navigation Bar (Swipe or Tap Prev/Next!) */}
                {isMobileViewport && mobileQuestionView === 'single' && secQs.length > 0 && (
                  <div className="flex-shrink-0 flex items-center justify-between gap-2 pt-1 border-t border-line/70">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={currentActiveIdx <= 0}
                      onClick={goPrevQuestion}
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      {bi('上一题', 'Prev')}
                    </Button>

                    {curSecAllDone && nextSecKey && !sess.graded ? (
                      <Button size="sm" variant="primary" onClick={() => switchToSection(nextSecKey)}>
                        {bi('下一部分', 'Next Sec')}
                        <ChevronRight className="w-3.5 h-3.5" />
                      </Button>
                    ) : (
                      <span className="text-[11px] text-ink-muted tabular-nums">
                        {currentActiveIdx + 1} / {secQs.length}
                      </span>
                    )}

                    {currentActiveIdx < secQs.length - 1 ? (
                      <Button size="sm" variant="primary" onClick={goNextQuestion}>
                        {bi('下一题', 'Next')}
                        <ChevronRight className="w-3.5 h-3.5" />
                      </Button>
                    ) : nextSecKey ? (
                      <Button size="sm" variant="primary" onClick={() => switchToSection(nextSecKey)}>
                        {bi('下一部分', 'Next Sec')}
                        <ChevronRight className="w-3.5 h-3.5" />
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={sess.graded}
                        onClick={() => void submitPaper()}
                      >
                        <Send className="w-3.5 h-3.5" />
                        {bi('交卷', 'Submit')}
                      </Button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Paper Directory List View
  return (
    <div className="space-y-6 anim-page-in">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap min-w-0">
              <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-ink">
                {bi('英语历年真题', 'English Past Papers')}
              </h1>
              <span
                data-testid="english-beta-badge"
                className="px-2 py-0.5 rounded-md bg-surface-muted border border-line text-[11px] font-medium text-ink-muted"
              >
                {bi('实验性', 'Beta')}
              </span>
            </div>
            <ExperimentalMenu
              activeKey="english"
              onSelectEnglish={() => undefined}
              testId="english-experimental-menu-trigger"
              className="md:hidden flex-shrink-0"
            />
          </div>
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
      <div className="w-full sm:w-auto grid grid-cols-3 sm:inline-flex p-1 rounded-xl bg-surface-muted/85 border border-line">
        {CATS.map((c) => (
          <button
            key={c.key}
            type="button"
            onClick={() => setCat(c.key)}
            className={`px-3 sm:px-4 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer text-center ${
              cat === c.key ? 'bg-surface text-ink shadow-sm' : 'text-[#52525B] dark:text-[#94A3B8] hover:text-ink'
            }`}
          >
            {bi(c.zh, c.en)}
          </button>
        ))}
      </div>

      {!indexCache[cat] && indexStatus[cat] === 'error' ? (
        <div className="py-12 text-center space-y-3">
          <div className="text-xs text-red-600 dark:text-red-400">
            {bi('试卷目录加载失败，请检查网络后重试。', 'Failed to load paper index.')}
          </div>
          <Button size="sm" variant="outline" onClick={() => setIndexRetryTick((v) => v + 1)}>
            <RotateCcw className="w-3.5 h-3.5" />
            {bi('重新加载', 'Retry')}
          </Button>
        </div>
      ) : !indexCache[cat] && indexStatus[cat] === 'loading' ? (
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
                  const attemptsCount = readPaperAttemptHistory(p.id, prog?.result || null, userId).length;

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
    </div>
  );
};
