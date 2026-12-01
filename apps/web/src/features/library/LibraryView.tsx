import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  Check,
  CheckSquare,
  ChevronDown,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FolderCog,
  FolderInput,
  FolderPlus,
  History,
  Info,
  Library as LibraryIcon,
  MoreHorizontal,
  Play,
  Plus,
  RotateCcw,
  Search,
  Square,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { parseFillBlanks, type Question, type QuestionType } from '@qs/shared';
import type { LocalQuestion } from '@/db';
import type { LiveStudySnapshot, StudyStats } from '@/sync/hooks';
import { useAnimatedPresence } from '@/hooks/useAnimatedPresence';
import { getSyncEngine } from '@/sync/engine';
import { useAuthStore } from '@/store/useAuthStore';
import { useQuizStore } from '@/store/useQuizStore';
import { useUiStore } from '@/store/useUiStore';
import { useBi } from '@/i18n/useBi';
import { matchesSearchQuery, naturalCompare } from '@/lib/text';
import {
  computeQuestionPerfMap,
  isErrorRateSort,
  matchesMasteryFilter,
  parseQuestionMeta,
  sortQuestions,
  type LibrarySortKey,
  type MasteryFilter,
  type ParsedQuestionMeta,
} from '@/lib/libraryUtils';
import { exportBankJson } from '@/lib/parsers';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { EmptyState } from '@/components/ui/EmptyState';
import { MediaContent } from '@/components/ui/MediaContent';
import { HighlightedText } from '@/components/ui/HighlightedText';
import { Modal } from '@/components/ui/Modal';

type LibraryTab = 'all' | 'mistakes' | 'starred' | 'trash';

interface LibraryViewProps {
  data: LiveStudySnapshot;
  stats: StudyStats;
  jumpFilter?: { sub: string; chap: string; nonce: number } | null;
  onEditQuestion: (q: LocalQuestion | null, presetSub?: string, presetChap?: string) => void;
  onInspectQuestion: (q: LocalQuestion) => void;
  onOpenImport: () => void;
  onOpenBankManager: () => void;
  onOpenPrintExport: () => void;
}

const INITIAL_BATCH = 30;
const BATCH_STEP = 30;

interface StoredLibraryPrefs {
  tab?: LibraryTab;
  sub?: string;
  chap?: string;
  type?: 'all' | QuestionType;
  mastery?: MasteryFilter;
  difficulty?: string;
  topic?: string;
  sort?: LibrarySortKey;
  showAllAnswers?: boolean;
  cardAnswerOverrides?: Record<string, boolean>;
}

const VALID_SORTS: LibrarySortKey[] = [
  'default',
  'err_rate_desc',
  'err_rate_asc',
  'err_count_desc',
  'alpha_asc',
  'alpha_desc',
  'attempts_desc',
  'attempts_asc',
  'ans_asc',
  'updated_desc',
  'sm2_due',
];

function readLibraryPrefs(key: string): StoredLibraryPrefs {
  try {
    return (JSON.parse(localStorage.getItem(key) || 'null') as StoredLibraryPrefs | null) || {};
  } catch {
    return {};
  }
}

interface FilterDropdownProps {
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
  ariaLabel: string;
  testId?: string;
  maxWidthClass?: string;
}

const FilterDropdown: React.FC<FilterDropdownProps> = ({
  value,
  options,
  onChange,
  ariaLabel,
  testId,
  maxWidthClass = 'max-w-[175px]',
}) => {
  const [open, setOpen] = useState(false);
  const { mounted, phase } = useAnimatedPresence(open, 150);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const currentLabel = options.find((o) => o.value === value)?.label || options[0]?.label || '';
  const active = value !== 'all';

  return (
    <div className="relative" ref={wrapRef}>
      <button
        type="button"
        data-testid={testId}
        aria-label={ariaLabel}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`h-9 px-2.5 rounded-xl border text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
          active
            ? 'border-accent/60 bg-accent-soft/45 text-accent font-medium'
            : 'border-line bg-canvas text-ink hover:bg-surface-muted'
        }`}
      >
        <span className={`truncate ${maxWidthClass}`}>{currentLabel}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-ink-muted flex-shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {mounted && (
        <div
          className={`absolute left-0 mt-1.5 min-w-[160px] max-w-[260px] rounded-xl bg-surface border border-line shadow-xl py-1 z-40 max-h-64 overflow-y-auto custom-scroll ${
            phase === 'exit' ? 'anim-dropdown-out pointer-events-none' : 'anim-dropdown-in'
          }`}
        >
          {options.map((opt) => {
            const isSel = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={`w-full px-3 py-1.5 text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                  isSel
                    ? 'bg-accent-soft text-accent font-medium'
                    : 'text-ink hover:bg-surface-muted'
                }`}
              >
                <span className="truncate">{opt.label}</span>
                {isSel && <Check className="w-3.5 h-3.5 flex-shrink-0" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

export const LibraryView: React.FC<LibraryViewProps> = ({
  data,
  stats,
  jumpFilter,
  onEditQuestion,
  onInspectQuestion,
  onOpenImport,
  onOpenBankManager,
  onOpenPrintExport,
}) => {
  const { bi } = useBi();
  const user = useAuthStore((s) => s.user);
  const { confirm, prompt, pushToast } = useUiStore();
  const startSession = useQuizStore((s) => s.startSession);

  const prefKey = `qs_v2_library_prefs_${user?.id || 'anon'}`;
  const initialPrefs = useMemo(() => readLibraryPrefs(prefKey), [prefKey]);

  const [tab, setTab] = useState<LibraryTab>(
    initialPrefs.tab && ['all', 'mistakes', 'starred', 'trash'].includes(initialPrefs.tab)
      ? initialPrefs.tab
      : 'all',
  );
  const [subFilter, setSubFilter] = useState(jumpFilter?.sub || initialPrefs.sub || 'all');
  const [chapFilter, setChapFilter] = useState(jumpFilter?.chap || initialPrefs.chap || 'all');
  const [typeFilter, setTypeFilter] = useState<'all' | QuestionType>(
    initialPrefs.type && ['all', 'mcq', 'multi', 'tf', 'fill', 'qa'].includes(initialPrefs.type)
      ? initialPrefs.type
      : 'all',
  );
  const [masteryFilter, setMasteryFilter] = useState<MasteryFilter>(
    initialPrefs.mastery && ['all', 'unattempted', 'wrong', 'correct'].includes(initialPrefs.mastery)
      ? initialPrefs.mastery
      : 'all',
  );
  const [difficultyFilter, setDifficultyFilter] = useState(initialPrefs.difficulty || 'all');
  const [topicFilter, setTopicFilter] = useState(initialPrefs.topic || 'all');
  const [sortBy, setSortBy] = useState<LibrarySortKey>(
    initialPrefs.sort && VALID_SORTS.includes(initialPrefs.sort) ? initialPrefs.sort : 'default',
  );
  const [showAllAnswers, setShowAllAnswers] = useState<boolean>(
    typeof initialPrefs.showAllAnswers === 'boolean' ? initialPrefs.showAllAnswers : true,
  );
  const [cardAnswerOverrides, setCardAnswerOverrides] = useState<Map<string, boolean>>(() => {
    const map = new Map<string, boolean>();
    if (initialPrefs.cardAnswerOverrides && typeof initialPrefs.cardAnswerOverrides === 'object') {
      for (const [k, v] of Object.entries(initialPrefs.cardAnswerOverrides)) {
        if (typeof v === 'boolean') map.set(k, v);
      }
    }
    return map;
  });

  const [query, setQuery] = useState('');
  const [visibleCount, setVisibleCount] = useState(INITIAL_BATCH);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  const [moreOpen, setMoreOpen] = useState(false);
  const { mounted: moreMounted, phase: morePhase } = useAnimatedPresence(moreOpen, 150);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  // Custom Grouped Sort Dropdown
  const [sortOpen, setSortOpen] = useState(false);
  const { mounted: sortMounted, phase: sortPhase } = useAnimatedPresence(sortOpen, 150);
  const sortMenuRef = useRef<HTMLDivElement | null>(null);

  // Multi-select & Batch move modal
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveSub, setMoveSub] = useState('');
  const [moveChap, setMoveChap] = useState('');
  const [keepOriginalChap, setKeepOriginalChap] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);

  // Close More & Sort dropdowns on outside click / Escape
  useEffect(() => {
    if (!moreOpen && !sortOpen) return;
    const onDown = (e: MouseEvent) => {
      if (moreOpen && moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
      if (sortOpen && sortMenuRef.current && !sortMenuRef.current.contains(e.target as Node)) {
        setSortOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMoreOpen(false);
        setSortOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [moreOpen, sortOpen]);

  // Sync external jumps from BankManagerModal
  useEffect(() => {
    if (!jumpFilter) return;
    setTab('all');
    setSubFilter(jumpFilter.sub || 'all');
    setChapFilter(jumpFilter.chap || 'all');
    setVisibleCount(INITIAL_BATCH);
    setSelectedIds(new Set());
  }, [jumpFilter?.nonce, jumpFilter]);

  // Reset rendered window whenever active filter criteria change
  useEffect(() => {
    setVisibleCount(INITIAL_BATCH);
  }, [tab, subFilter, chapFilter, typeFilter, masteryFilter, difficultyFilter, topicFilter, query, sortBy]);

  // Persist library preferences including global answer toggle AND per-card overrides
  useEffect(() => {
    try {
      const overridesObj: Record<string, boolean> = {};
      let count = 0;
      for (const [k, v] of cardAnswerOverrides) {
        overridesObj[k] = v;
        count++;
        if (count >= 400) break;
      }
      const payload: StoredLibraryPrefs = {
        tab,
        sub: subFilter,
        chap: chapFilter,
        type: typeFilter,
        mastery: masteryFilter,
        difficulty: difficultyFilter,
        topic: topicFilter,
        sort: sortBy,
        showAllAnswers,
        cardAnswerOverrides: overridesObj,
      };
      localStorage.setItem(prefKey, JSON.stringify(payload));
    } catch {
      // ignore
    }
  }, [
    prefKey,
    tab,
    subFilter,
    chapFilter,
    typeFilter,
    masteryFilter,
    difficultyFilter,
    topicFilter,
    sortBy,
    showAllAnswers,
    cardAnswerOverrides,
  ]);

  const subjects = useMemo(() => stats.subjectTree.map((s) => s.sub), [stats.subjectTree]);

  useEffect(() => {
    if (stats.subjectTree.length === 0) return;
    if (subFilter !== 'all' && !subjects.includes(subFilter)) {
      setSubFilter('all');
      setChapFilter('all');
    }
  }, [subjects, subFilter, stats.subjectTree.length]);

  const chapters = useMemo(() => {
    if (subFilter === 'all') {
      const set = new Set<string>();
      stats.subjectTree.forEach((s) => s.chapters.forEach((c) => set.add(c.chap)));
      return Array.from(set).sort(naturalCompare);
    }
    return stats.subjectTree.find((s) => s.sub === subFilter)?.chapters.map((c) => c.chap) || [];
  }, [stats.subjectTree, subFilter]);

  const perfMap = useMemo(() => computeQuestionPerfMap(data.history), [data.history]);

  // Pre-parse difficulty & knowledge point metadata from q.d once
  const metaMap = useMemo(() => {
    const map = new Map<string, ParsedQuestionMeta>();
    for (const q of data.questions) map.set(q.id, parseQuestionMeta(q.d));
    for (const q of data.trashQuestions) map.set(q.id, parseQuestionMeta(q.d));
    return map;
  }, [data.questions, data.trashQuestions]);

  const availableDifficulties = useMemo(() => {
    const set = new Set<string>();
    for (const q of data.questions) {
      const d = metaMap.get(q.id)?.difficulty;
      if (d) set.add(d);
    }
    return Array.from(set).sort(naturalCompare);
  }, [data.questions, metaMap]);

  const availableTopics = useMemo(() => {
    const set = new Set<string>();
    for (const q of data.questions) {
      if (subFilter !== 'all' && q.sub !== subFilter) continue;
      const t = metaMap.get(q.id)?.topic;
      if (t) set.add(t);
    }
    return Array.from(set).sort(naturalCompare);
  }, [data.questions, metaMap, subFilter]);

  useEffect(() => {
    if (difficultyFilter !== 'all' && availableDifficulties.length > 0 && !availableDifficulties.includes(difficultyFilter)) {
      setDifficultyFilter('all');
    }
  }, [availableDifficulties, difficultyFilter]);

  useEffect(() => {
    if (topicFilter !== 'all' && availableTopics.length > 0 && !availableTopics.includes(topicFilter)) {
      setTopicFilter('all');
    }
  }, [availableTopics, topicFilter]);

  const hiddenMistakeCount = useMemo(() => {
    let n = 0;
    for (const id of stats.wrongIds) {
      if (data.flagsMap.get(id)?.mistakeHidden) n++;
    }
    return n;
  }, [stats.wrongIds, data.flagsMap]);

  const baseList = useMemo(() => {
    if (tab === 'trash') return data.trashQuestions;
    if (tab === 'mistakes') return data.questions.filter((q) => stats.visibleMistakeIds.has(q.id));
    if (tab === 'starred') return data.questions.filter((q) => stats.starredIds.has(q.id));
    return data.questions;
  }, [tab, data.questions, data.trashQuestions, stats]);

  const filteredList = useMemo(() => {
    const qLower = query.trim();
    const matched = baseList.filter((item) => {
      if (subFilter !== 'all' && item.sub !== subFilter) return false;
      if (chapFilter !== 'all' && item.chap !== chapFilter) return false;
      if (typeFilter !== 'all' && item.type !== typeFilter) return false;
      if (masteryFilter !== 'all' && !matchesMasteryFilter(masteryFilter, perfMap.get(item.id))) {
        return false;
      }
      const meta = metaMap.get(item.id);
      if (difficultyFilter !== 'all' && meta?.difficulty !== difficultyFilter) return false;
      if (topicFilter !== 'all' && meta?.topic !== topicFilter) return false;
      if (qLower) {
        const hay = `${item.q}\n${item.o.join('\n')}\n${item.a}\n${item.d}\n${item.sub}\n${item.chap}`;
        if (!matchesSearchQuery(hay, qLower)) return false;
      }
      return true;
    });
    return sortQuestions(matched, sortBy, perfMap);
  }, [
    baseList,
    subFilter,
    chapFilter,
    typeFilter,
    masteryFilter,
    difficultyFilter,
    topicFilter,
    query,
    sortBy,
    perfMap,
    metaMap,
  ]);

  const visibleItems = useMemo(
    () => filteredList.slice(0, visibleCount),
    [filteredList, visibleCount],
  );

  // Total count per chapter across filteredList (for sticky chapter header badge)
  const chapterTotalMap = useMemo(() => {
    const m = new Map<string, number>();
    for (const q of filteredList) {
      const key = `${q.sub}\u0000${q.chap}`;
      m.set(key, (m.get(key) || 0) + 1);
    }
    return m;
  }, [filteredList]);

  // Group visible items by chapter when using default sort (Item II.3)
  const groupedByChapter = sortBy === 'default';
  const chapterSections = useMemo(() => {
    if (!groupedByChapter) {
      return [{ key: '__flat__', sub: '', chap: '', totalInChapter: filteredList.length, items: visibleItems }];
    }
    const groups: Array<{
      key: string;
      sub: string;
      chap: string;
      totalInChapter: number;
      items: LocalQuestion[];
    }> = [];
    for (const q of visibleItems) {
      const key = `${q.sub}\u0000${q.chap}`;
      const last = groups[groups.length - 1];
      if (last && last.key === key) {
        last.items.push(q);
      } else {
        groups.push({
          key,
          sub: q.sub,
          chap: q.chap,
          totalInChapter: chapterTotalMap.get(key) || 1,
          items: [q],
        });
      }
    }
    return groups;
  }, [groupedByChapter, visibleItems, filteredList.length, chapterTotalMap]);

  // Infinite scroll observer
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || visibleCount >= filteredList.length) return;
    if (typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleCount((prev) => Math.min(filteredList.length, prev + BATCH_STEP));
        }
      },
      { rootMargin: '280px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [visibleCount, filteredList.length]);

  // Drop stale selections whenever filtered set changes
  useEffect(() => {
    const validSet = new Set(filteredList.map((q) => q.id));
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (validSet.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [filteredList]);

  const isCardRevealed = (id: string) =>
    cardAnswerOverrides.has(id) ? Boolean(cardAnswerOverrides.get(id)) : showAllAnswers;

  const toggleCardReveal = (id: string) => {
    setCardAnswerOverrides((prev) => {
      const next = new Map(prev);
      const curr = next.has(id) ? Boolean(next.get(id)) : showAllAnswers;
      const desired = !curr;
      if (desired === showAllAnswers) next.delete(id);
      else next.set(id, desired);
      return next;
    });
  };

  // Global toggle cleanly unifies all cards and clears per-card overrides
  const toggleShowAllAnswers = () => {
    setShowAllAnswers((v) => !v);
    setCardAnswerOverrides(new Map());
  };

  const handleCardSurfaceClick = (e: React.MouseEvent<HTMLDivElement>, id: string) => {
    const sel = window.getSelection?.()?.toString() || '';
    if (sel.length > 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, select, textarea, label, img, [data-no-card-toggle="true"]')) {
      return;
    }
    toggleCardReveal(id);
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllFiltered = () => {
    if (filteredList.length === 0) return;
    const allSelected = selectedIds.size === filteredList.length;
    setSelectedIds(allSelected ? new Set() : new Set(filteredList.map((q) => q.id)));
  };

  const selectLoadedOnly = () => {
    if (visibleItems.length === 0) return;
    setSelectedIds(new Set(visibleItems.map((q) => q.id)));
  };

  const invertVisibleSelection = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const q of visibleItems) {
        if (next.has(q.id)) next.delete(q.id);
        else next.add(q.id);
      }
      return next;
    });
  };

  const typeLabel: Record<string, string> = {
    mcq: bi('单选', 'MCQ'),
    multi: bi('多选', 'Multi'),
    tf: bi('判断', 'T/F'),
    fill: bi('填空', 'Fill'),
    qa: bi('问答', 'Q&A'),
  };

  const masteryLabel: Record<MasteryFilter, string> = {
    all: bi('全部状态', 'All Mastery'),
    unattempted: bi('没做过', 'Unattempted'),
    wrong: bi('做错过', 'Missed Before'),
    correct: bi('做对过', 'Answered Right'),
  };

  // Removable active filter chips (Item II.5)
  const activeFilterChips: Array<{ key: string; label: string; clear: () => void }> = [];
  if (query.trim()) {
    activeFilterChips.push({
      key: 'query',
      label: bi(`关键词: ${query.trim()}`, `Search: ${query.trim()}`),
      clear: () => setQuery(''),
    });
  }
  if (subFilter !== 'all') {
    activeFilterChips.push({
      key: 'sub',
      label: bi(`科目: ${subFilter}`, `Subject: ${subFilter}`),
      clear: () => {
        setSubFilter('all');
        setChapFilter('all');
      },
    });
  }
  if (chapFilter !== 'all') {
    activeFilterChips.push({
      key: 'chap',
      label: bi(`章节: ${chapFilter}`, `Chapter: ${chapFilter}`),
      clear: () => setChapFilter('all'),
    });
  }
  if (typeFilter !== 'all') {
    activeFilterChips.push({
      key: 'type',
      label: bi(`题型: ${typeLabel[typeFilter]}`, `Type: ${typeLabel[typeFilter]}`),
      clear: () => setTypeFilter('all'),
    });
  }
  if (masteryFilter !== 'all') {
    activeFilterChips.push({
      key: 'mastery',
      label: bi(`掌握: ${masteryLabel[masteryFilter]}`, `Mastery: ${masteryLabel[masteryFilter]}`),
      clear: () => setMasteryFilter('all'),
    });
  }
  if (difficultyFilter !== 'all') {
    activeFilterChips.push({
      key: 'difficulty',
      label: bi(`难度: ${difficultyFilter}`, `Difficulty: ${difficultyFilter}`),
      clear: () => setDifficultyFilter('all'),
    });
  }
  if (topicFilter !== 'all') {
    activeFilterChips.push({
      key: 'topic',
      label: bi(`考查点: ${topicFilter}`, `Topic: ${topicFilter}`),
      clear: () => setTopicFilter('all'),
    });
  }

  const hasActiveFilter = activeFilterChips.length > 0;

  const resetFilters = () => {
    setQuery('');
    setSubFilter('all');
    setChapFilter('all');
    setTypeFilter('all');
    setMasteryFilter('all');
    setDifficultyFilter('all');
    setTopicFilter('all');
    setVisibleCount(INITIAL_BATCH);
  };

  // Grouped Sort Options (Item II.6)
  const sortGroups: Array<{
    groupLabel: string;
    options: Array<{ key: LibrarySortKey; label: string }>;
  }> = [
    {
      groupLabel: bi('默认与复习', 'Default & Review'),
      options: [
        { key: 'default', label: bi('默认顺序（按章节分组）', 'Default (By Chapter)') },
        { key: 'sm2_due', label: bi('复习到期优先 (SM-2)', 'Due for Review (SM-2)') },
      ],
    },
    {
      groupLabel: bi('错误相关', 'Mistakes'),
      options: [
        { key: 'err_rate_desc', label: bi('错误率：高到低', 'Error Rate: High-Low') },
        { key: 'err_rate_asc', label: bi('错误率：低到高', 'Error Rate: Low-High') },
        { key: 'err_count_desc', label: bi('错题次数最多', 'Most Mistakes') },
      ],
    },
    {
      groupLabel: bi('作答次数', 'Attempts'),
      options: [
        { key: 'attempts_desc', label: bi('作答次数多到少', 'Attempts: High-Low') },
        { key: 'attempts_asc', label: bi('作答次数少到多', 'Attempts: Low-High') },
      ],
    },
    {
      groupLabel: bi('字母与其他', 'Alphabetical & Other'),
      options: [
        { key: 'alpha_asc', label: bi('首字母 A 到 Z', 'Alpha A-Z') },
        { key: 'alpha_desc', label: bi('首字母 Z 到 A', 'Alpha Z-A') },
        { key: 'ans_asc', label: bi('按答案排序', 'By Answer') },
        { key: 'updated_desc', label: bi('最近编辑', 'Recently Edited') },
      ],
    },
  ];

  const currentSortLabel =
    sortGroups.flatMap((g) => g.options).find((o) => o.key === sortBy)?.label ||
    bi('默认顺序', 'Default');

  const selectedQuestions = useMemo(
    () => filteredList.filter((q) => selectedIds.has(q.id)),
    [filteredList, selectedIds],
  );

  const openBatchMoveModal = () => {
    if (selectedQuestions.length === 0) return;
    const first = selectedQuestions[0];
    setMoveSub(subFilter !== 'all' ? subFilter : first.sub || subjects[0] || '');
    setMoveChap(chapFilter !== 'all' ? chapFilter : first.chap || '');
    setKeepOriginalChap(false);
    setMoveOpen(true);
  };

  const handleConfirmBatchMove = async () => {
    const targetSub = moveSub.trim();
    const targetChap = moveChap.trim();
    if (!targetSub) {
      pushToast(bi('请填写或选择目标科目', 'Target subject is required'), 'warning');
      return;
    }
    if (!keepOriginalChap && !targetChap) {
      pushToast(bi('请填写目标章节（或勾选保留原章节名）', 'Target chapter is required'), 'warning');
      return;
    }
    const engine = getSyncEngine();
    if (!engine || selectedQuestions.length === 0) return;

    setBatchBusy(true);
    try {
      const now = Date.now();
      const updated: Question[] = selectedQuestions.map((q) => ({
        id: q.id,
        type: q.type,
        q: q.q,
        o: q.o,
        a: q.a,
        sub: targetSub,
        chap: keepOriginalChap ? q.chap : targetChap,
        d: q.d,
        ...(q.media ? { media: q.media } : {}),
        ...(q.psg ? { psg: q.psg } : {}),
        ...(typeof q.selfCheck === 'boolean' ? { selfCheck: q.selfCheck } : {}),
        _editedAt: now,
      }));
      await engine.upsertQuestions(updated, true);
      pushToast(
        bi(`已将 ${updated.length} 题移动至 ${targetSub}`, `Moved ${updated.length} items to ${targetSub}`),
        'success',
      );
      setMoveOpen(false);
      setSelectedIds(new Set());
    } finally {
      setBatchBusy(false);
    }
  };

  // Single-card delete: immediate soft-delete + Undo Toast (Item II.8)
  const handleSingleSoftDelete = (q: LocalQuestion) => {
    const engine = getSyncEngine();
    if (!engine) return;
    void engine.softDeleteQuestions([q.id]);
    pushToast(bi('已移入回收站', 'Moved to Trash'), 'info', {
      durationMs: 5500,
      action: {
        label: bi('撤销', 'Undo'),
        onClick: () => {
          void engine.restoreQuestion(q.id);
          pushToast(bi('已撤销删除', 'Restored question'), 'success');
        },
      },
    });
  };

  const handleBatchDelete = async () => {
    if (selectedQuestions.length === 0) return;
    const ids = selectedQuestions.map((q) => q.id);
    const count = ids.length;
    const engine = getSyncEngine();
    if (!engine) return;
    await engine.softDeleteQuestions(ids, 'batch-delete');
    setSelectedIds(new Set());
    pushToast(bi(`已将 ${count} 题移入回收站`, `Moved ${count} items to Trash`), 'info', {
      durationMs: 5500,
      action: {
        label: bi('撤销', 'Undo'),
        onClick: () => {
          void (async () => {
            for (const id of ids) await engine.restoreQuestion(id);
            pushToast(bi(`已恢复 ${count} 道题目`, `Restored ${count} questions`), 'success');
          })();
        },
      },
    });
  };

  const handleBatchStar = async (starred: boolean) => {
    const engine = getSyncEngine();
    if (!engine || selectedQuestions.length === 0) return;
    for (const q of selectedQuestions) {
      await engine.setFlag(q.id, { starred });
    }
    pushToast(
      starred
        ? bi(`已收藏 ${selectedQuestions.length} 道题目`, `Starred ${selectedQuestions.length} questions`)
        : bi(`已取消收藏 ${selectedQuestions.length} 道题目`, `Unstarred ${selectedQuestions.length} questions`),
      'success',
    );
  };

  const handleBatchTrashRestore = async () => {
    const engine = getSyncEngine();
    if (!engine || selectedQuestions.length === 0) return;
    const count = selectedQuestions.length;
    for (const q of selectedQuestions) {
      await engine.restoreQuestion(q.id);
    }
    setSelectedIds(new Set());
    pushToast(bi(`已恢复 ${count} 道题目`, `Restored ${count} questions`), 'success');
  };

  const handleBatchTrashPurge = async () => {
    const engine = getSyncEngine();
    if (!engine || selectedQuestions.length === 0) return;
    const count = selectedQuestions.length;
    const ok = await confirm({
      title: bi('批量彻底删除', 'Batch Purge Permanently'),
      message: bi(
        `确认永久彻底删除选中的 ${count} 道回收站题目吗？此操作不可撤销！`,
        `Permanently destroy ${count} selected questions? Cannot be undone!`,
      ),
      danger: true,
    });
    if (!ok) return;
    for (const q of selectedQuestions) {
      await engine.destroyQuestion(q.id);
    }
    setSelectedIds(new Set());
    pushToast(bi(`已彻底删除 ${count} 道题目`, `Purged ${count} questions`), 'info');
  };

  const handleCreateNewSubject = async () => {
    const newSub = await prompt({
      title: bi('新增科目', 'Create New Subject'),
      message: bi('输入新科目名称后将打开录题窗以添加首题：', 'Enter new subject name (opens editor to add first question):'),
      placeholder: bi('例如：宏观经济学', 'e.g. Macroeconomics'),
    });
    if (!newSub || !newSub.trim()) return;
    const newChap = await prompt({
      title: bi('初始章节名称', 'Initial Chapter Name'),
      message: bi(`输入科目 "${newSub.trim()}" 的首个章节名称：`, `First chapter name for "${newSub.trim()}":`),
      defaultValue: bi('第一章', 'Chapter 1'),
    });
    if (!newChap || !newChap.trim()) return;
    onEditQuestion(null, newSub.trim(), newChap.trim());
  };

  const handleEmptyTrash = async () => {
    const ok = await confirm({
      title: bi('清空回收站', 'Empty Trash'),
      message: bi(
        `确定彻底删除回收站内的 ${data.trashQuestions.length} 道题目吗？此操作不可撤销。`,
        `Permanently purge ${data.trashQuestions.length} trashed questions? Cannot be undone.`,
      ),
      danger: true,
    });
    if (!ok) return;
    await getSyncEngine()?.emptyTrash();
    setSelectedIds(new Set());
    pushToast(bi('回收站已清空', 'Trash emptied'), 'info');
  };

  const showErrRate = isErrorRateSort(sortBy);

  const moveSubjectChapters = useMemo(() => {
    const s = stats.subjectTree.find((item) => item.sub === moveSub.trim());
    return s ? s.chapters.map((c) => c.chap) : [];
  }, [stats.subjectTree, moveSub]);

  const allFilteredSelected =
    filteredList.length > 0 && selectedIds.size === filteredList.length;

  const launchPracticePool = () => {
    if (selectedQuestions.length > 0) {
      startSession({
        mode: 'filtered',
        questions: selectedQuestions,
        title: bi(`已选 ${selectedQuestions.length} 题练习`, `Selected (${selectedQuestions.length})`),
      });
      return;
    }
    if (filteredList.length > 0) {
      startSession({
        mode: 'filtered',
        questions: filteredList,
        title: bi(`筛选专练 (${filteredList.length} 题)`, `Filtered (${filteredList.length})`),
      });
    }
  };

  return (
    <div className={`space-y-4 ${selectedIds.size > 0 ? 'pb-20' : ''}`}>
      {/* Clean 3-Action Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="w-9 h-9 rounded-xl bg-accent-soft text-accent inline-flex items-center justify-center">
            <LibraryIcon className="w-4 h-4" />
          </span>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-ink">
            {bi('题库管理', 'Question Library')}
          </h1>
          <span className="px-2 py-0.5 rounded-full bg-surface-muted border border-line text-xs font-medium text-ink-muted tabular-nums">
            {bi(`${data.questions.length} 题`, `${data.questions.length}`)}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative" ref={moreMenuRef}>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setMoreOpen((v) => !v)}
              data-testid="lib-more-menu-btn"
            >
              <MoreHorizontal className="w-4 h-4" />
              <span>{bi('更多', 'More')}</span>
              <ChevronDown className={`w-3.5 h-3.5 text-ink-muted transition-transform duration-150 ${moreOpen ? 'rotate-180' : ''}`} />
            </Button>

            {moreMounted && (
              <div
                data-testid="lib-more-menu"
                className={`absolute right-0 mt-1.5 w-44 rounded-xl bg-surface border border-line shadow-lg py-1 z-30 ${
                  morePhase === 'exit' ? 'anim-dropdown-out pointer-events-none' : 'anim-dropdown-in'
                }`}
              >
                <button
                  type="button"
                  data-testid="lib-new-subject-btn"
                  onClick={() => {
                    setMoreOpen(false);
                    void handleCreateNewSubject();
                  }}
                  className="w-full px-3 py-2 text-left text-xs font-medium text-ink hover:bg-surface-muted flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <FolderPlus className="w-3.5 h-3.5 text-accent" />
                  {bi('新增科目', 'New Subject')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    onOpenBankManager();
                  }}
                  className="w-full px-3 py-2 text-left text-xs font-medium text-ink hover:bg-surface-muted flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <FolderCog className="w-3.5 h-3.5 text-ink-muted" />
                  {bi('章节管理', 'Structure')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    onOpenPrintExport();
                  }}
                  className="w-full px-3 py-2 text-left text-xs font-medium text-ink hover:bg-surface-muted flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-ink-muted" />
                  {bi('导出 / 打印', 'Export & Print')}
                </button>
              </div>
            )}
          </div>

          <Button variant="outline" size="sm" onClick={onOpenImport}>
            <Upload className="w-3.5 h-3.5" />
            {bi('导入', 'Import')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() =>
              onEditQuestion(
                null,
                subFilter !== 'all' ? subFilter : '',
                chapFilter !== 'all' ? chapFilter : '',
              )
            }
          >
            <Plus className="w-3.5 h-3.5" />
            {bi('新增题目', 'New Question')}
          </Button>
        </div>
      </div>

      {/* Unified Tabs & Secondary View Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div
          className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-surface-muted/85 border border-line"
          title={bi('顶部数字为各分类总题数，筛选命中数见下方筛选栏', 'Tab numbers show total bucket counts')}
        >
          {(
            [
              { key: 'all', label: bi('全部', 'All'), count: data.questions.length, muted: false },
              { key: 'mistakes', label: bi('错题本', 'Mistakes'), count: stats.visibleMistakeIds.size, muted: false },
              { key: 'starred', label: bi('收藏夹', 'Starred'), count: stats.starredIds.size, muted: false },
              { key: 'trash', label: bi('回收站', 'Trash'), count: data.trashQuestions.length, muted: true },
            ] as const
          ).map((t) => {
            const active = tab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                data-testid={`lib-tab-${t.key}`}
                onClick={() => {
                  setTab(t.key);
                  setSelectedIds(new Set());
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all inline-flex items-center gap-1.5 cursor-pointer ${
                  active ? 'bg-surface text-ink shadow-sm' : 'text-[#52525B] dark:text-[#94A3B8] hover:text-ink'
                }`}
              >
                <span>{t.label}</span>
                <span
                  className={`text-[11px] tabular-nums ${
                    t.muted
                      ? 'text-[#6B7280] dark:text-[#94A3B8] font-normal'
                      : active
                        ? 'text-accent font-semibold'
                        : 'opacity-75'
                  }`}
                >
                  {t.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={toggleShowAllAnswers}
            data-testid="toggle-all-answers-btn"
            title={bi('切换后统一展开或收起全部题目答案（自动记忆）', 'Toggle all card answers (saved automatically)')}
            className={showAllAnswers ? 'border-accent/40 text-accent bg-accent-soft/40' : ''}
          >
            {showAllAnswers ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            {showAllAnswers ? bi('隐藏答案', 'Hide Answers') : bi('显示答案', 'Show Answers')}
          </Button>

          {tab === 'mistakes' && hiddenMistakeCount > 0 && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                void getSyncEngine()?.restoreHiddenMistakes();
                pushToast(bi(`已恢复 ${hiddenMistakeCount} 道已隐藏错题`, 'Restored hidden mistakes'), 'success');
              }}
            >
              <RotateCcw className="w-3.5 h-3.5" />
              {bi(`恢复已隐藏 (${hiddenMistakeCount})`, `Restore (${hiddenMistakeCount})`)}
            </Button>
          )}
          {tab === 'trash' && data.trashQuestions.length > 0 && (
            <Button size="sm" variant="danger" onClick={() => void handleEmptyTrash()}>
              <Trash2 className="w-3.5 h-3.5" />
              {bi('清空回收站', 'Empty Trash')}
            </Button>
          )}
          {tab !== 'trash' && filteredList.length > 0 && (
            <Button
              size="sm"
              variant={selectedQuestions.length > 0 ? 'primary' : 'secondary'}
              data-testid="lib-practice-action-btn"
              onClick={launchPracticePool}
            >
              <Play className="w-3.5 h-3.5" />
              {selectedQuestions.length > 0
                ? bi(`练习所选 (${selectedQuestions.length})`, `Practice Selected (${selectedQuestions.length})`)
                : bi(`练习筛选 (${filteredList.length})`, `Practice (${filteredList.length})`)}
            </Button>
          )}
        </div>
      </div>

      {/* Trash Policy Notice Banner (Item II.9) */}
      {tab === 'trash' && (
        <div
          data-testid="lib-trash-policy-banner"
          className="px-3.5 py-2.5 rounded-xl bg-surface-muted/70 border border-line text-xs text-[#52525B] dark:text-[#94A3B8] flex items-center gap-2"
        >
          <Info className="w-4 h-4 text-ink-muted flex-shrink-0" />
          <span>
            {bi(
              '回收站中的题目不会出现在刷题练习和统计数据中，可随时单题或批量恢复；系统当前不会自动清空回收站，如需释放空间可点击右上角清空。',
              'Trashed questions are excluded from practice and analytics. Items are kept until you manually purge or empty Trash.',
            )}
          </span>
        </div>
      )}

      {/* Filter & Custom Sort Bar */}
      <div className="rounded-2xl border border-line bg-surface shadow-sm">
        <div className="p-3 flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={bi('搜索题干、选项、答案、考点或拼音简拼…', 'Search stems, options, answers, topics…')}
              className="w-full h-9 pl-9 pr-8 rounded-xl bg-canvas border border-line text-sm text-ink outline-none focus:border-accent transition-colors"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-muted hover:text-ink cursor-pointer"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Subject */}
            <FilterDropdown
              ariaLabel={bi('科目筛选', 'Filter by subject')}
              value={subFilter}
              onChange={(v) => {
                setSubFilter(v);
                setChapFilter('all');
              }}
              options={[
                { value: 'all', label: bi('全部科目', 'All Subjects') },
                ...subjects.map((s) => ({ value: s, label: s })),
              ]}
            />

            {/* Chapter */}
            <FilterDropdown
              ariaLabel={bi('章节筛选', 'Filter by chapter')}
              value={chapFilter}
              onChange={setChapFilter}
              options={[
                { value: 'all', label: bi('全部章节', 'All Chapters') },
                ...chapters.map((c) => ({ value: c, label: c })),
              ]}
            />

            {/* Type */}
            <FilterDropdown
              ariaLabel={bi('题型筛选', 'Filter by type')}
              value={typeFilter}
              onChange={(v) => setTypeFilter(v as 'all' | QuestionType)}
              options={[
                { value: 'all', label: bi('全部题型', 'All Types') },
                { value: 'mcq', label: bi('单选题', 'MCQ') },
                { value: 'multi', label: bi('多选题', 'Multi') },
                { value: 'tf', label: bi('判断题', 'T/F') },
                { value: 'fill', label: bi('填空题', 'Fill') },
                { value: 'qa', label: bi('问答题', 'Q&A') },
              ]}
            />

            {/* Mastery Status Filter (Item II.5) */}
            <FilterDropdown
              testId="lib-mastery-filter"
              ariaLabel={bi('掌握情况筛选', 'Filter by mastery')}
              value={masteryFilter}
              onChange={(v) => setMasteryFilter(v as MasteryFilter)}
              options={[
                { value: 'all', label: bi('掌握情况', 'Mastery') },
                { value: 'unattempted', label: bi('没做过', 'Unattempted') },
                { value: 'wrong', label: bi('做错过', 'Missed Before') },
                { value: 'correct', label: bi('做对过', 'Answered Right') },
              ]}
            />

            {/* Difficulty Filter (shown dynamically when metadata exists) */}
            {availableDifficulties.length > 0 && (
              <FilterDropdown
                testId="lib-difficulty-filter"
                ariaLabel={bi('难度筛选', 'Filter by difficulty')}
                value={difficultyFilter}
                onChange={setDifficultyFilter}
                options={[
                  { value: 'all', label: bi('全部难度', 'All Difficulty') },
                  ...availableDifficulties.map((d) => ({ value: d, label: d })),
                ]}
              />
            )}

            {/* Knowledge Point / Topic Filter (shown dynamically when metadata exists) */}
            {availableTopics.length > 0 && (
              <FilterDropdown
                testId="lib-topic-filter"
                ariaLabel={bi('考查点筛选', 'Filter by topic')}
                value={topicFilter}
                onChange={setTopicFilter}
                options={[
                  { value: 'all', label: bi('全部考查点', 'All Topics') },
                  ...availableTopics.map((t) => ({ value: t, label: t })),
                ]}
              />
            )}

            {/* Custom Grouped Sort Dropdown (Item II.6) */}
            <div className="relative" ref={sortMenuRef}>
              <button
                type="button"
                data-testid="library-sort-trigger"
                onClick={() => setSortOpen((v) => !v)}
                className={`h-9 px-2.5 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                  sortBy !== 'default'
                    ? 'border-accent/60 bg-accent-soft/45 text-accent'
                    : 'border-line bg-canvas text-ink hover:bg-surface-muted'
                }`}
              >
                <ArrowUpDown className="w-3.5 h-3.5 flex-shrink-0" />
                <span className="max-w-[140px] truncate">{currentSortLabel}</span>
                <ChevronDown className={`w-3.5 h-3.5 text-ink-muted transition-transform duration-150 ${sortOpen ? 'rotate-180' : ''}`} />
              </button>

              {sortMounted && (
                <div
                  data-testid="library-sort-dropdown"
                  className={`absolute right-0 mt-1.5 w-56 rounded-xl bg-surface border border-line shadow-xl py-1.5 z-40 max-h-[70vh] overflow-y-auto custom-scroll ${
                    sortPhase === 'exit' ? 'anim-dropdown-out pointer-events-none' : 'anim-dropdown-in'
                  }`}
                >
                  {sortGroups.map((group, gIdx) => (
                    <div key={group.groupLabel} className={gIdx > 0 ? 'mt-1 pt-1 border-t border-line/70' : ''}>
                      <div className="px-3 py-1 text-[11px] font-medium text-[#6B7280] dark:text-[#94A3B8]">
                        {group.groupLabel}
                      </div>
                      {group.options.map((opt) => {
                        const active = sortBy === opt.key;
                        return (
                          <button
                            key={opt.key}
                            type="button"
                            data-testid={`library-sort-opt-${opt.key}`}
                            onClick={() => {
                              setSortBy(opt.key);
                              setSortOpen(false);
                            }}
                            className={`w-full px-3 py-1.5 text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                              active
                                ? 'bg-accent-soft text-accent font-medium'
                                : 'text-ink hover:bg-surface-muted'
                            }`}
                          >
                            <span className="truncate">{opt.label}</span>
                            {active && <Check className="w-3.5 h-3.5 flex-shrink-0" />}
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Active Filter Chips Row + Prominent Reset (Item II.5) */}
        {hasActiveFilter && (
          <div
            data-testid="lib-active-filters"
            className="px-3 py-2 border-t border-line/70 bg-canvas/70 flex flex-wrap items-center justify-between gap-2 text-xs anim-slide-down"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-ink-muted">
                {bi(`已筛选 ${activeFilterChips.length} 项`, `${activeFilterChips.length} active`)}
              </span>
              {activeFilterChips.map((chip) => (
                <span
                  key={chip.key}
                  className="inline-flex items-center gap-1 pl-2.5 pr-1.5 py-0.5 rounded-lg bg-accent-soft/80 text-accent text-[11px] font-medium max-w-[220px]"
                >
                  <span className="truncate">{chip.label}</span>
                  <button
                    type="button"
                    onClick={chip.clear}
                    aria-label={bi(`移除 ${chip.label}`, `Remove ${chip.label}`)}
                    className="p-0.5 rounded hover:bg-accent/15 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
              <span className="text-[11px] text-ink-muted tabular-nums ml-1">
                {bi(`命中 ${filteredList.length} / ${baseList.length} 题`, `${filteredList.length}/${baseList.length} matched`)}
              </span>
            </div>

            <button
              type="button"
              data-testid="lib-reset-filters-btn"
              onClick={resetFilters}
              className="px-2.5 py-1 rounded-lg border border-line bg-surface hover:bg-surface-muted text-ink font-medium text-xs inline-flex items-center gap-1 transition-colors cursor-pointer shadow-xs"
            >
              <RotateCcw className="w-3 h-3" />
              {bi('重置筛选', 'Reset All')}
            </button>
          </div>
        )}

        {/* Slim Selection & Scope Footer (Clarifies Select All Filtered vs Loaded) */}
        {filteredList.length > 0 && (
          <div className="px-3 py-2 bg-surface-muted/40 border-t border-line/70 rounded-b-2xl flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={toggleSelectAllFiltered}
                data-testid="lib-select-all-btn"
                className={`px-2.5 py-1 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                  allFilteredSelected
                    ? 'border-accent bg-accent-soft text-accent'
                    : 'border-line bg-surface text-ink-muted hover:text-ink'
                }`}
              >
                {allFilteredSelected ? (
                  <CheckSquare className="w-3.5 h-3.5 text-accent" />
                ) : (
                  <Square className="w-3.5 h-3.5" />
                )}
                {bi(`全选全部 (${filteredList.length} 题)`, `Select All (${filteredList.length})`)}
              </button>

              {visibleItems.length < filteredList.length && (
                <button
                  type="button"
                  data-testid="lib-select-loaded-btn"
                  onClick={selectLoadedOnly}
                  className="px-2.5 py-1 rounded-lg border border-line bg-surface text-ink-muted hover:text-ink transition-colors cursor-pointer"
                >
                  {bi(`仅选已加载 (${visibleItems.length} 题)`, `Loaded Only (${visibleItems.length})`)}
                </button>
              )}

              <button
                type="button"
                onClick={invertVisibleSelection}
                className="px-2.5 py-1 rounded-lg border border-line bg-surface text-ink-muted hover:text-ink transition-colors cursor-pointer"
              >
                {bi('反选', 'Invert')}
              </button>

              {selectedIds.size > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="px-2.5 py-1 rounded-lg text-ink-muted hover:text-ink inline-flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  {bi(`取消已选 (${selectedIds.size})`, `Clear (${selectedIds.size})`)}
                </button>
              )}
            </div>

            <div className="text-[11px] text-ink-muted tabular-nums" data-testid="lib-count-status">
              {visibleItems.length < filteredList.length
                ? bi(`已加载 ${visibleItems.length} / ${filteredList.length} 题`, `Loaded ${visibleItems.length} / ${filteredList.length}`)
                : bi(`共 ${filteredList.length} 题`, `${filteredList.length} items`)}
            </div>
          </div>
        )}
      </div>

      {/* Questions List (Chapter Sticky Headers + Compact Answer-Visible Cards + Infinite Scroll) */}
      {visibleItems.length === 0 ? (
        <EmptyState
          icon={<Search className="w-5 h-5" />}
          title={bi('当前条件无匹配题目', 'No matching questions')}
          description={
            tab === 'all' && data.questions.length === 0
              ? bi('点击右上方 "导入" 或 "新增题目" 开始建立你的题库。', 'Use Import or New Question to get started.')
              : bi('尝试更换关键词或清除筛选条件。', 'Try adjusting filters or search keywords.')
          }
        />
      ) : (
        <div className="space-y-4" data-testid="lib-question-list">
          {chapterSections.map((section) => (
            <div key={section.key} className="space-y-2">
              {groupedByChapter && (
                <div
                  data-testid="lib-chapter-sticky-header"
                  className="sticky top-0 z-10 -mx-1 px-2.5 py-1.5 rounded-lg bg-canvas/95 backdrop-blur border-b border-line/70 flex items-center justify-between gap-2 text-xs"
                >
                  <div className="font-medium text-[#52525B] dark:text-[#94A3B8] truncate">
                    <span className="text-ink font-semibold">{section.sub}</span>
                    <span className="mx-1.5 text-line">/</span>
                    <span>{section.chap}</span>
                  </div>
                  <span className="text-[11px] text-ink-muted tabular-nums flex-shrink-0">
                    {bi(`${section.totalInChapter} 题`, `${section.totalInChapter}`)}
                  </span>
                </div>
              )}

              {section.items.map((q) => {
                const isStar = Boolean(data.flagsMap.get(q.id)?.starred);
                const isRevealed = isCardRevealed(q.id);
                const isSelected = selectedIds.has(q.id);
                const perf = perfMap.get(q.id);
                const meta = metaMap.get(q.id) || { difficulty: null, topic: null, rest: '' };
                const fillBlanks = q.type === 'fill' ? parseFillBlanks(q.a) : [];

                const inlineAnswerText =
                  q.type === 'tf'
                    ? q.a === 'T'
                      ? bi('✓ 正确', '✓ True')
                      : bi('✗ 错误', '✗ False')
                    : q.type === 'fill'
                      ? fillBlanks[0]
                        ? fillBlanks[0].join(' / ')
                        : q.a
                      : q.a;

                return (
                  <Card
                    key={q.id}
                    padding="sm"
                    data-testid={`lib-card-${q.id}`}
                    onClick={(e) => handleCardSurfaceClick(e, q.id)}
                    className={`space-y-2 cursor-pointer transition-all duration-150 select-text ${
                      isSelected
                        ? 'border-accent ring-1 ring-accent/35 bg-accent-soft/20'
                        : 'hover:border-accent/40 hover:shadow-sm'
                    }`}
                  >
                    {/* Compact Card Header: Checkbox + Type + (Chapter only when unsorted) + Action Icons */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <label
                          className="inline-flex items-center cursor-pointer"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleSelect(q.id)}
                            data-testid={`lib-select-${q.id}`}
                            className="w-4 h-4 accent-[var(--accent)] rounded cursor-pointer"
                          />
                        </label>
                        <Badge tone="neutral">{typeLabel[q.type] || q.type}</Badge>
                        {!groupedByChapter && (
                          <span className="text-[11px] text-ink-muted truncate max-w-[260px]">
                            {q.sub} / {q.chap}
                          </span>
                        )}
                        {showErrRate && (
                          <Badge
                            data-testid="card-err-rate"
                            tone={
                              perf && perf.errRate !== null
                                ? perf.errRate >= 50
                                  ? 'danger'
                                  : perf.errRate >= 25
                                    ? 'warning'
                                    : 'success'
                                : 'neutral'
                            }
                          >
                            {perf && perf.errRate !== null
                              ? bi(
                                  `错误率 ${perf.errRate}% (${perf.wrong}/${perf.attempts})`,
                                  `Err ${perf.errRate}% (${perf.wrong}/${perf.attempts})`,
                                )
                              : bi('暂无作答', 'Unattempted')}
                          </Badge>
                        )}
                      </div>

                      {/* Action Icons with Tooltips & Extra Spacing Before Delete (Item II.8) */}
                      <div className="flex items-center gap-0.5 flex-shrink-0">
                        {tab !== 'trash' ? (
                          <>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleCardReveal(q.id);
                              }}
                              title={isRevealed ? bi('收起本题答案', 'Hide answer') : bi('查看本题答案', 'Show answer')}
                              aria-label={isRevealed ? bi('收起本题答案', 'Hide answer') : bi('查看本题答案', 'Show answer')}
                              className="h-7 px-2 rounded-lg text-xs text-ink-muted hover:text-ink hover:bg-surface-muted inline-flex items-center gap-1 cursor-pointer"
                            >
                              {isRevealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                              <span>{isRevealed ? bi('收起', 'Hide') : bi('看答案', 'Answer')}</span>
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void getSyncEngine()?.setFlag(q.id, { starred: !isStar });
                              }}
                              className={`w-7 h-7 rounded-lg inline-flex items-center justify-center hover:bg-surface-muted cursor-pointer ${
                                isStar ? 'text-amber-500' : 'text-ink-muted hover:text-ink'
                              }`}
                              title={isStar ? bi('取消收藏', 'Unstar') : bi('收藏本题', 'Star question')}
                              aria-label={isStar ? bi('取消收藏', 'Unstar') : bi('收藏本题', 'Star question')}
                            >
                              <Star className={`w-3.5 h-3.5 ${isStar ? 'fill-current' : ''}`} />
                            </button>
                            {tab === 'mistakes' && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void getSyncEngine()?.setFlag(q.id, { mistakeHidden: true });
                                  pushToast(bi('已从错题本移出（历史统计仍保留）', 'Hidden from mistakes'), 'info');
                                }}
                                title={bi('标记已掌握并移出错题本', 'Mark mastered')}
                                className="h-7 px-2 rounded-lg text-xs text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10 cursor-pointer"
                              >
                                {bi('已掌握', 'Mastered')}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onInspectQuestion(q);
                              }}
                              className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-muted cursor-pointer"
                              title={bi('查看作答记录', 'View attempt history')}
                              aria-label={bi('查看作答记录', 'View attempt history')}
                            >
                              <History className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onEditQuestion(q);
                              }}
                              className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-muted cursor-pointer"
                              title={bi('编辑题目', 'Edit question')}
                              aria-label={bi('编辑题目', 'Edit question')}
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <span className="ml-1.5 pl-1.5 border-l border-line/70 inline-flex">
                              <button
                                type="button"
                                data-testid={`lib-delete-${q.id}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleSingleSoftDelete(q);
                                }}
                                className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-ink-muted hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10 cursor-pointer"
                                title={bi('移入回收站（可撤销）', 'Move to Trash (undoable)')}
                                aria-label={bi('移入回收站', 'Move to Trash')}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </span>
                          </>
                        ) : (
                          <>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                void getSyncEngine()?.restoreQuestion(q.id);
                                pushToast(bi('题目已恢复', 'Question restored'), 'success');
                              }}
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              {bi('恢复', 'Restore')}
                            </Button>
                            <Button
                              size="sm"
                              variant="danger"
                              onClick={async () => {
                                const ok = await confirm({
                                  title: bi('彻底删除', 'Purge Permanently'),
                                  message: bi('确认永久删除这道题目吗？不可撤销。', 'Purge permanently? Cannot be undone.'),
                                  danger: true,
                                });
                                if (ok) void getSyncEngine()?.destroyQuestion(q.id);
                              }}
                            >
                              {bi('彻底删除', 'Purge')}
                            </Button>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Question Stem */}
                    <div className="text-[14.5px] font-semibold text-ink leading-snug">
                      <MediaContent text={q.q} media={q.media} highlightQuery={query} />
                    </div>

                    {/* Compact High-Contrast Options */}
                    {(q.type === 'mcq' || q.type === 'multi') && q.o.length > 0 && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[13px]">
                        {q.o.map((opt, idx) => {
                          const letter = String.fromCharCode(65 + idx);
                          const ok = isRevealed && q.a.toUpperCase().includes(letter);
                          return (
                            <div
                              key={letter}
                              data-testid={`lib-opt-${q.id}-${letter}`}
                              className={`px-2.5 py-1.5 rounded-lg border transition-colors ${
                                ok
                                  ? 'border-ink/35 bg-surface-muted text-ink font-semibold'
                                  : 'border-line bg-canvas/70 text-ink/90'
                              }`}
                            >
                              <span className="font-mono font-bold mr-1.5">{letter}.</span>
                              <HighlightedText text={opt} query={query} />
                              {ok && (
                                <span className="ml-1.5 text-[11px] font-semibold text-ink-muted">✓</span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Compact Single-Row Neutral Answer Chip + Difficulty & Topic Metadata (Items II.1 & II.2) */}
                    {isRevealed && (
                      <div
                        data-testid={`lib-answer-${q.id}`}
                        className="pt-2 border-t border-line/60 space-y-1.5 anim-fade-in"
                      >
                        {q.type === 'qa' ? (
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5 text-xs">
                              <span className="px-2 py-0.5 rounded-md bg-surface-muted border border-line text-ink font-semibold">
                                {bi('参考答案', 'Reference Answer')}
                              </span>
                              {meta.difficulty && (
                                <span className="px-2 py-0.5 rounded-md bg-canvas border border-line text-[#52525B] dark:text-[#94A3B8]">
                                  {bi('难度', 'Diff')}: {meta.difficulty}
                                </span>
                              )}
                              {meta.topic && (
                                <span
                                  title={meta.topic}
                                  className="px-2 py-0.5 rounded-md bg-canvas border border-line text-[#52525B] dark:text-[#94A3B8] truncate max-w-[320px]"
                                >
                                  {bi('考查点', 'Topic')}: {meta.topic}
                                </span>
                              )}
                            </div>
                            <div className="text-[13.5px] text-ink leading-relaxed whitespace-pre-wrap">
                              {q.a}
                            </div>
                          </div>
                        ) : q.type === 'fill' && fillBlanks.length > 1 ? (
                          <div className="flex flex-wrap items-center gap-1.5 text-xs">
                            <span className="text-ink-muted font-medium">{bi('答案', 'Ans')}</span>
                            {fillBlanks.map((alts, bIdx) => (
                              <span
                                key={bIdx}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-surface-muted border border-line text-ink font-semibold"
                              >
                                <span className="text-[10px] text-ink-muted font-mono">#{bIdx + 1}</span>
                                <span>{alts.join(' / ')}</span>
                              </span>
                            ))}
                            {meta.difficulty && (
                              <span className="px-2 py-0.5 rounded-md bg-canvas border border-line text-[#52525B] dark:text-[#94A3B8]">
                                {meta.difficulty}
                              </span>
                            )}
                            {meta.topic && (
                              <span
                                title={meta.topic}
                                className="px-2 py-0.5 rounded-md bg-canvas border border-line text-[#52525B] dark:text-[#94A3B8] truncate max-w-[280px]"
                              >
                                {meta.topic}
                              </span>
                            )}
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span
                              data-testid={`lib-answer-chip-${q.id}`}
                              className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-surface-muted border border-line text-ink font-semibold text-[13px]"
                            >
                              <span className="text-[11px] font-medium text-[#52525B] dark:text-[#94A3B8]">
                                {bi('答案', 'Ans')}
                              </span>
                              <span>{inlineAnswerText}</span>
                            </span>
                            {meta.difficulty && (
                              <span className="px-2 py-0.5 rounded-md bg-canvas border border-line text-[#52525B] dark:text-[#94A3B8]">
                                {bi('难度', 'Diff')}: {meta.difficulty}
                              </span>
                            )}
                            {meta.topic && (
                              <span
                                title={meta.topic}
                                className="px-2 py-0.5 rounded-md bg-canvas border border-line text-[#52525B] dark:text-[#94A3B8] truncate max-w-[340px]"
                              >
                                {bi('考查点', 'Topic')}: {meta.topic}
                              </span>
                            )}
                          </div>
                        )}

                        {meta.rest && (
                          <div className="text-xs text-[#52525B] dark:text-[#94A3B8] leading-relaxed whitespace-pre-wrap">
                            {meta.rest}
                          </div>
                        )}
                      </div>
                    )}
                  </Card>
                );
              })}
            </div>
          ))}

          {/* Infinite Scroll Sentinel */}
          <div ref={sentinelRef} data-testid="lib-infinite-sentinel" className="pt-2 flex justify-center">
            {visibleCount < filteredList.length ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setVisibleCount((prev) => Math.min(filteredList.length, prev + BATCH_STEP))}
                data-testid="lib-load-more-btn"
              >
                {bi(
                  `已显示 ${visibleItems.length} / ${filteredList.length} 题，继续下滑或点击加载更多`,
                  `Showing ${visibleItems.length} / ${filteredList.length} — scroll or click to load more`,
                )}
              </Button>
            ) : (
              filteredList.length > INITIAL_BATCH && (
                <span className="text-xs text-ink-muted tabular-nums py-2" data-testid="lib-all-loaded">
                  {bi(`已全部加载（共 ${filteredList.length} 题）`, `All ${filteredList.length} items loaded`)}
                </span>
              )
            )}
          </div>
        </div>
      )}

      {/* Floating Bottom Batch Action Bar (Item II.7) */}
      {selectedIds.size > 0 && (
        <div
          data-testid="library-floating-batch-bar"
          className="fixed bottom-16 md:bottom-5 left-1/2 -translate-x-1/2 z-40 max-w-[calc(100vw-1.5rem)] px-3.5 py-2.5 rounded-2xl bg-surface/95 backdrop-blur border border-accent/40 shadow-xl flex flex-wrap items-center justify-center gap-2 anim-sheet-in"
        >
          <span className="text-xs font-semibold text-accent tabular-nums px-1">
            {bi(`已选 ${selectedIds.size} 题`, `${selectedIds.size} selected`)}
          </span>
          <span aria-hidden="true" className="w-px h-4 bg-line hidden sm:inline-block" />
          {tab !== 'trash' ? (
            <>
              <Button size="sm" variant="primary" onClick={launchPracticePool}>
                <Play className="w-3.5 h-3.5" />
                {bi(`练习所选 (${selectedIds.size})`, `Practice (${selectedIds.size})`)}
              </Button>
              <Button size="sm" variant="outline" onClick={() => void handleBatchStar(true)}>
                <Star className="w-3.5 h-3.5 text-amber-500" />
                {bi('批量收藏', 'Star')}
              </Button>
              <Button size="sm" variant="outline" onClick={openBatchMoveModal} data-testid="batch-move-btn">
                <FolderInput className="w-3.5 h-3.5" />
                {bi('换科目/章节', 'Move')}
              </Button>
              <Button size="sm" variant="outline" onClick={() => exportBankJson(selectedQuestions)}>
                <Download className="w-3.5 h-3.5" />
                {bi('导出', 'Export')}
              </Button>
              <span aria-hidden="true" className="w-px h-4 bg-line hidden sm:inline-block" />
              <Button
                size="sm"
                variant="danger"
                onClick={() => void handleBatchDelete()}
                data-testid="batch-delete-btn"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {bi('批量删除', 'Delete')}
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" variant="primary" onClick={() => void handleBatchTrashRestore()}>
                <RotateCcw className="w-3.5 h-3.5" />
                {bi('批量恢复', 'Restore')}
              </Button>
              <Button size="sm" variant="danger" onClick={() => void handleBatchTrashPurge()}>
                <Trash2 className="w-3.5 h-3.5" />
                {bi('彻底删除', 'Purge')}
              </Button>
            </>
          )}
          <button
            type="button"
            onClick={() => setSelectedIds(new Set())}
            title={bi('取消选择', 'Clear selection')}
            aria-label={bi('取消选择', 'Clear selection')}
            className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-surface-muted cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Batch Move Modal */}
      <Modal
        open={moveOpen}
        onClose={() => setMoveOpen(false)}
        title={bi('批量调整科目与章节', 'Batch Move Subject & Chapter')}
        subtitle={bi(`已选 ${selectedQuestions.length} 道题目，可直接输入全新科目或章节名称`, `Moving ${selectedQuestions.length} questions — pick existing or type new names`)}
        size="sm"
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setMoveOpen(false)}>
              {bi('取消', 'Cancel')}
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={batchBusy}
              onClick={() => void handleConfirmBatchMove()}
              data-testid="confirm-batch-move-btn"
            >
              {bi(`确认移动 (${selectedQuestions.length})`, `Move (${selectedQuestions.length})`)}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-ink-muted mb-1">
              {bi('目标科目（可选或直接输入新科目名）', 'Target Subject (select or type new)')}
            </label>
            <input
              list="batch-move-sub-list"
              value={moveSub}
              onChange={(e) => setMoveSub(e.target.value)}
              data-testid="batch-move-sub-input"
              placeholder={bi('输入或选择科目名称', 'Subject name')}
              className="w-full h-9 px-3 rounded-xl bg-canvas border border-line text-sm text-ink outline-none focus:border-accent"
            />
            <datalist id="batch-move-sub-list">
              {subjects.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
            {subjects.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mt-2">
                {subjects.slice(0, 8).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setMoveSub(s)}
                    className={`px-2 py-0.5 rounded-md border text-[11px] transition-colors cursor-pointer ${
                      moveSub === s
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-line bg-canvas text-ink-muted hover:text-ink'
                    }`}
                  >
                    {s}
                  </button>
                ))}
              </div>
            )}
          </div>

          <label className="flex items-center gap-2 text-xs text-ink cursor-pointer select-none">
            <input
              type="checkbox"
              checked={keepOriginalChap}
              onChange={(e) => setKeepOriginalChap(e.target.checked)}
              className="accent-[var(--accent)]"
            />
            <span>{bi('保留各题目原本的章节名称（仅跨科目归档）', 'Keep original chapter names (move subject only)')}</span>
          </label>

          {!keepOriginalChap && (
            <div>
              <label className="block text-xs font-medium text-ink-muted mb-1">
                {bi('目标章节（可选或直接输入新章节名）', 'Target Chapter (select or type new)')}
              </label>
              <input
                list="batch-move-chap-list"
                value={moveChap}
                onChange={(e) => setMoveChap(e.target.value)}
                data-testid="batch-move-chap-input"
                placeholder={bi('输入或选择章节名称', 'Chapter name')}
                className="w-full h-9 px-3 rounded-xl bg-canvas border border-line text-sm text-ink outline-none focus:border-accent"
              />
              <datalist id="batch-move-chap-list">
                {moveSubjectChapters.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
              {moveSubjectChapters.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mt-2 max-h-24 overflow-y-auto custom-scroll">
                  {moveSubjectChapters.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setMoveChap(c)}
                      className={`px-2 py-0.5 rounded-md border text-[11px] transition-colors cursor-pointer ${
                        moveChap === c
                          ? 'border-accent bg-accent-soft text-accent'
                          : 'border-line bg-canvas text-ink-muted hover:text-ink'
                      }`}
                    >
                      {c}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
};
