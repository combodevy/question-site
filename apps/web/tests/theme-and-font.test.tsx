import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  COLOR_PALETTES,
  QUIZ_FONT_TIERS,
  getPaletteSwatch,
  stepQuizFontSize,
} from '@/lib/themePalettes';
import { useUiStore } from '@/store/useUiStore';
import {
  AppearanceModal,
  QuizFontDesktopPopover,
  QuizFontSettingsBlock,
  QuizFontSheetControl,
  ThemeSwatchGrid,
} from '@/components/ui/AppearanceControls';
import { authApi } from '@/lib/api';

beforeAll(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

describe('Multi-theme palettes & WCAG contrast harmony', () => {
  it('provides 10 curated palettes where every light & dark pair passes WCAG AA contrast', () => {
    expect(COLOR_PALETTES).toHaveLength(10);
    const ids = new Set(COLOR_PALETTES.map((p) => p.id));
    expect(ids.size).toBe(10);
    expect(ids.has('default')).toBe(true);

    for (const p of COLOR_PALETTES) {
      for (const variant of [p.light, p.dark, p.labLight, p.labDark].filter(Boolean)) {
        const sw = variant!;
        expect(
          contrastRatio(sw.accent, sw.accentFg),
          `${p.id} accent vs accentFg contrast`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(sw.text, sw.surface),
          `${p.id} text vs surface contrast`,
        ).toBeGreaterThanOrEqual(10);
        expect(
          contrastRatio(sw.text, sw.canvas),
          `${p.id} text vs canvas contrast`,
        ).toBeGreaterThanOrEqual(10);
      }
    }
  });

  it('returns distinct Lab preview swatch only for default palette', () => {
    const classicDefault = getPaletteSwatch('default', false, false);
    const labDefault = getPaletteSwatch('default', false, true);
    expect(classicDefault.accent).toBe('#0F766E');
    expect(labDefault.accent).toBe('#4F46E5');

    const classicRose = getPaletteSwatch('rose', false, false);
    const labRose = getPaletteSwatch('rose', false, true);
    expect(classicRose.accent).toBe(labRose.accent);
  });

  it('steps quiz font sizes cleanly across all 5 tiers without out-of-bounds', () => {
    expect(QUIZ_FONT_TIERS).toHaveLength(5);
    expect(stepQuizFontSize('sm', -1)).toBe('sm');
    expect(stepQuizFontSize('sm', 1)).toBe('base');
    expect(stepQuizFontSize('base', 1)).toBe('md');
    expect(stepQuizFontSize('md', 1)).toBe('lg');
    expect(stepQuizFontSize('lg', 1)).toBe('xl');
    expect(stepQuizFontSize('xl', 1)).toBe('xl');
    expect(stepQuizFontSize('xl', -1)).toBe('lg');
  });
});

describe('Account-scoped UI preference sync & DOM application', () => {
  const roots: Array<{ unmount: () => void }> = [];

  function mount(node: React.ReactElement) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(node);
    });
    const handle = {
      container,
      unmount: () => {
        act(() => {
          root.unmount();
        });
        container.remove();
      },
    };
    roots.push(handle);
    return handle;
  }

  beforeEach(() => {
    localStorage.clear();
    document.documentElement.classList.remove('dark');
    document.documentElement.removeAttribute('data-palette');
    document.documentElement.removeAttribute('data-quiz-font');
    let meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.setAttribute('name', 'theme-color');
      document.head.appendChild(meta);
    }
    meta.setAttribute('content', '#0F766E');
    useUiStore.getState().bindAccountPrefs(null);
    useUiStore.setState({ theme: 'system', palette: 'default', quizFontSize: 'base' });
  });

  afterEach(() => {
    while (roots.length) {
      roots.pop()?.unmount();
    }
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('updates DOM attributes, meta theme-color, localStorage, and syncs to server on change', async () => {
    vi.useFakeTimers();
    const updateSpy = vi.spyOn(authApi, 'updatePreferences').mockResolvedValue({
      ok: true,
      uiPrefs: { theme: 'dark', palette: 'parchment', quizFontSize: 'lg', updatedAt: 1000 },
    });

    useUiStore.getState().bindAccountPrefs('user-a', {});
    useUiStore.getState().setTheme('dark');
    useUiStore.getState().setPalette('parchment');
    useUiStore.getState().setQuizFontSize('lg');

    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.getAttribute('data-palette')).toBe('parchment');
    expect(document.documentElement.getAttribute('data-quiz-font')).toBe('lg');
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe(
      '#15120E',
    );
    expect(localStorage.getItem('qs_palette')).toBe('parchment');
    expect(localStorage.getItem('qs_quiz_font')).toBe('lg');

    await vi.advanceTimersByTimeAsync(350);
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy).toHaveBeenCalledWith(
      { theme: 'dark', palette: 'parchment', quizFontSize: 'lg' },
      'user-a',
    );
  });

  it('isolates preferences across account switches and restores server preferences on re-login', () => {
    vi.spyOn(authApi, 'updatePreferences').mockResolvedValue({
      ok: true,
      uiPrefs: { theme: 'light', palette: 'rose', quizFontSize: 'xl', updatedAt: 2000 },
    });

    // Account A chooses rose + xl
    useUiStore.getState().bindAccountPrefs('user-a', {});
    useUiStore.getState().setTheme('light');
    useUiStore.getState().setPalette('rose');
    useUiStore.getState().setQuizFontSize('xl');
    expect(useUiStore.getState().palette).toBe('rose');
    expect(useUiStore.getState().quizFontSize).toBe('xl');

    // Switch to Account B with no saved prefs -> resets to clean defaults (zero leakage)
    useUiStore.getState().bindAccountPrefs('user-b', {});
    expect(useUiStore.getState().palette).toBe('default');
    expect(useUiStore.getState().quizFontSize).toBe('base');
    expect(document.documentElement.getAttribute('data-palette')).toBe('default');
    expect(document.documentElement.getAttribute('data-quiz-font')).toBe('base');

    // Log in to Account C with server-saved forest + md -> immediately restored
    useUiStore.getState().bindAccountPrefs('user-c', {
      theme: 'dark',
      palette: 'forest',
      quizFontSize: 'md',
      updatedAt: 5000,
    });
    expect(useUiStore.getState().theme).toBe('dark');
    expect(useUiStore.getState().palette).toBe('forest');
    expect(useUiStore.getState().quizFontSize).toBe('md');
    expect(document.documentElement.getAttribute('data-palette')).toBe('forest');
    expect(document.documentElement.getAttribute('data-quiz-font')).toBe('md');
  });

  it('preserves pre-existing local light theme during two-phase offline-first bootstrap when server uiPrefs is still empty', () => {
    useUiStore.getState().setTheme('light');
    expect(useUiStore.getState().theme).toBe('light');

    // Phase 1: JWT instant boot before /api/auth/me resolves
    useUiStore.getState().bindAccountPrefs('user-legacy');
    expect(useUiStore.getState().theme).toBe('light');

    // Phase 2: /api/auth/me resolves with empty {} for upgraded legacy user
    useUiStore.getState().bindAccountPrefs('user-legacy', {});
    expect(useUiStore.getState().theme).toBe('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('renders swatch previews, appearance modal, mobile sheet control, and desktop popover', () => {
    const view = mount(
      <div>
        <ThemeSwatchGrid />
        <QuizFontSheetControl />
        <QuizFontDesktopPopover />
        <QuizFontSettingsBlock />
      </div>,
    );

    const oceanBtn = view.container.querySelector(
      '[data-testid="palette-option-ocean"]',
    ) as HTMLButtonElement;
    expect(oceanBtn).toBeTruthy();
    act(() => {
      oceanBtn.click();
    });
    expect(useUiStore.getState().palette).toBe('ocean');
    expect(document.documentElement.getAttribute('data-palette')).toBe('ocean');

    const incBtn = view.container.querySelector(
      '[data-testid="quiz-font-inc-btn"]',
    ) as HTMLButtonElement;
    act(() => {
      incBtn.click();
    });
    expect(useUiStore.getState().quizFontSize).toBe('md');
    expect(document.documentElement.getAttribute('data-quiz-font')).toBe('md');

    const desktopBtn = view.container.querySelector(
      '[data-testid="quiz-desktop-font-btn"]',
    ) as HTMLButtonElement;
    act(() => {
      desktopBtn.click();
    });
    const xlTier = document.body.querySelector(
      '[data-testid="quiz-font-tier-xl"]',
    ) as HTMLButtonElement;
    expect(xlTier).toBeTruthy();
    act(() => {
      xlTier.click();
    });
    expect(useUiStore.getState().quizFontSize).toBe('xl');

    const smSettings = view.container.querySelector(
      '[data-testid="settings-font-sm"]',
    ) as HTMLButtonElement;
    act(() => {
      smSettings.click();
    });
    expect(useUiStore.getState().quizFontSize).toBe('sm');

    view.unmount();

    mount(<AppearanceModal open onClose={() => undefined} />);
    const modalContent = document.body.querySelector('[data-testid="appearance-modal-content"]');
    expect(modalContent).toBeTruthy();
    expect(modalContent?.textContent).not.toContain('跟随系统');

    const dayNightBtn = document.body.querySelector(
      '[data-testid="appearance-day-night-toggle"]',
    ) as HTMLButtonElement;
    expect(dayNightBtn).toBeTruthy();
    expect(dayNightBtn.getAttribute('aria-checked')).toBe('false');
    act(() => {
      dayNightBtn.click();
    });
    expect(useUiStore.getState().theme).toBe('dark');
    expect(dayNightBtn.getAttribute('aria-checked')).toBe('true');

    const lgFontBtn = document.body.querySelector(
      '[data-testid="appearance-font-lg"]',
    ) as HTMLButtonElement;
    act(() => {
      lgFontBtn.click();
    });
    expect(useUiStore.getState().quizFontSize).toBe('lg');
  });
});
