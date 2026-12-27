export type SelectionRangeMode = 'add' | 'remove';
export type ChapterCheckState = 'none' | 'partial' | 'all';

export interface LibrarySelectionState {
  selectedIds: Set<string>;
  anchorId: string | null;
  focusId: string | null;
  rangeBaseIds: Set<string> | null;
  rangeMode: SelectionRangeMode | null;
  history: Set<string>[];
}

export interface CardRectEntry {
  id: string;
  top: number;
  bottom: number;
}

export const MAX_SELECTION_HISTORY = 10;
export const SELECT_HINT_STORAGE_KEY = 'qs_lib_select_hint_v1';
export const MAX_SELECT_HINT_SHOWS = 3;

export function createEmptySelectionState(): LibrarySelectionState {
  return {
    selectedIds: new Set<string>(),
    anchorId: null,
    focusId: null,
    rangeBaseIds: null,
    rangeMode: null,
    history: [],
  };
}

export function setsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) {
    if (!b.has(id)) return false;
  }
  return true;
}

export function pushSelectionHistory(
  history: Set<string>[],
  snapshot: Set<string>,
  maxEntries: number = MAX_SELECTION_HISTORY,
): Set<string>[] {
  const prevTop = history[history.length - 1];
  if (prevTop && setsEqual(prevTop, snapshot)) {
    return history;
  }
  const next = [...history, new Set(snapshot)];
  if (next.length > maxEntries) {
    return next.slice(next.length - maxEntries);
  }
  return next;
}

export function applyRangeToBase(
  baseSet: Set<string>,
  orderedIds: readonly string[],
  fromIdx: number,
  toIdx: number,
  mode: SelectionRangeMode,
): Set<string> {
  const next = new Set(baseSet);
  if (orderedIds.length === 0 || fromIdx < 0 || toIdx < 0) return next;
  const start = Math.max(0, Math.min(fromIdx, toIdx));
  const end = Math.min(orderedIds.length - 1, Math.max(fromIdx, toIdx));
  for (let i = start; i <= end; i++) {
    const id = orderedIds[i];
    if (mode === 'add') next.add(id);
    else next.delete(id);
  }
  return next;
}

/**
 * Plain click or Ctrl/Cmd + click or Space:
 * toggles one item, sets it as the new anchor & focus, resets active shift-range base.
 */
export function toggleItemSelection(
  state: LibrarySelectionState,
  id: string,
): LibrarySelectionState {
  const next = new Set(state.selectedIds);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return {
    selectedIds: next,
    anchorId: id,
    focusId: id,
    rangeBaseIds: null,
    rangeMode: null,
    history: pushSelectionHistory(state.history, state.selectedIds),
  };
}

/**
 * Shift + click range selection:
 * - No anchor (or anchor not in orderedIds) => equivalent to plain toggle.
 * - With anchor => applies anchor's selected state across [anchor..target] onto rangeBaseIds,
 *   so shrinking the range restores items outside [anchor..target] back to rangeBaseIds.
 */
export function selectRangeSelection(
  state: LibrarySelectionState,
  targetId: string,
  orderedIds: readonly string[],
): LibrarySelectionState {
  const targetIdx = orderedIds.indexOf(targetId);
  if (targetIdx === -1) return state;

  if (!state.anchorId) {
    return toggleItemSelection(state, targetId);
  }
  const anchorIdx = orderedIds.indexOf(state.anchorId);
  if (anchorIdx === -1) {
    return toggleItemSelection(state, targetId);
  }

  const baseSet = state.rangeBaseIds ? new Set(state.rangeBaseIds) : new Set(state.selectedIds);
  const mode: SelectionRangeMode =
    state.rangeMode ?? (state.selectedIds.has(state.anchorId) ? 'add' : 'remove');

  const next = applyRangeToBase(baseSet, orderedIds, anchorIdx, targetIdx, mode);
  const changed = !setsEqual(state.selectedIds, next);

  return {
    selectedIds: next,
    anchorId: state.anchorId,
    focusId: targetId,
    rangeBaseIds: baseSet,
    rangeMode: mode,
    history: changed ? pushSelectionHistory(state.history, state.selectedIds) : state.history,
  };
}

/**
 * Keyboard Shift + Arrow / Home / End:
 * Uses current anchorId (or initializes anchor at previous focusId with mode 'add' if anchor is null),
 * then applies [anchor..nextFocusId] onto rangeBaseIds so reversing shrinks cleanly.
 */
export function shiftFocusSelection(
  state: LibrarySelectionState,
  nextFocusId: string,
  orderedIds: readonly string[],
): LibrarySelectionState {
  const nextIdx = orderedIds.indexOf(nextFocusId);
  if (nextIdx === -1) return state;

  let anchorId = state.anchorId;
  let anchorIdx = anchorId ? orderedIds.indexOf(anchorId) : -1;
  let baseSet = state.rangeBaseIds;
  let mode = state.rangeMode;

  if (!anchorId || anchorIdx === -1) {
    const startId =
      state.focusId && orderedIds.includes(state.focusId) ? state.focusId : nextFocusId;
    anchorId = startId;
    anchorIdx = orderedIds.indexOf(anchorId);
    baseSet = new Set(state.selectedIds);
    mode = 'add';
  } else if (!baseSet || !mode) {
    baseSet = new Set(state.selectedIds);
    mode = state.selectedIds.has(anchorId) ? 'add' : 'remove';
  }

  const next = applyRangeToBase(baseSet, orderedIds, anchorIdx, nextIdx, mode);
  const changed = !setsEqual(state.selectedIds, next);

  return {
    selectedIds: next,
    anchorId,
    focusId: nextFocusId,
    rangeBaseIds: baseSet,
    rangeMode: mode,
    history: changed ? pushSelectionHistory(state.history, state.selectedIds) : state.history,
  };
}

export function getChapterCheckState(
  selectedIds: Set<string>,
  chapterIds: readonly string[],
): ChapterCheckState {
  if (chapterIds.length === 0) return 'none';
  let hits = 0;
  for (const id of chapterIds) {
    if (selectedIds.has(id)) hits++;
  }
  if (hits === 0) return 'none';
  if (hits === chapterIds.length) return 'all';
  return 'partial';
}

export function selectChapterSelection(
  state: LibrarySelectionState,
  chapterIds: readonly string[],
): LibrarySelectionState {
  if (chapterIds.length === 0) return state;
  const checkState = getChapterCheckState(state.selectedIds, chapterIds);
  const next = new Set(state.selectedIds);
  if (checkState === 'all') {
    for (const id of chapterIds) next.delete(id);
  } else {
    for (const id of chapterIds) next.add(id);
  }
  const changed = !setsEqual(state.selectedIds, next);
  return {
    ...state,
    selectedIds: next,
    anchorId: chapterIds[0] ?? state.anchorId,
    rangeBaseIds: null,
    rangeMode: null,
    history: changed ? pushSelectionHistory(state.history, state.selectedIds) : state.history,
  };
}

export function selectAllFilteredSelection(
  state: LibrarySelectionState,
  filteredIds: readonly string[],
): LibrarySelectionState {
  if (filteredIds.length === 0) return state;
  const next = new Set(state.selectedIds);
  for (const id of filteredIds) next.add(id);
  const changed = !setsEqual(state.selectedIds, next);
  return {
    ...state,
    selectedIds: next,
    rangeBaseIds: null,
    rangeMode: null,
    history: changed ? pushSelectionHistory(state.history, state.selectedIds) : state.history,
  };
}

export function toggleSelectAllFilteredSelection(
  state: LibrarySelectionState,
  filteredIds: readonly string[],
): LibrarySelectionState {
  if (filteredIds.length === 0) return state;
  const allSelected = filteredIds.every((id) => state.selectedIds.has(id));
  const next = new Set(state.selectedIds);
  if (allSelected) {
    for (const id of filteredIds) next.delete(id);
  } else {
    for (const id of filteredIds) next.add(id);
  }
  const changed = !setsEqual(state.selectedIds, next);
  return {
    ...state,
    selectedIds: next,
    rangeBaseIds: null,
    rangeMode: null,
    history: changed ? pushSelectionHistory(state.history, state.selectedIds) : state.history,
  };
}

export function invertFilteredSelection(
  state: LibrarySelectionState,
  filteredIds: readonly string[],
): LibrarySelectionState {
  if (filteredIds.length === 0) return state;
  const next = new Set(state.selectedIds);
  for (const id of filteredIds) {
    if (next.has(id)) next.delete(id);
    else next.add(id);
  }
  const changed = !setsEqual(state.selectedIds, next);
  return {
    ...state,
    selectedIds: next,
    rangeBaseIds: null,
    rangeMode: null,
    history: changed ? pushSelectionHistory(state.history, state.selectedIds) : state.history,
  };
}

export function keepOnlyVisibleSelection(
  state: LibrarySelectionState,
  filteredIds: readonly string[],
): LibrarySelectionState {
  if (state.selectedIds.size === 0) return state;
  const visibleSet = new Set(filteredIds);
  const next = new Set<string>();
  for (const id of state.selectedIds) {
    if (visibleSet.has(id)) next.add(id);
  }
  const changed = !setsEqual(state.selectedIds, next);
  if (!changed) return state;
  return {
    ...state,
    selectedIds: next,
    anchorId: state.anchorId && next.has(state.anchorId) ? state.anchorId : null,
    rangeBaseIds: null,
    rangeMode: null,
    history: pushSelectionHistory(state.history, state.selectedIds),
  };
}

export function clearSelectionState(state: LibrarySelectionState): LibrarySelectionState {
  if (state.selectedIds.size === 0 && !state.anchorId && !state.rangeBaseIds) {
    return state;
  }
  const hadSelected = state.selectedIds.size > 0;
  return {
    ...state,
    selectedIds: new Set<string>(),
    anchorId: null,
    rangeBaseIds: null,
    rangeMode: null,
    history: hadSelected ? pushSelectionHistory(state.history, state.selectedIds) : state.history,
  };
}

export function undoSelectionState(
  state: LibrarySelectionState,
  validIds?: Set<string>,
): LibrarySelectionState {
  if (state.history.length === 0) return state;
  let idx = state.history.length - 1;
  while (idx >= 0) {
    const rawPrev = state.history[idx];
    const nextSelected = new Set<string>();
    for (const id of rawPrev) {
      if (!validIds || validIds.has(id)) nextSelected.add(id);
    }
    const remainingHistory = state.history.slice(0, idx);
    if (!validIds || !setsEqual(nextSelected, state.selectedIds) || remainingHistory.length === 0) {
      return {
        ...state,
        selectedIds: nextSelected,
        anchorId: null,
        rangeBaseIds: null,
        rangeMode: null,
        history: remainingHistory,
      };
    }
    idx--;
  }
  return {
    ...state,
    anchorId: null,
    rangeBaseIds: null,
    rangeMode: null,
    history: [],
  };
}

export function resetSelectionAnchor(state: LibrarySelectionState): LibrarySelectionState {
  if (!state.anchorId && !state.rangeBaseIds && !state.rangeMode) return state;
  return {
    ...state,
    anchorId: null,
    rangeBaseIds: null,
    rangeMode: null,
  };
}

export function pruneNonExistentSelection(
  state: LibrarySelectionState,
  existingIds: Set<string>,
): LibrarySelectionState {
  if (state.selectedIds.size === 0 && state.history.length === 0) return state;

  let selectedChanged = false;
  const nextSelected = new Set<string>();
  for (const id of state.selectedIds) {
    if (existingIds.has(id)) nextSelected.add(id);
    else selectedChanged = true;
  }

  let historyChanged = false;
  const nextHistory: Set<string>[] = [];
  for (const snap of state.history) {
    const filtered = new Set<string>();
    let snapChanged = false;
    for (const id of snap) {
      if (existingIds.has(id)) filtered.add(id);
      else snapChanged = true;
    }
    if (snapChanged) historyChanged = true;
    const prevTop = nextHistory[nextHistory.length - 1];
    if (prevTop && setsEqual(prevTop, filtered)) {
      historyChanged = true;
      continue;
    }
    nextHistory.push(filtered);
  }
  while (
    nextHistory.length > 0 &&
    setsEqual(nextHistory[nextHistory.length - 1], nextSelected)
  ) {
    nextHistory.pop();
    historyChanged = true;
  }

  if (!selectedChanged && !historyChanged) return state;

  return {
    ...state,
    selectedIds: nextSelected,
    anchorId:
      selectedChanged
        ? state.anchorId && existingIds.has(state.anchorId)
          ? state.anchorId
          : null
        : state.anchorId,
    focusId:
      selectedChanged
        ? state.focusId && existingIds.has(state.focusId)
          ? state.focusId
          : null
        : state.focusId,
    rangeBaseIds: selectedChanged ? null : state.rangeBaseIds,
    rangeMode: selectedChanged ? null : state.rangeMode,
    history: nextHistory,
  };
}

export function applyDragSelectionLive(
  state: LibrarySelectionState,
  baseSet: Set<string>,
  orderedIds: readonly string[],
  startIdx: number,
  currentIdx: number,
  mode: SelectionRangeMode,
): LibrarySelectionState {
  const next = applyRangeToBase(baseSet, orderedIds, startIdx, currentIdx, mode);
  if (setsEqual(state.selectedIds, next)) return state;
  return {
    ...state,
    selectedIds: next,
  };
}

export function finalizeDragSelection(
  state: LibrarySelectionState,
  baseSet: Set<string>,
  endId: string,
): LibrarySelectionState {
  const changed = !setsEqual(baseSet, state.selectedIds);
  return {
    ...state,
    anchorId: endId,
    focusId: endId,
    rangeBaseIds: null,
    rangeMode: null,
    history: changed ? pushSelectionHistory(state.history, baseSet) : state.history,
  };
}

export function countSelectionScope(
  selectedIds: Set<string>,
  filteredIds: readonly string[],
): { total: number; inFilter: number; outOfFilter: number } {
  const total = selectedIds.size;
  if (total === 0) return { total: 0, inFilter: 0, outOfFilter: 0 };
  let inFilter = 0;
  for (const id of filteredIds) {
    if (selectedIds.has(id)) inFilter++;
  }
  return {
    total,
    inFilter,
    outOfFilter: Math.max(0, total - inFilter),
  };
}

/**
 * Binary-searches sorted vertical card bounding rects by Y coordinate.
 * Sticky chapter headers are not in `rects`, so dragging over headers is naturally transparent.
 * When `y` falls in a gap between card[i] and card[i+1], snaps to the nearest card center.
 */
export function findCardIndexByY(rects: readonly CardRectEntry[], y: number): number {
  const n = rects.length;
  if (n === 0) return -1;
  if (y <= rects[0].top) return 0;
  if (y >= rects[n - 1].bottom) return n - 1;

  let lo = 0;
  let hi = n - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const r = rects[mid];
    if (y >= r.top && y <= r.bottom) return mid;
    if (y < r.top) hi = mid - 1;
    else lo = mid + 1;
  }

  // `y` is in the gap between rects[hi] (above) and rects[lo] (below)
  const above = rects[hi];
  const below = rects[lo];
  if (!above) return lo;
  if (!below) return hi;
  const distAbove = Math.abs(y - above.bottom);
  const distBelow = Math.abs(below.top - y);
  return distAbove <= distBelow ? hi : lo;
}

/**
 * Quadratic auto-scroll velocity when cursor is within `edgePx` (default 60px) of viewport top/bottom.
 */
export function computeAutoScrollDelta(
  clientY: number,
  viewportTop: number,
  viewportBottom: number,
  edgePx: number = 60,
  maxSpeedPx: number = 20,
): number {
  if (clientY < viewportTop + edgePx) {
    const dist = Math.max(0, clientY - viewportTop);
    const ratio = (edgePx - dist) / edgePx;
    return -Math.max(2, Math.round(ratio * ratio * maxSpeedPx));
  }
  if (clientY > viewportBottom - edgePx) {
    const dist = Math.max(0, viewportBottom - clientY);
    const ratio = (edgePx - dist) / edgePx;
    return Math.max(2, Math.round(ratio * ratio * maxSpeedPx));
  }
  return 0;
}

interface SelectHintStorage {
  shown: number;
  dismissed: boolean;
}

function getDefaultStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function canShowSelectHint(storage: Storage | null = getDefaultStorage()): boolean {
  if (!storage) return false;
  try {
    const raw = storage.getItem(SELECT_HINT_STORAGE_KEY);
    if (!raw) return true;
    const parsed = JSON.parse(raw) as Partial<SelectHintStorage>;
    if (parsed.dismissed) return false;
    return (parsed.shown ?? 0) < MAX_SELECT_HINT_SHOWS;
  } catch {
    return false;
  }
}

export function recordSelectHintShown(storage: Storage | null = getDefaultStorage()): boolean {
  if (!storage) return false;
  try {
    const raw = storage.getItem(SELECT_HINT_STORAGE_KEY);
    const cur: SelectHintStorage = raw
      ? { shown: 0, dismissed: false, ...(JSON.parse(raw) as Partial<SelectHintStorage>) }
      : { shown: 0, dismissed: false };
    if (cur.dismissed || cur.shown >= MAX_SELECT_HINT_SHOWS) return false;
    const next: SelectHintStorage = { shown: cur.shown + 1, dismissed: false };
    storage.setItem(SELECT_HINT_STORAGE_KEY, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

export function dismissSelectHint(storage: Storage | null = getDefaultStorage()): void {
  if (!storage) return;
  try {
    const raw = storage.getItem(SELECT_HINT_STORAGE_KEY);
    const cur: SelectHintStorage = raw
      ? { shown: 0, dismissed: false, ...(JSON.parse(raw) as Partial<SelectHintStorage>) }
      : { shown: 0, dismissed: false };
    storage.setItem(
      SELECT_HINT_STORAGE_KEY,
      JSON.stringify({ shown: cur.shown, dismissed: true }),
    );
  } catch {
    // ignore
  }
}
