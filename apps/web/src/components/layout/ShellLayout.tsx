import React, { useEffect, useState } from 'react';
import {
  BarChart3,
  BookOpenCheck,
  ChevronDown,
  ChevronsUpDown,
  FileText,
  FlaskConical,
  Globe,
  LayoutDashboard,
  Library,
  Moon,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Shield,
  SlidersHorizontal,
  Sun,
  Target,
  UserCircle2,
} from 'lucide-react';
import { useAuthStore } from '@/store/useAuthStore';
import { useSyncStore } from '@/store/useSyncStore';
import { resolveIsDark, useUiStore } from '@/store/useUiStore';
import { useBi } from '@/i18n/useBi';
import {
  formatCompactCount,
  isEditableEventTarget,
  markLabNewBadgeClicked,
} from '@/lib/sidebar';
import { ReauthModal } from '@/features/auth/AuthGate';
import { Button } from '@/components/ui/Button';
import { BackToTop } from '@/components/ui/BackToTop';
import { RollingNumber } from '@/components/ui/RollingNumber';
import { AppearanceModal } from '@/components/ui/AppearanceControls';
import { AccountSwitcherModal } from '@/components/layout/AccountSwitcherModal';

export type NavTab = 'dashboard' | 'setup' | 'library' | 'analytics' | 'english' | 'profile';

const EXP_SECTION_STORAGE_KEY = 'qs_sidebar_exp_collapsed';

function readExpSectionCollapsed(): boolean {
  try {
    return localStorage.getItem(EXP_SECTION_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

interface ShellLayoutProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  focusMode?: boolean;
  wideMode?: boolean;
  totalQuestions?: number;
  dueCount?: number;
  todayAttempts?: number;
  todayEnglishAttempts?: number;
  pendingWrongCount?: number;
  children: React.ReactNode;
}

interface NavBadgeConfig {
  count?: number;
  text?: string;
  tone: 'neutral' | 'accent' | 'danger';
  tooltip: string;
}

interface SidebarNavItem {
  key: NavTab | 'science_lab';
  label: string;
  shortLabel?: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  href?: string;
  testId?: string;
  badge?: NavBadgeConfig;
  tagText?: string;
  onLinkClick?: () => void;
}

export const ShellLayout: React.FC<ShellLayoutProps> = ({
  activeTab,
  onSelectTab,
  focusMode = false,
  wideMode = false,
  totalQuestions = 0,
  dueCount = 0,
  todayAttempts = 0,
  todayEnglishAttempts = 0,
  children,
}) => {
  const { bi, lang } = useBi();
  const { user, sessionExpired } = useAuthStore();
  const sync = useSyncStore();
  const {
    theme,
    setLang,
    sidebarCollapsed,
    toggleSidebarCollapsed,
    dailyGoal,
  } = useUiStore();
  const [reauthOpen, setReauthOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [expCollapsed, setExpCollapsed] = useState<boolean>(readExpSectionCollapsed);

  const toggleExpCollapsed = () => {
    setExpCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(EXP_SECTION_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  };

  // Keyboard shortcut `[` to collapse/expand desktop sidebar
  useEffect(() => {
    if (focusMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '[' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableEventTarget(e.target)) return;
      e.preventDefault();
      toggleSidebarCollapsed();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [focusMode, toggleSidebarCollapsed]);

  const handleLabLinkClick = () => {
    markLabNewBadgeClicked();
  };

  const hasSyncAlert = sync.status === 'error' || sessionExpired;
  const syncAlertTooltip = sessionExpired
    ? bi('登录已过期，点击重新登录', 'Session expired, click to sign in')
    : bi('同步失败，点击查看详情', 'Sync failed, click to inspect');

  const coreNavItems: SidebarNavItem[] = [
    {
      key: 'dashboard',
      label: bi('概览', 'Overview'),
      shortLabel: bi('概览', 'Home'),
      icon: LayoutDashboard,
    },
    {
      key: 'library',
      label: bi('题库管理', 'Library'),
      shortLabel: bi('题库', 'Bank'),
      icon: Library,
      badge:
        totalQuestions > 0
          ? {
              count: totalQuestions,
              tone: 'neutral',
              tooltip: bi(`共 ${totalQuestions} 道题目`, `${totalQuestions} questions in bank`),
            }
          : undefined,
    },
    {
      key: 'setup',
      label: bi('练习配置', 'Practice'),
      shortLabel: bi('练习', 'Practice'),
      icon: SlidersHorizontal,
      badge:
        dueCount > 0
          ? {
              text: bi(`待复习 ${formatCompactCount(dueCount)}`, `Due ${formatCompactCount(dueCount)}`),
              tone: 'accent',
              tooltip: bi(`${dueCount} 道题已到复习时间（按间隔复习计划到期）`, `${dueCount} questions due for spaced repetition`),
            }
          : undefined,
    },
    {
      key: 'analytics',
      label: bi('学习分析', 'Analytics'),
      shortLabel: bi('分析', 'Stats'),
      icon: BarChart3,
    },
  ];

  const experimentalNavItems: SidebarNavItem[] = [
    {
      key: 'science_lab',
      label: bi('科学精练', 'Science Lab'),
      icon: FlaskConical,
      href: '/lab.html',
      testId: 'enter-science-lab-link',
      onLinkClick: handleLabLinkClick,
    },
    {
      key: 'english',
      label: bi('英语真题', 'English'),
      shortLabel: bi('真题', 'English'),
      icon: FileText,
    },
  ];

  const accountItem: SidebarNavItem = {
    key: 'profile',
    label: bi('账户与同步', 'Account & Sync'),
    shortLabel: bi('我的', 'Account'),
    icon: UserCircle2,
    badge: hasSyncAlert
      ? {
          text: sessionExpired ? bi('已过期', 'Expired') : bi('同步失败', 'Error'),
          tone: 'danger',
          tooltip: syncAlertTooltip,
        }
      : undefined,
  };

  const mobileNavItems: Array<{
    key: NavTab;
    shortLabel: string;
    label: string;
    icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
    alert?: boolean;
  }> = [
    { key: 'dashboard', shortLabel: bi('概览', 'Home'), label: bi('概览', 'Overview'), icon: LayoutDashboard },
    { key: 'library', shortLabel: bi('题库', 'Bank'), label: bi('题库管理', 'Library'), icon: Library },
    { key: 'setup', shortLabel: bi('练习', 'Practice'), label: bi('练习配置', 'Practice'), icon: SlidersHorizontal },
    { key: 'analytics', shortLabel: bi('分析', 'Stats'), label: bi('学习分析', 'Analytics'), icon: BarChart3 },
    { key: 'profile', shortLabel: bi('我的', 'Account'), label: bi('账户与同步', 'Account & Sync'), icon: UserCircle2, alert: hasSyncAlert },
  ];

  const isDarkActive = resolveIsDark(theme);

  const todayTotal = todayAttempts + todayEnglishAttempts;
  const hasGoal = dailyGoal > 0;
  const progressPct = hasGoal ? Math.min(100, Math.round((todayTotal / dailyGoal) * 100)) : 0;
  const goalReached = hasGoal && todayTotal >= dailyGoal;
  const progressScopeCaption =
    todayEnglishAttempts > 0
      ? bi(`题库 ${todayAttempts} + 真题 ${todayEnglishAttempts}`, `Bank ${todayAttempts} + Eng ${todayEnglishAttempts}`)
      : null;
  const progressTooltip = hasGoal
    ? todayEnglishAttempts > 0
      ? bi(
          `今日进度 ${todayTotal} / ${dailyGoal}（题库 ${todayAttempts} 题，英语真题交卷 ${todayEnglishAttempts} 题），点击前往练习`,
          `Today ${todayTotal} / ${dailyGoal} (Bank ${todayAttempts}, English ${todayEnglishAttempts}). Click to practice.`,
        )
      : bi(
          `今日进度 ${todayTotal} / ${dailyGoal} 题，点击前往练习`,
          `Today ${todayTotal} / ${dailyGoal} questions. Click to practice.`,
        )
    : todayEnglishAttempts > 0
      ? bi(
          `今日已练 ${todayTotal} 题（题库 ${todayAttempts} 题，英语真题交卷 ${todayEnglishAttempts} 题），点击前往练习`,
          `${todayTotal} practiced today (Bank ${todayAttempts}, English ${todayEnglishAttempts}). Click to practice.`,
        )
      : bi(
          `今日已练 ${todayTotal} 题，点击前往练习`,
          `${todayTotal} practiced today. Click to practice.`,
        );

  if (focusMode) {
    return (
      <div className="min-h-screen bg-canvas flex flex-col">
        {sessionExpired && (
          <div className="bg-amber-500/15 border-b border-amber-500/30 px-4 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 text-xs text-amber-800 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
            <span>{bi('登录已过期，答卷继续安全保存在本机，随时可重新登录同步。', 'Session expired; your answers remain safe locally.')}</span>
            <Button size="sm" variant="secondary" onClick={() => setReauthOpen(true)} className="whitespace-nowrap flex-shrink-0">
              {bi('重新登录', 'Sign In')}
            </Button>
          </div>
        )}
        <main className="flex-1 w-full max-w-5xl mx-auto px-3 sm:px-6 pt-[max(0.75rem,env(safe-area-inset-top))] pb-4 sm:py-6">{children}</main>
        <BackToTop />
        <ReauthModal open={reauthOpen} onClose={() => setReauthOpen(false)} />
      </div>
    );
  }

  const renderBadge = (badge: NavBadgeConfig | undefined, collapsed: boolean) => {
    if (!badge) return null;
    const formatted = badge.text ?? (badge.count !== undefined ? formatCompactCount(badge.count) : '');
    if (!formatted) return null;

    if (collapsed) {
      if (badge.tone === 'neutral') return null;
      return (
        <span
          aria-hidden="true"
          className={`absolute top-2 right-2 w-2 h-2 rounded-full ring-2 ring-surface ${
            badge.tone === 'danger' ? 'bg-red-600 dark:bg-red-400' : 'bg-accent'
          }`}
        />
      );
    }

    if (badge.tone === 'neutral') {
      return (
        <span
          title={badge.tooltip}
          className="text-[12px] font-medium text-[#52525B] dark:text-[#94A3B8] tabular-nums text-right flex-shrink-0"
        >
          {formatted}
        </span>
      );
    }

    if (badge.tone === 'accent') {
      return (
        <span
          title={badge.tooltip}
          className="px-1.5 py-0.5 rounded-md bg-accent-soft text-accent text-[12px] font-medium tabular-nums whitespace-nowrap flex-shrink-0"
        >
          {formatted}
        </span>
      );
    }

    return (
      <span
        title={badge.tooltip}
        className="px-1.5 py-0.5 rounded-md bg-red-500/12 text-red-700 dark:text-red-400 text-[11px] font-medium whitespace-nowrap flex-shrink-0"
      >
        {formatted}
      </span>
    );
  };

  const renderNavItem = (item: SidebarNavItem) => {
    const active = item.key !== 'science_lab' && activeTab === item.key;
    const Icon = item.icon;
    const collapsedTooltip = item.badge
      ? `${item.label} (${item.badge.tooltip})`
      : item.tagText
        ? `${item.label} (${item.tagText})`
        : item.label;

    const baseClasses = `sidebar-focus group relative w-full h-10 flex items-center ${
      sidebarCollapsed ? 'justify-center px-0' : 'justify-between px-3'
    } rounded-[10px] text-[14px] font-medium transition-[background-color,color,transform] duration-[120ms] ease-out cursor-pointer active:scale-[0.985] ${
      active
        ? 'bg-accent-soft text-accent'
        : 'text-ink/80 hover:text-ink hover:bg-surface-muted'
    }`;

    const iconClass = `w-5 h-5 flex-shrink-0 transition-colors duration-[120ms] ${
      active
        ? 'text-accent'
        : 'text-ink-muted group-hover:text-ink'
    }`;

    const inner = (
      <>
        <span className={`flex items-center min-w-0 ${sidebarCollapsed ? '' : 'gap-3'}`}>
          <Icon className={iconClass} strokeWidth={1.75} />
          {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
        </span>
        {renderBadge(item.badge, sidebarCollapsed)}
        {!item.badge && item.tagText && !sidebarCollapsed && (
          <span
            data-testid="lab-new-mode-badge"
            className="px-1.5 py-0.5 rounded-md bg-accent-soft text-accent text-[11px] font-medium whitespace-nowrap flex-shrink-0"
          >
            {item.tagText}
          </span>
        )}
        {!item.badge && item.tagText && sidebarCollapsed && (
          <span
            aria-hidden="true"
            className="absolute top-2 right-2 w-1.5 h-1.5 rounded-full bg-accent ring-2 ring-surface"
          />
        )}
      </>
    );

    if (item.href) {
      return (
        <a
          key={item.key}
          href={item.href}
          data-testid={item.testId}
          title={sidebarCollapsed ? collapsedTooltip : undefined}
          aria-label={sidebarCollapsed ? collapsedTooltip : undefined}
          onClick={item.onLinkClick}
          className={baseClasses}
        >
          {inner}
        </a>
      );
    }

    return (
      <button
        key={item.key}
        type="button"
        data-testid={`nav-item-${item.key}`}
        aria-current={active ? 'page' : undefined}
        title={sidebarCollapsed ? collapsedTooltip : undefined}
        aria-label={sidebarCollapsed ? collapsedTooltip : undefined}
        onClick={() => onSelectTab(item.key as NavTab)}
        className={baseClasses}
      >
        {inner}
      </button>
    );
  };

  const collapseLabel = sidebarCollapsed
    ? bi('展开侧边栏', 'Expand sidebar')
    : bi('收起侧边栏', 'Collapse sidebar');
  const collapseTitle = `${collapseLabel} ([)`;

  const langTooltip =
    lang === 'zh'
      ? '当前语言：中文（点击切换为 English）'
      : 'Language: English (click to switch to Chinese)';
  const themeTooltip = bi('外观与主题配色', 'Appearance & Color Themes');

  const ringRadius = 8;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - progressPct / 100);

  return (
    <div
      className={`bg-canvas flex flex-col md:flex-row ${
        wideMode
          ? 'h-[100dvh] overflow-hidden md:h-auto md:min-h-screen md:overflow-visible'
          : 'min-h-screen'
      }`}
    >
      {/* Desktop Left Navigation Rail */}
      <aside
        data-collapsed={sidebarCollapsed ? 'true' : 'false'}
        aria-label={bi('侧边导航栏', 'Sidebar navigation')}
        className={`hidden md:flex md:flex-col md:fixed md:inset-y-0 bg-surface border-r border-line/90 z-30 transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          sidebarCollapsed ? 'md:w-[68px]' : 'md:w-[200px] lg:w-[244px]'
        }`}
      >
        {/* User Profile Header & Collapse Control */}
        <div
          className={`flex ${
            sidebarCollapsed
              ? 'flex-col items-center gap-2 py-3 px-2 border-b border-line/70'
              : 'items-center justify-between gap-1.5 px-3 py-3 border-b border-line/70'
          }`}
        >
          <button
            type="button"
            data-testid="sidebar-account-btn"
            onClick={() => setSwitcherOpen(true)}
            title={bi('切换账号', 'Switch account')}
            aria-label={bi('切换账号', 'Switch account')}
            className={`sidebar-focus group flex items-center gap-2.5 min-w-0 rounded-[10px] p-1.5 hover:bg-[#F3F4F6] dark:hover:bg-surface-muted transition-[background-color,color] duration-[120ms] cursor-pointer ${
              sidebarCollapsed ? 'justify-center w-10 h-10 p-0' : 'flex-1 text-left'
            }`}
          >
            <div className="w-8 h-8 rounded-lg bg-accent text-accent-fg flex items-center justify-center shadow-sm flex-shrink-0 font-semibold text-sm transition-transform duration-[120ms] group-hover:scale-[1.03]">
              {user?.username ? user.username[0].toUpperCase() : <BookOpenCheck className="w-4 h-4" strokeWidth={1.75} />}
            </div>
            {!sidebarCollapsed && (
              <>
                <div className="min-w-0 flex-1">
                  <div className="text-[14px] font-semibold text-ink truncate leading-tight" data-testid="sidebar-username">
                    {user?.username || '—'}
                  </div>
                  {user?.isAdmin && (
                    <div className="text-[11px] text-accent font-medium truncate mt-0.5">
                      {bi('管理员', 'Admin')}
                    </div>
                  )}
                </div>
                <span
                  title={bi('切换账号', 'Switch account')}
                  className="inline-flex items-center justify-center flex-shrink-0 text-[#6B7280] dark:text-[#94A3B8] group-hover:text-ink transition-colors duration-[120ms]"
                >
                  <ChevronsUpDown className="w-4 h-4" strokeWidth={1.75} />
                </span>
              </>
            )}
          </button>
          <button
            type="button"
            data-testid="sidebar-collapse-btn"
            onClick={toggleSidebarCollapsed}
            title={collapseTitle}
            aria-label={collapseLabel}
            aria-expanded={!sidebarCollapsed}
            className="sidebar-focus w-8 h-8 rounded-[10px] text-[#6B7280] dark:text-[#94A3B8] hover:text-ink hover:bg-[#F3F4F6] dark:hover:bg-surface-muted flex items-center justify-center transition-[background-color,color] duration-[120ms] flex-shrink-0 cursor-pointer"
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="w-5 h-5" strokeWidth={1.75} />
            ) : (
              <PanelLeftClose className="w-5 h-5" strokeWidth={1.75} />
            )}
          </button>
        </div>

        {/* Main Navigation (Core Study Space + Collapsible Experimental Section) */}
        <nav
          aria-label={bi('学习空间', 'Study Space')}
          className={`flex-1 overflow-y-auto custom-scroll ${sidebarCollapsed ? 'px-2 pt-3 pb-3' : 'px-3 pt-0 pb-3'}`}
        >
          {!sidebarCollapsed && (
            <div className="mt-5 mb-2 px-3 text-[12px] font-medium tracking-[0.02em] text-ink-muted">
              {bi('学习空间', 'Study Space')}
            </div>
          )}
          <div className="space-y-1">{coreNavItems.map(renderNavItem)}</div>

          {/* Experimental Features Group */}
          {sidebarCollapsed ? (
            <div className="mt-3 pt-3 border-t border-line/70 space-y-1">
              {experimentalNavItems.map((item) =>
                renderNavItem({
                  ...item,
                  tagText: bi('实验功能', 'Beta'),
                }),
              )}
            </div>
          ) : (
            <div className="mt-5 pt-4 border-t border-line/70" data-testid="sidebar-exp-section">
              <button
                type="button"
                data-testid="sidebar-exp-toggle"
                aria-expanded={!expCollapsed}
                onClick={toggleExpCollapsed}
                className="sidebar-focus w-full mb-1.5 px-3 py-1 rounded-lg flex items-center justify-between gap-2 text-[12px] font-medium text-ink-muted hover:text-ink hover:bg-surface-muted/60 transition-colors cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <span className="truncate">{bi('实验功能', 'Experimental')}</span>
                  <span className="px-1.5 py-0.2 rounded bg-surface-muted border border-line text-[10px] font-medium text-ink-muted leading-4">
                    Beta
                  </span>
                </span>
                <span className="inline-flex items-center gap-1.5 flex-shrink-0">
                  {expCollapsed && activeTab === 'english' && (
                    <span
                      aria-hidden="true"
                      className="w-1.5 h-1.5 rounded-full bg-accent"
                    />
                  )}
                  <ChevronDown
                    className={`w-3.5 h-3.5 transition-transform duration-150 ${
                      expCollapsed ? '-rotate-90' : ''
                    }`}
                  />
                </span>
              </button>
              {!expCollapsed && (
                <div className="space-y-1 opacity-90">
                  {experimentalNavItems.map(renderNavItem)}
                </div>
              )}
            </div>
          )}
        </nav>

        {/* Bottom Pinned Area: Daily Progress Card + Account + Utility Controls */}
        <div className={`mt-auto flex-shrink-0 ${sidebarCollapsed ? 'px-2 pb-3 pt-2' : 'px-3 pb-3 pt-2'} space-y-2`}>
          {/* Daily Progress Mini Card */}
          {sidebarCollapsed ? (
            <button
              type="button"
              data-testid="sidebar-daily-progress"
              onClick={() => onSelectTab('setup')}
              title={progressTooltip}
              aria-label={progressTooltip}
              className="sidebar-focus w-10 h-10 mx-auto rounded-[10px] bg-canvas hover:bg-[#F3F4F6] dark:hover:bg-surface-muted border border-line/80 flex items-center justify-center transition-[background-color,border-color] duration-[120ms] cursor-pointer"
            >
              {hasGoal ? (
                <svg className="w-5 h-5 -rotate-90" viewBox="0 0 20 20" aria-hidden="true">
                  <circle
                    cx="10"
                    cy="10"
                    r={ringRadius}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    className="text-line"
                  />
                  <circle
                    cx="10"
                    cy="10"
                    r={ringRadius}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeDasharray={ringCircumference}
                    strokeDashoffset={ringOffset}
                    className="text-accent transition-[stroke-dashoffset] duration-300 ease-out"
                  />
                </svg>
              ) : (
                <Target className="w-5 h-5 text-[#6B7280] dark:text-[#94A3B8]" strokeWidth={1.75} />
              )}
            </button>
          ) : (
            <button
              type="button"
              data-testid="sidebar-daily-progress"
              onClick={() => onSelectTab('setup')}
              title={progressTooltip}
              aria-label={progressTooltip}
              className="sidebar-focus group w-full rounded-[10px] bg-canvas hover:bg-[#F3F4F6] dark:hover:bg-surface-muted border border-line/80 px-3 py-2.5 text-left transition-[background-color,border-color,transform] duration-[120ms] ease-out cursor-pointer active:scale-[0.985]"
            >
              <div className="flex items-center justify-between gap-2 text-[12px] font-medium">
                <span className="text-[#52525B] dark:text-[#94A3B8] group-hover:text-ink transition-colors duration-[120ms]">
                  {hasGoal ? bi('今日进度', 'Today Progress') : bi('今日已练', 'Practiced Today')}
                </span>
                <span className={`tabular-nums inline-flex items-baseline gap-0.5 ${goalReached ? 'text-accent' : 'text-ink'}`}>
                  {hasGoal ? (
                    <>
                      <RollingNumber value={todayTotal} />
                      <span>/</span>
                      <RollingNumber value={dailyGoal} />
                    </>
                  ) : (
                    <>
                      <RollingNumber value={todayTotal} />
                      <span>{bi('题', 'Qs')}</span>
                    </>
                  )}
                </span>
              </div>
              {hasGoal && (
                <div
                  className="mt-1.5 h-1.5 w-full rounded-full bg-surface-muted overflow-hidden"
                  role="progressbar"
                  aria-valuenow={todayTotal}
                  aria-valuemin={0}
                  aria-valuemax={dailyGoal}
                >
                  <div
                    className="h-full rounded-full bg-accent transition-[width] duration-300 ease-out"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              )}
              {progressScopeCaption && (
                <div className="mt-1 text-[11px] text-ink-muted truncate tabular-nums">
                  {progressScopeCaption}
                </div>
              )}
            </button>
          )}

          {/* Account & Sync (pinned at bottom, no extra group header) */}
          <div className="space-y-1 pt-1">
            {renderNavItem(accountItem)}
            {user?.isAdmin && (
              <a
                href="/admin.html"
                title={sidebarCollapsed ? bi('管理控制台', 'Admin Console') : undefined}
                aria-label={sidebarCollapsed ? bi('管理控制台', 'Admin Console') : undefined}
                className={`sidebar-focus group w-full h-10 flex items-center ${
                  sidebarCollapsed ? 'justify-center px-0' : 'gap-3 px-3'
                } rounded-[10px] text-[14px] font-medium text-[#374151] dark:text-[#CBD5E1] hover:text-ink hover:bg-[#F3F4F6] dark:hover:bg-surface-muted transition-[background-color,color,transform] duration-[120ms] ease-out cursor-pointer active:scale-[0.985]`}
              >
                <Shield
                  className="w-5 h-5 flex-shrink-0 text-[#6B7280] dark:text-[#94A3B8] group-hover:text-ink transition-colors duration-[120ms]"
                  strokeWidth={1.75}
                />
                {!sidebarCollapsed && <span className="truncate">{bi('管理控制台', 'Admin Console')}</span>}
              </a>
            )}
          </div>

          {/* Bottom Utility Controls: Language & Dark Mode separated cleanly */}
          <div className="pt-2 border-t border-line/70">
            {sidebarCollapsed ? (
              <div className="flex flex-col items-center gap-1.5">
                <button
                  type="button"
                  data-testid="sidebar-lang-btn"
                  title={langTooltip}
                  aria-label={langTooltip}
                  onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}
                  className="sidebar-focus w-10 h-9 rounded-[10px] text-[#6B7280] dark:text-[#94A3B8] hover:text-ink hover:bg-[#F3F4F6] dark:hover:bg-surface-muted inline-flex items-center justify-center transition-[background-color,color] duration-[120ms] cursor-pointer"
                >
                  <Globe className="w-5 h-5" strokeWidth={1.75} />
                </button>
                <button
                  type="button"
                  data-testid="sidebar-theme-btn"
                  onClick={() => setAppearanceOpen(true)}
                  title={themeTooltip}
                  aria-label={themeTooltip}
                  className="sidebar-focus relative w-10 h-9 rounded-[10px] text-ink-muted hover:text-ink hover:bg-surface-muted inline-flex items-center justify-center transition-[background-color,color] duration-[120ms] cursor-pointer"
                >
                  <Palette className="w-5 h-5" strokeWidth={1.75} />
                  <span
                    aria-hidden="true"
                    className="absolute top-1.5 right-2 w-2 h-2 rounded-full bg-accent ring-2 ring-surface"
                  />
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="sidebar-lang-btn"
                  title={langTooltip}
                  aria-label={langTooltip}
                  onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}
                  className="sidebar-focus flex-1 h-9 px-2.5 rounded-[10px] text-[13px] font-medium text-ink-muted hover:text-ink hover:bg-surface-muted inline-flex items-center justify-center gap-2 transition-[background-color,color] duration-[120ms] cursor-pointer"
                >
                  <Globe className="w-4 h-4 flex-shrink-0" strokeWidth={1.75} />
                  <span className="inline-flex items-center gap-1">
                    <span className={lang === 'zh' ? 'text-ink font-semibold' : 'text-ink-muted'}>
                      中
                    </span>
                    <span aria-hidden="true" className="text-line">/</span>
                    <span className={lang === 'en' ? 'text-ink font-semibold' : 'text-ink-muted'}>
                      EN
                    </span>
                  </span>
                </button>
                <span aria-hidden="true" className="w-px h-4 bg-line flex-shrink-0" />
                <button
                  type="button"
                  data-testid="sidebar-theme-btn"
                  onClick={() => setAppearanceOpen(true)}
                  title={themeTooltip}
                  aria-label={themeTooltip}
                  className="sidebar-focus relative w-9 h-9 rounded-[10px] text-ink-muted hover:text-ink hover:bg-surface-muted inline-flex items-center justify-center transition-[background-color,color] duration-[120ms] cursor-pointer flex-shrink-0"
                >
                  {isDarkActive ? (
                    <Moon className="w-4 h-4" strokeWidth={1.8} />
                  ) : (
                    <Sun className="w-4 h-4" strokeWidth={1.8} />
                  )}
                  <span
                    aria-hidden="true"
                    className="absolute bottom-1.5 right-1.5 w-2 h-2 rounded-full bg-accent ring-[1.5px] ring-surface"
                  />
                </button>
              </div>
            )}
          </div>
        </div>
      </aside>

      {/* Mobile Top Header (hidden in immersive wideMode exam on phones for maximum reading space) */}
      {!wideMode && (
      <header className="md:hidden sticky top-0 z-30 bg-surface/90 backdrop-blur-md border-b border-line px-3 sm:px-4 pt-[calc(0.5rem+env(safe-area-inset-top))] pb-2 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setSwitcherOpen(true)}
          className="sidebar-focus flex items-center gap-2 min-w-0 rounded-lg px-1.5 py-1 hover:bg-surface-muted transition-colors cursor-pointer"
          title={bi('切换账号', 'Switch account')}
          aria-label={bi('切换账号', 'Switch account')}
        >
          <div className="w-7 h-7 rounded-lg bg-accent text-accent-fg flex items-center justify-center font-semibold text-xs flex-shrink-0">
            {user?.username ? user.username[0].toUpperCase() : <BookOpenCheck className="w-4 h-4" strokeWidth={1.75} />}
          </div>
          <span className="text-sm font-semibold text-ink truncate max-w-[165px] sm:max-w-[220px]">{user?.username || '—'}</span>
          <ChevronsUpDown className="w-3.5 h-3.5 text-ink-muted flex-shrink-0" strokeWidth={1.75} />
        </button>
        <div className="flex items-center gap-1.5 flex-shrink-0">
          <button
            type="button"
            onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}
            title={langTooltip}
            aria-label={langTooltip}
            className="sidebar-focus h-8 px-2 rounded-lg border border-line text-xs font-medium text-ink-muted hover:text-ink inline-flex items-center justify-center gap-0.5 cursor-pointer"
          >
            <span className={lang === 'zh' ? 'text-ink font-semibold' : ''}>中</span>
            <span aria-hidden="true" className="text-line">/</span>
            <span className={lang === 'en' ? 'text-ink font-semibold' : ''}>EN</span>
          </button>
          <button
            type="button"
            data-testid="mobile-theme-btn"
            onClick={() => setAppearanceOpen(true)}
            className="sidebar-focus relative w-8 h-8 rounded-lg border border-line text-ink-muted hover:text-ink flex items-center justify-center cursor-pointer"
            title={themeTooltip}
            aria-label={themeTooltip}
          >
            <Palette className="w-4 h-4" strokeWidth={1.75} />
            <span
              aria-hidden="true"
              className="absolute bottom-1 right-1 w-2 h-2 rounded-full bg-accent ring-[1.5px] ring-surface"
            />
          </button>
        </div>
      </header>
      )}

      {/* Main Content Area */}
      <div
        className={`flex-1 min-h-0 flex flex-col min-w-0 ${
          wideMode
            ? 'overflow-hidden md:overflow-visible pb-0'
            : 'pb-[calc(4.75rem+env(safe-area-inset-bottom))] md:pb-8'
        } transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          sidebarCollapsed ? 'md:pl-[68px]' : 'md:pl-[200px] lg:pl-[244px]'
        }`}
      >
        {sessionExpired && (
          <div className="flex-shrink-0 bg-amber-500/15 border-b border-amber-500/30 px-4 sm:px-6 py-2.5 text-xs text-amber-800 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
            <span>
              {bi(
                `登录凭证已过期。本地未同步的 ${sync.pendingCount} 条改动已安全保留，不会丢失。`,
                `Session expired. ${sync.pendingCount} local changes remain safe in IndexedDB.`,
              )}
            </span>
            <Button size="sm" variant="primary" onClick={() => setReauthOpen(true)} className="whitespace-nowrap flex-shrink-0">
              {bi('重新登录并同步', 'Re-authenticate')}
            </Button>
          </div>
        )}

        <main
          className={`flex-1 w-full mx-auto ${
            wideMode
              ? 'min-h-0 flex flex-col max-w-[1440px] px-2 sm:px-4 md:px-5 pt-[max(0.375rem,env(safe-area-inset-top))] pb-1.5 sm:py-2.5 md:py-3'
              : 'max-w-6xl px-3 sm:px-6 lg:px-8 py-4 sm:py-7'
          }`}
        >
          {children}
        </main>
      </div>

      {/* Mobile Bottom Dock (5 classic native tabs; hidden during immersive mobile English exam) */}
      {!wideMode && (
      <nav
        aria-label={bi('底部导航', 'Bottom navigation')}
        className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-surface/95 backdrop-blur border-t border-line shadow-[0_-2px_10px_rgba(0,0,0,0.06)] grid grid-cols-5 px-1 pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))]"
      >
        {mobileNavItems.map((item) => {
          const active = activeTab === item.key;
          const Icon = item.icon;
          return (
            <button
              key={item.key}
              type="button"
              aria-current={active ? 'page' : undefined}
              aria-label={item.label}
              onClick={() => onSelectTab(item.key)}
              className={`sidebar-focus relative flex flex-col items-center justify-center py-1.5 rounded-lg text-[10px] font-medium transition-transform duration-[120ms] active:scale-95 ${
                active ? 'text-accent font-semibold' : 'text-[#6B7280] dark:text-[#94A3B8]'
              }`}
            >
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 w-5 h-0.5 rounded-full bg-accent"
                />
              )}
              <Icon className="w-5 h-5" strokeWidth={active ? 2 : 1.75} />
              <span className="mt-0.5 truncate max-w-full px-0.5">{item.shortLabel}</span>
              {item.alert && (
                <span
                  aria-hidden="true"
                  className="absolute top-1.5 right-3 w-2 h-2 rounded-full bg-red-600 dark:bg-red-400"
                />
              )}
            </button>
          );
        })}
      </nav>
      )}

      {!wideMode && <BackToTop />}
      <AppearanceModal open={appearanceOpen} onClose={() => setAppearanceOpen(false)} />
      <AccountSwitcherModal open={switcherOpen} onClose={() => setSwitcherOpen(false)} />
      <ReauthModal open={reauthOpen} onClose={() => setReauthOpen(false)} />
    </div>
  );
};
