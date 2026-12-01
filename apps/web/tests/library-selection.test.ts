import { describe, expect, it } from 'vitest';
import {
  applyDragSelectionLive,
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
  recordSelectHintShown,
  resetSelectionAnchor,
  selectAllFilteredSelection,
  selectChapterSelection,
  selectRangeSelection,
  shiftFocusSelection,
  toggleItemSelection,
  undoSelectionState,
  type LibrarySelectionState,
} from '@/lib/librarySelection';
import { readNumericSelectMemory, readSelectMemory, writeSelectMemory } from '@/lib/selectMemory';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
  };
}

describe('librarySelection pure engine', () => {
  const ids = Array.from({ length: 30 }, (_, i) => `q${i + 1}`);

  it('Shift+click selects range 3..25 (23 items) then shrinks back to 3..10 (8 items)', () => {
    let st = createEmptySelectionState();
    st = toggleItemSelection(st, 'q3');
    expect(st.selectedIds.size).toBe(1);
    expect(st.anchorId).toBe('q3');

    st = selectRangeSelection(st, 'q25', ids);
    expect(st.selectedIds.size).toBe(23);
    expect(st.selectedIds.has('q3')).toBe(true);
    expect(st.selectedIds.has('q25')).toBe(true);
    expect(st.selectedIds.has('q2')).toBe(false);
    expect(st.selectedIds.has('q26')).toBe(false);

    // Second Shift+click shrinks back to 3..10 cleanly
    st = selectRangeSelection(st, 'q10', ids);
    expect(st.selectedIds.size).toBe(8);
    expect(st.selectedIds.has('q10')).toBe(true);
    expect(st.selectedIds.has('q11')).toBe(false);
    expect(st.selectedIds.has('q25')).toBe(false);
  });

  it('Shift+click removes range when anchor is deselected', () => {
    let st = createEmptySelectionState();
    st = selectAllFilteredSelection(st, ids.slice(0, 10));
    expect(st.selectedIds.size).toBe(10);

    // Click q3 to deselect it (anchor = q3, state = unselected)
    st = toggleItemSelection(st, 'q3');
    expect(st.selectedIds.has('q3')).toBe(false);

    // Shift+click q7 -> removes q3..q7
    st = selectRangeSelection(st, 'q7', ids);
    expect(st.selectedIds.size).toBe(5); // q1, q2, q8, q9, q10
    expect(st.selectedIds.has('q5')).toBe(false);
    expect(st.selectedIds.has('q8')).toBe(true);

    // Shift+click q5 -> restores q6, q7!
    st = selectRangeSelection(st, 'q5', ids);
    expect(st.selectedIds.size).toBe(7); // q1, q2, q6, q7, q8, q9, q10
    expect(st.selectedIds.has('q6')).toBe(true);
    expect(st.selectedIds.has('q7')).toBe(true);
    expect(st.selectedIds.has('q5')).toBe(false);
  });

  it('Shift+ArrowDown 5 times selects 6 items, Shift+ArrowUp shrinks cleanly', () => {
    let st: LibrarySelectionState = { ...createEmptySelectionState(), focusId: 'q3' };
    for (let step = 1; step <= 5; step++) {
      st = shiftFocusSelection(st, `q${3 + step}`, ids);
    }
    expect(st.selectedIds.size).toBe(6);
    expect(st.selectedIds.has('q3')).toBe(true);
    expect(st.selectedIds.has('q8')).toBe(true);
    expect(st.focusId).toBe('q8');

    // Shrink by 1
    st = shiftFocusSelection(st, 'q7', ids);
    expect(st.selectedIds.size).toBe(5);
    expect(st.selectedIds.has('q8')).toBe(false);
    expect(st.selectedIds.has('q7')).toBe(true);
  });

  it('chapter tri-state checkbox transitions none -> partial -> all -> none', () => {
    const chapIds = ['q1', 'q2', 'q3', 'q4'];
    let st = createEmptySelectionState();
    expect(getChapterCheckState(st.selectedIds, chapIds)).toBe('none');

    st = toggleItemSelection(st, 'q2');
    expect(getChapterCheckState(st.selectedIds, chapIds)).toBe('partial');

    // Partial -> click selects entire chapter
    st = selectChapterSelection(st, chapIds);
    expect(getChapterCheckState(st.selectedIds, chapIds)).toBe('all');
    expect(st.selectedIds.size).toBe(4);

    // All -> click clears entire chapter
    st = selectChapterSelection(st, chapIds);
    expect(getChapterCheckState(st.selectedIds, chapIds)).toBe('none');
    expect(st.selectedIds.size).toBe(0);
  });

  it('drag marquee adds/removes based on baseSet and restores items when dragging back', () => {
    let st = toggleItemSelection(createEmptySelectionState(), 'q1');
    const baseSet = new Set(st.selectedIds); // {q1}

    // Drag down from q3 (idx 2) to q7 (idx 6)
    st = applyDragSelectionLive(st, baseSet, ids, 2, 6, 'add');
    expect(st.selectedIds.size).toBe(6); // q1 + q3..q7

    // Drag back up to q4 (idx 3) -> q5..q7 restored to unselected, q1 stays selected
    st = applyDragSelectionLive(st, baseSet, ids, 2, 3, 'add');
    expect(st.selectedIds.size).toBe(3); // q1, q3, q4
    expect(st.selectedIds.has('q1')).toBe(true);
    expect(st.selectedIds.has('q5')).toBe(false);

    st = finalizeDragSelection(st, baseSet, 'q4');
    expect(st.anchorId).toBe('q4');
    expect(st.history.length).toBe(2);

    // Undo restores {q1}
    st = undoSelectionState(st);
    expect(Array.from(st.selectedIds)).toEqual(['q1']);
  });

  it('tracks out-of-filter selections, keeps only visible, inverts, clears, and caps history at 10', () => {
    let st = selectAllFilteredSelection(createEmptySelectionState(), ids.slice(0, 12));
    // Simulate filter narrowing to q1..q9 (so q10..q12 are out of filter)
    const narrowed = ids.slice(0, 9);
    st = resetSelectionAnchor(st);
    const scope = countSelectionScope(st.selectedIds, narrowed);
    expect(scope).toEqual({ total: 12, inFilter: 9, outOfFilter: 3 });

    st = keepOnlyVisibleSelection(st, narrowed);
    expect(st.selectedIds.size).toBe(9);

    st = invertFilteredSelection(st, ids.slice(0, 15));
    expect(st.selectedIds.size).toBe(6); // q10..q15

    // Cap history at 10
    for (let i = 0; i < 15; i++) {
      st = toggleItemSelection(st, ids[i]);
    }
    expect(st.history.length).toBe(10);

    st = clearSelectionState(st);
    expect(st.selectedIds.size).toBe(0);
  });

  it('binary-searches card rects by Y and computes quadratic auto-scroll speed', () => {
    const rects = [
      { id: 'q1', top: 100, bottom: 180 },
      { id: 'q2', top: 190, bottom: 270 },
      { id: 'q3', top: 320, bottom: 400 }, // sticky header gap between 270..320
    ];
    expect(findCardIndexByY(rects, 50)).toBe(0);
    expect(findCardIndexByY(rects, 150)).toBe(0);
    expect(findCardIndexByY(rects, 280)).toBe(1); // closer to q2 bottom
    expect(findCardIndexByY(rects, 315)).toBe(2); // closer to q3 top
    expect(findCardIndexByY(rects, 500)).toBe(2);

    expect(computeAutoScrollDelta(400, 0, 800)).toBe(0);
    expect(computeAutoScrollDelta(10, 0, 800)).toBeLessThan(0);
    expect(computeAutoScrollDelta(795, 0, 800)).toBeGreaterThan(0);
  });

  it('manages 3-show / dismiss hint lifecycle and selectMemory helpers', () => {
    const storage = createMemoryStorage();
    expect(canShowSelectHint(storage)).toBe(true);
    expect(recordSelectHintShown(storage)).toBe(true);
    expect(recordSelectHintShown(storage)).toBe(true);
    expect(recordSelectHintShown(storage)).toBe(true);
    expect(canShowSelectHint(storage)).toBe(false);
    expect(recordSelectHintShown(storage)).toBe(false);

    const storage2 = createMemoryStorage();
    dismissSelectHint(storage2);
    expect(canShowSelectHint(storage2)).toBe(false);

    writeSelectMemory('demo_key', 'tf', storage);
    expect(readSelectMemory('demo_key', 'all', ['all', 'mcq', 'tf'], storage)).toBe('tf');
    expect(readSelectMemory('demo_key', 'all', ['all', 'mcq'], storage)).toBe('all');
    writeSelectMemory('demo_num', '60', storage);
    expect(readNumericSelectMemory('demo_num', 40, [30, 40, 60, 120], storage)).toBe(60);
  });
});
