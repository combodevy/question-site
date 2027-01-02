import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Check, ChevronDown, ChevronRight, FolderOpen, X } from 'lucide-react';
import { useAnimatedPresence } from '@/hooks/useAnimatedPresence';
import { lockBodyScroll } from '@/lib/scrollLock';
import { useBi } from '@/i18n/useBi';

export interface CascaderChapterItem {
  chap: string;
  count?: number;
}

export interface CascaderSubjectNode {
  sub: string;
  count?: number;
  chapters: CascaderChapterItem[];
}

export interface SubjectChapterCascaderProps {
  subject: string;
  chapter: string;
  onChange: (subject: string, chapter: string) => void;
  nodes: CascaderSubjectNode[];
  totalCount?: number;
  ariaLabel?: string;
  allSubjectsLabel?: string;
  allChaptersLabel?: string;
  mobileFullWidth?: boolean;
  className?: string;
  testId?: string;
  dropdownTestId?: string;
  disabled?: boolean;
}

export interface CascaderPopoverLayout {
  top?: number;
  bottom?: number;
  left: number;
  maxHeight: number;
  placement: 'bottom' | 'top';
  subColWidth: number;
  chapColWidth: number;
  flipHorizontal: boolean;
}

const MOBILE_BREAKPOINT = 640;
const VIEWPORT_PAD = 12;
const SUB_COL_WIDTH = 224;
const CHAP_COL_WIDTH = 268;

export function computeCascaderPosition(params: {
  rect: { left: number; right: number; top: number; bottom: number; width: number };
  vw: number;
  vh: number;
  layoutVh?: number;
  showSecondCol: boolean;
}): CascaderPopoverLayout {
  const { rect, vw, vh, layoutVh = vh, showSecondCol } = params;
  const gap = 6;
  const spaceBelow = Math.max(0, vh - rect.bottom - gap - VIEWPORT_PAD);
  const spaceAbove = Math.max(0, rect.top - gap - VIEWPORT_PAD);
  const openUp = spaceBelow < 240 && spaceAbove > spaceBelow;
  const maxHeight = Math.max(180, Math.min(360, openUp ? spaceAbove : spaceBelow));

  const availW = Math.max(220, vw - VIEWPORT_PAD * 2);
  const subColWidth = Math.min(SUB_COL_WIDTH, Math.floor(availW * (showSecondCol ? 0.46 : 1)));
  const chapColWidth = showSecondCol
    ? Math.min(CHAP_COL_WIDTH, Math.max(180, availW - subColWidth))
    : 0;
  const totalW = subColWidth + chapColWidth;

  // Flip horizontal column order (Level 2 on left of Level 1) if trigger is near the right edge
  // and keeping Level 1 anchored to trigger would push Level 2 off-screen
  const spaceRightFromLeft = vw - VIEWPORT_PAD - rect.left;
  const flipHorizontal =
    showSecondCol && spaceRightFromLeft < totalW && rect.right - totalW >= VIEWPORT_PAD;

  let left: number;
  if (flipHorizontal) {
    left = rect.right - totalW;
  } else {
    left = rect.left;
  }

  if (left + totalW > vw - VIEWPORT_PAD) {
    left = vw - VIEWPORT_PAD - totalW;
  }
  if (left < VIEWPORT_PAD) {
    left = VIEWPORT_PAD;
  }

  return {
    top: openUp ? undefined : rect.bottom + gap,
    bottom: openUp ? Math.max(VIEWPORT_PAD, layoutVh - rect.top + gap) : undefined,
    left,
    maxHeight,
    placement: openUp ? 'top' : 'bottom',
    subColWidth,
    chapColWidth,
    flipHorizontal,
  };
}

/**
 * Unified two-level cascading Subject -> Chapter filter:
 * - Desktop: Hovering or clicking a subject in Level 1 reveals its Level 2 chapters drawer
 *   with crisp `>` arrow guidance, diagonal mouse-aim tolerance, and smart viewport edge clamping.
 * - Mobile (<640px): Smooth two-step frosted bottom sheet with Level 1 subjects -> tap to drill
 *   into Level 2 chapters with a clean back bar.
 */
export const SubjectChapterCascader: React.FC<SubjectChapterCascaderProps> = ({
  subject,
  chapter,
  onChange,
  nodes,
  totalCount,
  ariaLabel,
  allSubjectsLabel,
  allChaptersLabel,
  mobileFullWidth = true,
  className = '',
  testId = 'lib-subject-chapter-cascader',
  dropdownTestId = 'lib-cascader-dropdown',
  disabled = false,
}) => {
  const { bi } = useBi();
  const resolvedAllSubs = allSubjectsLabel || bi('全部科目', 'All Subjects');
  const resolvedAllChaps = allChaptersLabel || bi('全部章节', 'All Chapters');
  const resolvedAria = ariaLabel || bi('科目与章节筛选', 'Filter by subject and chapter');

  const [open, setOpen] = useState(false);
  const [isMobileSheet, setIsMobileSheet] = useState(false);
  const [isInLabTheme, setIsInLabTheme] = useState(false);
  const [activeSub, setActiveSub] = useState<string | null>(null);
  const [mobileDrillSub, setMobileDrillSub] = useState<string | null>(null);
  const [layout, setLayout] = useState<CascaderPopoverLayout | null>(null);
  const { mounted, phase } = useAnimatedPresence(open, 170);

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const level1Ref = useRef<HTMLDivElement | null>(null);
  const level2Ref = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const backdropDownRef = useRef(false);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastMouseRef = useRef<{ x: number; y: number } | null>(null);

  const activeNode = useMemo(
    () => (activeSub ? nodes.find((n) => n.sub === activeSub) || null : null),
    [activeSub, nodes],
  );
  const mobileDrillNode = useMemo(
    () => (mobileDrillSub ? nodes.find((n) => n.sub === mobileDrillSub) || null : null),
    [mobileDrillSub, nodes],
  );

  const showSecondCol = Boolean(!isMobileSheet && activeNode && activeNode.chapters.length > 0);

  const clearHoverTimer = () => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  };

  useEffect(() => clearHoverTimer, []);

  const computePosition = useCallback(
    (closeIfOffscreen = false, forceSecondCol?: boolean) => {
      if (typeof window === 'undefined' || !triggerRef.current) return;
      const vw = window.innerWidth || 1024;
      const layoutVh = window.innerHeight || 768;
      const vh = window.visualViewport?.height || layoutVh;

      setIsInLabTheme(Boolean(wrapRef.current?.closest('.lab-theme')));

      if (vw < MOBILE_BREAKPOINT) {
        setIsMobileSheet(true);
        setLayout(null);
        return;
      }

      setIsMobileSheet(false);
      const rect = triggerRef.current.getBoundingClientRect();
      if (closeIfOffscreen && (rect.bottom < 0 || rect.top > vh)) {
        setOpen(false);
        return;
      }

      const secondVisible = forceSecondCol !== undefined ? forceSecondCol : showSecondCol;
      setLayout(
        computeCascaderPosition({
          rect,
          vw,
          vh,
          layoutVh,
          showSecondCol: secondVisible,
        }),
      );
    },
    [showSecondCol],
  );

  useLayoutEffect(() => {
    if (!open) return;
    computePosition(false);
    const rafId = window.requestAnimationFrame(() => computePosition(false));
    return () => window.cancelAnimationFrame(rafId);
  }, [open, showSecondCol, computePosition]);

  // Reposition on viewport resize/scroll while open
  useEffect(() => {
    if (!open) return;
    const onResizeOrScroll = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return;
      }
      computePosition(e.type === 'scroll');
    };
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    window.addEventListener('resize', onResizeOrScroll);
    window.addEventListener('scroll', onResizeOrScroll, true);
    vv?.addEventListener('resize', onResizeOrScroll);
    return () => {
      window.removeEventListener('resize', onResizeOrScroll);
      window.removeEventListener('scroll', onResizeOrScroll, true);
      vv?.removeEventListener('resize', onResizeOrScroll);
    };
  }, [open, computePosition]);

  // Outside click and Escape dismissal
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent | MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (wrapRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      if (backdropRef.current && target === backdropRef.current) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (isMobileSheet && mobileDrillSub) {
          setMobileDrillSub(null);
          return;
        }
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open, isMobileSheet, mobileDrillSub]);

  // Lock body scroll on mobile bottom sheet
  useEffect(() => {
    if (!open || !isMobileSheet) return;
    return lockBodyScroll();
  }, [open, isMobileSheet]);

  const handleToggle = () => {
    if (disabled) return;
    if (!open) {
      clearHoverTimer();
      lastMouseRef.current = null;
      const initialSub =
        subject !== 'all' && nodes.some((n) => n.sub === subject) ? subject : null;
      setActiveSub(initialSub);
      setMobileDrillSub(null);
      computePosition(false, Boolean(initialSub));
      setOpen(true);
    } else {
      setOpen(false);
    }
  };

  const commitSelection = (nextSub: string, nextChap: string) => {
    clearHoverTimer();
    onChange(nextSub, nextChap);
    setOpen(false);
  };

  /**
   * Smart hover scheduling: if the cursor is moving horizontally toward the Level 2 panel,
   * grant a brief 115ms grace window so diagonal travel across neighboring Level 1 rows
   * never prematurely switches chapters away from under the cursor.
   */
  const scheduleHoverSub = (nextSub: string | null, e: React.MouseEvent) => {
    if (activeSub === nextSub) {
      clearHoverTimer();
      return;
    }
    const prev = lastMouseRef.current;
    const dx = prev ? e.clientX - prev.x : 0;
    const dy = prev ? Math.abs(e.clientY - prev.y) : 0;
    lastMouseRef.current = { x: e.clientX, y: e.clientY };

    const movingTowardSecond =
      Boolean(activeSub) &&
      (layout?.flipHorizontal ? dx < -2 : dx > 2) &&
      Math.abs(dx) >= dy * 0.45;

    clearHoverTimer();
    if (movingTowardSecond) {
      hoverTimerRef.current = setTimeout(() => {
        hoverTimerRef.current = null;
        setActiveSub(nextSub);
      }, 115);
    } else {
      setActiveSub(nextSub);
    }
  };

  const isHighlighted = subject !== 'all' || chapter !== 'all';

  const triggerTooltip =
    subject === 'all'
      ? resolvedAllSubs
      : chapter === 'all'
        ? subject
        : `${subject} > ${chapter}`;

  const handleColumnKeyDown = (level: 1 | 2, e: React.KeyboardEvent) => {
    const colEl = level === 1 ? level1Ref.current : level2Ref.current;
    if (!colEl) return;
    const opts = Array.from(colEl.querySelectorAll<HTMLButtonElement>('[role="option"]'));
    if (opts.length === 0) return;
    const curIdx = opts.indexOf(document.activeElement as HTMLButtonElement);

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = opts[curIdx < opts.length - 1 ? curIdx + 1 : 0];
      next?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = opts[curIdx > 0 ? curIdx - 1 : opts.length - 1];
      prev?.focus();
    } else if (level === 1 && e.key === 'ArrowRight' && activeSub) {
      e.preventDefault();
      window.requestAnimationFrame(() => {
        const firstL2 = level2Ref.current?.querySelector<HTMLButtonElement>('[role="option"]');
        firstL2?.focus();
      });
    } else if (level === 2 && e.key === 'ArrowLeft') {
      e.preventDefault();
      const activeBtn = activeSub
        ? level1Ref.current?.querySelector<HTMLButtonElement>(
            `[data-testid="cascader-sub-${CSS.escape(activeSub)}"]`,
          )
        : null;
      (activeBtn || level1Ref.current?.querySelector<HTMLButtonElement>('[role="option"]'))?.focus();
    }
  };

  const renderLevel1Column = () => (
    <div
      ref={level1Ref}
      role="listbox"
      aria-label={bi('科目列表', 'Subjects')}
      onKeyDown={(e) => handleColumnKeyDown(1, e)}
      style={{
        width: layout ? layout.subColWidth : SUB_COL_WIDTH,
        maxHeight: layout ? layout.maxHeight : 340,
      }}
      className="py-1.5 overflow-y-auto custom-scroll flex-shrink-0"
      onMouseMove={(e) => {
        lastMouseRef.current = { x: e.clientX, y: e.clientY };
      }}
    >
      {/* All Subjects option */}
      <button
        type="button"
        role="option"
        aria-selected={subject === 'all' && chapter === 'all'}
        data-testid="cascader-sub-all"
        onMouseEnter={(e) => scheduleHoverSub(null, e)}
        onClick={() => commitSelection('all', 'all')}
        className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
          subject === 'all' && chapter === 'all'
            ? 'bg-accent-soft text-accent font-semibold'
            : 'text-ink hover:bg-surface-muted'
        }`}
      >
        <span className="truncate flex-1">{bi('全部科目', 'All Subjects')}</span>
        <span className="inline-flex items-center gap-1.5 flex-shrink-0">
          {typeof totalCount === 'number' && (
            <span className="text-[11px] text-ink-muted tabular-nums">{totalCount}</span>
          )}
          {subject === 'all' && chapter === 'all' && (
            <Check className="w-3.5 h-3.5 text-accent flex-shrink-0" />
          )}
        </span>
      </button>

      {nodes.length > 0 && <div className="my-1 border-t border-line/70" />}

      {nodes.map((node) => {
        const isSelectedSub = subject === node.sub;
        const isExpanded = activeSub === node.sub;
        const hasChapters = node.chapters.length > 0;
        return (
          <button
            key={node.sub}
            type="button"
            role="option"
            aria-selected={isSelectedSub}
            aria-expanded={hasChapters ? isExpanded : undefined}
            data-testid={`cascader-sub-${node.sub}`}
            title={node.sub}
            onMouseEnter={(e) => scheduleHoverSub(hasChapters ? node.sub : null, e)}
            onFocus={() => setActiveSub(hasChapters ? node.sub : null)}
            onClick={() => {
              clearHoverTimer();
              if (hasChapters) {
                setActiveSub(node.sub);
              } else {
                commitSelection(node.sub, 'all');
              }
            }}
            className={`group w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
              isExpanded
                ? isSelectedSub
                  ? 'bg-accent-soft text-accent font-semibold'
                  : 'bg-surface-muted text-ink font-medium'
                : isSelectedSub
                  ? 'bg-accent-soft/55 text-accent font-medium hover:bg-accent-soft'
                  : 'text-ink hover:bg-surface-muted'
            }`}
          >
            <span className="truncate flex-1 min-w-0 flex items-center gap-1.5">
              {isSelectedSub && (
                <span
                  aria-hidden="true"
                  className="w-1.5 h-1.5 rounded-full bg-accent flex-shrink-0"
                />
              )}
              <span className="truncate">{node.sub}</span>
            </span>

            <span className="inline-flex items-center gap-1 flex-shrink-0">
              {typeof node.count === 'number' && (
                <span className="text-[11px] text-ink-muted tabular-nums">{node.count}</span>
              )}
              {hasChapters && (
                <ChevronRight
                  className={`w-3.5 h-3.5 flex-shrink-0 transition-transform duration-150 ${
                    isExpanded
                      ? 'text-accent translate-x-0.5'
                      : 'text-ink-muted/70 group-hover:text-ink group-hover:translate-x-0.5'
                  }`}
                />
              )}
            </span>
          </button>
        );
      })}

      {nodes.length === 0 && (
        <div className="px-3 py-4 text-center text-xs text-ink-muted">
          {bi('暂无科目', 'No subjects yet')}
        </div>
      )}
    </div>
  );

  const renderLevel2Column = () => {
    if (!showSecondCol || !activeNode) return null;
    const isAllChapSelected = subject === activeNode.sub && chapter === 'all';
    return (
      <div
        key={activeNode.sub}
        ref={level2Ref}
        role="listbox"
        aria-label={bi(`${activeNode.sub} 章节列表`, `${activeNode.sub} chapters`)}
        data-testid="cascader-level2-drawer"
        onMouseEnter={clearHoverTimer}
        onKeyDown={(e) => handleColumnKeyDown(2, e)}
        style={{
          width: layout ? layout.chapColWidth : CHAP_COL_WIDTH,
          maxHeight: layout ? layout.maxHeight : 340,
        }}
        className={`py-1.5 overflow-y-auto custom-scroll flex-shrink-0 bg-canvas/35 anim-cascader-col-in ${
          layout?.flipHorizontal ? 'border-r border-line/80' : 'border-l border-line/80'
        }`}
      >
        {/* Subtle Level 2 subject context header */}
        <div className="px-3 pt-1 pb-1.5 flex items-center justify-between gap-2 text-[11px] text-ink-muted">
          <span className="inline-flex items-center gap-1 min-w-0 font-medium truncate">
            <FolderOpen className="w-3 h-3 text-accent flex-shrink-0" />
            <span className="truncate">{activeNode.sub}</span>
          </span>
          <span className="tabular-nums flex-shrink-0">
            {bi(`${activeNode.chapters.length} 章`, `${activeNode.chapters.length} ch`)}
          </span>
        </div>

        {/* All chapters of this subject */}
        <button
          type="button"
          role="option"
          aria-selected={isAllChapSelected}
          data-testid="cascader-chap-all"
          onClick={() => commitSelection(activeNode.sub, 'all')}
          className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
            isAllChapSelected
              ? 'bg-accent-soft text-accent font-semibold'
              : 'text-ink hover:bg-surface-muted'
          }`}
        >
          <span className="truncate flex-1">{resolvedAllChaps}</span>
          <span className="inline-flex items-center gap-1.5 flex-shrink-0">
            {typeof activeNode.count === 'number' && (
              <span className="text-[11px] text-ink-muted tabular-nums">{activeNode.count}</span>
            )}
            {isAllChapSelected && <Check className="w-3.5 h-3.5 text-accent flex-shrink-0" />}
          </span>
        </button>

        <div className="my-1 border-t border-line/70" />

        {activeNode.chapters.map((ch) => {
          const isSel = subject === activeNode.sub && chapter === ch.chap;
          return (
            <button
              key={ch.chap}
              type="button"
              role="option"
              aria-selected={isSel}
              data-testid={`cascader-chap-${ch.chap}`}
              title={ch.chap}
              onClick={() => commitSelection(activeNode.sub, ch.chap)}
              className={`w-full px-3 py-2 text-left text-xs flex items-start justify-between gap-2 transition-colors cursor-pointer ${
                isSel
                  ? 'bg-accent-soft text-accent font-semibold'
                  : 'text-ink hover:bg-surface-muted'
              }`}
            >
              <span className="break-words leading-snug min-w-0 flex-1">{ch.chap}</span>
              <span className="inline-flex items-center gap-1.5 flex-shrink-0 pt-0.5">
                {typeof ch.count === 'number' && (
                  <span className="text-[11px] text-ink-muted tabular-nums">{ch.count}</span>
                )}
                {isSel && <Check className="w-3.5 h-3.5 text-accent flex-shrink-0" />}
              </span>
            </button>
          );
        })}
      </div>
    );
  };

  const renderMobileSheet = () => {
    const inLevel2 = Boolean(mobileDrillNode);
    return (
      <div
        ref={backdropRef}
        className={`${isInLabTheme ? 'lab-theme ' : ''}fixed inset-0 z-[80] flex flex-col justify-end bg-black/45 backdrop-blur-[2px] ${
          phase === 'exit' ? 'anim-fade-out pointer-events-none' : 'anim-fade-in'
        }`}
        onPointerDown={(e) => {
          backdropDownRef.current = e.target === e.currentTarget;
        }}
        onClick={(e) => {
          if (backdropDownRef.current && e.target === e.currentTarget) {
            e.stopPropagation();
            setOpen(false);
          }
          backdropDownRef.current = false;
        }}
      >
        <div
          ref={menuRef}
          role="dialog"
          aria-modal="true"
          aria-label={resolvedAria}
          data-testid={dropdownTestId}
          data-mobile-sheet="true"
          className={`w-full rounded-t-2xl ios-glass-bar flex flex-col max-h-[78dvh] overflow-hidden ${
            phase === 'exit' ? 'anim-sheet-out pointer-events-none' : 'anim-sheet-in'
          }`}
        >
          {/* Drag pill */}
          <div className="flex flex-col items-center pt-2 pb-1 flex-shrink-0">
            <span aria-hidden="true" className="w-9 h-1 rounded-full bg-black/15 dark:bg-white/20" />
          </div>

          {/* Header (Level 1 Title vs Level 2 Back + Subject Title) */}
          <div className="flex items-center justify-between gap-2 px-3.5 py-2 border-b border-black/[0.08] dark:border-white/[0.1] flex-shrink-0">
            {inLevel2 && mobileDrillNode ? (
              <button
                type="button"
                data-testid="cascader-mobile-back"
                onClick={() => setMobileDrillSub(null)}
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-ink min-w-0 flex-1 py-0.5 cursor-pointer active:opacity-75"
              >
                <span className="w-7 h-7 rounded-lg bg-surface-muted/80 inline-flex items-center justify-center flex-shrink-0">
                  <ArrowLeft className="w-4 h-4 text-accent" />
                </span>
                <span className="truncate">{mobileDrillNode.sub}</span>
              </button>
            ) : (
              <span className="text-sm font-semibold text-ink truncate px-0.5">
                {bi('选择科目与章节', 'Subject & Chapter')}
              </span>
            )}
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close"
              className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-black/[0.06] dark:hover:bg-white/10 transition-colors cursor-pointer flex-shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Sheet Scroll Body */}
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain custom-scroll px-2 py-2 pb-[max(0.85rem,env(safe-area-inset-bottom))] space-y-1">
            {!inLevel2 ? (
              <>
                <button
                  type="button"
                  data-testid="cascader-sub-all"
                  onClick={() => commitSelection('all', 'all')}
                  className={`w-full px-3.5 py-3 min-h-[46px] rounded-xl text-left text-sm flex items-center justify-between gap-2.5 transition-colors cursor-pointer ${
                    subject === 'all' && chapter === 'all'
                      ? 'bg-accent-soft text-accent font-semibold'
                      : 'text-ink hover:bg-surface-muted active:bg-surface-muted'
                  }`}
                >
                  <span className="truncate flex-1">{bi('全部科目', 'All Subjects')}</span>
                  <span className="inline-flex items-center gap-2 flex-shrink-0">
                    {typeof totalCount === 'number' && (
                      <span className="text-xs text-ink-muted tabular-nums">{totalCount}</span>
                    )}
                    {subject === 'all' && chapter === 'all' && (
                      <Check className="w-4 h-4 text-accent flex-shrink-0" />
                    )}
                  </span>
                </button>

                {nodes.length > 0 && <div className="my-1 border-t border-line/60" />}

                {nodes.map((node) => {
                  const isSelSub = subject === node.sub;
                  const hasChapters = node.chapters.length > 0;
                  return (
                    <button
                      key={node.sub}
                      type="button"
                      data-testid={`cascader-sub-${node.sub}`}
                      onClick={() => {
                        if (hasChapters) {
                          setMobileDrillSub(node.sub);
                        } else {
                          commitSelection(node.sub, 'all');
                        }
                      }}
                      className={`w-full px-3.5 py-3 min-h-[48px] rounded-xl text-left flex items-center justify-between gap-2.5 transition-colors cursor-pointer ${
                        isSelSub
                          ? 'bg-accent-soft/70 text-accent font-semibold'
                          : 'text-ink hover:bg-surface-muted active:bg-surface-muted'
                      }`}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm leading-snug truncate">{node.sub}</span>
                        {isSelSub && chapter !== 'all' && (
                          <span className="block text-[11px] text-accent/85 font-normal truncate mt-0.5">
                            {bi(`当前章节：${chapter}`, `Chapter: ${chapter}`)}
                          </span>
                        )}
                      </span>
                      <span className="inline-flex items-center gap-1.5 flex-shrink-0">
                        {typeof node.count === 'number' && (
                          <span className="text-xs text-ink-muted tabular-nums">{node.count}</span>
                        )}
                        {hasChapters && (
                          <ChevronRight className="w-4 h-4 text-ink-muted flex-shrink-0" />
                        )}
                      </span>
                    </button>
                  );
                })}
              </>
            ) : (
              mobileDrillNode && (
                <div className="space-y-1 anim-cascader-col-in" data-testid="cascader-level2-drawer">
                  <button
                    type="button"
                    data-testid="cascader-chap-all"
                    onClick={() => commitSelection(mobileDrillNode.sub, 'all')}
                    className={`w-full px-3.5 py-3 min-h-[46px] rounded-xl text-left text-sm flex items-center justify-between gap-2.5 transition-colors cursor-pointer ${
                      subject === mobileDrillNode.sub && chapter === 'all'
                        ? 'bg-accent-soft text-accent font-semibold'
                        : 'text-ink hover:bg-surface-muted active:bg-surface-muted'
                    }`}
                  >
                    <span className="truncate flex-1">{resolvedAllChaps}</span>
                    <span className="inline-flex items-center gap-2 flex-shrink-0">
                      {typeof mobileDrillNode.count === 'number' && (
                        <span className="text-xs text-ink-muted tabular-nums">
                          {mobileDrillNode.count}
                        </span>
                      )}
                      {subject === mobileDrillNode.sub && chapter === 'all' && (
                        <Check className="w-4 h-4 text-accent flex-shrink-0" />
                      )}
                    </span>
                  </button>

                  <div className="my-1 border-t border-line/60" />

                  {mobileDrillNode.chapters.map((ch) => {
                    const isSel = subject === mobileDrillNode.sub && chapter === ch.chap;
                    return (
                      <button
                        key={ch.chap}
                        type="button"
                        data-testid={`cascader-chap-${ch.chap}`}
                        onClick={() => commitSelection(mobileDrillNode.sub, ch.chap)}
                        className={`w-full px-3.5 py-3 min-h-[46px] rounded-xl text-left text-sm flex items-start justify-between gap-2.5 transition-colors cursor-pointer ${
                          isSel
                            ? 'bg-accent-soft text-accent font-semibold'
                            : 'text-ink hover:bg-surface-muted active:bg-surface-muted'
                        }`}
                      >
                        <span className="break-words leading-snug min-w-0 flex-1">{ch.chap}</span>
                        <span className="inline-flex items-center gap-2 flex-shrink-0 pt-0.5">
                          {typeof ch.count === 'number' && (
                            <span className="text-xs text-ink-muted tabular-nums">{ch.count}</span>
                          )}
                          {isSel && <Check className="w-4 h-4 text-accent flex-shrink-0" />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )
            )}
          </div>
        </div>
      </div>
    );
  };

  const portalContent =
    mounted && typeof document !== 'undefined'
      ? isMobileSheet
        ? createPortal(renderMobileSheet(), document.body)
        : layout
          ? createPortal(
              <div className={isInLabTheme ? 'lab-theme' : undefined}>
                <div
                  ref={menuRef}
                  data-testid={dropdownTestId}
                  data-placement={layout.placement}
                  style={{
                    position: 'fixed',
                    top: layout.top,
                    bottom: layout.bottom,
                    left: layout.left,
                  }}
                  className={`rounded-xl bg-surface border border-line shadow-xl z-[80] flex overflow-hidden ${
                    phase === 'exit' ? 'anim-dropdown-out pointer-events-none' : 'anim-dropdown-in'
                  }`}
                >
                  {layout.flipHorizontal ? (
                    <>
                      {renderLevel2Column()}
                      {renderLevel1Column()}
                    </>
                  ) : (
                    <>
                      {renderLevel1Column()}
                      {renderLevel2Column()}
                    </>
                  )}
                </div>
              </div>,
              document.body,
            )
          : null
      : null;

  return (
    <div
      ref={wrapRef}
      data-select-open={open ? 'true' : 'false'}
      className={`relative ${mobileFullWidth ? 'w-full sm:w-auto sm:inline-block' : 'inline-block max-w-full'} ${className}`}
    >
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        data-testid={testId}
        title={triggerTooltip}
        aria-label={resolvedAria}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={handleToggle}
        className={`sidebar-focus ${mobileFullWidth ? 'w-full sm:w-auto' : 'max-w-full'} h-9 px-2.5 text-xs rounded-xl gap-1.5 border inline-flex items-center justify-between transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
          isHighlighted
            ? 'border-accent/60 bg-accent-soft/45 text-accent font-medium'
            : 'border-line bg-canvas text-ink hover:bg-surface-muted'
        }`}
      >
        <span className="inline-flex items-center gap-1 min-w-0 flex-1 max-w-full sm:max-w-[230px]">
          {subject === 'all' ? (
            <span className="truncate">{resolvedAllSubs}</span>
          ) : chapter === 'all' ? (
            <span className="truncate">{subject}</span>
          ) : (
            <>
              <span className="truncate max-w-[96px] sm:max-w-[104px] flex-shrink-0">
                {subject}
              </span>
              <ChevronRight className="w-3 h-3 opacity-65 flex-shrink-0" />
              <span className="truncate min-w-0 flex-1">{chapter}</span>
            </>
          )}
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-ink-muted flex-shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {portalContent}
    </div>
  );
};
