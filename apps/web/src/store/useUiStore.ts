import { create } from 'zustand';
import type {
  ColorPaletteId,
  QuizFontSize,
  ThemeMode,
  UpdateUiPrefsInput,
  UserUiPrefs,
} from '@qs/shared';
import i18n, { LANG_STORAGE_KEY } from '@/i18n';
import { authApi } from '@/lib/api';
import {
  getPaletteSwatch,
  isValidColorPalette,
  isValidQuizFontSize,
} from '@/lib/themePalettes';

export type { ColorPaletteId, QuizFontSize, ThemeMode };

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastItem {
  id: string;
  message: string;
  tone: 'info' | 'success' | 'warning' | 'error';
  leaving?: boolean;
  action?: ToastAction;
}

export interface DialogState {
  mode: 'confirm' | 'prompt';
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  inputType?: 'text' | 'password';
  defaultValue?: string;
  placeholder?: string;
  resolve: (val: unknown) => void;
}

const THEME_KEY = 'qs_theme';
const PALETTE_KEY = 'qs_palette';
const QUIZ_FONT_KEY = 'qs_quiz_font';
const PREFS_OWNER_KEY = 'qs_ui_prefs_owner';
const USER_PREFS_PREFIX = 'qs_ui_prefs_u:';
const SIDEBAR_COLLAPSED_KEY = 'qs_sidebar_collapsed';
const AUTO_NEXT_KEY = 'qs_auto_next';
const DAILY_GOAL_KEY = 'qs_daily_goal';
const DEFAULT_LIMIT_KEY = 'qs_default_limit';

export type DefaultLimitPref = '10' | '20' | '50' | 'all';

interface CachedAccountUiPrefs {
  theme: ThemeMode;
  palette: ColorPaletteId;
  quizFontSize: QuizFontSize;
  updatedAt: number;
  dirty?: boolean;
}

function getInitialBool(key: string, defaultVal: boolean): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (raw === '1' || raw === 'true') return true;
    if (raw === '0' || raw === 'false') return false;
  } catch {
    // ignore
  }
  return defaultVal;
}

function getInitialDailyGoal(): number {
  try {
    const raw = Number.parseInt(localStorage.getItem(DAILY_GOAL_KEY) || '0', 10);
    if (Number.isFinite(raw) && raw >= 0 && raw <= 5000) return raw;
  } catch {
    // ignore
  }
  return 0;
}

function getInitialDefaultLimit(): DefaultLimitPref {
  try {
    const raw = localStorage.getItem(DEFAULT_LIMIT_KEY);
    if (raw === '10' || raw === '20' || raw === '50' || raw === 'all') return raw;
  } catch {
    // ignore
  }
  return '20';
}

export function getInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark' || saved === 'system') return saved;
    const legacy = localStorage.getItem('dark');
    if (legacy === '1') return 'dark';
    if (legacy === '0') return 'light';
  } catch {
    // ignore
  }
  return 'system';
}

export function getInitialPalette(): ColorPaletteId {
  try {
    const saved = localStorage.getItem(PALETTE_KEY);
    if (isValidColorPalette(saved)) return saved;
  } catch {
    // ignore
  }
  return 'default';
}

export function getInitialQuizFontSize(): QuizFontSize {
  try {
    const saved = localStorage.getItem(QUIZ_FONT_KEY);
    if (isValidQuizFontSize(saved)) return saved;
  } catch {
    // ignore
  }
  return 'base';
}

export function readSystemPrefersDark(): boolean {
  return Boolean(
    typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-color-scheme: dark)').matches,
  );
}

export function resolveIsDark(mode: ThemeMode, systemDarkOverride?: boolean): boolean {
  const prefersDark =
    typeof systemDarkOverride === 'boolean' ? systemDarkOverride : readSystemPrefersDark();
  return mode === 'dark' || (mode === 'system' && prefersDark);
}

function isLabDocument(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof document !== 'undefined' && document.getElementById('lab-root')) return true;
  return window.location?.pathname?.includes('lab') ?? false;
}

export function applyThemeToDom(mode: ThemeMode, palette?: ColorPaletteId): void {
  const isDark = resolveIsDark(mode);
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('dark', isDark);
  const resolvedPalette = palette ?? getActivePaletteFromDomOrStorage();
  document.documentElement.setAttribute('data-palette', resolvedPalette);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    const swatch = getPaletteSwatch(resolvedPalette, isDark, isLabDocument());
    meta.setAttribute('content', swatch.metaThemeColor);
  }
}

function getActivePaletteFromDomOrStorage(): ColorPaletteId {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.getAttribute('data-palette');
    if (isValidColorPalette(attr)) return attr;
  }
  return getInitialPalette();
}

export function applyQuizFontToDom(size: QuizFontSize): void {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute('data-quiz-font', size);
}

function writeBootKeys(
  theme: ThemeMode,
  palette: ColorPaletteId,
  quizFontSize: QuizFontSize,
  ownerId?: string | null,
): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
    if (theme === 'dark') localStorage.setItem('dark', '1');
    else if (theme === 'light') localStorage.setItem('dark', '0');
    else localStorage.removeItem('dark');
    localStorage.setItem(PALETTE_KEY, palette);
    localStorage.setItem(QUIZ_FONT_KEY, quizFontSize);
    if (ownerId) {
      localStorage.setItem(PREFS_OWNER_KEY, ownerId);
    }
  } catch {
    // ignore
  }
}

function readPrefsOwner(): string | null {
  try {
    return localStorage.getItem(PREFS_OWNER_KEY) || null;
  } catch {
    return null;
  }
}

function readAccountCache(userId: string): CachedAccountUiPrefs | null {
  try {
    const raw = localStorage.getItem(`${USER_PREFS_PREFIX}${userId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedAccountUiPrefs>;
    const theme: ThemeMode =
      parsed.theme === 'light' || parsed.theme === 'dark' || parsed.theme === 'system'
        ? parsed.theme
        : 'system';
    const palette: ColorPaletteId = isValidColorPalette(parsed.palette) ? parsed.palette : 'default';
    const quizFontSize: QuizFontSize = isValidQuizFontSize(parsed.quizFontSize)
      ? parsed.quizFontSize
      : 'base';
    const updatedAt =
      typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt)
        ? parsed.updatedAt
        : 0;
    return {
      theme,
      palette,
      quizFontSize,
      updatedAt,
      dirty: Boolean(parsed.dirty),
    };
  } catch {
    return null;
  }
}

function writeAccountCache(userId: string, data: CachedAccountUiPrefs): void {
  try {
    localStorage.setItem(`${USER_PREFS_PREFIX}${userId}`, JSON.stringify(data));
  } catch {
    // ignore
  }
}

let activePrefsUserId: string | null = null;
let pendingSyncTimer: ReturnType<typeof setTimeout> | null = null;
let pendingSyncPayload: { userId: string; prefs: UpdateUiPrefsInput } | null = null;

function clearPendingSync(): void {
  if (pendingSyncTimer) {
    clearTimeout(pendingSyncTimer);
    pendingSyncTimer = null;
  }
  pendingSyncPayload = null;
}

async function sendPrefsToServer(userId: string, prefs: UpdateUiPrefsInput): Promise<void> {
  try {
    const res = await authApi.updatePreferences(prefs, userId);
    if (res?.ok && res.uiPrefs) {
      const existing = readAccountCache(userId);
      const next: CachedAccountUiPrefs = {
        theme: res.uiPrefs.theme ?? existing?.theme ?? 'system',
        palette: res.uiPrefs.palette ?? existing?.palette ?? 'default',
        quizFontSize: res.uiPrefs.quizFontSize ?? existing?.quizFontSize ?? 'base',
        updatedAt: res.uiPrefs.updatedAt ?? Date.now(),
        dirty: false,
      };
      // Only clear dirty flag if no newer local edit happened while in flight
      if (!existing || !existing.dirty || existing.updatedAt <= next.updatedAt) {
        writeAccountCache(userId, next);
      }
    }
  } catch {
    // Keep dirty=true in per-account cache so next online boot/action syncs it
  }
}

function scheduleServerPrefsSync(userId: string, prefs: UpdateUiPrefsInput): void {
  pendingSyncPayload = { userId, prefs };
  if (pendingSyncTimer) clearTimeout(pendingSyncTimer);
  pendingSyncTimer = setTimeout(() => {
    const task = pendingSyncPayload;
    pendingSyncTimer = null;
    pendingSyncPayload = null;
    if (!task || task.userId !== activePrefsUserId) return;
    void sendPrefsToServer(task.userId, task.prefs);
  }, 280);
}

export function flushPendingUiPrefs(): void {
  if (pendingSyncTimer) {
    clearTimeout(pendingSyncTimer);
    pendingSyncTimer = null;
  }
  const task = pendingSyncPayload;
  pendingSyncPayload = null;
  if (!task) return;
  void sendPrefsToServer(task.userId, task.prefs);
}

interface UiState {
  theme: ThemeMode;
  systemDark: boolean;
  palette: ColorPaletteId;
  quizFontSize: QuizFontSize;
  lang: 'zh' | 'en';
  sidebarCollapsed: boolean;
  autoNextOnCorrect: boolean;
  dailyGoal: number;
  defaultLimit: DefaultLimitPref;
  toasts: ToastItem[];
  dialog: DialogState | null;
  batchBarActive: boolean;
  setTheme: (mode: ThemeMode) => void;
  setPalette: (palette: ColorPaletteId) => void;
  setQuizFontSize: (size: QuizFontSize) => void;
  bindAccountPrefs: (userId: string | null, serverPrefs?: UserUiPrefs) => void;
  setLang: (lang: 'zh' | 'en') => void;
  setSidebarCollapsed: (collapsed: boolean, opts?: { persist?: boolean }) => void;
  toggleSidebarCollapsed: () => void;
  setBatchBarActive: (active: boolean) => void;
  setAutoNextOnCorrect: (enabled: boolean) => void;
  setDailyGoal: (goal: number) => void;
  setDefaultLimit: (limit: DefaultLimitPref) => void;
  pushToast: (
    message: string,
    tone?: ToastItem['tone'],
    opts?: { action?: ToastAction; durationMs?: number },
  ) => void;
  dismissToast: (id: string) => void;
  confirm: (opts: {
    title?: string;
    message: string;
    confirmText?: string;
    cancelText?: string;
    danger?: boolean;
  }) => Promise<boolean>;
  prompt: (opts: {
    title?: string;
    message: string;
    defaultValue?: string;
    placeholder?: string;
    inputType?: 'text' | 'password';
    confirmText?: string;
    cancelText?: string;
  }) => Promise<string | null>;
  dismissDialog: () => void;
  closeDialog: (value: unknown) => void;
}

const initTheme = getInitialTheme();
const initSystemDark = readSystemPrefersDark();
const initPalette = getInitialPalette();
const initQuizFont = getInitialQuizFontSize();
applyThemeToDom(initTheme, initPalette);
applyQuizFontToDom(initQuizFont);

export const useUiStore = create<UiState>((set, get) => {
  const persistVisualPrefs = (
    nextTheme: ThemeMode,
    nextPalette: ColorPaletteId,
    nextFont: QuizFontSize,
  ) => {
    applyThemeToDom(nextTheme, nextPalette);
    applyQuizFontToDom(nextFont);
    writeBootKeys(nextTheme, nextPalette, nextFont, activePrefsUserId);
    set({ theme: nextTheme, palette: nextPalette, quizFontSize: nextFont });

    if (activePrefsUserId) {
      const now = Date.now();
      writeAccountCache(activePrefsUserId, {
        theme: nextTheme,
        palette: nextPalette,
        quizFontSize: nextFont,
        updatedAt: now,
        dirty: true,
      });
      scheduleServerPrefsSync(activePrefsUserId, {
        theme: nextTheme,
        palette: nextPalette,
        quizFontSize: nextFont,
      });
    }
  };

  return {
    theme: initTheme,
    systemDark: initSystemDark,
    palette: initPalette,
    quizFontSize: initQuizFont,
    lang: (i18n.language === 'en' ? 'en' : 'zh') as 'zh' | 'en',
    sidebarCollapsed: getInitialBool(SIDEBAR_COLLAPSED_KEY, false),
    autoNextOnCorrect: getInitialBool(AUTO_NEXT_KEY, true),
    dailyGoal: getInitialDailyGoal(),
    defaultLimit: getInitialDefaultLimit(),
    toasts: [],
    dialog: null,
    batchBarActive: false,

    setBatchBarActive: (active) => set({ batchBarActive: active }),

    setSidebarCollapsed: (collapsed, opts) => {
      if (opts?.persist !== false) {
        try {
          localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? '1' : '0');
        } catch {
          // ignore
        }
      }
      set({ sidebarCollapsed: collapsed });
    },

    toggleSidebarCollapsed: () => {
      const next = !get().sidebarCollapsed;
      get().setSidebarCollapsed(next);
    },

    setAutoNextOnCorrect: (enabled) => {
      try {
        localStorage.setItem(AUTO_NEXT_KEY, enabled ? '1' : '0');
      } catch {
        // ignore
      }
      set({ autoNextOnCorrect: enabled });
    },

    setDailyGoal: (goal) => {
      const clamped = Number.isFinite(goal) ? Math.max(0, Math.min(5000, Math.round(goal))) : 0;
      try {
        localStorage.setItem(DAILY_GOAL_KEY, String(clamped));
      } catch {
        // ignore
      }
      set({ dailyGoal: clamped });
    },

    setDefaultLimit: (limit) => {
      try {
        localStorage.setItem(DEFAULT_LIMIT_KEY, limit);
      } catch {
        // ignore
      }
      set({ defaultLimit: limit });
    },

    setTheme: (mode) => {
      const { palette, quizFontSize } = get();
      persistVisualPrefs(mode, palette, quizFontSize);
    },

    setPalette: (palette) => {
      const valid = isValidColorPalette(palette) ? palette : 'default';
      const { theme, quizFontSize } = get();
      persistVisualPrefs(theme, valid, quizFontSize);
    },

    setQuizFontSize: (size) => {
      const valid = isValidQuizFontSize(size) ? size : 'base';
      const { theme, palette } = get();
      persistVisualPrefs(theme, palette, valid);
    },

    bindAccountPrefs: (userId, serverPrefs) => {
      if (!userId) {
        clearPendingSync();
        activePrefsUserId = null;
        return;
      }

      const prevUserId = activePrefsUserId;
      const prevOwner = readPrefsOwner();
      if (prevUserId && prevUserId !== userId) {
        clearPendingSync();
      }
      activePrefsUserId = userId;

      const cached = readAccountCache(userId);
      const isDifferentOwner = Boolean(prevOwner && prevOwner !== userId);
      const hasServerValues = Boolean(
        serverPrefs &&
          (serverPrefs.theme !== undefined ||
            serverPrefs.palette !== undefined ||
            serverPrefs.quizFontSize !== undefined),
      );

      let nextTheme: ThemeMode;
      let nextPalette: ColorPaletteId;
      let nextFont: QuizFontSize;
      let shouldPushDirty = false;
      let nextUpdatedAt = Date.now();

      if (serverPrefs !== undefined) {
        const serverTs = serverPrefs.updatedAt ?? 0;
        if (cached?.dirty && cached.updatedAt >= serverTs) {
          nextTheme = cached.theme;
          nextPalette = cached.palette;
          nextFont = cached.quizFontSize;
          nextUpdatedAt = cached.updatedAt;
          shouldPushDirty = true;
        } else if (hasServerValues) {
          nextTheme = serverPrefs.theme ?? 'system';
          nextPalette = serverPrefs.palette ?? 'default';
          nextFont = serverPrefs.quizFontSize ?? 'base';
          nextUpdatedAt = serverTs || Date.now();
        } else if (cached) {
          nextTheme = cached.theme;
          nextPalette = cached.palette;
          nextFont = cached.quizFontSize;
          nextUpdatedAt = cached.updatedAt;
          shouldPushDirty = Boolean(cached.dirty);
        } else if (!isDifferentOwner) {
          // Same owner completing /me or freshly signing up after choosing a theme on AuthGate:
          // preserve local prefs and sync to cloud if explicitly customized away from defaults
          nextTheme = get().theme;
          nextPalette = get().palette;
          nextFont = get().quizFontSize;
          const customized =
            nextTheme !== 'system' || nextPalette !== 'default' || nextFont !== 'base';
          shouldPushDirty = customized;
          nextUpdatedAt = customized ? Date.now() : 0;
        } else {
          // Switched to a different fresh/uncustomized account: start from clean defaults
          nextTheme = 'system';
          nextPalette = 'default';
          nextFont = 'base';
          nextUpdatedAt = 0;
        }
      } else {
        // Offline-first pre-fetch hydration (before /api/auth/me returns)
        if (cached) {
          nextTheme = cached.theme;
          nextPalette = cached.palette;
          nextFont = cached.quizFontSize;
          nextUpdatedAt = cached.updatedAt;
          shouldPushDirty = Boolean(cached.dirty);
        } else if (isDifferentOwner) {
          nextTheme = 'system';
          nextPalette = 'default';
          nextFont = 'base';
          nextUpdatedAt = 0;
        } else {
          nextTheme = get().theme;
          nextPalette = get().palette;
          nextFont = get().quizFontSize;
          nextUpdatedAt = 0;
        }
      }

      applyThemeToDom(nextTheme, nextPalette);
      applyQuizFontToDom(nextFont);
      writeBootKeys(nextTheme, nextPalette, nextFont, userId);
      set({ theme: nextTheme, palette: nextPalette, quizFontSize: nextFont });

      if (serverPrefs !== undefined || cached) {
        writeAccountCache(userId, {
          theme: nextTheme,
          palette: nextPalette,
          quizFontSize: nextFont,
          updatedAt: nextUpdatedAt,
          dirty: shouldPushDirty,
        });
      }

      if (shouldPushDirty) {
        scheduleServerPrefsSync(userId, {
          theme: nextTheme,
          palette: nextPalette,
          quizFontSize: nextFont,
        });
      }
    },

    setLang: (lang) => {
      try {
        localStorage.setItem(LANG_STORAGE_KEY, lang);
      } catch {
        // ignore
      }
      void i18n.changeLanguage(lang);
      set({ lang });
    },

    pushToast: (message, tone = 'info', opts) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const duration = opts?.durationMs ?? (opts?.action ? 5200 : 3800);
      set((s) => ({
        toasts: [...s.toasts.slice(-4), { id, message, tone, action: opts?.action }],
      }));
      setTimeout(() => {
        get().dismissToast(id);
      }, duration);
    },

    dismissToast: (id) => {
      const existing = get().toasts.find((t) => t.id === id);
      if (!existing || existing.leaving) return;
      set((s) => ({
        toasts: s.toasts.map((t) => (t.id === id ? { ...t, leaving: true } : t)),
      }));
      setTimeout(() => {
        set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
      }, 210);
    },

    confirm: (opts) =>
      new Promise<boolean>((resolve) => {
        const prev = get().dialog;
        if (prev) prev.resolve(prev.mode === 'prompt' ? null : false);
        set({
          dialog: {
            mode: 'confirm',
            title: opts.title || (get().lang === 'en' ? 'Confirm Action' : '操作确认'),
            message: opts.message,
            confirmText: opts.confirmText,
            cancelText: opts.cancelText,
            danger: opts.danger,
            resolve: (v) => resolve(Boolean(v)),
          },
        });
      }),

    prompt: (opts) =>
      new Promise<string | null>((resolve) => {
        const prev = get().dialog;
        if (prev) prev.resolve(prev.mode === 'prompt' ? null : false);
        set({
          dialog: {
            mode: 'prompt',
            title: opts.title || (get().lang === 'en' ? 'Input Required' : '请输入'),
            message: opts.message,
            defaultValue: opts.defaultValue ?? '',
            placeholder: opts.placeholder,
            inputType: opts.inputType || 'text',
            confirmText: opts.confirmText,
            cancelText: opts.cancelText,
            resolve: (v) => resolve(typeof v === 'string' ? v : null),
          },
        });
      }),

    dismissDialog: () => {
      const d = get().dialog;
      if (!d) return;
      set({ dialog: null });
      d.resolve(d.mode === 'prompt' ? null : false);
    },

    closeDialog: (value) => {
      const d = get().dialog;
      if (!d) return;
      set({ dialog: null });
      d.resolve(value);
    },
  };
});

if (typeof window !== 'undefined') {
  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', (ev) => {
      const nextSysDark = Boolean(ev.matches);
      const { theme, palette } = useUiStore.getState();
      useUiStore.setState({ systemDark: nextSysDark });
      if (theme === 'system') applyThemeToDom('system', palette);
    });
  }

  // Ensure rapid theme/palette toggles sync to cloud even if user closes or reloads immediately
  window.addEventListener('pagehide', () => {
    flushPendingUiPrefs();
  });

  // Keep Classic and Science Lab tabs visually synchronized in real time
  window.addEventListener('storage', (ev) => {
    if (ev.key !== THEME_KEY && ev.key !== PALETTE_KEY && ev.key !== QUIZ_FONT_KEY) return;
    const nextTheme = getInitialTheme();
    const nextPalette = getInitialPalette();
    const nextFont = getInitialQuizFontSize();
    applyThemeToDom(nextTheme, nextPalette);
    applyQuizFontToDom(nextFont);
    useUiStore.setState({ theme: nextTheme, palette: nextPalette, quizFontSize: nextFont });
  });
}
