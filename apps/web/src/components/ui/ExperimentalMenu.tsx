import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  FlaskConical,
  X,
} from 'lucide-react';
import { useAnimatedPresence } from '@/hooks/useAnimatedPresence';
import { lockBodyScroll } from '@/lib/scrollLock';
import { markLabNewBadgeClicked } from '@/lib/sidebar';
import { useBi } from '@/i18n/useBi';

export interface ExperimentalMenuProps {
  /** Highlight trigger & active row when currently viewing an experimental module. */
  activeKey?: 'english' | 'science_lab' | null;
  onSelectEnglish: () => void;
  testId?: string;
  sheetTestId?: string;
  className?: string;
}

const MOBILE_BREAKPOINT = 640;

/**
 * Compact `[实验 ⌄]` capsule placed inside Account & Settings.
 * - Mobile (<640px): Opens a frosted bottom sheet listing Science Lab & English Past Papers
 *   with concise descriptions and `>` directional arrows.
 * - Desktop (>=640px): Opens a sleek floating popover anchored below the trigger.
 */
export const ExperimentalMenu: React.FC<ExperimentalMenuProps> = ({
  activeKey = null,
  onSelectEnglish,
  testId = 'experimental-menu-trigger',
  sheetTestId = 'experimental-menu-panel',
  className = '',
}) => {
  const { bi } = useBi();
  const [open, setOpen] = useState(false);
  const [isMobileSheet, setIsMobileSheet] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const { mounted, phase } = useAnimatedPresence(open, 170);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const backdropDownRef = useRef(false);

  const computePosition = useCallback(() => {
    if (typeof window === 'undefined' || !triggerRef.current) return;
    const vw = window.innerWidth || 1024;
    if (vw < MOBILE_BREAKPOINT) {
      setIsMobileSheet(true);
      return;
    }
    setIsMobileSheet(false);
    const rect = triggerRef.current.getBoundingClientRect();
    const panelW = 296;
    const left = Math.max(12, Math.min(vw - panelW - 12, rect.right - panelW));
    const top = Math.min(window.innerHeight - 210, rect.bottom + 8);
    setPos({ top, left });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    computePosition();
    const raf = window.requestAnimationFrame(computePosition);
    return () => window.cancelAnimationFrame(raf);
  }, [open, computePosition]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent | MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      if (backdropRef.current && target === backdropRef.current) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onRelayout = () => computePosition();
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onRelayout);
    window.addEventListener('scroll', onRelayout, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onRelayout);
      window.removeEventListener('scroll', onRelayout, true);
    };
  }, [open, computePosition]);

  useEffect(() => {
    if (!open || !isMobileSheet) return;
    return lockBodyScroll();
  }, [open, isMobileSheet]);

  const isHighlighted = Boolean(activeKey);

  const renderItems = (mobileMode: boolean) => {
    const rowPad = mobileMode ? 'px-3.5 py-3 min-h-[58px]' : 'px-3 py-2.5';
    return (
      <div className="space-y-1.5">
        <a
          href="/lab.html"
          data-testid="exp-item-science-lab"
          onClick={() => {
            markLabNewBadgeClicked();
            setOpen(false);
          }}
          className={`group w-full ${rowPad} rounded-xl flex items-center justify-between gap-3 transition-colors cursor-pointer ${
            activeKey === 'science_lab'
              ? 'bg-accent-soft text-accent'
              : 'text-ink hover:bg-surface-muted active:bg-surface-muted'
          }`}
        >
          <span className="flex items-center gap-3 min-w-0 flex-1">
            <span
              className={`w-9 h-9 rounded-xl inline-flex items-center justify-center flex-shrink-0 ${
                activeKey === 'science_lab'
                  ? 'bg-accent/15 text-accent'
                  : 'bg-surface-muted text-ink-muted group-hover:text-accent'
              }`}
            >
              <FlaskConical className="w-4 h-4" strokeWidth={1.8} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium leading-snug truncate">
                {bi('科学精练', 'Science Lab')}
              </span>
              <span className="block text-[11px] text-ink-muted font-normal leading-snug truncate mt-0.5">
                {bi('FSRS 记忆调度、把握度校准与闭卷回忆', 'FSRS scheduling, confidence & blind recall')}
              </span>
            </span>
          </span>
          <ChevronRight className="w-4 h-4 text-ink-muted/75 group-hover:text-accent group-hover:translate-x-0.5 transition-all flex-shrink-0" />
        </a>

        <button
          type="button"
          data-testid="exp-item-english"
          onClick={() => {
            setOpen(false);
            onSelectEnglish();
          }}
          className={`group w-full text-left ${rowPad} rounded-xl flex items-center justify-between gap-3 transition-colors cursor-pointer ${
            activeKey === 'english'
              ? 'bg-accent-soft text-accent'
              : 'text-ink hover:bg-surface-muted active:bg-surface-muted'
          }`}
        >
          <span className="flex items-center gap-3 min-w-0 flex-1">
            <span
              className={`w-9 h-9 rounded-xl inline-flex items-center justify-center flex-shrink-0 ${
                activeKey === 'english'
                  ? 'bg-accent/15 text-accent'
                  : 'bg-surface-muted text-ink-muted group-hover:text-accent'
              }`}
            >
              <FileText className="w-4 h-4" strokeWidth={1.8} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium leading-snug truncate">
                {bi('英语真题', 'English Past Papers')}
              </span>
              <span className="block text-[11px] text-ink-muted font-normal leading-snug truncate mt-0.5">
                {bi('四六级与考研英语历年真题分屏作答', 'CET-4/6 & Graduate split-pane mock papers')}
              </span>
            </span>
          </span>
          {activeKey === 'english' ? (
            <Check className="w-4 h-4 text-accent flex-shrink-0" />
          ) : (
            <ChevronRight className="w-4 h-4 text-ink-muted/75 group-hover:text-accent group-hover:translate-x-0.5 transition-all flex-shrink-0" />
          )}
        </button>
      </div>
    );
  };

  const portalContent =
    mounted && typeof document !== 'undefined'
      ? isMobileSheet
        ? createPortal(
            <div
              ref={backdropRef}
              className={`fixed inset-0 z-[80] flex flex-col justify-end bg-black/45 backdrop-blur-[2px] ${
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
                ref={panelRef}
                role="dialog"
                aria-modal="true"
                aria-label={bi('实验功能', 'Experimental Features')}
                data-testid={sheetTestId}
                data-mobile-sheet="true"
                className={`w-full rounded-t-2xl ios-glass-bar flex flex-col max-h-[75dvh] overflow-hidden ${
                  phase === 'exit' ? 'anim-sheet-out pointer-events-none' : 'anim-sheet-in'
                }`}
              >
                <div className="flex flex-col items-center pt-2 pb-1 flex-shrink-0">
                  <span aria-hidden="true" className="w-9 h-1 rounded-full bg-black/15 dark:bg-white/20" />
                </div>

                <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-black/[0.08] dark:border-white/[0.1] flex-shrink-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-sm font-semibold text-ink truncate">
                      {bi('实验功能', 'Experimental')}
                    </span>
                    <span className="px-1.5 py-0.5 rounded-md bg-surface-muted border border-line text-[10px] font-medium text-ink-muted">
                      Beta
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    aria-label="Close"
                    className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-black/[0.06] dark:hover:bg-white/10 transition-colors cursor-pointer flex-shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="px-2.5 py-2.5 pb-[max(1rem,env(safe-area-inset-bottom))]">
                  {renderItems(true)}
                </div>
              </div>
            </div>,
            document.body,
          )
        : createPortal(
            <div
              ref={panelRef}
              role="menu"
              aria-label={bi('实验功能', 'Experimental Features')}
              data-testid={sheetTestId}
              style={{ top: pos.top, left: pos.left }}
              className={`fixed z-[80] w-[296px] rounded-2xl ios-glass-bar p-2 space-y-1.5 ${
                phase === 'exit' ? 'anim-dropdown-out pointer-events-none' : 'anim-dropdown-in'
              }`}
            >
              <div className="flex items-center justify-between px-2.5 py-1 border-b border-line/70">
                <span className="text-xs font-semibold text-ink">
                  {bi('实验功能', 'Experimental')}
                </span>
                <span className="px-1.5 py-0.5 rounded bg-surface-muted border border-line text-[10px] font-medium text-ink-muted">
                  Beta
                </span>
              </div>
              {renderItems(false)}
            </div>,
            document.body,
          )
      : null;

  return (
    <div data-select-open={open ? 'true' : 'false'} className={`inline-block ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        data-testid={testId}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={bi('打开实验功能菜单', 'Open experimental features menu')}
        onClick={() => {
          if (!open) computePosition();
          setOpen((v) => !v);
        }}
        className={`sidebar-focus h-8 px-2.5 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-all cursor-pointer active:scale-95 whitespace-nowrap ${
          open || isHighlighted
            ? 'border-accent/55 bg-accent-soft/65 text-accent'
            : 'border-line bg-surface text-ink-muted hover:text-ink hover:bg-surface-muted/70'
        }`}
      >
        <FlaskConical className="w-3.5 h-3.5 flex-shrink-0" strokeWidth={1.8} />
        <span>{bi('实验', 'Labs')}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 flex-shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180' : 'opacity-70'
          }`}
        />
      </button>
      {portalContent}
    </div>
  );
};
