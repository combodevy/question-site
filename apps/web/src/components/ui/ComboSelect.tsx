import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Plus, X } from 'lucide-react';
import { useAnimatedPresence } from '@/hooks/useAnimatedPresence';
import { lockBodyScroll } from '@/lib/scrollLock';
import {
  MOBILE_SHEET_BREAKPOINT,
  computeSelectPopoverPosition,
  type FloatingPopoverStyle,
} from './CustomSelect';

export interface ComboSelectProps {
  value: string;
  onChange: (value: string) => void;
  /** Called specifically when the user picks an existing option from the list (not on every keystroke). */
  onSelectOption?: (value: string) => void;
  options: string[];
  placeholder?: string;
  ariaLabel?: string;
  createLabelPrefix?: string;
  emptyLabel?: string;
  testId?: string;
  dropdownTestId?: string;
  disabled?: boolean;
  className?: string;
}

/**
 * Editable combobox dropdown that ALWAYS displays all existing options when opened
 * (even when the input already matches an existing value), filters only while the user
 * actively types, and lets the user seamlessly enter a brand-new value.
 */
export const ComboSelect: React.FC<ComboSelectProps> = ({
  value,
  onChange,
  onSelectOption,
  options,
  placeholder = '',
  ariaLabel,
  createLabelPrefix = '使用新名称',
  emptyLabel = '无匹配项，可直接输入新名称',
  testId,
  dropdownTestId,
  disabled = false,
  className = '',
}) => {
  const [open, setOpen] = useState(false);
  const [isFiltering, setIsFiltering] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [isMobileSheet, setIsMobileSheet] = useState(false);
  const [isInLabTheme, setIsInLabTheme] = useState(false);
  const [popoverStyle, setPopoverStyle] = useState<FloatingPopoverStyle | null>(null);
  const { mounted, phase } = useAnimatedPresence(open, 170);

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const sheetInputRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const backdropDownRef = useRef(false);
  const suppressNextFocusOpenRef = useRef(false);
  const [isNarrowMobile, setIsNarrowMobile] = useState(
    () => typeof window !== 'undefined' && window.innerWidth < MOBILE_SHEET_BREAKPOINT,
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setIsNarrowMobile(window.innerWidth < MOBILE_SHEET_BREAKPOINT);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const uniqueOptions = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of options) {
      const clean = String(raw ?? '').trim();
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      out.push(clean);
    }
    return out;
  }, [options]);

  const trimmedValue = value.trim();
  const filteredOptions = useMemo(() => {
    if (!isFiltering || !trimmedValue) return uniqueOptions;
    const low = trimmedValue.toLowerCase();
    return uniqueOptions.filter((opt) => opt.toLowerCase().includes(low));
  }, [uniqueOptions, isFiltering, trimmedValue]);

  const exactExists = useMemo(
    () => uniqueOptions.some((opt) => opt === trimmedValue),
    [uniqueOptions, trimmedValue],
  );
  const showCreateOption = Boolean(trimmedValue) && !exactExists;

  const computePosition = useCallback(
    (closeIfOffscreen = false) => {
      if (typeof window === 'undefined' || !wrapRef.current) return;
      const vw = window.innerWidth || 1024;
      const layoutVh = window.innerHeight || 768;
      const vh = window.visualViewport?.height || layoutVh;

      setIsInLabTheme(Boolean(wrapRef.current.closest('.lab-theme')));

      if (vw < MOBILE_SHEET_BREAKPOINT) {
        setIsMobileSheet(true);
        setPopoverStyle(null);
        return;
      }

      setIsMobileSheet(false);
      const rect = wrapRef.current.getBoundingClientRect();
      if (closeIfOffscreen && (rect.bottom < 0 || rect.top > vh)) {
        setOpen(false);
        setIsFiltering(false);
        return;
      }

      setPopoverStyle(
        computeSelectPopoverPosition({
          rect,
          vw,
          vh,
          layoutVh,
          optionCount: Math.max(1, filteredOptions.length + (showCreateOption ? 1 : 0)),
          groupCount: 0,
          fullWidth: true,
          align: 'left',
          measuredMenuW: menuRef.current?.offsetWidth || 0,
        }),
      );
    },
    [filteredOptions.length, showCreateOption],
  );

  useLayoutEffect(() => {
    if (!open) return;
    computePosition(false);
    const rafId = window.requestAnimationFrame(() => computePosition(false));
    return () => window.cancelAnimationFrame(rafId);
  }, [open, computePosition]);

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

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent | MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (wrapRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      if (backdropRef.current && target === backdropRef.current) return;
      setOpen(false);
      setIsFiltering(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        setIsFiltering(false);
        if (document.activeElement !== inputRef.current) {
          suppressNextFocusOpenRef.current = true;
          inputRef.current?.focus();
        }
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open || !isMobileSheet) return;
    return lockBodyScroll();
  }, [open, isMobileSheet]);

  const openAllOptions = () => {
    if (disabled) return;
    setIsFiltering(false);
    setActiveIndex(-1);
    if (typeof window !== 'undefined' && window.innerWidth < MOBILE_SHEET_BREAKPOINT) {
      inputRef.current?.blur();
    }
    computePosition(false);
    setOpen(true);
  };

  const handleToggleChevron = () => {
    if (disabled) return;
    if (open) {
      setOpen(false);
      setIsFiltering(false);
      return;
    }
    openAllOptions();
    if (typeof window !== 'undefined' && window.innerWidth >= MOBILE_SHEET_BREAKPOINT) {
      inputRef.current?.focus();
    }
  };

  const handlePickOption = (opt: string) => {
    onChange(opt);
    onSelectOption?.(opt);
    setOpen(false);
    setIsFiltering(false);
    setActiveIndex(-1);
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;
    const totalRows = filteredOptions.length + (showCreateOption ? 1 : 0);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) {
        openAllOptions();
        setActiveIndex(totalRows > 0 ? 0 : -1);
      } else if (totalRows > 0) {
        setActiveIndex((prev) => (prev + 1) % totalRows);
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        openAllOptions();
        setActiveIndex(totalRows > 0 ? totalRows - 1 : -1);
      } else if (totalRows > 0) {
        setActiveIndex((prev) => (prev <= 0 ? totalRows - 1 : prev - 1));
      }
      return;
    }
    if (e.key === 'Enter' && open) {
      e.preventDefault();
      if (activeIndex >= 0 && activeIndex < filteredOptions.length) {
        handlePickOption(filteredOptions[activeIndex]);
      } else if (showCreateOption && activeIndex === filteredOptions.length) {
        handlePickOption(trimmedValue);
      } else {
        setOpen(false);
        setIsFiltering(false);
      }
      return;
    }
    if (e.key === 'Tab' && open) {
      setOpen(false);
      setIsFiltering(false);
    }
  };

  const renderOptionsBody = (mobileMode: boolean) => (
    <div className={mobileMode ? 'space-y-0.5' : ''}>
      {filteredOptions.map((opt, idx) => {
        const isSel = opt === trimmedValue;
        const isActive = idx === activeIndex;
        return (
          <button
            key={opt}
            type="button"
            role="option"
            aria-selected={isSel}
            onMouseDown={(e) => {
              // Keep focus from blurring prematurely before click fires
              e.preventDefault();
            }}
            onClick={() => handlePickOption(opt)}
            className={`w-full text-left flex items-center justify-between gap-2.5 transition-colors cursor-pointer ${
              mobileMode
                ? 'px-4 py-3 min-h-[44px] text-sm leading-snug rounded-xl'
                : 'px-3 py-2 sm:py-1.5 text-xs leading-snug'
            } ${
              isSel
                ? 'bg-accent-soft text-accent font-medium'
                : isActive
                  ? 'bg-surface-muted text-ink'
                  : 'text-ink hover:bg-surface-muted active:bg-surface-muted'
            }`}
          >
            <span className="break-words min-w-0 flex-1">{opt}</span>
            {isSel && <Check className={`${mobileMode ? 'w-4 h-4' : 'w-3.5 h-3.5'} flex-shrink-0`} />}
          </button>
        );
      })}

      {showCreateOption && (
        <button
          type="button"
          role="option"
          aria-selected={false}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => handlePickOption(trimmedValue)}
          className={`w-full text-left flex items-center gap-2 transition-colors cursor-pointer ${
            filteredOptions.length > 0 ? 'mt-1 pt-1.5 border-t border-line/70' : ''
          } ${
            mobileMode
              ? 'px-4 py-3 min-h-[44px] text-sm leading-snug rounded-xl'
              : 'px-3 py-2 sm:py-1.5 text-xs leading-snug'
          } ${
            activeIndex === filteredOptions.length
              ? 'bg-accent-soft text-accent font-medium'
              : 'text-accent hover:bg-accent-soft/50'
          }`}
        >
          <Plus className={`${mobileMode ? 'w-4 h-4' : 'w-3.5 h-3.5'} flex-shrink-0`} />
          <span className="break-words min-w-0 flex-1">
            {createLabelPrefix} “{trimmedValue}”
          </span>
        </button>
      )}

      {filteredOptions.length === 0 && !showCreateOption && (
        <div
          className={`${
            mobileMode ? 'px-4 py-6 text-xs' : 'px-3 py-3 text-[11px]'
          } text-center text-ink-muted`}
        >
          {emptyLabel}
        </div>
      )}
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
                  setIsFiltering(false);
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
                    {ariaLabel || placeholder}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      setIsFiltering(false);
                    }}
                    aria-label="Close"
                    className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-black/[0.06] dark:hover:bg-white/10 transition-colors cursor-pointer flex-shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="px-3 pt-2.5 pb-1.5 flex items-center gap-2 flex-shrink-0">
                  <input
                    ref={sheetInputRef}
                    type="text"
                    value={value}
                    onChange={(e) => {
                      onChange(e.target.value);
                      setIsFiltering(true);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        if (trimmedValue) {
                          handlePickOption(trimmedValue);
                        } else {
                          setOpen(false);
                          setIsFiltering(false);
                        }
                      }
                    }}
                    placeholder={placeholder}
                    className="flex-1 min-w-0 h-10 px-3 rounded-xl bg-surface border border-line text-base sm:text-sm text-ink outline-none focus:border-accent"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (trimmedValue) {
                        handlePickOption(trimmedValue);
                      } else {
                        setOpen(false);
                        setIsFiltering(false);
                      }
                    }}
                    className="h-10 px-3.5 rounded-xl bg-accent text-accent-fg text-xs font-semibold flex-shrink-0 whitespace-nowrap cursor-pointer"
                  >
                    确定
                  </button>
                </div>
                <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain custom-scroll px-2 py-2 pb-[max(0.85rem,env(safe-area-inset-bottom))]">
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
                  }`}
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
      className={`relative w-full ${className}`}
    >
      <div
        className={`w-full h-9 rounded-xl bg-canvas border transition-colors flex items-center overflow-hidden ${
          open ? 'border-accent' : 'border-line focus-within:border-accent'
        } ${disabled ? 'opacity-50 pointer-events-none' : ''}`}
      >
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          aria-label={ariaLabel || placeholder}
          data-testid={testId}
          disabled={disabled}
          readOnly={isNarrowMobile}
          value={value}
          placeholder={placeholder}
          onFocus={() => {
            if (suppressNextFocusOpenRef.current) {
              suppressNextFocusOpenRef.current = false;
              return;
            }
            if (typeof window !== 'undefined' && window.innerWidth >= MOBILE_SHEET_BREAKPOINT) {
              openAllOptions();
            }
          }}
          onClick={() => {
            if (!open) openAllOptions();
          }}
          onChange={(e) => {
            onChange(e.target.value);
            setIsFiltering(true);
            setActiveIndex(-1);
            if (!open) {
              computePosition(false);
              setOpen(true);
            }
          }}
          onKeyDown={handleInputKeyDown}
          className="flex-1 min-w-0 h-full pl-3 pr-1 bg-transparent text-sm text-ink outline-none placeholder:text-ink-muted"
        />
        <button
          type="button"
          tabIndex={-1}
          disabled={disabled}
          aria-label={ariaLabel ? `${ariaLabel} dropdown` : 'Toggle options'}
          onMouseDown={(e) => e.preventDefault()}
          onClick={handleToggleChevron}
          className="h-full px-2.5 inline-flex items-center justify-center text-ink-muted hover:text-ink transition-colors cursor-pointer flex-shrink-0"
        >
          <ChevronDown
            className={`w-3.5 h-3.5 transition-transform duration-150 ${
              open ? 'rotate-180' : ''
            }`}
          />
        </button>
      </div>

      {portalContent}
    </div>
  );
};
