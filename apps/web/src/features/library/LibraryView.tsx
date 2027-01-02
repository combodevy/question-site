import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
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
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import { isSafeKey, parseFillBlanks, type Question, type QuestionType } from '@qs/shared';
import type { LocalQuestion } from '@/db';
import type { LiveStudySnapshot, StudyStats } from '@/sync/hooks';
import { useAnimatedPresence, useLastValue } from '@/hooks/useAnimatedPresence';
import { getSyncEngine } from '@/sync/engine';
import { useAuthStore } from '@/store/useAuthStore';
import { useQuizStore } from '@/store/useQuizStore';
import { useUiStore } from '@/store/useUiStore';
import { useBi } from '@/i18n/useBi';
import { isEditableEventTarget } from '@/lib/sidebar';
import { getUnreferencedMedia, matchesSearchQuery, naturalCompare } from '@/lib/text';
import {
  applyDragSelectionLive,
  applyRangeToBase,
  canShowSelectHint,
  clearSelectionState,
  computeAutoScrollDelta,
  countSelectionScope,
  createEmptySelectionState,
  dismissSelectHint,
  finalizeDragSelection,
  findCardIndexByY,
  getChapterCheckState,
  invertFilteredSelection,
  keepOnlyVisibleSelection,
  pruneNonExistentSelection,
  recordSelectHintShown,
  resetSelectionAnchor,
  selectAllFilteredSelection,
  selectChapterSelection,
  selectRangeSelection,
  shiftFocusSelection,
  toggleItemSelection,
  toggleSelectAllFilteredSelection,
  undoSelectionState,
  type CardRectEntry,
  type LibrarySelectionState,
  type SelectionRangeMode,
} from '@/lib/librarySelection';
import {
  computeQuestionPerfMap,
  isErrorRateSort,
  matchesMasteryFilter,
  sortQuestions,
  type LibrarySortKey,
  type MasteryFilter,
} from '@/lib/libraryUtils';
import type { ExportScopePreset } from '@/features/library/PrintExportModal';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { CustomSelect } from '@/components/ui/CustomSelect';
import { ComboSelect } from '@/components/ui/ComboSelect';
import {
  SubjectChapterCascader,
  type CascaderSubjectNode,
} from '@/components/ui/SubjectChapterCascader';
import { RollingNumber } from '@/components/ui/RollingNumber';
import { EmptyState } from '@/components/ui/EmptyState';
import { MediaContent } from '@/components/ui/MediaContent';
import { Modal } from '@/components/ui/Modal';
import { TrueFalseMark } from '@/components/ui/TrueFalseMark';

type LibraryTab = 'all' | 'mistakes' | 'starred' | 'trash';

interface LibraryViewProps {
  data: LiveStudySnapshot;
  stats: StudyStats;
  jumpFilter?: { sub: string; chap: string; nonce: number } | null;
  onConsumeJumpFilter?: () => void;
  onEditQuestion: (q: LocalQuestion | null, presetSub?: string, presetChap?: string) => void;
  onInspectQuestion: (q: LocalQuestion) => void;
  onOpenImport: () => void;
  onOpenBankManager: () => void;
  onOpenPrintExport: (
    preset?: ExportScopePreset,
    ctx?: { selected?: LocalQuestion[]; filtered?: LocalQuestion[] },
  ) => void;
}

const INITIAL_BATCH = 30;
const BATCH_STEP = 30;

interface StoredLibraryPrefs {
  tab?: LibraryTab;
  sub?: string;
  chap?: string;
  type?: 'all' | QuestionType;
  mastery?: MasteryFilter;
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

export const LibraryView: React.FC<LibraryViewProps> = ({
  data,
  stats,
  jumpFilter,
  onConsumeJumpFilter,
  onEditQuestion,
  onInspectQuestion,
  onOpenImport,
  onOpenBankManager,
  onOpenPrintExport,
}) => {
  const { bi } = useBi();
  const user = useAuthStore((s) => s.user);
  const { confirm, prompt, pushToast, sidebarCollapsed, setBatchBarActive } = useUiStore();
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

  // Unified Selection Model (selectedIds, anchorId, focusId, rangeBase, history)
  const [selection, setSelection] = useState<LibrarySelectionState>(() =>
    createEmptySelectionState(),
  );
  const selectedIds = selection.selectedIds;
  const isSelecting = selectedIds.size >= 1;

  const [shiftHeld, setShiftHeld] = useState(false);
  const [dragBadge, setDragBadge] = useState<{ x: number; y: number; count: number } | null>(null);
  const [hintVisible, setHintVisible] = useState(false);
  const prevSelectingRef = useRef(false);
  const cardElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const suppressClickUntilRef = useRef(0);
  const pendingFocusIdRef = useRef<string | null>(null);
  const [loadedPrefKey, setLoadedPrefKey] = useState(prefKey);

  const { mounted: batchBarMounted, phase: batchBarPhase } = useAnimatedPresence(
    selectedIds.size > 0,
    200,
  );
  const lastSelectedCount = useLastValue(selectedIds.size > 0 ? selectedIds.size : null) || 0;
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveSub, setMoveSub] = useState('');
  const [moveChap, setMoveChap] = useState('');
  const [keepOriginalChap, setKeepOriginalChap] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);

  // Reload remembered dropdown prefs cleanly on account switch without overwriting new user's storage
  useEffect(() => {
    if (loadedPrefKey === prefKey) return;
    const saved = readLibraryPrefs(prefKey);
    setTab(
      saved.tab && ['all', 'mistakes', 'starred', 'trash'].includes(saved.tab) ? saved.tab : 'all',
    );
    setSubFilter(saved.sub || 'all');
    setChapFilter(saved.chap || 'all');
    setTypeFilter(
      saved.type && ['all', 'mcq', 'multi', 'tf', 'fill', 'qa'].includes(saved.type)
        ? saved.type
        : 'all',
    );
    setMasteryFilter(
      saved.mastery && ['all', 'unattempted', 'wrong', 'correct'].includes(saved.mastery)
        ? saved.mastery
        : 'all',
    );
    setSortBy(saved.sort && VALID_SORTS.includes(saved.sort) ? saved.sort : 'default');
    setShowAllAnswers(typeof saved.showAllAnswers === 'boolean' ? saved.showAllAnswers : true);
    const nextOverrides = new Map<string, boolean>();
    if (saved.cardAnswerOverrides && typeof saved.cardAnswerOverrides === 'object') {
      for (const [k, v] of Object.entries(saved.cardAnswerOverrides)) {
        if (typeof v === 'boolean') nextOverrides.set(k, v);
      }
    }
    setCardAnswerOverrides(nextOverrides);
    setSelection(createEmptySelectionState());
    setLoadedPrefKey(prefKey);
  }, [prefKey, loadedPrefKey]);

  // Show shortcut hint on entering selecting mode (max 3 times or until dismissed)
  useEffect(() => {
    if (!prevSelectingRef.current && isSelecting) {
      if (canShowSelectHint()) {
        recordSelectHintShown();
        setHintVisible(true);
      }
    } else if (!isSelecting) {
      setHintVisible(false);
    }
    prevSelectingRef.current = isSelecting;
  }, [isSelecting]);

  // Track Shift key held state to suppress text selection while Shift-selecting
  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      if (e.key === 'Shift') setShiftHeld(true);
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') setShiftHeld(false);
    };
    const onBlur = () => setShiftHeld(false);
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  // Close More dropdown on outside click / Escape
  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (e: PointerEvent | MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setMoreOpen(false);
      }
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [moreOpen]);

  // Sync external jumps from BankManagerModal and consume once applied
  useEffect(() => {
    if (!jumpFilter) return;
    setTab('all');
    setSubFilter(jumpFilter.sub || 'all');
    setChapFilter(jumpFilter.chap || 'all');
    setVisibleCount(INITIAL_BATCH);
    setSelection((prev) => resetSelectionAnchor(prev));
    onConsumeJumpFilter?.();
  }, [jumpFilter?.nonce, jumpFilter, onConsumeJumpFilter]);

  // Notify BackToTop FAB whenever floating batch bar is visible on mobile
  useEffect(() => {
    setBatchBarActive(selectedIds.size > 0);
    return () => setBatchBarActive(false);
  }, [selectedIds.size, setBatchBarActive]);

  // Reset rendered window and range anchor whenever filter or sort changes (selection is preserved!)
  useEffect(() => {
    setVisibleCount(INITIAL_BATCH);
    setSelection((prev) => resetSelectionAnchor(prev));
  }, [tab, subFilter, chapFilter, typeFilter, masteryFilter, query, sortBy]);

  // Persist library preferences including global answer toggle AND per-card overrides
  useEffect(() => {
    if (loadedPrefKey !== prefKey) return;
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
    loadedPrefKey,
    tab,
    subFilter,
    chapFilter,
    typeFilter,
    masteryFilter,
    sortBy,
    showAllAnswers,
    cardAnswerOverrides,
  ]);

  const subjects = useMemo(() => stats.subjectTree.map((s) => s.sub), [stats.subjectTree]);

  useEffect(() => {
    if (loadedPrefKey !== prefKey || tab === 'trash' || stats.subjectTree.length === 0) return;
    if (subFilter !== 'all' && !subjects.includes(subFilter)) {
      setSubFilter('all');
      setChapFilter('all');
    }
  }, [subjects, subFilter, stats.subjectTree.length, loadedPrefKey, prefKey, tab]);

  const chapters = useMemo(() => {
    if (subFilter === 'all') {
      const set = new Set<string>();
      stats.subjectTree.forEach((s) => s.chapters.forEach((c) => set.add(c.chap)));
      return Array.from(set).sort(naturalCompare);
    }
    return stats.subjectTree.find((s) => s.sub === subFilter)?.chapters.map((c) => c.chap) || [];
  }, [stats.subjectTree, subFilter]);

  useEffect(() => {
    if (loadedPrefKey !== prefKey || tab === 'trash' || stats.subjectTree.length === 0) return;
    if (chapFilter !== 'all' && !chapters.includes(chapFilter)) {
      setChapFilter('all');
    }
  }, [chapters, chapFilter, stats.subjectTree.length, loadedPrefKey, prefKey, tab]);

  const perfMap = useMemo(() => computeQuestionPerfMap(data.history), [data.history]);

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

  // Build cascading Subject -> Chapter tree with live counts for the active tab
  const cascaderNodes = useMemo<CascaderSubjectNode[]>(() => {
    if (tab === 'all') {
      return stats.subjectTree.map((s) => ({
        sub: s.sub,
        count: s.total,
        chapters: s.chapters.map((c) => ({ chap: c.chap, count: c.total })),
      }));
    }
    const subMap = new Map<string, { count: number; chaps: Map<string, number> }>();
    for (const q of baseList) {
      let entry = subMap.get(q.sub);
      if (!entry) {
        entry = { count: 0, chaps: new Map() };
        subMap.set(q.sub, entry);
      }
      entry.count += 1;
      entry.chaps.set(q.chap, (entry.chaps.get(q.chap) || 0) + 1);
    }
    if (tab !== 'trash') {
      // Preserve full subject tree structure (with 0-count items hidden unless currently selected)
      const nodes: CascaderSubjectNode[] = [];
      for (const s of stats.subjectTree) {
        const hit = subMap.get(s.sub);
        if (!hit && subFilter !== s.sub) continue;
        const chaps = s.chapters
          .filter((c) => (hit?.chaps.get(c.chap) || 0) > 0 || (subFilter === s.sub && chapFilter === c.chap))
          .map((c) => ({ chap: c.chap, count: hit?.chaps.get(c.chap) || 0 }));
        nodes.push({
          sub: s.sub,
          count: hit?.count || 0,
          chapters: chaps,
        });
      }
      return nodes;
    }
    return Array.from(subMap.entries())
      .sort(([a], [b]) => naturalCompare(a, b))
      .map(([sub, entry]) => ({
        sub,
        count: entry.count,
        chapters: Array.from(entry.chaps.entries())
          .sort(([a], [b]) => naturalCompare(a, b))
          .map(([chap, count]) => ({ chap, count })),
      }));
  }, [tab, stats.subjectTree, baseList, subFilter, chapFilter]);

  const filteredList = useMemo(() => {
    const qLower = query.trim();
    const matched = baseList.filter((item) => {
      if (subFilter !== 'all' && item.sub !== subFilter) return false;
      if (chapFilter !== 'all' && item.chap !== chapFilter) return false;
      if (typeFilter !== 'all' && item.type !== typeFilter) return false;
      if (masteryFilter !== 'all' && !matchesMasteryFilter(masteryFilter, perfMap.get(item.id))) {
        return false;
      }
      if (qLower) {
        const hay = `${item.q}\n${item.o.join('\n')}\n${item.a}\n${item.d}\n${item.sub}\n${item.chap}`;
        if (!matchesSearchQuery(hay, qLower)) return false;
      }
      return true;
    });
    return sortQuestions(matched, sortBy, perfMap);
  }, [baseList, subFilter, chapFilter, typeFilter, masteryFilter, query, sortBy, perfMap]);

  const filteredIds = useMemo(() => filteredList.map((q) => q.id), [filteredList]);

  const visibleItems = useMemo(
    () => filteredList.slice(0, visibleCount),
    [filteredList, visibleCount],
  );

  // Full filtered IDs per chapter (including unloaded items past visibleCount)
  const chapterIdsMap = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const q of filteredList) {
      const key = `${q.sub}\u0000${q.chap}`;
      const arr = m.get(key);
      if (arr) arr.push(q.id);
      else m.set(key, [q.id]);
    }
    return m;
  }, [filteredList]);

  // Group visible items by chapter when using default sort (Item II.3)
  const groupedByChapter = sortBy === 'default';
  const chapterSections = useMemo(() => {
    if (!groupedByChapter) {
      return [
        {
          key: '__flat__',
          sub: '',
          chap: '',
          totalInChapter: filteredList.length,
          chapterIds: filteredIds,
          items: visibleItems,
        },
      ];
    }
    const groups: Array<{
      key: string;
      sub: string;
      chap: string;
      totalInChapter: number;
      chapterIds: string[];
      items: LocalQuestion[];
    }> = [];
    for (const q of visibleItems) {
      const key = `${q.sub}\u0000${q.chap}`;
      const last = groups[groups.length - 1];
      if (last && last.key === key) {
        last.items.push(q);
      } else {
        const ids = chapterIdsMap.get(key) || [q.id];
        groups.push({
          key,
          sub: q.sub,
          chap: q.chap,
          totalInChapter: ids.length,
          chapterIds: ids,
          items: [q],
        });
      }
    }
    return groups;
  }, [groupedByChapter, visibleItems, filteredList.length, filteredIds, chapterIdsMap]);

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

  // Prune only IDs that no longer exist in the active pool (keep out-of-filter selections!)
  const poolForSelection = tab === 'trash' ? data.trashQuestions : data.questions;
  const poolIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const existingSet = new Set(poolForSelection.map((q) => q.id));
    poolIdsRef.current = existingSet;
    setSelection((prev) => pruneNonExistentSelection(prev, existingSet));
  }, [poolForSelection]);

  // Focus & scroll card into view after keyboard navigation / expansion
  useEffect(() => {
    const targetId = pendingFocusIdRef.current;
    if (!targetId) return;
    const el = cardElsRef.current.get(targetId);
    if (el) {
      pendingFocusIdRef.current = null;
      el.focus({ preventScroll: true });
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [visibleItems, selection.focusId]);

  const selectionScope = useMemo(
    () => countSelectionScope(selectedIds, filteredIds),
    [selectedIds, filteredIds],
  );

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

  const handleItemSelectClick = (
    id: string,
    e: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean },
  ) => {
    if (e.shiftKey) {
      setSelection((prev) => selectRangeSelection(prev, id, filteredIds));
    } else {
      // Plain click or Ctrl/Cmd + click both toggle the item and update anchor
      setSelection((prev) => toggleItemSelection(prev, id));
    }
  };

  const handleCardSurfaceClick = (e: React.MouseEvent<HTMLDivElement>, id: string) => {
    if (Date.now() < suppressClickUntilRef.current) return;
    // Non-selecting mode: clicking card empty surface does nothing to prevent accidental selection
    if (!isSelecting) return;
    const sel = window.getSelection?.()?.toString() || '';
    if (sel.length > 0) return;
    const target = e.target as HTMLElement | null;
    if (
      target?.closest(
        'button, a, input, select, textarea, label, [data-select-gutter="true"], [data-no-card-toggle="true"]',
      )
    ) {
      return;
    }
    handleItemSelectClick(id, e);
  };

  const handleGutterClick = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (Date.now() < suppressClickUntilRef.current) return;
    handleItemSelectClick(id, e);
  };

  const handleUndoSelection = () => {
    setSelection((prev) => {
      if (prev.history.length === 0) return prev;
      return undoSelectionState(prev, poolIdsRef.current);
    });
  };

  // Drag-marquee selection from the left selection gutter (with quadratic auto-scroll + binary search hit test)
  const filteredIdsRef = useRef(filteredIds);
  filteredIdsRef.current = filteredIds;
  const visibleItemsRef = useRef(visibleItems);
  visibleItemsRef.current = visibleItems;
  const visibleCountRef = useRef(visibleCount);
  visibleCountRef.current = visibleCount;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;

  const dragSessionRef = useRef<{
    startId: string;
    startIdx: number;
    startX: number;
    startY: number;
    clientX: number;
    clientY: number;
    mode: SelectionRangeMode;
    baseSet: Set<string>;
    active: boolean;
    lastHitId: string;
    rafId: number | null;
  } | null>(null);

  const collectVisibleCardRects = (): CardRectEntry[] => {
    const rects: CardRectEntry[] = [];
    for (const q of visibleItemsRef.current) {
      const el = cardElsRef.current.get(q.id);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      rects.push({ id: q.id, top: r.top, bottom: r.bottom });
    }
    return rects;
  };

  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  const handleGutterMouseDown = (e: React.MouseEvent, id: string) => {
    if (e.button !== 0) return;
    if (e.shiftKey) {
      // Prevent browser text highlight on Shift+click; let click handler run selectRangeSelection
      e.preventDefault();
      return;
    }
    dragCleanupRef.current?.();
    const startIdx = filteredIdsRef.current.indexOf(id);
    if (startIdx === -1) return;

    const baseSet = new Set(selectionRef.current.selectedIds);
    const mode: SelectionRangeMode = baseSet.has(id) ? 'remove' : 'add';

    dragSessionRef.current = {
      startId: id,
      startIdx,
      startX: e.clientX,
      startY: e.clientY,
      clientX: e.clientX,
      clientY: e.clientY,
      mode,
      baseSet,
      active: false,
      lastHitId: id,
      rafId: null,
    };

    const applyHitAtPointer = (cx: number, cy: number) => {
      const sess = dragSessionRef.current;
      if (!sess || !sess.active) return;
      const rects = collectVisibleCardRects();
      const rectIdx = findCardIndexByY(rects, cy);
      if (rectIdx === -1) return;
      const hitId = rects[rectIdx].id;
      const hitGlobalIdx = filteredIdsRef.current.indexOf(hitId);
      if (hitGlobalIdx === -1) return;
      sess.lastHitId = hitId;

      const nextSelected = applyRangeToBase(
        sess.baseSet,
        filteredIdsRef.current,
        sess.startIdx,
        hitGlobalIdx,
        sess.mode,
      );
      setSelection((prev) =>
        applyDragSelectionLive(
          prev,
          sess.baseSet,
          filteredIdsRef.current,
          sess.startIdx,
          hitGlobalIdx,
          sess.mode,
        ),
      );
      setDragBadge({ x: cx, y: cy, count: nextSelected.size });

      // Proactively load more cards if dragging near the end of rendered window
      if (
        rectIdx >= rects.length - 3 &&
        visibleCountRef.current < filteredIdsRef.current.length
      ) {
        setVisibleCount((prev) => Math.min(filteredIdsRef.current.length, prev + BATCH_STEP));
      }
    };

    const startAutoScrollLoop = () => {
      const tick = () => {
        const sess = dragSessionRef.current;
        if (!sess || !sess.active) return;
        const delta = computeAutoScrollDelta(sess.clientY, 0, window.innerHeight, 60, 20);
        if (delta !== 0) {
          window.scrollBy({ top: delta, behavior: 'instant' as ScrollBehavior });
          applyHitAtPointer(sess.clientX, sess.clientY);
        }
        sess.rafId = window.requestAnimationFrame(tick);
      };
      const sess = dragSessionRef.current;
      if (sess && sess.rafId === null) {
        sess.rafId = window.requestAnimationFrame(tick);
      }
    };

    const onMouseMove = (ev: MouseEvent) => {
      const sess = dragSessionRef.current;
      if (!sess) return;
      sess.clientX = ev.clientX;
      sess.clientY = ev.clientY;
      if (!sess.active) {
        const dist = Math.hypot(ev.clientX - sess.startX, ev.clientY - sess.startY);
        if (dist < 4) return;
        sess.active = true;
        window.getSelection?.()?.removeAllRanges();
        startAutoScrollLoop();
      }
      applyHitAtPointer(ev.clientX, ev.clientY);
    };

    const cleanupDrag = () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('blur', onMouseUp);
      const sess = dragSessionRef.current;
      if (sess?.rafId !== null && sess?.rafId !== undefined) {
        window.cancelAnimationFrame(sess.rafId);
      }
      dragSessionRef.current = null;
      if (dragCleanupRef.current === cleanupDrag) {
        dragCleanupRef.current = null;
      }
      setDragBadge(null);
    };

    dragCleanupRef.current = cleanupDrag;

    const onMouseUp = () => {
      const sess = dragSessionRef.current;
      if (sess?.active) {
        const endId = sess.lastHitId;
        const base = sess.baseSet;
        suppressClickUntilRef.current = Date.now() + 90;
        setSelection((prev) => finalizeDragSelection(prev, base, endId));
      }
      cleanupDrag();
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('blur', onMouseUp);
  };

  const toggleSelectAllFiltered = () => {
    if (filteredIds.length === 0) return;
    setSelection((prev) => toggleSelectAllFilteredSelection(prev, filteredIds));
  };

  const invertCurrentSelection = () => {
    if (filteredIds.length === 0) return;
    setSelection((prev) => invertFilteredSelection(prev, filteredIds));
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

  const hasActiveFilter = activeFilterChips.length > 0;

  const resetFilters = () => {
    setQuery('');
    setSubFilter('all');
    setChapFilter('all');
    setTypeFilter('all');
    setMasteryFilter('all');
    setVisibleCount(INITIAL_BATCH);
  };

  // Grouped Sort Options (Item II.6)
  const sortGroups = [
    {
      label: bi('默认与复习', 'Default & Review'),
      options: [
        { value: 'default', label: bi('默认顺序（按章节分组）', 'Default (By Chapter)') },
        { value: 'sm2_due', label: bi('复习到期优先 (SM-2)', 'Due for Review (SM-2)') },
      ],
    },
    {
      label: bi('错误相关', 'Mistakes'),
      options: [
        { value: 'err_rate_desc', label: bi('错误率：高到低', 'Error Rate: High-Low') },
        { value: 'err_rate_asc', label: bi('错误率：低到高', 'Error Rate: Low-High') },
        { value: 'err_count_desc', label: bi('错题次数最多', 'Most Mistakes') },
      ],
    },
    {
      label: bi('作答次数', 'Attempts'),
      options: [
        { value: 'attempts_desc', label: bi('作答次数多到少', 'Attempts: High-Low') },
        { value: 'attempts_asc', label: bi('作答次数少到多', 'Attempts: Low-High') },
      ],
    },
    {
      label: bi('字母与其他', 'Alphabetical & Other'),
      options: [
        { value: 'alpha_asc', label: bi('首字母 A 到 Z', 'Alpha A-Z') },
        { value: 'alpha_desc', label: bi('首字母 Z 到 A', 'Alpha Z-A') },
        { value: 'ans_asc', label: bi('按答案排序', 'By Answer') },
        { value: 'updated_desc', label: bi('最近编辑', 'Recently Edited') },
      ],
    },
  ];

  const selectedQuestions = useMemo(() => {
    if (selectedIds.size === 0) return [];
    const inFilter = filteredList.filter((q) => selectedIds.has(q.id));
    if (inFilter.length === selectedIds.size) return inFilter;
    const seen = new Set(inFilter.map((q) => q.id));
    const extras = poolForSelection.filter((q) => selectedIds.has(q.id) && !seen.has(q.id));
    return [...inFilter, ...extras];
  }, [filteredList, poolForSelection, selectedIds]);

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
    if (!isSafeKey(targetSub)) {
      pushToast(bi('科目名称不合法，请更换其他名称', 'Invalid subject name'), 'warning');
      return;
    }
    if (targetSub.length > 200) {
      pushToast(bi('科目名称不能超过 200 个字符', 'Subject name cannot exceed 200 characters'), 'warning');
      return;
    }
    if (!keepOriginalChap && !targetChap) {
      pushToast(bi('请填写目标章节（或勾选保留原章节名）', 'Target chapter is required'), 'warning');
      return;
    }
    if (!keepOriginalChap && !isSafeKey(targetChap)) {
      pushToast(bi('章节名称不合法，请更换其他名称', 'Invalid chapter name'), 'warning');
      return;
    }
    if (!keepOriginalChap && targetChap.length > 200) {
      pushToast(bi('章节名称不能超过 200 个字符', 'Chapter name cannot exceed 200 characters'), 'warning');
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
      setSelection((prev) => clearSelectionState(prev));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pushToast(bi(`移动失败：${msg}`, `Move failed: ${msg}`), 'error');
    } finally {
      setBatchBusy(false);
    }
  };

  // Single-card delete: immediate soft-delete + Undo Toast (Item II.8)
  const handleSingleSoftDelete = (q: LocalQuestion) => {
    const engine = getSyncEngine();
    if (!engine) return;
    void engine
      .softDeleteQuestions([q.id])
      .then(() => {
        pushToast(bi('已移入回收站', 'Moved to Trash'), 'info', {
          durationMs: 5500,
          action: {
            label: bi('撤销', 'Undo'),
            onClick: () => {
              void engine
                .restoreQuestion(q.id)
                .then(() => pushToast(bi('已撤销删除', 'Restored question'), 'success'))
                .catch((err) => {
                  const msg = err instanceof Error ? err.message : String(err);
                  pushToast(bi(`恢复失败：${msg}`, `Restore failed: ${msg}`), 'error');
                });
            },
          },
        });
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        pushToast(bi(`删除失败：${msg}`, `Delete failed: ${msg}`), 'error');
      });
  };

  const handleBatchDelete = async () => {
    if (selectedQuestions.length === 0) return;
    const ids = selectedQuestions.map((q) => q.id);
    const count = ids.length;
    const engine = getSyncEngine();
    if (!engine) return;
    try {
      await engine.softDeleteQuestions(ids, 'batch-delete');
      setSelection((prev) => clearSelectionState(prev));
      pushToast(bi(`已移入回收站 ${count} 题`, `Moved ${count} items to Trash`), 'info', {
        durationMs: 6000,
        action: {
          label: bi('撤销', 'Undo'),
          onClick: () => {
            void (async () => {
              try {
                await engine.restoreQuestionsBatch(ids);
                pushToast(bi(`已恢复 ${count} 道题目`, `Restored ${count} questions`), 'success');
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                pushToast(bi(`恢复失败：${msg}`, `Restore failed: ${msg}`), 'error');
              }
            })();
          },
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pushToast(bi(`删除失败：${msg}`, `Delete failed: ${msg}`), 'error');
    }
  };

  const handleBatchDeleteRef = useRef(handleBatchDelete);
  handleBatchDeleteRef.current = handleBatchDelete;

  const toggleCardRevealRef = useRef(toggleCardReveal);
  toggleCardRevealRef.current = toggleCardReveal;

  // Global keyboard selection & roving card focus navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableEventTarget(e.target)) return;
      if (moveOpen || moreOpen) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (document.querySelector('[data-select-open="true"]')) return;

      const mod = e.ctrlKey || e.metaKey;
      const key = e.key;
      const ids = filteredIdsRef.current;

      // Ctrl/Cmd + A => Select all filtered; Ctrl/Cmd + Shift + A => Invert filtered
      if (mod && !e.altKey && (key === 'a' || key === 'A')) {
        if (ids.length === 0) return;
        e.preventDefault();
        if (e.shiftKey) {
          setSelection((prev) => invertFilteredSelection(prev, ids));
        } else {
          setSelection((prev) => selectAllFilteredSelection(prev, ids));
        }
        return;
      }

      // Ctrl/Cmd + Z => Undo last selection change
      if (mod && !e.shiftKey && !e.altKey && (key === 'z' || key === 'Z')) {
        if (selectionRef.current.history.length > 0) {
          e.preventDefault();
          setSelection((prev) => undoSelectionState(prev, poolIdsRef.current));
        }
        return;
      }

      // Escape => Clear selection and exit selecting mode
      if (key === 'Escape' && selectionRef.current.selectedIds.size > 0) {
        e.preventDefault();
        setSelection((prev) => clearSelectionState(prev));
        return;
      }

      // Delete => Batch soft-delete selected items (into Trash with Undo toast)
      if (key === 'Delete' && !mod && !e.altKey && selectionRef.current.selectedIds.size > 0 && tab !== 'trash') {
        e.preventDefault();
        void handleBatchDeleteRef.current();
        return;
      }

      if (mod || e.altKey || ids.length === 0) return;

      // Vertical card focus navigation: ArrowUp / ArrowDown / J / K / Home / End (+ Shift range)
      const isDown = key === 'ArrowDown' || (!e.shiftKey && (key === 'j' || key === 'J'));
      const isUp = key === 'ArrowUp' || (!e.shiftKey && (key === 'k' || key === 'K'));
      const isHome = key === 'Home';
      const isEnd = key === 'End';

      if (isDown || isUp || isHome || isEnd) {
        const curFocus = selectionRef.current.focusId;
        const curIdx = curFocus ? ids.indexOf(curFocus) : -1;
        let nextIdx = curIdx;
        if (isHome) nextIdx = 0;
        else if (isEnd) nextIdx = ids.length - 1;
        else if (isDown) nextIdx = curIdx === -1 ? 0 : Math.min(ids.length - 1, curIdx + 1);
        else if (isUp) nextIdx = curIdx === -1 ? 0 : Math.max(0, curIdx - 1);

        const nextId = ids[nextIdx];
        if (!nextId) return;
        e.preventDefault();

        if (nextIdx >= visibleCountRef.current) {
          setVisibleCount((prev) => Math.min(ids.length, Math.max(prev, nextIdx + BATCH_STEP)));
        }
        pendingFocusIdRef.current = nextId;

        const isShiftRangeKey =
          e.shiftKey && (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End');
        if (isShiftRangeKey) {
          setSelection((prev) => shiftFocusSelection(prev, nextId, ids));
        } else {
          setSelection((prev) => (prev.focusId === nextId ? prev : { ...prev, focusId: nextId }));
        }

        // If already mounted, focus immediately
        const el = cardElsRef.current.get(nextId);
        if (el) {
          pendingFocusIdRef.current = null;
          el.focus({ preventScroll: true });
          el.scrollIntoView({ block: 'nearest' });
        }
        return;
      }

      // Space => Toggle focused card selection (prevent page scroll)
      if (key === ' ') {
        const targetEl = e.target as HTMLElement | null;
        if (targetEl?.closest('button, a, [data-testid^="lib-chapter-select-"]')) return;
        const cardEl = targetEl?.closest('[data-lib-card-id]') as HTMLElement | null;
        const targetId = cardEl?.getAttribute('data-lib-card-id') || selectionRef.current.focusId;
        if (!targetId) return;
        e.preventDefault();
        setSelection((prev) => toggleItemSelection(prev, targetId));
        return;
      }

      // Enter on focused card container => keep existing reveal/collapse behavior
      if (key === 'Enter') {
        const targetEl = e.target as HTMLElement | null;
        if (targetEl?.hasAttribute('data-lib-card-id')) {
          const targetId = targetEl.getAttribute('data-lib-card-id');
          if (targetId) {
            e.preventDefault();
            toggleCardRevealRef.current(targetId);
          }
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [moveOpen, moreOpen, tab]);

  const handleBatchStar = async (starred: boolean) => {
    const engine = getSyncEngine();
    if (!engine || selectedQuestions.length === 0) return;
    const ids = selectedQuestions.map((q) => q.id);
    await engine.setFlagsBatch(ids, { starred });
    pushToast(
      starred
        ? bi(`已收藏 ${ids.length} 道题目`, `Starred ${ids.length} questions`)
        : bi(`已取消收藏 ${ids.length} 道题目`, `Unstarred ${ids.length} questions`),
      'success',
    );
  };

  const handleBatchTrashRestore = async () => {
    const engine = getSyncEngine();
    if (!engine || selectedQuestions.length === 0) return;
    const ids = selectedQuestions.map((q) => q.id);
    const count = ids.length;
    await engine.restoreQuestionsBatch(ids);
    setSelection((prev) => clearSelectionState(prev));
    pushToast(bi(`已恢复 ${count} 道题目`, `Restored ${count} questions`), 'success');
  };

  const handleBatchTrashPurge = async () => {
    const engine = getSyncEngine();
    if (!engine || selectedQuestions.length === 0) return;
    const ids = selectedQuestions.map((q) => q.id);
    const count = ids.length;
    const ok = await confirm({
      title: bi('批量彻底删除', 'Batch Purge Permanently'),
      message: bi(
        `确认永久彻底删除选中的 ${count} 道回收站题目吗？此操作不可撤销！`,
        `Permanently destroy ${count} selected questions? Cannot be undone!`,
      ),
      danger: true,
    });
    if (!ok) return;
    await engine.destroyQuestionsBatch(ids);
    setSelection((prev) => clearSelectionState(prev));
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
    setSelection(createEmptySelectionState());
    pushToast(bi('回收站已清空', 'Trash emptied'), 'info');
  };

  const showErrRate = isErrorRateSort(sortBy);

  const moveSubjectChapters = useMemo(() => {
    const s = stats.subjectTree.find((item) => item.sub === moveSub.trim());
    return s ? s.chapters.map((c) => c.chap).sort(naturalCompare) : [];
  }, [stats.subjectTree, moveSub]);

  const allFilteredSelected =
    filteredIds.length > 0 && selectionScope.inFilter === filteredIds.length;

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
    <div className={`space-y-4 ${selectedIds.size > 0 ? 'pb-52 sm:pb-24 md:pb-20' : ''}`}>
      {/* Clean 3-Action Header */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 sm:gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="w-9 h-9 rounded-xl bg-accent-soft text-accent inline-flex items-center justify-center flex-shrink-0">
            <LibraryIcon className="w-4 h-4" />
          </span>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-ink truncate">
            {bi('题库管理', 'Question Library')}
          </h1>
          <span className="px-2 py-0.5 rounded-full bg-surface-muted border border-line text-xs font-medium text-ink-muted tabular-nums inline-flex items-baseline gap-0.5 flex-shrink-0">
            <RollingNumber value={data.questions.length} />
            {bi(' 题', '')}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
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
                className={`absolute left-0 sm:left-auto sm:right-0 mt-1.5 w-44 rounded-xl bg-surface border border-line shadow-lg py-1 z-30 ${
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
                  data-testid="lib-more-export-btn"
                  onClick={() => {
                    setMoreOpen(false);
                    const isFiltered =
                      tab !== 'trash' &&
                      filteredList.length > 0 &&
                      filteredList.length < data.questions.length;
                    onOpenPrintExport(
                      isFiltered
                        ? { kind: 'filtered', questions: filteredList }
                        : { kind: 'all' },
                      {
                        selected: tab !== 'trash' ? selectedQuestions : [],
                        filtered: tab !== 'trash' ? filteredList : [],
                      },
                    );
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
      <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-2.5">
        <div
          className="w-full sm:w-auto grid grid-cols-2 sm:inline-flex items-center gap-1 p-1 rounded-xl bg-surface-muted/85 border border-line"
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
                  const crossingTrash = (tab === 'trash') !== (t.key === 'trash');
                  setTab(t.key);
                  if (crossingTrash) {
                    setSelection(createEmptySelectionState());
                  }
                }}
                className={`px-1.5 sm:px-3 py-1.5 rounded-lg text-[11px] sm:text-xs font-medium transition-all inline-flex items-center justify-center gap-1 sm:gap-1.5 cursor-pointer whitespace-nowrap min-w-0 ${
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
                  <RollingNumber value={t.count} />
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
            className={showAllAnswers ? 'border-accent/40 text-accent bg-accent/10' : ''}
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
              {selectedQuestions.length > 0 ? (
                <span className="inline-flex items-baseline gap-0.5">
                  {bi('练习所选 (', 'Practice Selected (')}
                  <RollingNumber value={selectedQuestions.length} speed="fast" />
                  {')'}
                </span>
              ) : (
                <span className="inline-flex items-baseline gap-0.5">
                  {bi('练习筛选 (', 'Practice (')}
                  <RollingNumber value={filteredList.length} />
                  {')'}
                </span>
              )}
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
              className="w-full h-10 sm:h-9 pl-9 pr-8 rounded-xl bg-canvas border border-line text-base sm:text-sm text-ink outline-none focus:border-accent transition-colors"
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

          <div className="grid grid-cols-2 sm:flex sm:flex-wrap sm:items-center gap-2 w-full sm:w-auto">
            {/* Cascading Subject -> Chapter Filter */}
            <SubjectChapterCascader
              mobileFullWidth
              ariaLabel={bi('科目与章节筛选', 'Filter by subject and chapter')}
              allSubjectsLabel={bi('全部科目 / 章节', 'All Subjects')}
              subject={subFilter}
              chapter={chapFilter}
              nodes={cascaderNodes}
              totalCount={baseList.length}
              onChange={(nextSub, nextChap) => {
                setSubFilter(nextSub);
                setChapFilter(nextChap);
              }}
            />

            {/* Type */}
            <CustomSelect
              mobileFullWidth
              ariaLabel={bi('题型筛选', 'Filter by type')}
              value={typeFilter}
              highlightWhenNot="all"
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

            {/* Mastery Status Filter */}
            <CustomSelect
              mobileFullWidth
              testId="lib-mastery-filter"
              ariaLabel={bi('掌握情况筛选', 'Filter by mastery')}
              value={masteryFilter}
              highlightWhenNot="all"
              onChange={(v) => setMasteryFilter(v as MasteryFilter)}
              options={[
                { value: 'all', label: bi('掌握情况', 'Mastery') },
                { value: 'unattempted', label: bi('没做过', 'Unattempted') },
                { value: 'wrong', label: bi('做错过', 'Missed Before') },
                { value: 'correct', label: bi('做对过', 'Answered Right') },
              ]}
            />

            {/* Custom Grouped Sort Dropdown */}
            <CustomSelect
              mobileFullWidth
              testId="library-sort-trigger"
              dropdownTestId="library-sort-dropdown"
              optionTestIdPrefix="library-sort-opt-"
              ariaLabel={bi('排序方式', 'Sort order')}
              value={sortBy}
              highlightWhenNot="default"
              align="auto"
              icon={<ArrowUpDown className="w-3.5 h-3.5" />}
              maxWidthClass="max-w-full sm:max-w-[155px]"
              menuClassName="w-56"
              onChange={(v) => setSortBy(v as LibrarySortKey)}
              groups={sortGroups}
            />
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
                  className="inline-flex items-center gap-1 pl-2.5 pr-1.5 py-0.5 rounded-lg bg-accent-soft text-accent text-[11px] font-medium max-w-[220px]"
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
              <span className="text-[11px] text-ink-muted tabular-nums ml-1 inline-flex items-baseline gap-1">
                {bi('命中', '')}
                <RollingNumber value={filteredList.length} />
                <span>/</span>
                <RollingNumber value={baseList.length} />
                {bi('题', 'matched')}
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
                <span className="inline-flex items-baseline gap-0.5">
                  {bi('全选全部 (', 'Select All (')}
                  <RollingNumber value={filteredList.length} />
                  {bi(' 题)', ')')}
                </span>
              </button>

              <button
                type="button"
                onClick={invertCurrentSelection}
                data-testid="lib-invert-select-btn"
                className="px-2.5 py-1 rounded-lg border border-line bg-surface text-ink-muted hover:text-ink transition-colors cursor-pointer"
              >
                {bi('反选', 'Invert')}
              </button>

              {selectedIds.size > 0 && (
                <button
                  type="button"
                  onClick={() => setSelection((prev) => clearSelectionState(prev))}
                  className="px-2.5 py-1 rounded-lg text-ink-muted hover:text-ink inline-flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  <span className="inline-flex items-baseline gap-0.5">
                    {bi('取消已选 (', 'Clear (')}
                    <RollingNumber value={selectedIds.size} speed="fast" />
                    {')'}
                  </span>
                </button>
              )}
            </div>

            <div className="text-[11px] text-ink-muted tabular-nums inline-flex items-baseline gap-1" data-testid="lib-count-status">
              {visibleItems.length < filteredList.length ? (
                <>
                  <span>{bi('已加载', 'Loaded')}</span>
                  <RollingNumber value={visibleItems.length} />
                  <span>/</span>
                  <RollingNumber value={filteredList.length} />
                  {bi('题', '')}
                </>
              ) : (
                <>
                  {bi('共', '')}
                  <RollingNumber value={filteredList.length} />
                  <span>{bi('题', 'items')}</span>
                </>
              )}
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
        <div
          role="listbox"
          aria-multiselectable="true"
          aria-label={bi('题目列表', 'Questions list')}
          className={`lib-list space-y-4 ${isSelecting ? 'selecting' : ''} ${
            shiftHeld ? 'shift-held' : ''
          } ${dragBadge ? 'dragging-select' : ''}`}
          data-testid="lib-question-list"
          data-selecting={isSelecting ? 'true' : 'false'}
        >
          {chapterSections.map((section) => {
            const chapCheckState = groupedByChapter
              ? getChapterCheckState(selectedIds, section.chapterIds)
              : 'none';
            return (
              <div key={section.key} className="space-y-2">
                {groupedByChapter && (
                  <div
                    data-testid="lib-chapter-sticky-header"
                    className="sticky top-[calc(3.25rem+env(safe-area-inset-top))] md:top-1.5 z-10 -mx-0.5 sm:-mx-1 px-3 py-2 rounded-xl ios-glass-sticky flex items-center justify-between gap-2 text-xs transition-colors"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <label
                        className="inline-flex items-center justify-center w-5 h-5 cursor-pointer flex-shrink-0"
                        onClick={(e) => e.stopPropagation()}
                        title={
                          chapCheckState === 'all'
                            ? bi('取消全选本章', 'Deselect chapter')
                            : bi(`全选本章 (${section.totalInChapter} 题)`, `Select chapter (${section.totalInChapter})`)
                        }
                      >
                        <input
                          type="checkbox"
                          ref={(el) => {
                            if (el) el.indeterminate = chapCheckState === 'partial';
                          }}
                          checked={chapCheckState === 'all'}
                          aria-checked={
                            chapCheckState === 'partial' ? 'mixed' : chapCheckState === 'all'
                          }
                          aria-label={bi(
                            `全选或取消章节 ${section.chap}`,
                            `Toggle chapter ${section.chap}`,
                          )}
                          data-testid={`lib-chapter-select-${section.key}`}
                          data-state={chapCheckState}
                          onChange={() =>
                            setSelection((prev) =>
                              selectChapterSelection(prev, section.chapterIds),
                            )
                          }
                          className="w-4 h-4 accent-[var(--accent)] rounded cursor-pointer"
                        />
                      </label>
                      <div className="font-medium text-[#52525B] dark:text-[#94A3B8] truncate">
                        <span className="text-ink font-semibold">{section.sub}</span>
                        <span className="mx-1.5 text-line">/</span>
                        <span>{section.chap}</span>
                      </div>
                    </div>
                    <span className="text-[11px] text-ink-muted tabular-nums flex-shrink-0 inline-flex items-baseline gap-0.5">
                      <RollingNumber value={section.totalInChapter} />
                      {bi(' 题', '')}
                    </span>
                  </div>
                )}

                {section.items.map((q) => {
                  const isStar = Boolean(data.flagsMap.get(q.id)?.starred);
                  const isRevealed = isCardRevealed(q.id);
                  const isSelected = selectedIds.has(q.id);
                  const isFirstVisible = visibleItems[0]?.id === q.id;
                  const isRovingFocus =
                    selection.focusId === q.id || (!selection.focusId && isFirstVisible);
                  const perf = perfMap.get(q.id);
                  const fillBlanks = q.type === 'fill' ? parseFillBlanks(q.a) : [];

                  const inlineAnswerText =
                    q.type === 'fill'
                      ? fillBlanks[0]
                        ? fillBlanks[0].join(' / ')
                        : q.a
                      : q.a;

                  return (
                    <Card
                      key={q.id}
                      ref={(el) => {
                        if (el) cardElsRef.current.set(q.id, el);
                        else cardElsRef.current.delete(q.id);
                      }}
                      padding="none"
                      role="option"
                      aria-selected={isSelected}
                      tabIndex={isRovingFocus ? 0 : -1}
                      data-lib-card-id={q.id}
                      data-testid={`lib-card-${q.id}`}
                      onFocus={() =>
                        setSelection((prev) =>
                          prev.focusId === q.id ? prev : { ...prev, focusId: q.id },
                        )
                      }
                      onMouseDown={(e) => {
                        if (e.shiftKey) e.preventDefault();
                      }}
                      onClick={(e) => handleCardSurfaceClick(e, q.id)}
                      className={`lib-card lib-card-focus group/card flex items-stretch transition-all duration-150 select-text ${
                        isSelected
                          ? 'border-accent ring-1 ring-accent/30 bg-accent/10 dark:bg-accent/15'
                          : isSelecting
                            ? 'hover:border-accent/55 hover:bg-accent/5 dark:hover:bg-accent/10'
                            : 'hover:border-accent/40 hover:shadow-sm'
                      }`}
                    >
                      {/* Dedicated Left Selection Gutter (32px wide: click or drag-to-select marquee) */}
                      <div
                        data-select-gutter="true"
                        data-testid={`lib-gutter-${q.id}`}
                        onMouseDown={(e) => handleGutterMouseDown(e, q.id)}
                        onClick={(e) => handleGutterClick(e, q.id)}
                        title={bi('点击选择，按住 Shift 连选，或上下拖动框选', 'Click to select, Shift+click range, or drag vertically')}
                        className={`w-8 sm:w-9 flex-shrink-0 flex items-start justify-center pt-3.5 rounded-l-2xl cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-accent/10 hover:bg-accent/15'
                            : 'hover:bg-accent/10 dark:hover:bg-accent/15'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected}
                          readOnly
                          tabIndex={-1}
                          aria-hidden="true"
                          data-testid={`lib-select-${q.id}`}
                          className={`w-4 h-4 accent-[var(--accent)] rounded cursor-pointer transition-opacity duration-150 ${
                            isSelecting || isSelected
                              ? 'opacity-100'
                              : 'opacity-70 md:opacity-45 group-hover/card:opacity-100 group-focus-within/card:opacity-100'
                          }`}
                        />
                      </div>

                      {/* Card Body */}
                      <div className="flex-1 min-w-0 py-3.5 pr-3.5 pl-1 space-y-2">
                        {/* Compact Card Header: Type + (Chapter only when unsorted) + Action Icons */}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 min-w-0">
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
                          <div
                            className="flex flex-wrap items-center gap-1 flex-shrink-0"
                            onClick={(e) => e.stopPropagation()}
                          >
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
                                  className="h-8 px-2 rounded-lg text-xs text-ink-muted hover:text-ink hover:bg-surface-muted inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                                >
                                  {isRevealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                                  <span>{isRevealed ? bi('收起', 'Hide') : bi('看答案', 'Answer')}</span>
                                </button>
                                <button
                                  type="button"
                                  data-testid={`lib-star-${q.id}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void getSyncEngine()?.setFlag(q.id, { starred: !isStar });
                                  }}
                                  className={`w-8 h-8 rounded-lg inline-flex items-center justify-center hover:bg-surface-muted cursor-pointer ${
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
                                    className="h-8 px-2 rounded-lg text-xs text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10 cursor-pointer whitespace-nowrap"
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
                                  className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-muted cursor-pointer"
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
                                  className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-muted cursor-pointer"
                                  title={bi('编辑题目', 'Edit question')}
                                  aria-label={bi('编辑题目', 'Edit question')}
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                </button>
                                <span className="ml-1 pl-1 border-l border-line/70 inline-flex">
                                  <button
                                    type="button"
                                    data-testid={`lib-delete-${q.id}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleSingleSoftDelete(q);
                                    }}
                                    className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-ink-muted hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10 cursor-pointer"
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
                                  onClick={(e) => {
                                    e.stopPropagation();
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
                                  onClick={async (e) => {
                                    e.stopPropagation();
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
                          <MediaContent
                            text={q.q}
                            media={q.media}
                            extraMedia={getUnreferencedMedia(q)}
                            highlightQuery={query}
                          />
                        </div>

                        {/* Compact High-Contrast Options (Correct options filled in soft green!) */}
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
                                      ? 'border-emerald-500/45 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 font-semibold'
                                      : 'border-line bg-canvas/70 text-ink/90'
                                  }`}
                                >
                                  <span className="font-mono font-bold mr-1.5">{letter}.</span>
                                  <MediaContent
                                    text={opt}
                                    media={q.media}
                                    highlightQuery={query}
                                    compact
                                    className="inline"
                                  />
                                  {ok && (
                                    <span className="ml-1.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">✓</span>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {/* Clean Answer & Explanation Footer */}
                        {isRevealed &&
                          (q.type === 'qa' ||
                            q.type === 'fill' ||
                            q.type === 'tf' ||
                            ((q.type === 'mcq' || q.type === 'multi') && q.o.length === 0) ||
                            Boolean(q.d && q.d.trim())) && (
                            <div
                              data-testid={`lib-answer-${q.id}`}
                              className="pt-2 border-t border-line/60 space-y-1.5 anim-fade-in"
                            >
                              {q.type === 'qa' ? (
                                <div className="space-y-1">
                                  <span className="inline-block px-2 py-0.5 rounded-md bg-surface-muted border border-line text-ink font-semibold text-xs">
                                    {bi('参考答案', 'Reference Answer')}
                                  </span>
                                  <div className="text-[13.5px] text-ink leading-relaxed">
                                    <MediaContent text={q.a} media={q.media} highlightQuery={query} compact />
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
                                </div>
                              ) : q.type === 'tf' || q.type === 'fill' || q.o.length === 0 ? (
                                <div className="flex flex-wrap items-center gap-2 text-xs">
                                  <span
                                    data-testid={`lib-answer-chip-${q.id}`}
                                    className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md border font-semibold text-[13px] ${
                                      q.type === 'tf'
                                        ? q.a === 'T'
                                          ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-800 dark:text-emerald-300'
                                          : 'bg-red-500/10 border-red-500/35 text-red-700 dark:text-red-300'
                                        : 'bg-surface-muted border-line text-ink'
                                    }`}
                                  >
                                    {q.type === 'tf' ? (
                                      <>
                                        <TrueFalseMark ok={q.a === 'T'} className="w-3.5 h-3.5" />
                                        <span>{q.a === 'T' ? bi('正确', 'True') : bi('错误', 'False')}</span>
                                      </>
                                    ) : (
                                      <>
                                        <span className="text-[11px] font-medium text-[#52525B] dark:text-[#94A3B8]">
                                          {bi('答案', 'Ans')}
                                        </span>
                                        <span>{inlineAnswerText}</span>
                                      </>
                                    )}
                                  </span>
                                </div>
                              ) : null}

                              {q.d && q.d.trim() && (
                                <div className="text-xs text-[#52525B] dark:text-[#94A3B8] leading-relaxed">
                                  <MediaContent text={q.d} media={q.media} highlightQuery={query} compact />
                                </div>
                              )}
                            </div>
                          )}
                      </div>
                    </Card>
                  );
                })}
              </div>
            );
          })}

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

      {/* Screen-reader polite selection announcement */}
      <div className="sr-only" aria-live="polite" aria-atomic="true" data-testid="lib-selection-live">
        {selectedIds.size > 0
          ? selectionScope.outOfFilter > 0
            ? bi(
                `已选 ${selectedIds.size} 题，其中 ${selectionScope.outOfFilter} 题不在当前筛选中`,
                `${selectedIds.size} selected, ${selectionScope.outOfFilter} outside current filter`,
              )
            : bi(`已选 ${selectedIds.size} 题`, `${selectedIds.size} selected`)
          : ''}
      </div>

      {/* Live Drag-Marquee Floating Cursor Pill */}
      {dragBadge && (
        <div
          data-testid="lib-drag-badge"
          style={{ left: dragBadge.x + 14, top: dragBadge.y + 14 }}
          className="fixed z-50 pointer-events-none px-2.5 py-1 rounded-full bg-accent text-accent-fg text-xs font-semibold shadow-lg tabular-nums inline-flex items-baseline gap-1"
        >
          <span>{bi('已选', '')}</span>
          <RollingNumber value={dragBadge.count} speed="fast" />
          <span>{bi('题', 'selected')}</span>
        </div>
      )}

      {/* Floating Bottom Batch Action Bar (iOS frosted glass with integrated top shortcut hint) */}
      {batchBarMounted && (
        <div
          className={`fixed bottom-[calc(5.25rem+env(safe-area-inset-bottom))] md:bottom-5 left-0 right-0 z-40 flex justify-center px-2 sm:px-3 md:pr-20 pointer-events-none transition-[left] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            sidebarCollapsed ? 'md:left-[68px]' : 'md:left-[200px] lg:left-[244px]'
          }`}
        >
          <div
            data-testid="library-floating-batch-bar"
            data-state={batchBarPhase === 'exit' ? 'closing' : 'open'}
            className={`pointer-events-auto w-full sm:w-auto max-w-full rounded-2xl ios-glass-bar overflow-hidden flex flex-col ${
              batchBarPhase === 'exit' ? 'anim-sheet-out pointer-events-none' : 'anim-sheet-in'
            }`}
          >
            {/* Integrated Shortcut Hint Strip inside top of the floating bar (desktop/iPad with keyboard) */}
            {hintVisible && batchBarPhase !== 'exit' && (
              <div
                data-testid="lib-select-shortcut-hint"
                className="hidden md:flex px-3.5 py-1.5 border-b border-black/[0.07] dark:border-white/[0.1] bg-black/[0.025] dark:bg-white/[0.03] items-center justify-between gap-3 text-[11px] text-[#52525B] dark:text-[#CBD5E1]"
              >
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <span className="inline-flex items-center gap-1">
                    <kbd className="px-1.5 py-0.5 rounded bg-white/85 dark:bg-white/10 text-[#18181B] dark:text-[#F8FAFC] border border-black/10 dark:border-white/15 font-mono text-[10px] leading-none shadow-[0_1px_0_rgba(0,0,0,0.06)]">
                      Shift
                    </kbd>
                    <span>{bi('连选', 'Range')}</span>
                  </span>
                  <span className="text-black/20 dark:text-white/20">/</span>
                  <span>{bi('拖动左侧框选', 'Drag left gutter')}</span>
                  <span className="text-black/20 dark:text-white/20">/</span>
                  <span className="inline-flex items-center gap-1">
                    <kbd className="px-1.5 py-0.5 rounded bg-white/85 dark:bg-white/10 text-[#18181B] dark:text-[#F8FAFC] border border-black/10 dark:border-white/15 font-mono text-[10px] leading-none shadow-[0_1px_0_rgba(0,0,0,0.06)]">
                      Ctrl+A
                    </kbd>
                    <span>{bi('全选', 'All')}</span>
                  </span>
                  <span className="text-black/20 dark:text-white/20">/</span>
                  <span className="inline-flex items-center gap-1">
                    <kbd className="px-1.5 py-0.5 rounded bg-white/85 dark:bg-white/10 text-[#18181B] dark:text-[#F8FAFC] border border-black/10 dark:border-white/15 font-mono text-[10px] leading-none shadow-[0_1px_0_rgba(0,0,0,0.06)]">
                      Esc
                    </kbd>
                    <span>{bi('退出', 'Clear')}</span>
                  </span>
                </div>
                <button
                  type="button"
                  data-testid="lib-select-hint-dismiss"
                  onClick={() => {
                    dismissSelectHint();
                    setHintVisible(false);
                  }}
                  aria-label={bi('不再提示', 'Dismiss hint')}
                  title={bi('不再提示', 'Dismiss hint')}
                  className="p-0.5 rounded-md text-[#6B7280] hover:text-[#18181B] dark:text-[#94A3B8] dark:hover:text-white hover:bg-black/[0.06] dark:hover:bg-white/10 transition-colors cursor-pointer flex-shrink-0"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            )}

            <div className="px-3 sm:px-3.5 py-2 sm:py-2.5 flex flex-wrap items-center justify-between sm:justify-center gap-1.5 sm:gap-2">
              <div className="flex flex-wrap items-center justify-between sm:justify-start gap-1.5 px-0.5 w-full sm:w-auto">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className="text-xs font-semibold text-accent tabular-nums inline-flex items-baseline gap-1"
                    data-testid="lib-batch-count"
                  >
                    {bi('已选', '')}
                    <RollingNumber value={selectedIds.size || lastSelectedCount} speed="fast" />
                    <span>{bi('题', 'selected')}</span>
                  </span>
                  {selectionScope.outOfFilter > 0 && (
                    <>
                      <span
                        data-testid="lib-out-of-filter-note"
                        className="text-[11px] text-amber-700 dark:text-amber-400 tabular-nums inline-flex items-baseline gap-0.5"
                      >
                        {bi('（其中 ', '(')}
                        <RollingNumber value={selectionScope.outOfFilter} speed="fast" />
                        {bi(' 题不在当前筛选中）', ' outside filter)')}
                      </span>
                      <button
                        type="button"
                        data-testid="lib-keep-visible-btn"
                        onClick={() =>
                          setSelection((prev) => keepOnlyVisibleSelection(prev, filteredIds))
                        }
                        className="px-2 py-0.5 rounded-md border border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300 text-[11px] font-medium hover:bg-amber-500/20 transition-colors cursor-pointer"
                      >
                        {bi('仅保留当前可见', 'Keep visible only')}
                      </button>
                    </>
                  )}
                </div>
                <div className="flex items-center gap-1 sm:hidden">
                  {selection.history.length > 0 && (
                    <button
                      type="button"
                      onClick={handleUndoSelection}
                      title={bi('撤销上一步选区操作', 'Undo selection')}
                      className="px-2 py-1 rounded-lg border border-black/10 dark:border-white/15 bg-white/60 dark:bg-white/[0.06] text-ink-muted hover:text-ink text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Undo2 className="w-3 h-3" />
                      <span>{bi('撤销', 'Undo')}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelection((prev) => clearSelectionState(prev))}
                    title={bi('取消选择 (Esc)', 'Clear selection (Esc)')}
                    aria-label={bi('取消选择', 'Clear selection')}
                    className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-black/[0.06] dark:hover:bg-white/10 transition-colors cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {selection.history.length > 0 && (
                <button
                  type="button"
                  data-testid="lib-undo-selection-btn"
                  onClick={handleUndoSelection}
                  title={bi('撤销上一步选区操作 (Ctrl+Z)', 'Undo selection (Ctrl+Z)')}
                  className="hidden sm:inline-flex px-2 py-1 rounded-lg border border-black/10 dark:border-white/15 bg-white/60 dark:bg-white/[0.06] hover:bg-white/90 dark:hover:bg-white/[0.12] text-ink-muted hover:text-ink text-xs font-medium items-center gap-1 transition-colors cursor-pointer"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                  <span>{bi('撤销选区', 'Undo')}</span>
                </button>
              )}

              <span aria-hidden="true" className="w-px h-4 bg-black/10 dark:bg-white/15 hidden sm:inline-block" />
              {tab !== 'trash' ? (
                <>
                  <Button size="sm" variant="primary" onClick={launchPracticePool} className="whitespace-nowrap">
                    <Play className="w-3.5 h-3.5" />
                    <span className="inline-flex items-baseline gap-0.5">
                      {bi('练习所选 (', 'Practice (')}
                      <RollingNumber value={selectedIds.size || lastSelectedCount} speed="fast" />
                      {')'}
                    </span>
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => void handleBatchStar(true)} className="whitespace-nowrap">
                    <Star className="w-3.5 h-3.5 text-amber-500" />
                    {bi('收藏', 'Star')}
                  </Button>
                  <Button size="sm" variant="outline" onClick={openBatchMoveModal} data-testid="batch-move-btn" className="whitespace-nowrap">
                    <FolderInput className="w-3.5 h-3.5" />
                    {bi('换章节', 'Move')}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    data-testid="batch-export-btn"
                    onClick={() =>
                      onOpenPrintExport(
                        { kind: 'selected', questions: selectedQuestions },
                        { selected: selectedQuestions, filtered: filteredList },
                      )
                    }
                    className="whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    {bi('导出', 'Export')}
                  </Button>
                  <span aria-hidden="true" className="w-px h-4 bg-black/10 dark:bg-white/15 hidden sm:inline-block" />
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => void handleBatchDelete()}
                    data-testid="batch-delete-btn"
                    className="whitespace-nowrap"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    {(selectedIds.size || lastSelectedCount) >= 20 ? (
                      <span className="inline-flex items-baseline gap-0.5">
                        {bi('删除 (', 'Delete (')}
                        <RollingNumber value={selectedIds.size || lastSelectedCount} speed="fast" />
                        {')'}
                      </span>
                    ) : (
                      bi('删除', 'Delete')
                    )}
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
                data-testid="lib-clear-selection-btn"
                onClick={() => setSelection((prev) => clearSelectionState(prev))}
                title={bi('取消选择 (Esc)', 'Clear selection (Esc)')}
                aria-label={bi('取消选择', 'Clear selection')}
                className="hidden sm:inline-flex p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-black/[0.06] dark:hover:bg-white/10 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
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
            <ComboSelect
              ariaLabel={bi('目标科目', 'Target Subject')}
              testId="batch-move-sub-input"
              dropdownTestId="batch-move-sub-dropdown"
              value={moveSub}
              onChange={(val) => setMoveSub(val)}
              onSelectOption={(pickedSub) => {
                const s = stats.subjectTree.find((item) => item.sub === pickedSub);
                const nextChaps = s ? s.chapters.map((c) => c.chap).sort(naturalCompare) : [];
                if (!moveChap.trim() || (nextChaps.length > 0 && !nextChaps.includes(moveChap.trim()))) {
                  setMoveChap(nextChaps[0] || '');
                }
              }}
              options={subjects}
              placeholder={bi('输入或选择科目名称', 'Subject name')}
              createLabelPrefix={bi('使用新科目', 'Create subject')}
              emptyLabel={bi('直接输入即可新建科目', 'Type a new subject name')}
            />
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
              <ComboSelect
                ariaLabel={bi('目标章节', 'Target Chapter')}
                testId="batch-move-chap-input"
                dropdownTestId="batch-move-chap-dropdown"
                value={moveChap}
                onChange={(val) => setMoveChap(val)}
                options={moveSubjectChapters}
                placeholder={bi('输入或选择章节名称', 'Chapter name')}
                createLabelPrefix={bi('使用新章节', 'Create chapter')}
                emptyLabel={bi('当前科目暂无章节，直接输入即可新建', 'Type a new chapter name')}
              />
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
};
