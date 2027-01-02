import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, X } from 'lucide-react';
import { useAnimatedPresence } from '@/hooks/useAnimatedPresence';
import { readSelectMemory, writeSelectMemory } from '@/lib/selectMemory';
import { lockBodyScroll } from '@/lib/scrollLock';

export interface SelectOption {
  value: string;
  label: string;
}

export interface SelectOptionGroup {
  label: string;
  options: SelectOption[];
}

export interface CustomSelectProps {
  value: string;
  onChange: (value: string) => void;
  options?: SelectOption[];
  groups?: SelectOptionGroup[];
  memoryKey?: string;
  restoreMemory?: boolean;
  ariaLabel?: string;
  placeholder?: string;
  fullWidth?: boolean;
  mobileFullWidth?: boolean;
  size?: 'xs' | 'sm' | 'md';
  align?: 'auto' | 'left' | 'right';
  highlightWhenNot?: string;
  icon?: React.ReactNode;
  maxWidthClass?: string;
  className?: string;
  triggerClassName?: string;
  menuClassName?: string;
  testId?: string;
  dropdownTestId?: string;
  optionTestIdPrefix?: string;
  disabled?: boolean;
}

export interface FloatingPopoverStyle {
  top?: number;
  bottom?: number;
  left: number;
  minWidth: number;
  maxWidth: number;
  maxHeight: number;
  placement: 'bottom' | 'top';
}

export const MOBILE_SHEET_BREAKPOINT = 640;
const VIEWPORT_PAD = 12;
const SELECT_MEMORY_NOT_FOUND = '__QS_SELECT_MEMORY_NOT_FOUND__';

export function computeSelectPopoverPosition(params: {
  rect: { left: number; right: number; top: number; bottom: number; width: number };
  vw: number;
  vh: number;
  layoutVh?: number;
  optionCount: number;
  groupCount: number;
  fullWidth: boolean;
  align: 'auto' | 'left' | 'right';
  measuredMenuW?: number;
}): FloatingPopoverStyle {
  const {
    rect,
    vw,
    vh,
    layoutVh = vh,
    optionCount,
    groupCount,
    fullWidth,
    align,
    measuredMenuW = 0,
  } = params;
  const gap = 6;
  const spaceBelow = Math.max(0, vh - rect.bottom - gap - VIEWPORT_PAD);
  const spaceAbove = Math.max(0, rect.top - gap - VIEWPORT_PAD);
  const desiredHeight = Math.min(320, Math.max(120, optionCount * 36 + groupCount * 28 + 16));

  const openUp = spaceBelow < Math.min(desiredHeight, 220) && spaceAbove > spaceBelow;
  const maxHeight = Math.max(120, Math.min(320, openUp ? spaceAbove : spaceBelow));

  const maxWidth = Math.min(360, Math.max(160, vw - VIEWPORT_PAD * 2));
  const minWidth = Math.min(maxWidth, Math.max(rect.width, fullWidth ? rect.width : 188));
  const effectiveW = Math.min(maxWidth, Math.max(minWidth, measuredMenuW));

  let preferRight = align === 'right';
  if (align === 'auto') {
    preferRight =
      rect.left + effectiveW > vw - VIEWPORT_PAD && rect.right - effectiveW >= VIEWPORT_PAD;
  }

  let left = preferRight ? rect.right - effectiveW : rect.left;
  if (left + effectiveW > vw - VIEWPORT_PAD) {
    left = vw - VIEWPORT_PAD - effectiveW;
  }
  if (left < VIEWPORT_PAD) {
    left = VIEWPORT_PAD;
  }

  return {
    top: openUp ? undefined : rect.bottom + gap,
    bottom: openUp ? Math.max(VIEWPORT_PAD, layoutVh - rect.top + gap) : undefined,
    left,
    minWidth,
    maxWidth,
    maxHeight,
    placement: openUp ? 'top' : 'bottom',
  };
}

export const CustomSelect: React.FC<CustomSelectProps> = ({
  value,
  onChange,
  options,
  groups,
  memoryKey,
  restoreMemory = true,
  ariaLabel,
  placeholder = '',
  fullWidth = false,
  mobileFullWidth = false,
  size = 'md',
  align = 'auto',
  highlightWhenNot,
  icon,
  maxWidthClass = 'max-w-[180px]',
  className = '',
  triggerClassName = '',
  menuClassName = '',
  testId,
  dropdownTestId,
  optionTestIdPrefix,
  disabled = false,
}) => {
  const [open, setOpen] = useState(false);
  const [isMobileSheet, setIsMobileSheet] = useState(false);
  const [isInLabTheme, setIsInLabTheme] = useState(false);
  const [popoverStyle, setPopoverStyle] = useState<FloatingPopoverStyle | null>(null);
  const { mounted, phase } = useAnimatedPresence(open, 170);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const backdropDownRef = useRef(false);
  const restoredKeyRef = useRef<string | null>(null);

  const flatOptions: SelectOption[] = groups
    ? groups.flatMap((g) => g.options)
    : options || [];

  // Optional automatic dropdown memory restore when memoryKey is passed
  useEffect(() => {
    if (!memoryKey || !restoreMemory) return;
    if (restoredKeyRef.current === memoryKey) return;
    if (flatOptions.length === 0) return;

    const rawSaved = readSelectMemory(memoryKey, SELECT_MEMORY_NOT_FOUND);
    if (rawSaved === SELECT_MEMORY_NOT_FOUND) {
      restoredKeyRef.current = memoryKey;
      return;
    }
    const validValues = flatOptions.map((o) => o.value);
    if (validValues.includes(rawSaved)) {
      restoredKeyRef.current = memoryKey;
      if (rawSaved !== value) {
        onChange(rawSaved);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memoryKey, restoreMemory, flatOptions]);

  const computePosition = useCallback((closeIfOffscreen = false) => {
    if (typeof window === 'undefined' || !triggerRef.current) return;
    const vw = window.innerWidth || 1024;
    const layoutVh = window.innerHeight || 768;
    const vh = window.visualViewport?.height || layoutVh;

    setIsInLabTheme(Boolean(wrapRef.current?.closest('.lab-theme')));

    if (vw < MOBILE_SHEET_BREAKPOINT) {
      setIsMobileSheet(true);
      setPopoverStyle(null);
      return;
    }

    setIsMobileSheet(false);
    const rect = triggerRef.current.getBoundingClientRect();
    if (closeIfOffscreen && (rect.bottom < 0 || rect.top > vh)) {
      setOpen(false);
      return;
    }

    setPopoverStyle(
      computeSelectPopoverPosition({
        rect,
        vw,
        vh,
        layoutVh,
        optionCount: flatOptions.length,
        groupCount: groups ? groups.length : 0,
        fullWidth,
        align,
        measuredMenuW: menuRef.current?.offsetWidth || 0,
      }),
    );
  }, [align, flatOptions.length, fullWidth, groups]);

  useLayoutEffect(() => {
    if (!open) return;
    computePosition(false);
    const rafId = window.requestAnimationFrame(() => computePosition(false));
    return () => window.cancelAnimationFrame(rafId);
  }, [open, computePosition]);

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

  // Outside click / touch and Escape dismissal
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent | MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (wrapRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      // On mobile sheet, backdrop handles dismissal on click to avoid touch ghost-click tap-through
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
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  // Lock body scroll on mobile bottom sheet so background doesn't rubber-band
  useEffect(() => {
    if (!open || !isMobileSheet) return;
    return lockBodyScroll();
  }, [open, isMobileSheet]);

  const currentLabel =
    flatOptions.find((o) => o.value === value)?.label ??
    flatOptions[0]?.label ??
    placeholder;
  const isHighlighted = highlightWhenNot !== undefined && value !== highlightWhenNot;

  const handleToggle = () => {
    if (disabled) return;
    if (!open) {
      computePosition();
    }
    setOpen((v) => !v);
  };

  const sizeCls =
    size === 'xs'
      ? 'h-7 px-2 text-[11px] rounded-lg gap-1'
      : size === 'sm'
        ? 'h-8 px-2.5 text-xs rounded-lg gap-1.5'
        : 'h-9 px-2.5 text-xs rounded-xl gap-1.5';

  const wrapperWidthCls = fullWidth
    ? 'w-full'
    : mobileFullWidth
      ? 'w-full sm:w-auto sm:inline-block'
      : 'inline-block max-w-full';

  const triggerWidthCls = fullWidth
    ? 'w-full justify-between'
    : mobileFullWidth
      ? 'w-full sm:w-auto justify-between'
      : 'max-w-full justify-between';

  const labelMaxCls = fullWidth
    ? ''
    : mobileFullWidth
      ? maxWidthClass === 'max-w-[180px]'
        ? 'max-w-full sm:max-w-[180px]'
        : maxWidthClass
      : maxWidthClass;

  const renderOptionBtn = (opt: SelectOption, mobileMode: boolean) => {
    const isSel = opt.value === value;
    return (
      <button
        key={opt.value}
        type="button"
        role="option"
        aria-selected={isSel}
        data-testid={optionTestIdPrefix ? `${optionTestIdPrefix}${opt.value}` : undefined}
        onClick={() => {
          if (memoryKey) {
            restoredKeyRef.current = memoryKey;
            writeSelectMemory(memoryKey, opt.value);
          }
          onChange(opt.value);
          setOpen(false);
        }}
        className={`w-full text-left flex items-center justify-between gap-2.5 transition-colors cursor-pointer ${
          mobileMode
            ? 'px-4 py-3 min-h-[44px] text-sm leading-snug rounded-xl'
            : 'px-3 py-2 sm:py-1.5 text-xs leading-snug'
        } ${
          isSel
            ? 'bg-accent-soft text-accent font-medium'
            : 'text-ink hover:bg-surface-muted active:bg-surface-muted'
        }`}
      >
        <span className="break-words min-w-0 flex-1">{opt.label}</span>
        {isSel && <Check className={`${mobileMode ? 'w-4 h-4' : 'w-3.5 h-3.5'} flex-shrink-0`} />}
      </button>
    );
  };

  const renderOptionsBody = (mobileMode: boolean) =>
    groups
      ? groups.map((group, gIdx) => (
          <div
            key={group.label}
            className={gIdx > 0 ? 'mt-1.5 pt-1.5 border-t border-line/70' : ''}
          >
            <div
              className={`${
                mobileMode ? 'px-4 py-1.5 text-xs' : 'px-3 py-1 text-[11px]'
              } font-medium text-[#6B7280] dark:text-[#94A3B8]`}
            >
              {group.label}
            </div>
            <div className={mobileMode ? 'space-y-0.5' : ''}>
              {group.options.map((opt) => renderOptionBtn(opt, mobileMode))}
            </div>
          </div>
        ))
      : (
          <div className={mobileMode ? 'space-y-0.5' : ''}>
            {flatOptions.map((opt) => renderOptionBtn(opt, mobileMode))}
          </div>
        );

  const portalContent =
    mounted && typeof document !== 'undefined'
      ? isMobileSheet
        ? createPortal(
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
                role="listbox"
                aria-label={ariaLabel || placeholder || undefined}
                data-testid={dropdownTestId}
                data-mobile-sheet="true"
                className={`w-full rounded-t-2xl ios-glass-bar flex flex-col max-h-[75dvh] overflow-hidden ${
                  phase === 'exit' ? 'anim-sheet-out pointer-events-none' : 'anim-sheet-in'
                }`}
              >
                <div className="flex flex-col items-center pt-2 pb-1 flex-shrink-0">
                  <span aria-hidden="true" className="w-9 h-1 rounded-full bg-black/15 dark:bg-white/20" />
                </div>
                <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-black/[0.08] dark:border-white/[0.1] flex-shrink-0">
                  <span className="text-sm font-semibold text-ink truncate">
                    {ariaLabel || placeholder || currentLabel}
                  </span>
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    aria-label="Close"
                    className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-black/[0.06] dark:hover:bg-white/10 transition-colors cursor-pointer flex-shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="flex-1 min-h-0 overflow-y-auto custom-scroll px-2 py-2 pb-[max(0.85rem,env(safe-area-inset-bottom))]">
                  {renderOptionsBody(true)}
                </div>
              </div>
            </div>,
            document.body,
          )
        : popoverStyle
          ? createPortal(
              <div className={isInLabTheme ? 'lab-theme' : undefined}>
                <div
                  ref={menuRef}
                  role="listbox"
                  aria-label={ariaLabel || placeholder || undefined}
                  data-testid={dropdownTestId}
                  data-placement={popoverStyle.placement}
                  style={{
                    position: 'fixed',
                    top: popoverStyle.top,
                    bottom: popoverStyle.bottom,
                    left: popoverStyle.left,
                    minWidth: popoverStyle.minWidth,
                    maxWidth: popoverStyle.maxWidth,
                    maxHeight: popoverStyle.maxHeight,
                  }}
                  className={`rounded-xl bg-surface border border-line shadow-xl py-1.5 z-[80] overflow-y-auto custom-scroll ${
                    phase === 'exit' ? 'anim-dropdown-out pointer-events-none' : 'anim-dropdown-in'
                  } ${menuClassName}`}
                >
                  {renderOptionsBody(false)}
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
      className={`relative ${wrapperWidthCls} ${className}`}
    >
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        data-testid={testId}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={handleToggle}
        className={`sidebar-focus ${triggerWidthCls} ${sizeCls} border inline-flex items-center transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
          isHighlighted
            ? 'border-accent/60 bg-accent-soft/45 text-accent font-medium'
            : 'border-line bg-canvas text-ink hover:bg-surface-muted'
        } ${triggerClassName}`}
      >
        <span className="inline-flex items-center gap-1.5 min-w-0 flex-1">
          {icon && <span className="flex-shrink-0 inline-flex">{icon}</span>}
          <span className={`truncate text-left ${labelMaxCls}`}>{currentLabel}</span>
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
