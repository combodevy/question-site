import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { useAnimatedPresence } from '@/hooks/useAnimatedPresence';
import { readSelectMemory, writeSelectMemory } from '@/lib/selectMemory';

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
  const [resolvedAlign, setResolvedAlign] = useState<'left' | 'right'>(
    align === 'right' ? 'right' : 'left',
  );
  const { mounted, phase } = useAnimatedPresence(open, 150);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const restoredKeyRef = useRef<string | null>(null);

  const flatOptions: SelectOption[] = groups
    ? groups.flatMap((g) => g.options)
    : options || [];

  // Optional automatic dropdown memory restore when memoryKey is passed
  useEffect(() => {
    if (!memoryKey || !restoreMemory) return;
    if (restoredKeyRef.current === memoryKey) return;
    if (flatOptions.length === 0) return;

    const validValues = flatOptions.map((o) => o.value);
    const saved = readSelectMemory(memoryKey, '', validValues);
    restoredKeyRef.current = memoryKey;
    if (saved && saved !== value) {
      onChange(saved);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memoryKey, restoreMemory, flatOptions.length]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const currentLabel =
    flatOptions.find((o) => o.value === value)?.label ??
    flatOptions[0]?.label ??
    placeholder;
  const isHighlighted = highlightWhenNot !== undefined && value !== highlightWhenNot;

  const handleToggle = () => {
    if (disabled) return;
    if (!open && align === 'auto' && wrapRef.current) {
      const rect = wrapRef.current.getBoundingClientRect();
      const vw = window.innerWidth || 1024;
      // Flip menu right-aligned if opening left would clip past right edge
      setResolvedAlign(rect.left + 220 > vw - 12 && rect.right > 200 ? 'right' : 'left');
    } else if (align !== 'auto') {
      setResolvedAlign(align);
    }
    setOpen((v) => !v);
  };

  const sizeCls =
    size === 'xs'
      ? 'h-7 px-2 text-[11px] rounded-lg gap-1'
      : size === 'sm'
        ? 'h-8 px-2.5 text-xs rounded-lg gap-1.5'
        : 'h-9 px-2.5 text-xs rounded-xl gap-1.5';

  const renderOptionBtn = (opt: SelectOption) => {
    const isSel = opt.value === value;
    return (
      <button
        key={opt.value}
        type="button"
        role="option"
        aria-selected={isSel}
        data-testid={optionTestIdPrefix ? `${optionTestIdPrefix}${opt.value}` : undefined}
        onClick={() => {
          if (memoryKey) writeSelectMemory(memoryKey, opt.value);
          onChange(opt.value);
          setOpen(false);
        }}
        className={`w-full px-3 py-2 sm:py-1.5 text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
          isSel
            ? 'bg-accent-soft text-accent font-medium'
            : 'text-ink hover:bg-surface-muted'
        }`}
      >
        <span className="truncate">{opt.label}</span>
        {isSel && <Check className="w-3.5 h-3.5 flex-shrink-0" />}
      </button>
    );
  };

  return (
    <div
      ref={wrapRef}
      data-select-open={open ? 'true' : 'false'}
      className={`relative ${fullWidth ? 'w-full' : 'inline-block'} ${className}`}
    >
      <button
        type="button"
        disabled={disabled}
        data-testid={testId}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={handleToggle}
        className={`sidebar-focus ${fullWidth ? 'w-full justify-between' : 'justify-between'} ${sizeCls} border inline-flex items-center transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
          isHighlighted
            ? 'border-accent/60 bg-accent-soft/45 text-accent font-medium'
            : 'border-line bg-canvas text-ink hover:bg-surface-muted'
        } ${triggerClassName}`}
      >
        <span className="inline-flex items-center gap-1.5 min-w-0">
          {icon && <span className="flex-shrink-0 inline-flex">{icon}</span>}
          <span className={`truncate ${fullWidth ? '' : maxWidthClass}`}>{currentLabel}</span>
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-ink-muted flex-shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {mounted && (
        <div
          role="listbox"
          data-testid={dropdownTestId}
          className={`absolute ${
            resolvedAlign === 'right' ? 'right-0' : 'left-0'
          } mt-1.5 ${
            fullWidth ? 'w-full min-w-[140px]' : 'min-w-[168px]'
          } max-w-[calc(100vw-2rem)] sm:max-w-[260px] rounded-xl bg-surface border border-line shadow-xl py-1.5 z-50 max-h-64 overflow-y-auto custom-scroll ${
            phase === 'exit' ? 'anim-dropdown-out pointer-events-none' : 'anim-dropdown-in'
          } ${menuClassName}`}
        >
          {groups
            ? groups.map((group, gIdx) => (
                <div
                  key={group.label}
                  className={gIdx > 0 ? 'mt-1 pt-1 border-t border-line/70' : ''}
                >
                  <div className="px-3 py-1 text-[11px] font-medium text-[#6B7280] dark:text-[#94A3B8]">
                    {group.label}
                  </div>
                  {group.options.map(renderOptionBtn)}
                </div>
              ))
            : flatOptions.map(renderOptionBtn)}
        </div>
      )}
    </div>
  );
};
