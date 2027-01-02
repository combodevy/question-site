import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Minus, Monitor, Moon, Palette, Plus, Sun, Type } from 'lucide-react';
import type { ColorPaletteId, ThemeMode } from '@qs/shared';
import {
  COLOR_PALETTE_MAP,
  COLOR_PALETTES,
  QUIZ_FONT_TIER_MAP,
  QUIZ_FONT_TIERS,
  getPaletteSwatch,
  stepQuizFontSize,
} from '@/lib/themePalettes';
import { resolveIsDark, useUiStore } from '@/store/useUiStore';
import { useBi } from '@/i18n/useBi';
import { Modal } from '@/components/ui/Modal';

/**
 * Jewel-like dual-tone circular preview orb:
 * upper-left half displays the palette's real paper/night canvas color,
 * lower-right half displays its real accent color, framed by its harmonized border.
 */
const PaletteOrb: React.FC<{
  canvas: string;
  accent: string;
  border: string;
  accentFg: string;
  selected?: boolean;
  size?: 'sm' | 'md';
}> = ({ canvas, accent, border, accentFg, selected = false, size = 'md' }) => {
  const dim = size === 'sm' ? 'w-5 h-5' : 'w-7 h-7';
  const checkCls = size === 'sm' ? 'w-2.5 h-2.5' : 'w-3.5 h-3.5';
  return (
    <span
      aria-hidden="true"
      className={`relative inline-flex items-center justify-center rounded-full flex-shrink-0 transition-transform duration-150 ${dim}`}
      style={{
        background: `linear-gradient(135deg, ${canvas} 0%, ${canvas} 48%, ${accent} 48%, ${accent} 100%)`,
        boxShadow: `inset 0 0 0 1px ${border}`,
      }}
    >
      {selected && (
        <span
          className="w-4 h-4 rounded-full inline-flex items-center justify-center shadow-sm"
          style={{ backgroundColor: accent, color: accentFg }}
        >
          <Check className={checkCls} strokeWidth={3} />
        </span>
      )}
    </span>
  );
};

export interface ThemeSwatchGridProps {
  isLabContext?: boolean;
  /**
   * 'orbs': Minimal single-row jewel color orbs (ideal for horizontal Settings rows).
   * 'pills': Clean 2-column compact pills with split-orb + label (ideal for AppearanceModal).
   */
  variant?: 'orbs' | 'pills';
  onHoverPalette?: (id: ColorPaletteId | null) => void;
  onSelectPalette?: (id: ColorPaletteId) => void;
}

/**
 * Clean, distraction-free selector for the 10 harmonized dual-mode color palettes.
 */
export const ThemeSwatchGrid: React.FC<ThemeSwatchGridProps> = ({
  isLabContext = false,
  variant = 'orbs',
  onHoverPalette,
  onSelectPalette,
}) => {
  const { bi, lang } = useBi();
  const { theme, palette, setPalette } = useUiStore();
  const isDark = resolveIsDark(theme);

  const handleSelect = (id: ColorPaletteId) => {
    setPalette(id);
    onSelectPalette?.(id);
  };

  if (variant === 'orbs') {
    return (
      <div
        role="radiogroup"
        aria-label={bi('主题配色', 'Color Palette')}
        className="grid grid-cols-5 w-full justify-items-center sm:w-auto sm:flex sm:flex-wrap items-center gap-y-3 sm:gap-2"
        onMouseLeave={() => onHoverPalette?.(null)}
      >
        {COLOR_PALETTES.map((item) => {
          const selected = palette === item.id;
          const sw = getPaletteSwatch(item.id, isDark, isLabContext);
          const title = lang === 'en' ? item.nameEn : item.nameZh;
          const desc = lang === 'en' ? item.descEn : item.descZh;

          return (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={`${title} (${desc})`}
              title={`${title} - ${desc}`}
              data-testid={`palette-option-${item.id}`}
              onMouseEnter={() => onHoverPalette?.(item.id)}
              onFocus={() => onHoverPalette?.(item.id)}
              onBlur={() => onHoverPalette?.(null)}
              onClick={() => handleSelect(item.id)}
              className={`group relative rounded-full p-0.5 transition-all duration-150 cursor-pointer active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${
                selected
                  ? 'ring-2 ring-accent ring-offset-2 ring-offset-surface scale-105'
                  : 'hover:scale-110'
              }`}
            >
              <PaletteOrb
                canvas={sw.canvas}
                accent={sw.accent}
                border={sw.border}
                accentFg={sw.accentFg}
                selected={selected}
                size="md"
              />
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div
      role="radiogroup"
      aria-label={bi('主题配色', 'Color Palette')}
      className="grid grid-cols-2 gap-1.5"
    >
      {COLOR_PALETTES.map((item) => {
        const selected = palette === item.id;
        const sw = getPaletteSwatch(item.id, isDark, isLabContext);
        const title = lang === 'en' ? item.nameEn : item.nameZh;

        return (
          <button
            key={item.id}
            type="button"
            role="radio"
            aria-checked={selected}
            data-testid={`palette-option-${item.id}`}
            onClick={() => handleSelect(item.id)}
            className={`group px-3 py-2 rounded-xl border flex items-center justify-between gap-2 transition-all duration-150 cursor-pointer active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
              selected
                ? 'border-accent bg-accent-soft/60 text-accent font-semibold'
                : 'border-line bg-canvas/55 text-ink hover:bg-surface-muted/80 hover:border-line'
            }`}
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <PaletteOrb
                canvas={sw.canvas}
                accent={sw.accent}
                border={sw.border}
                accentFg={sw.accentFg}
                size="sm"
              />
              <span className="text-xs truncate">{title}</span>
            </span>
            {selected && <Check className="w-3.5 h-3.5 flex-shrink-0 text-accent" strokeWidth={2.5} />}
          </button>
        );
      })}
    </div>
  );
};

export interface ThemePaletteSettingRowProps {
  isLabContext?: boolean;
  collapsible?: boolean;
  defaultExpanded?: boolean;
}

/**
 * Clean Settings row for the 10 dual-mode color themes.
 * When `collapsible` is enabled (Settings pages), collapses into a single compact
 * summary row showing the active dual-tone orb + name and expands smoothly on click.
 */
export const ThemePaletteSettingRow: React.FC<ThemePaletteSettingRowProps> = ({
  isLabContext = false,
  collapsible = false,
  defaultExpanded = false,
}) => {
  const { bi, lang } = useBi();
  const { theme, palette } = useUiStore();
  const isDark = resolveIsDark(theme);
  const [hoveredId, setHoveredId] = useState<ColorPaletteId | null>(null);
  const [expanded, setExpanded] = useState(defaultExpanded);

  const activeMeta = COLOR_PALETTE_MAP[palette] || COLOR_PALETTE_MAP.default;
  const activeSw = getPaletteSwatch(activeMeta.id, isDark, isLabContext);
  const displayMeta = COLOR_PALETTE_MAP[hoveredId ?? palette] || COLOR_PALETTE_MAP.default;
  const displayName = lang === 'en' ? displayMeta.nameEn : displayMeta.nameZh;
  const displayDesc = lang === 'en' ? displayMeta.descEn : displayMeta.descZh;

  if (!collapsible) {
    return (
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-baseline gap-2 min-w-0">
          <span className="text-sm font-medium text-ink">{bi('主题配色', 'Color Theme')}</span>
          <span className="text-xs text-ink-muted truncate transition-colors">{displayName}</span>
        </div>
        <ThemeSwatchGrid
          isLabContext={isLabContext}
          variant="orbs"
          onHoverPalette={setHoveredId}
        />
      </div>
    );
  }

  return (
    <div data-testid="settings-palette-section">
      <button
        type="button"
        data-testid="settings-palette-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center justify-between gap-3 text-left group cursor-pointer rounded-xl -mx-2 px-2 py-1 hover:bg-surface-muted/60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <span className="text-sm font-medium text-ink">{bi('主题配色', 'Color Theme')}</span>
        <span className="inline-flex items-center gap-2 min-w-0">
          <PaletteOrb
            canvas={activeSw.canvas}
            accent={activeSw.accent}
            border={activeSw.border}
            accentFg={activeSw.accentFg}
            size="sm"
          />
          <span className="text-xs text-ink-muted truncate group-hover:text-ink transition-colors">
            {displayName}
          </span>
          <ChevronDown
            className={`w-4 h-4 text-ink-muted flex-shrink-0 transition-transform duration-200 ${
              expanded ? 'rotate-180 text-accent' : ''
            }`}
          />
        </span>
      </button>

      <div
        className={`grid transition-[grid-template-rows,opacity] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          expanded ? 'grid-rows-[1fr] opacity-100 mt-3' : 'grid-rows-[0fr] opacity-0 mt-0'
        }`}
      >
        <div className="overflow-hidden">
          <div className="px-3 py-3 rounded-xl bg-canvas/70 border border-line/70 space-y-2.5">
            <ThemeSwatchGrid
              isLabContext={isLabContext}
              variant="orbs"
              onHoverPalette={setHoveredId}
            />
            <div className="flex items-center justify-between text-[11px] text-ink-muted pt-0.5">
              <span className="font-medium text-ink/85">{displayName}</span>
              <span className="truncate">{displayDesc}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export interface AppearanceModalProps {
  open: boolean;
  onClose: () => void;
  isLabContext?: boolean;
}

/**
 * Compact, zero-clutter global Appearance modal triggered from Sidebar / Mobile Header.
 */
export const AppearanceModal: React.FC<AppearanceModalProps> = ({
  open,
  onClose,
  isLabContext = false,
}) => {
  const { bi, lang } = useBi();
  const { theme, setTheme, quizFontSize, setQuizFontSize } = useUiStore();

  const modeItems: Array<{ k: ThemeMode; label: string; icon: React.ReactNode }> = [
    { k: 'light', label: bi('浅色', 'Light'), icon: <Sun className="w-3.5 h-3.5" /> },
    { k: 'dark', label: bi('深色', 'Dark'), icon: <Moon className="w-3.5 h-3.5" /> },
    { k: 'system', label: bi('跟随系统', 'System'), icon: <Monitor className="w-3.5 h-3.5" /> },
  ];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        <span className="inline-flex items-center gap-2">
          <Palette className="w-4 h-4 text-accent" />
          <span>{bi('外观与阅读', 'Appearance & Reading')}</span>
        </span>
      }
      size="sm"
    >
      <div className="space-y-4" data-testid="appearance-modal-content">
        {/* Light / Dark / System */}
        <div className="space-y-1.5">
          <div className="text-xs font-medium text-ink-muted">{bi('明暗模式', 'Color Mode')}</div>
          <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-surface-muted border border-line">
            {modeItems.map((m) => {
              const active = theme === m.k;
              return (
                <button
                  key={m.k}
                  type="button"
                  data-testid={`appearance-mode-${m.k}`}
                  onClick={() => setTheme(m.k)}
                  className={`h-8 rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                    active
                      ? 'bg-surface text-ink shadow-sm'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {m.icon}
                  <span>{m.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 10 Harmonious Palettes (clean 2-col pills, zero wireframe clutter) */}
        <div className="space-y-1.5">
          <div className="text-xs font-medium text-ink-muted">{bi('主题配色', 'Color Theme')}</div>
          <ThemeSwatchGrid isLabContext={isLabContext} variant="pills" />
        </div>

        {/* Quiz Font Size */}
        <div className="space-y-1.5 pt-3 border-t border-line">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-ink-muted">
              {bi('刷题字号', 'Quiz Text Size')}
            </span>
            <span className="text-[11px] text-ink-muted tabular-nums">
              {QUIZ_FONT_TIER_MAP[quizFontSize].scaleLabel}
            </span>
          </div>
          <div className="grid grid-cols-5 gap-1 p-1 rounded-xl bg-surface-muted border border-line">
            {QUIZ_FONT_TIERS.map((tier) => {
              const active = quizFontSize === tier.id;
              return (
                <button
                  key={tier.id}
                  type="button"
                  data-testid={`appearance-font-${tier.id}`}
                  onClick={() => setQuizFontSize(tier.id)}
                  className={`h-8 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                    active
                      ? 'bg-surface text-accent font-semibold shadow-sm'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {lang === 'en' ? tier.labelEn : tier.labelZh}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </Modal>
  );
};

/**
 * Compact A- / Tier / A+ strip embedded at the top of the mobile QuizToolsMenu bottom sheet.
 * Updates live without closing the sheet so users can tap repeatedly to dial in comfort.
 */
export const QuizFontSheetControl: React.FC = () => {
  const { bi, lang } = useBi();
  const { quizFontSize, setQuizFontSize } = useUiStore();
  const tierMeta = QUIZ_FONT_TIER_MAP[quizFontSize];
  const isMin = quizFontSize === QUIZ_FONT_TIERS[0].id;
  const isMax = quizFontSize === QUIZ_FONT_TIERS[QUIZ_FONT_TIERS.length - 1].id;

  return (
    <div
      data-testid="quiz-mobile-font-control"
      className="px-3.5 py-2.5 rounded-xl bg-surface/80 border border-line/90 flex items-center justify-between gap-3"
    >
      <div className="flex items-center gap-3 min-w-0">
        <span className="w-8 h-8 rounded-lg bg-accent-soft text-accent inline-flex items-center justify-center flex-shrink-0">
          <Type className="w-4 h-4" />
        </span>
        <div className="min-w-0">
          <div className="text-sm font-medium text-ink leading-snug truncate">
            {bi('刷题字号', 'Text Size')}
          </div>
          <div className="text-[11px] text-ink-muted tabular-nums leading-snug">
            {lang === 'en' ? tierMeta.labelEn : tierMeta.labelZh} ({tierMeta.scaleLabel})
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1.5 flex-shrink-0">
        <button
          type="button"
          disabled={isMin}
          data-testid="quiz-font-dec-btn"
          aria-label={bi('减小字号', 'Decrease font size')}
          onClick={() => setQuizFontSize(stepQuizFontSize(quizFontSize, -1))}
          className="w-9 h-9 rounded-xl border border-line bg-canvas text-ink inline-flex items-center justify-center text-xs font-semibold active:scale-95 transition-all disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
        >
          <Minus className="w-3.5 h-3.5" />
        </button>

        <div className="flex items-center gap-1 px-1" aria-hidden="true">
          {QUIZ_FONT_TIERS.map((t) => (
            <button
              key={t.id}
              type="button"
              tabIndex={-1}
              onClick={() => setQuizFontSize(t.id)}
              className={`h-2 rounded-full transition-all cursor-pointer ${
                quizFontSize === t.id ? 'w-4 bg-accent' : 'w-2 bg-line hover:bg-ink-muted/50'
              }`}
            />
          ))}
        </div>

        <button
          type="button"
          disabled={isMax}
          data-testid="quiz-font-inc-btn"
          aria-label={bi('增大字号', 'Increase font size')}
          onClick={() => setQuizFontSize(stepQuizFontSize(quizFontSize, 1))}
          className="w-9 h-9 rounded-xl border border-line bg-canvas text-ink inline-flex items-center justify-center text-xs font-semibold active:scale-95 transition-all disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};

/**
 * Compact desktop topbar "T" button with floating Combo-style dropdown for 5-tier quiz font scaling.
 */
export const QuizFontDesktopPopover: React.FC = () => {
  const { bi, lang } = useBi();
  const { quizFontSize, setQuizFontSize } = useUiStore();
  const [open, setOpen] = useState(false);
  const [isInLabTheme, setIsInLabTheme] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const updatePosition = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const panelW = 224;
    const left = Math.max(8, Math.min(window.innerWidth - panelW - 8, rect.right - panelW));
    const top = Math.min(window.innerHeight - 260, rect.bottom + 8);
    setPos({ top, left });
  };

  useEffect(() => {
    if (!open) return;
    setIsInLabTheme(Boolean(triggerRef.current?.closest('.lab-theme')));
    updatePosition();
    const onOutside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    const onRelayout = () => updatePosition();
    window.addEventListener('pointerdown', onOutside, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onRelayout);
    window.addEventListener('scroll', onRelayout, true);
    return () => {
      window.removeEventListener('pointerdown', onOutside, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onRelayout);
      window.removeEventListener('scroll', onRelayout, true);
    };
  }, [open]);

  const isMin = quizFontSize === QUIZ_FONT_TIERS[0].id;
  const isMax = quizFontSize === QUIZ_FONT_TIERS[QUIZ_FONT_TIERS.length - 1].id;
  const currentMeta = QUIZ_FONT_TIER_MAP[quizFontSize];

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-testid="quiz-desktop-font-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        title={bi(
          `调节刷题字号（当前：${currentMeta.labelZh}）`,
          `Quiz font size (${currentMeta.labelEn})`,
        )}
        aria-label={bi('调节刷题字号', 'Adjust quiz font size')}
        onClick={() => setOpen((v) => !v)}
        className={`h-8 px-2.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-1 transition-all cursor-pointer active:scale-95 ${
          open || quizFontSize !== 'base'
            ? 'border-accent/50 bg-accent-soft/60 text-accent'
            : 'border-line bg-surface text-ink-muted hover:text-ink hover:border-accent/40'
        }`}
      >
        <Type className="w-3.5 h-3.5" />
        <span className="hidden lg:inline">
          {lang === 'en' ? currentMeta.labelEn : currentMeta.labelZh}
        </span>
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={panelRef}
            role="menu"
            data-testid="quiz-desktop-font-popover"
            style={{ top: pos.top, left: pos.left }}
            className={`${isInLabTheme ? 'lab-theme ' : ''}fixed z-[80] w-56 rounded-2xl ios-glass-bar p-2 space-y-1.5 anim-dropdown-in`}
          >
            <div className="flex items-center justify-between px-2 py-1 border-b border-line/70">
              <span className="text-xs font-semibold text-ink">
                {bi('刷题文字大小', 'Quiz Text Size')}
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={isMin}
                  onClick={() => setQuizFontSize(stepQuizFontSize(quizFontSize, -1))}
                  className="w-6 h-6 rounded-md border border-line bg-surface text-ink inline-flex items-center justify-center hover:border-accent/50 disabled:opacity-40 cursor-pointer"
                  aria-label={bi('减小字号', 'Decrease font size')}
                >
                  <Minus className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  disabled={isMax}
                  onClick={() => setQuizFontSize(stepQuizFontSize(quizFontSize, 1))}
                  className="w-6 h-6 rounded-md border border-line bg-surface text-ink inline-flex items-center justify-center hover:border-accent/50 disabled:opacity-40 cursor-pointer"
                  aria-label={bi('增大字号', 'Increase font size')}
                >
                  <Plus className="w-3 h-3" />
                </button>
              </div>
            </div>

            <div className="space-y-0.5">
              {QUIZ_FONT_TIERS.map((tier) => {
                const active = quizFontSize === tier.id;
                return (
                  <button
                    key={tier.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    data-testid={`quiz-font-tier-${tier.id}`}
                    onClick={() => setQuizFontSize(tier.id)}
                    className={`w-full px-2.5 py-2 rounded-xl text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                      active
                        ? 'bg-accent-soft text-accent font-semibold'
                        : 'text-ink hover:bg-surface-muted/80'
                    }`}
                  >
                    <span>{lang === 'en' ? tier.labelEn : tier.labelZh}</span>
                    <span className="inline-flex items-center gap-1.5 tabular-nums text-[11px] opacity-80">
                      <span>{tier.scaleLabel}</span>
                      {active && <Check className="w-3.5 h-3.5 text-accent" />}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
};

export interface QuizFontSettingsBlockProps {
  collapsible?: boolean;
  defaultExpanded?: boolean;
}

/**
 * Minimalist Settings row for Quiz Font Size (used in ProfileView & LabSettingsView):
 * Supports smooth accordion collapse so Settings pages remain calm and compact.
 */
export const QuizFontSettingsBlock: React.FC<QuizFontSettingsBlockProps> = ({
  collapsible = false,
  defaultExpanded = false,
}) => {
  const { bi, lang } = useBi();
  const { quizFontSize, setQuizFontSize } = useUiStore();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const currentMeta = QUIZ_FONT_TIER_MAP[quizFontSize];
  const currentLabel = lang === 'en' ? currentMeta.labelEn : currentMeta.labelZh;

  const controlsBody = (
    <div className="space-y-2.5">
      <div className="grid grid-cols-5 sm:inline-flex p-1 rounded-xl bg-surface-muted border border-line gap-0.5 w-full sm:w-auto">
        {QUIZ_FONT_TIERS.map((tier) => {
          const active = quizFontSize === tier.id;
          return (
            <button
              key={tier.id}
              type="button"
              data-testid={`settings-font-${tier.id}`}
              onClick={() => setQuizFontSize(tier.id)}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                active
                  ? 'bg-surface text-ink font-semibold shadow-sm'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              {lang === 'en' ? tier.labelEn : tier.labelZh}
            </button>
          );
        })}
      </div>

      {/* Quiet 1-line live scaling sample */}
      <div className="px-3.5 py-2.5 rounded-xl bg-canvas/75 text-ink/90 transition-all">
        <span className="quiz-text-option">
          {bi(
            '示例预览：主动提取结合间隔重复，有助于高效巩固长期记忆。',
            'Preview: Active recall with spaced repetition strengthens long-term retention.',
          )}
        </span>
      </div>
    </div>
  );

  if (!collapsible) {
    return (
      <div className="space-y-2.5" data-testid="settings-quiz-font-section">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-baseline gap-2">
            <span className="text-sm font-medium text-ink">{bi('刷题字号', 'Quiz Text Size')}</span>
            <span className="text-xs text-ink-muted tabular-nums">{currentMeta.scaleLabel}</span>
          </div>
          <div className="grid grid-cols-5 sm:inline-flex p-1 rounded-xl bg-surface-muted border border-line gap-0.5">
            {QUIZ_FONT_TIERS.map((tier) => {
              const active = quizFontSize === tier.id;
              return (
                <button
                  key={tier.id}
                  type="button"
                  data-testid={`settings-font-${tier.id}`}
                  onClick={() => setQuizFontSize(tier.id)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-surface text-ink font-semibold shadow-sm'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {lang === 'en' ? tier.labelEn : tier.labelZh}
                </button>
              );
            })}
          </div>
        </div>

        <div className="px-3.5 py-2.5 rounded-xl bg-canvas/75 text-ink/90 transition-all">
          <span className="quiz-text-option">
            {bi(
              '示例预览：主动提取结合间隔重复，有助于高效巩固长期记忆。',
              'Preview: Active recall with spaced repetition strengthens long-term retention.',
            )}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div data-testid="settings-quiz-font-section">
      <button
        type="button"
        data-testid="settings-quiz-font-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center justify-between gap-3 text-left group cursor-pointer rounded-xl -mx-2 px-2 py-1 hover:bg-surface-muted/60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <span className="text-sm font-medium text-ink">{bi('刷题字号', 'Quiz Text Size')}</span>
        <span className="inline-flex items-center gap-2 min-w-0">
          <span className="text-xs text-ink-muted tabular-nums group-hover:text-ink transition-colors">
            {currentLabel} {currentMeta.scaleLabel}
          </span>
          <ChevronDown
            className={`w-4 h-4 text-ink-muted flex-shrink-0 transition-transform duration-200 ${
              expanded ? 'rotate-180 text-accent' : ''
            }`}
          />
        </span>
      </button>

      <div
        className={`grid transition-[grid-template-rows,opacity] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          expanded ? 'grid-rows-[1fr] opacity-100 mt-3' : 'grid-rows-[0fr] opacity-0 mt-0'
        }`}
      >
        <div className="overflow-hidden">
          <div className="px-3 py-3 rounded-xl bg-canvas/70 border border-line/70">
            {controlsBody}
          </div>
        </div>
      </div>
    </div>
  );
};
