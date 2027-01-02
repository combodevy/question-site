import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Menu, X } from 'lucide-react';
import { useAnimatedPresence } from '@/hooks/useAnimatedPresence';
import { lockBodyScroll } from '@/lib/scrollLock';

export interface QuizToolsMenuItem {
  key: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  active?: boolean;
  tone?: 'accent' | 'amber' | 'neutral';
  badgeText?: string;
  disabled?: boolean;
  onSelect: () => void;
}

export interface QuizToolsMenuProps {
  /** Displayed inside the trigger pill (e.g. live timer "00:05", "4.2s", or "工具"). */
  label: string;
  /** Sheet header title (e.g. "题目操作"). */
  title: string;
  /** Optional secondary header info (e.g. current timer). */
  subtitle?: string;
  ariaLabel: string;
  items: QuizToolsMenuItem[];
  /** Optional interactive block rendered at the top of the sheet (e.g. live font-size control). */
  topSection?: React.ReactNode;
  muted?: boolean;
  /** Show a subtle dot on trigger when an option like Star or Auto-Next is active. */
  hasIndicator?: boolean;
  testId?: string;
  sheetTestId?: string;
  onOpenChange?: (open: boolean) => void;
  className?: string;
}

/**
 * Compact mobile timer + menu trigger pill whose dropdown uses the exact ComboSelect
 * frosted bottom-sheet aesthetic (drag pill, header with close button, 46px rounded rows).
 */
export const QuizToolsMenu: React.FC<QuizToolsMenuProps> = ({
  label,
  title,
  subtitle,
  ariaLabel,
  items,
  topSection,
  muted = false,
  hasIndicator = false,
  testId,
  sheetTestId,
  onOpenChange,
  className = '',
}) => {
  const [open, setOpen] = useState(false);
  const [isInLabTheme, setIsInLabTheme] = useState(false);
  const { mounted, phase } = useAnimatedPresence(open, 170);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const backdropDownRef = useRef(false);

  const setMenuOpen = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };

  useEffect(() => {
    if (!open) return;
    setIsInLabTheme(Boolean(triggerRef.current?.closest('.lab-theme')));
    const unlock = lockBodyScroll();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      unlock();
      window.removeEventListener('keydown', onKey, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const portalSheet =
    mounted && typeof document !== 'undefined'
      ? createPortal(
          <div
            className={`${isInLabTheme ? 'lab-theme ' : ''}fixed inset-0 z-[80] flex flex-col justify-end bg-black/45 backdrop-blur-[2px] ${
              phase === 'exit' ? 'anim-fade-out pointer-events-none' : 'anim-fade-in'
            }`}
            onPointerDown={(e) => {
              backdropDownRef.current = e.target === e.currentTarget;
            }}
            onClick={(e) => {
              if (backdropDownRef.current && e.target === e.currentTarget) {
                e.stopPropagation();
                setMenuOpen(false);
              }
              backdropDownRef.current = false;
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label={title}
              data-testid={sheetTestId}
              data-mobile-sheet="true"
              className={`w-full rounded-t-2xl ios-glass-bar flex flex-col max-h-[75dvh] overflow-hidden ${
                phase === 'exit' ? 'anim-sheet-out pointer-events-none' : 'anim-sheet-in'
              }`}
            >
              <div className="flex flex-col items-center pt-2 pb-1 flex-shrink-0">
                <span
                  aria-hidden="true"
                  className="w-9 h-1 rounded-full bg-black/15 dark:bg-white/20"
                />
              </div>

              <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-black/[0.08] dark:border-white/[0.1] flex-shrink-0">
                <div className="min-w-0 flex items-center gap-2">
                  <span className="text-sm font-semibold text-ink truncate">{title}</span>
                  {subtitle && (
                    <span className="text-xs font-mono text-ink-muted tabular-nums flex-shrink-0">
                      {subtitle}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setMenuOpen(false)}
                  aria-label="Close"
                  className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-black/[0.06] dark:hover:bg-white/10 transition-colors cursor-pointer flex-shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain custom-scroll px-2 py-2 pb-[max(0.85rem,env(safe-area-inset-bottom))] space-y-1">
                {topSection && <div className="px-1.5 pb-1.5">{topSection}</div>}
                {items.map((item) => {
                  const toneCls = item.active
                    ? item.tone === 'amber'
                      ? 'bg-amber-500/12 text-amber-700 dark:text-amber-300 font-medium'
                      : 'bg-accent-soft text-accent font-medium'
                    : 'text-ink hover:bg-surface-muted active:bg-surface-muted';

                  const iconWrapCls = item.active
                    ? item.tone === 'amber'
                      ? 'bg-amber-500/15 text-amber-600 dark:text-amber-300'
                      : 'bg-accent/15 text-accent'
                    : 'bg-surface-muted/80 text-ink-muted';

                  return (
                    <button
                      key={item.key}
                      type="button"
                      disabled={item.disabled}
                      data-testid={`quiz-tools-item-${item.key}`}
                      onClick={() => {
                        if (item.disabled) return;
                        setMenuOpen(false);
                        item.onSelect();
                      }}
                      className={`w-full text-left px-3.5 py-3 min-h-[48px] rounded-xl flex items-center justify-between gap-3 transition-colors cursor-pointer disabled:opacity-45 disabled:pointer-events-none ${toneCls}`}
                    >
                      <span className="flex items-center gap-3 min-w-0 flex-1">
                        <span
                          className={`w-8 h-8 rounded-lg inline-flex items-center justify-center flex-shrink-0 [&>svg]:w-4 [&>svg]:h-4 ${iconWrapCls}`}
                        >
                          {item.icon}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm leading-snug truncate">{item.label}</span>
                          {item.hint && (
                            <span className="block text-[11px] text-ink-muted font-normal leading-snug truncate mt-0.5">
                              {item.hint}
                            </span>
                          )}
                        </span>
                      </span>

                      <span className="flex items-center gap-1.5 flex-shrink-0">
                        {item.badgeText && (
                          <span
                            className={`px-2 py-0.5 rounded-md text-[11px] font-medium whitespace-nowrap ${
                              item.active
                                ? item.tone === 'amber'
                                  ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                  : 'bg-accent/15 text-accent'
                                : 'bg-surface-muted text-ink-muted'
                            }`}
                          >
                            {item.badgeText}
                          </span>
                        )}
                        {item.active && <Check className="w-4 h-4 flex-shrink-0" />}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-testid={testId}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => setMenuOpen(!open)}
        className={`relative inline-flex items-center gap-1.5 px-2.5 h-9 rounded-xl border text-xs font-mono font-medium tabular-nums whitespace-nowrap flex-shrink-0 transition-all active:scale-95 cursor-pointer select-none touch-manipulation ${
          open
            ? 'border-accent bg-accent-soft/70 text-accent shadow-sm'
            : muted
              ? 'bg-surface-muted/75 border-line text-ink-muted hover:text-ink'
              : 'bg-surface border-line text-ink shadow-[0_1px_2px_rgba(0,0,0,0.03)] hover:border-accent/50'
        } ${className}`}
      >
        <Menu className={`w-4 h-4 flex-shrink-0 ${open ? 'text-accent' : 'text-accent'}`} />
        <span>{label}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 flex-shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180 text-accent' : 'text-ink-muted'
          }`}
        />
        {hasIndicator && !open && (
          <span
            aria-hidden="true"
            className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-amber-500 ring-2 ring-surface"
          />
        )}
      </button>
      {portalSheet}
    </>
  );
};
