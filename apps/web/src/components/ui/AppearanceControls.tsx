import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Minus, Monitor, Moon, Palette, Plus, Sun, Type } from 'lucide-react';
import type { ColorPaletteId, QuizFontSize, ThemeMode } from '@qs/shared';
import {
  COLOR_PALETTES,
  QUIZ_FONT_TIER_MAP,
  QUIZ_FONT_TIERS,
  getPaletteSwatch,
  stepQuizFontSize,
} from '@/lib/themePalettes';
import { resolveIsDark, useUiStore } from '@/store/useUiStore';
import { useBi } from '@/i18n/useBi';
import { Modal } from '@/components/ui/Modal';

export interface ThemeSwatchGridProps {
  isLabContext?: boolean;
  compact?: boolean;
  onSelectPalette?: (id: ColorPaletteId) => void;
}

/**
 * Interactive grid of 10 harmonized dual-mode color palettes.
 * Each card displays a miniature UI preview rendered in its real light/dark canvas,
 * surface, border, and accent colors so users see the visual harmony before selecting.
 */
export const ThemeSwatchGrid: React.FC<ThemeSwatchGridProps> = ({
  isLabContext = false,
  compact = false,
  onSelectPalette,
}) => {
  const { bi, lang } = useBi();
  const { theme, palette, setPalette } = useUiStore();
  const isDark = resolveIsDark(theme);

  const handleSelect = (id: ColorPaletteId) => {
    setPalette(id);
    onSelectPalette?.(id);
  };

  return (
    <div
      role="radiogroup"
      aria-label={bi('主题颜色', 'Color Palette')}
      className={
        compact
          ? 'grid grid-cols-2 gap-2'
          : 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2.5'
      }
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
            data-testid={`palette-option-${item.id}`}
            onClick={() => handleSelect(item.id)}
            className={`group relative text-left rounded-2xl border p-2 transition-all duration-150 cursor-pointer active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
              selected
                ? 'border-accent bg-accent-soft/45 ring-1 ring-accent shadow-sm'
                : 'border-line bg-surface hover:border-accent/45 hover:bg-surface-muted/40'
            }`}
          >
            {/* Live Miniature UI Preview Card */}
            <div
              className="w-full rounded-xl p-2 border transition-transform duration-150 group-hover:scale-[1.01]"
              style={{
                backgroundColor: sw.canvas,
                borderColor: sw.border,
              }}
            >
              <div
                className="rounded-lg p-1.5 border space-y-1.5"
                style={{
                  backgroundColor: sw.surface,
                  borderColor: sw.border,
                }}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span
                    className="h-1.5 w-8 rounded-full"
                    style={{ backgroundColor: sw.text, opacity: 0.78 }}
                  />
                  <span
                    className="h-2.5 w-2.5 rounded-full flex-shrink-0"
                    style={{ backgroundColor: sw.accent }}
                  />
                </div>
                <div className="flex items-center gap-1">
                  <span
                    className="h-2.5 flex-1 rounded"
                    style={{ backgroundColor: sw.accentSoft }}
                  />
                  <span
                    className="h-2.5 w-5 rounded"
                    style={{ backgroundColor: sw.accent }}
                  />
                </div>
              </div>
            </div>

            <div className="mt-2 px-0.5 flex items-start justify-between gap-1">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-ink truncate leading-tight flex items-center gap-1">
                  <span
                    aria-hidden="true"
                    className="inline-block w-2 h-2 rounded-full flex-shrink-0"
                    style={{ backgroundColor: sw.accent }}
                  />
                  <span className="truncate">{title}</span>
                </div>
                {!compact && (
                  <div className="text-[10px] text-ink-muted truncate mt-0.5 leading-tight">
                    {desc}
                  </div>
                )}
              </div>
              {selected && (
                <span
                  aria-hidden="true"
                  className="w-4 h-4 rounded-full bg-accent text-accent-fg inline-flex items-center justify-center flex-shrink-0 mt-0.5"
                >
                  <Check className="w-2.5 h-2.5" strokeWidth={3} />
                </span>
              )}
            </div>
          </button>
        );
      })}
    </div>
  );
};

export interface AppearanceModalProps {
  open: boolean;
  onClose: () => void;
  isLabContext?: boolean;
}

/**
 * Global Appearance modal triggered from Sidebar / Mobile Header.
 * Lets users switch Light / Dark / System, preview & pick all 10 palettes,
 * and adjust quiz reading font size in one cohesive place.
 */
export const AppearanceModal: React.FC<AppearanceModalProps> = ({
  open,
  onClose,
  isLabContext = false,
}) => {
  const { bi, lang } = useBi();
  const { theme, setTheme, quizFontSize, setQuizFontSize } = useUiStore();

  const modeItems: Array<{ k: ThemeMode; label: string; icon: React.ReactNode }> = [
    { k: 'light', label: bi('浅色纸感', 'Light'), icon: <Sun className="w-3.5 h-3.5" /> },
    { k: 'dark', label: bi('深邃夜间', 'Dark'), icon: <Moon className="w-3.5 h-3.5" /> },
    { k: 'system', label: bi('跟随系统', 'System'), icon: <Monitor className="w-3.5 h-3.5" /> },
  ];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        <span className="inline-flex items-center gap-2">
          <Palette className="w-4 h-4 text-accent" />
          <span>{bi('外观与阅读设置', 'Appearance & Reading')}</span>
        </span>
      }
      subtitle={bi(
        '配色与字号自动记忆并同步到当前账号',
        'Palette and font size automatically sync with your account',
      )}
      size="md"
    >
      <div className="space-y-5" data-testid="appearance-modal-content">
        {/* Light / Dark / System */}
        <div className="space-y-2">
          <div className="text-xs font-semibold text-ink-muted">
            {bi('明暗模式', 'Color Mode')}
          </div>
          <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-surface-muted border border-line">
            {modeItems.map((m) => {
              const active = theme === m.k;
              return (
                <button
                  key={m.k}
                  type="button"
                  data-testid={`appearance-mode-${m.k}`}
                  onClick={() => setTheme(m.k)}
                  className={`h-9 rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                    active
                      ? 'bg-surface text-ink shadow-sm ring-1 ring-line'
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

        {/* 10 Harmonious Color Palettes */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-ink-muted">
              {bi('主题配色（10 套明暗精调）', 'Color Themes (10 Curated Palettes)')}
            </span>
            <span className="text-[11px] text-ink-muted">
              {bi('点击即刻预览生效', 'Instant live preview')}
            </span>
          </div>
          <ThemeSwatchGrid isLabContext={isLabContext} compact />
        </div>

        {/* Quiz Reading Font Size Quick Bar */}
        <div className="space-y-2 pt-3 border-t border-line">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-ink-muted inline-flex items-center gap-1.5">
              <Type className="w-3.5 h-3.5 text-accent" />
              <span>{bi('刷题文字大小', 'Quiz Font Size')}</span>
            </span>
            <span className="text-xs font-medium text-accent tabular-nums">
              {lang === 'en'
                ? QUIZ_FONT_TIER_MAP[quizFontSize].labelEn
                : QUIZ_FONT_TIER_MAP[quizFontSize].labelZh}{' '}
              ({QUIZ_FONT_TIER_MAP[quizFontSize].scaleLabel})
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
                      ? 'bg-surface text-accent font-semibold shadow-sm ring-1 ring-accent/30'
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
 * Compact desktop topbar "Aa" button with floating Combo-style dropdown for 5-tier quiz font scaling.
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

/**
 * Full settings control for Quiz Font Size (used in ProfileView & LabSettingsView)
 * with 5-tier selector and a live typography preview box.
 */
export const QuizFontSettingsBlock: React.FC = () => {
  const { bi, lang } = useBi();
  const { quizFontSize, setQuizFontSize } = useUiStore();
  const currentMeta = QUIZ_FONT_TIER_MAP[quizFontSize];

  return (
    <div className="space-y-3" data-testid="settings-quiz-font-section">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="flex items-center gap-2 text-sm font-medium text-ink">
          <Type className="w-4 h-4 text-ink-muted" />
          <span>{bi('刷题文字大小', 'Quiz Reading Font Size')}</span>
          <span className="text-xs font-mono text-accent bg-accent-soft px-1.5 py-0.5 rounded-md tabular-nums">
            {currentMeta.scaleLabel}
          </span>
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

      {/* Live Sample Preview */}
      <div className="p-3.5 rounded-2xl bg-canvas border border-line space-y-2.5">
        <div className="text-[11px] font-medium text-ink-muted">
          {bi('实时排版预览（题干 / 选项 / 解析同步缩放）', 'Live preview (stem, options, and explanation)')}
        </div>
        <div className="quiz-text-stem font-bold text-ink">
          {bi(
            '间隔重复复习的核心目标是下列哪一项？',
            'What is the core goal of spaced repetition review?',
          )}
        </div>
        <div className="p-2.5 rounded-xl bg-surface border border-accent/50 flex items-start gap-2.5">
          <span className="w-6 h-6 mt-0.5 rounded-md bg-accent text-accent-fg text-xs font-mono font-semibold inline-flex items-center justify-center flex-shrink-0">
            A
          </span>
          <span className="quiz-text-option text-ink">
            {bi(
              '在记忆即将衰减前安排复测，以更低题量维持长期记忆保持率',
              'Schedule reviews just before forgetting to maintain high long-term retention',
            )}
          </span>
        </div>
        <div className="quiz-text-explain text-ink-muted">
          {bi(
            '解析：每次成功回忆都会拉长下次复习间隔，从而减少无效重复并加深提取痕迹。',
            'Note: Each successful recall extends the next interval, reducing redundant practice.',
          )}
        </div>
      </div>
    </div>
  );
};
