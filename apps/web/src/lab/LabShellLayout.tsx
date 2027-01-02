import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  ChevronsUpDown,
  FlaskConical,
  Globe,
  LayoutDashboard,
  Library,
  Moon,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Settings2,
  SlidersHorizontal,
  Sun,
} from 'lucide-react';
import { useLabAuthStore } from '@/lab/useLabAuthStore';
import { useLabSyncStore } from '@/lab/useLabSyncStore';
import { resolveIsDark, useUiStore } from '@/store/useUiStore';
import { useBi } from '@/i18n/useBi';
import { formatCompactCount, isEditableEventTarget } from '@/lib/sidebar';
import { Button } from '@/components/ui/Button';
import { BackToTop } from '@/components/ui/BackToTop';
import { AppearanceModal } from '@/components/ui/AppearanceControls';
import { LabReauthModal } from '@/lab/LabAuthGate';
import { LabAccountSwitcherModal } from '@/lab/LabAccountSwitcherModal';

export type LabNavTab = 'overview' | 'setup' | 'mistakes' | 'analytics' | 'settings';

const LAB_SIDEBAR_KEY = 'qs_lab_sidebar_collapsed';

function readInitialLabSidebar(): boolean {
  try {
    return localStorage.getItem(LAB_SIDEBAR_KEY) === '1';
  } catch {
    return false;
  }
}

interface LabShellLayoutProps {
  activeTab: LabNavTab;
  onSelectTab: (tab: LabNavTab) => void;
  focusMode?: boolean;
  riskCount?: number;
  children: React.ReactNode;
}

export const LabShellLayout: React.FC<LabShellLayoutProps> = ({
  activeTab,
  onSelectTab,
  focusMode = false,
  riskCount = 0,
  children,
}) => {
  const { bi, lang } = useBi();
  const { user, sessionExpired } = useLabAuthStore();
  const sync = useLabSyncStore();
  const { theme, palette, setLang } = useUiStore();
  const [collapsed, setCollapsed] = useState<boolean>(readInitialLabSidebar);
  const [reauthOpen, setReauthOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(LAB_SIDEBAR_KEY, next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  };

  useEffect(() => {
    if (focusMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '[' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableEventTarget(e.target)) return;
      e.preventDefault();
      toggleCollapsed();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [focusMode]);

  const hasSyncAlert = sync.status === 'error' || sessionExpired;

  const navItems: Array<{
    key: LabNavTab;
    label: string;
    shortLabel: string;
    icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
    badgeCount?: number;
    badgeTooltip?: string;
    alert?: boolean;
  }> = [
    { key: 'overview', label: bi('精练概览', 'Overview'), shortLabel: bi('概览', 'Home'), icon: LayoutDashboard },
    { key: 'setup', label: bi('练习配置', 'Practice'), shortLabel: bi('练习', 'Setup'), icon: SlidersHorizontal },
    {
      key: 'mistakes',
      label: bi('重点错题', 'Mistakes'),
      shortLabel: bi('错题', 'Mistakes'),
      icon: AlertTriangle,
      badgeCount: riskCount > 0 ? riskCount : undefined,
      badgeTooltip: riskCount > 0 ? bi(`${riskCount} 道重点错题`, `${riskCount} priority mistakes`) : undefined,
    },
    { key: 'analytics', label: bi('学习分析', 'Analytics'), shortLabel: bi('分析', 'Stats'), icon: BarChart3 },
    {
      key: 'settings',
      label: bi('设置与数据', 'Settings'),
      shortLabel: bi('设置', 'Settings'),
      icon: Settings2,
      alert: hasSyncAlert,
    },
  ];

  const isDarkActive = resolveIsDark(theme);
  const isDefaultPalette = palette === 'default';

  const collapseLabel = collapsed
    ? bi('展开侧边栏', 'Expand sidebar')
    : bi('收起侧边栏', 'Collapse sidebar');
  const collapseTitle = `${collapseLabel} ([)`;
  const langTooltip =
    lang === 'zh'
      ? '当前语言：中文（点击切换为 English）'
      : 'Language: English (click to switch to Chinese)';
  const themeTooltip = bi('外观与主题配色', 'Appearance & Color Themes');

  if (focusMode) {
    return (
      <div className="lab-theme min-h-screen bg-canvas flex flex-col">
        {sessionExpired && (
          <div className="bg-amber-500/15 border-b border-amber-500/30 px-4 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 text-xs text-amber-800 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
            <span>{bi('登录已过期，精练记录继续安全保存在本机。', 'Session expired; lab records remain safe locally.')}</span>
            <Button size="sm" variant="secondary" onClick={() => setReauthOpen(true)} className="whitespace-nowrap flex-shrink-0">
              {bi('重新登录', 'Sign In')}
            </Button>
          </div>
        )}
        <main className="flex-1 w-full max-w-5xl mx-auto px-3 sm:px-6 pt-[max(0.75rem,env(safe-area-inset-top))] pb-4 sm:py-6">{children}</main>
        <BackToTop />
        <LabReauthModal open={reauthOpen} onClose={() => setReauthOpen(false)} />
      </div>
    );
  }

  return (
    <div className="lab-theme min-h-screen bg-canvas flex flex-col md:flex-row">
      {/* Desktop Left Sidebar */}
      <aside
        data-collapsed={collapsed ? 'true' : 'false'}
        aria-label={bi('精练侧边导航栏', 'Focused Lab navigation')}
        className={`hidden md:flex md:flex-col md:fixed md:inset-y-0 bg-surface border-r border-line/90 z-30 transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          collapsed ? 'md:w-[68px]' : 'md:w-[200px] lg:w-[244px]'
        }`}
      >
        <div
          className={`flex ${
            collapsed
              ? 'flex-col items-center gap-2 py-3 px-2 border-b border-line/70'
              : 'items-center justify-between gap-1.5 px-3 py-3 border-b border-line/70'
          }`}
        >
          <button
            type="button"
            data-testid="lab-sidebar-account-btn"
            onClick={() => setSwitcherOpen(true)}
            title={bi('切换账号', 'Switch account')}
            aria-label={bi('切换账号', 'Switch account')}
            className={`sidebar-focus group flex items-center gap-2.5 min-w-0 rounded-[10px] p-1.5 hover:bg-[#F3F4F6] dark:hover:bg-surface-muted transition-[background-color,color] duration-[120ms] cursor-pointer ${
              collapsed ? 'justify-center w-10 h-10 p-0' : 'flex-1 text-left'
            }`}
          >
            <div className="w-8 h-8 rounded-lg bg-accent text-accent-fg flex items-center justify-center shadow-sm flex-shrink-0 font-semibold text-sm transition-transform duration-[120ms] group-hover:scale-[1.03]">
              <FlaskConical className="w-4 h-4" strokeWidth={1.75} />
            </div>
            {!collapsed && (
              <>
                <div className="min-w-0 flex-1">
                  <div className="text-[14px] font-semibold text-ink truncate leading-tight" data-testid="lab-sidebar-username">
                    {user?.username || '—'}
                  </div>
                  <div className="text-[11px] text-accent font-medium truncate mt-0.5 inline-flex items-center gap-1.5">
                    <span>{bi('精练模式', 'Focused Lab')}</span>
                    <span className="px-1 py-0 rounded bg-surface-muted border border-line text-[9px] font-medium text-ink-muted leading-3.5">
                      Beta
                    </span>
                  </div>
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
            data-testid="lab-sidebar-collapse-btn"
            onClick={toggleCollapsed}
            title={collapseTitle}
            aria-label={collapseLabel}
            aria-expanded={!collapsed}
            className="sidebar-focus w-8 h-8 rounded-[10px] text-[#6B7280] dark:text-[#94A3B8] hover:text-ink hover:bg-[#F3F4F6] dark:hover:bg-surface-muted flex items-center justify-center transition-[background-color,color] duration-[120ms] flex-shrink-0 cursor-pointer"
          >
            {collapsed ? (
              <PanelLeftOpen className="w-5 h-5" strokeWidth={1.75} />
            ) : (
              <PanelLeftClose className="w-5 h-5" strokeWidth={1.75} />
            )}
          </button>
        </div>

        <nav
          aria-label={bi('精练学习', 'Practice')}
          className={`flex-1 overflow-y-auto custom-scroll ${collapsed ? 'px-2 pt-3 pb-3' : 'px-3 pt-0 pb-3'}`}
        >
          {!collapsed && (
            <div className="mt-5 mb-2 px-3 text-[12px] font-medium tracking-[0.02em] text-[#6B7280] dark:text-[#94A3B8]">
              {bi('精练学习', 'Practice')}
            </div>
          )}
          <div className="space-y-1">
            {navItems.map((item) => {
              const active = activeTab === item.key;
              const Icon = item.icon;
              const formattedBadge = item.badgeCount ? formatCompactCount(item.badgeCount) : '';
              const collapsedTitle = item.badgeTooltip
                ? `${item.label} (${item.badgeTooltip})`
                : item.label;
              return (
                <button
                  key={item.key}
                  type="button"
                  data-testid={`lab-nav-${item.key}`}
                  aria-current={active ? 'page' : undefined}
                  title={collapsed ? collapsedTitle : undefined}
                  aria-label={collapsed ? collapsedTitle : undefined}
                  onClick={() => onSelectTab(item.key)}
                  className={`sidebar-focus group relative w-full h-10 flex items-center ${
                    collapsed ? 'justify-center px-0' : 'justify-between px-3'
                  } rounded-[10px] text-[14px] font-medium transition-[background-color,color,transform] duration-[120ms] ease-out cursor-pointer active:scale-[0.985] ${
                    active
                      ? 'bg-accent-soft text-accent'
                      : 'text-ink/80 hover:text-ink hover:bg-surface-muted'
                  }`}
                >
                  <span className={`flex items-center min-w-0 ${collapsed ? '' : 'gap-3'}`}>
                    <Icon
                      className={`w-5 h-5 flex-shrink-0 transition-colors duration-[120ms] ${
                        active ? 'text-accent' : 'text-ink-muted group-hover:text-ink'
                      }`}
                      strokeWidth={1.75}
                    />
                    {!collapsed && <span className="truncate">{item.label}</span>}
                  </span>
                  {formattedBadge && !collapsed && (
                    <span
                      title={item.badgeTooltip}
                      className="px-1.5 py-0.5 rounded-md bg-accent-soft text-accent text-[12px] font-medium tabular-nums whitespace-nowrap flex-shrink-0"
                    >
                      {formattedBadge}
                    </span>
                  )}
                  {formattedBadge && collapsed && (
                    <span
                      aria-hidden="true"
                      className="absolute top-2 right-2 w-2 h-2 rounded-full bg-accent ring-2 ring-surface"
                    />
                  )}
                  {item.alert && !collapsed && (
                    <span
                      title={sessionExpired ? bi('登录已过期', 'Session expired') : bi('同步失败', 'Sync failed')}
                      className="px-1.5 py-0.5 rounded-md bg-red-500/12 text-red-700 dark:text-red-400 text-[11px] font-medium whitespace-nowrap flex-shrink-0"
                    >
                      {sessionExpired ? bi('已过期', 'Expired') : bi('同步失败', 'Error')}
                    </span>
                  )}
                  {item.alert && collapsed && (
                    <span
                      aria-hidden="true"
                      className="absolute top-2 right-2 w-2 h-2 rounded-full bg-red-600 dark:bg-red-400 ring-2 ring-surface"
                    />
                  )}
                </button>
              );
            })}
          </div>
        </nav>

        <div className={`mt-auto flex-shrink-0 ${collapsed ? 'px-2 pb-3 pt-2' : 'px-3 pb-3 pt-2'} space-y-2`}>
          <div className="space-y-1">
            {!collapsed && (
              <div className="mt-2 mb-2 px-3 text-[12px] font-medium tracking-[0.02em] text-[#6B7280] dark:text-[#94A3B8]">
                {bi('切换入口', 'Switch Mode')}
              </div>
            )}
            <a
              href="/#library"
              title={collapsed ? bi('管理共享题库', 'Manage Shared Bank') : undefined}
              aria-label={collapsed ? bi('管理共享题库', 'Manage Shared Bank') : undefined}
              className={`sidebar-focus group w-full h-10 flex items-center ${
                collapsed ? 'justify-center px-0' : 'gap-3 px-3'
              } rounded-[10px] text-[14px] font-medium text-[#374151] dark:text-[#CBD5E1] hover:text-ink hover:bg-[#F3F4F6] dark:hover:bg-surface-muted transition-[background-color,color,transform] duration-[120ms] ease-out cursor-pointer active:scale-[0.985]`}
            >
              <Library
                className="w-5 h-5 flex-shrink-0 text-[#6B7280] dark:text-[#94A3B8] group-hover:text-ink transition-colors duration-[120ms]"
                strokeWidth={1.75}
              />
              {!collapsed && <span className="truncate">{bi('管理共享题库', 'Shared Bank')}</span>}
            </a>
            <a
              href="/"
              data-testid="back-to-classic-link"
              title={collapsed ? bi('返回经典版', 'Classic Mode') : undefined}
              aria-label={collapsed ? bi('返回经典版', 'Classic Mode') : undefined}
              className={`sidebar-focus group w-full h-10 flex items-center ${
                collapsed ? 'justify-center px-0' : 'justify-between px-3'
              } rounded-[10px] text-[14px] font-medium transition-[background-color,border-color,color,transform] duration-[120ms] ease-out cursor-pointer active:scale-[0.985] ${
                isDefaultPalette
                  ? 'bg-teal-600/10 border border-teal-600/25 text-teal-800 dark:bg-teal-400/15 dark:border-teal-400/30 dark:text-teal-300 hover:bg-teal-600/15 hover:border-teal-600/40 dark:hover:bg-teal-400/20'
                  : 'bg-accent-soft/75 border border-accent/25 text-accent hover:bg-accent-soft hover:border-accent/40'
              }`}
            >
              <span className={`flex items-center min-w-0 ${collapsed ? '' : 'gap-2.5'}`}>
                <ArrowLeft
                  className={`w-5 h-5 flex-shrink-0 transition-transform duration-[120ms] group-hover:-translate-x-0.5 ${
                    isDefaultPalette ? 'text-teal-700 dark:text-teal-300' : 'text-accent'
                  }`}
                  strokeWidth={1.9}
                />
                {!collapsed && <span className="truncate">{bi('返回经典版', 'Classic Mode')}</span>}
              </span>
            </a>
          </div>

          <div className="pt-2 border-t border-line/70">
            {collapsed ? (
              <div className="flex flex-col items-center gap-1.5">
                <button
                  type="button"
                  title={langTooltip}
                  aria-label={langTooltip}
                  onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}
                  className="sidebar-focus w-10 h-9 rounded-[10px] text-ink-muted hover:text-ink hover:bg-surface-muted inline-flex items-center justify-center transition-[background-color,color] duration-[120ms] cursor-pointer"
                >
                  <Globe className="w-5 h-5" strokeWidth={1.75} />
                </button>
                <button
                  type="button"
                  data-testid="lab-sidebar-theme-btn"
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
                  data-testid="lab-sidebar-theme-btn"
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

      {/* Mobile Top Header */}
      <header className="md:hidden sticky top-0 z-30 bg-surface/90 backdrop-blur-md border-b border-line px-3 sm:px-4 pt-[calc(0.5rem+env(safe-area-inset-top))] pb-2 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setSwitcherOpen(true)}
          title={bi('切换账号', 'Switch account')}
          aria-label={bi('切换账号', 'Switch account')}
          className="sidebar-focus flex items-center gap-2 min-w-0 rounded-lg px-1.5 py-1 hover:bg-[#F3F4F6] dark:hover:bg-surface-muted transition-colors cursor-pointer"
        >
          <div className="w-7 h-7 rounded-lg bg-accent text-accent-fg flex items-center justify-center font-semibold text-xs flex-shrink-0">
            <FlaskConical className="w-3.5 h-3.5" strokeWidth={1.75} />
          </div>
          <span className="text-sm font-semibold text-ink truncate max-w-[110px] sm:max-w-[180px]">{user?.username || '—'}</span>
          <ChevronsUpDown className="w-3.5 h-3.5 text-[#6B7280] dark:text-[#94A3B8] flex-shrink-0" strokeWidth={1.75} />
        </button>
        <div className="flex items-center gap-1.5 flex-shrink-0">
          <a
            href="/"
            className={`sidebar-focus h-8 px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap ${
              isDefaultPalette
                ? 'border-teal-600/30 bg-teal-600/10 text-teal-800 dark:border-teal-400/35 dark:bg-teal-400/15 dark:text-teal-300'
                : 'border-accent/25 bg-accent-soft text-accent'
            }`}
          >
            <ArrowLeft className="w-3.5 h-3.5" strokeWidth={1.9} />
            {bi('经典版', 'Classic')}
          </a>
          <button
            type="button"
            onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}
            title={langTooltip}
            aria-label={langTooltip}
            className="sidebar-focus h-8 px-2 rounded-lg border border-line text-xs font-medium text-ink-muted hover:text-ink inline-flex items-center justify-center gap-0.5"
          >
            <span className={lang === 'zh' ? 'text-ink font-semibold' : ''}>中</span>
            <span aria-hidden="true" className="text-line">/</span>
            <span className={lang === 'en' ? 'text-ink font-semibold' : ''}>EN</span>
          </button>
          <button
            type="button"
            data-testid="lab-mobile-theme-btn"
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

      {/* Main Workspace */}
      <div
        className={`flex-1 flex flex-col min-w-0 pb-[calc(4.75rem+env(safe-area-inset-bottom))] md:pb-8 transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          collapsed ? 'md:pl-[68px]' : 'md:pl-[200px] lg:pl-[244px]'
        }`}
      >
        {sessionExpired && (
          <div className="bg-amber-500/15 border-b border-amber-500/30 px-4 sm:px-6 py-2.5 text-xs text-amber-800 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
            <span>
              {bi(
                `登录凭证已过期。本地未同步的 ${sync.pendingCount} 条科学精练记录已安全保留。`,
                `Session expired. ${sync.pendingCount} local lab mutations remain safe in IndexedDB.`,
              )}
            </span>
            <Button size="sm" variant="primary" onClick={() => setReauthOpen(true)}>
              {bi('重新登录并同步', 'Re-authenticate')}
            </Button>
          </div>
        )}

        <main className="flex-1 w-full max-w-6xl mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-7">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Dock */}
      <nav
        aria-label={bi('底部导航', 'Bottom navigation')}
        className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-surface/95 backdrop-blur border-t border-line shadow-[0_-2px_10px_rgba(0,0,0,0.06)] grid grid-cols-5 px-1 pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))]"
      >
        {navItems.map((item) => {
          const active = activeTab === item.key;
          const Icon = item.icon;
          const mobileBadge = item.badgeCount ? formatCompactCount(item.badgeCount) : null;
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
              <span className="relative inline-flex">
                <Icon className="w-5 h-5" strokeWidth={active ? 2 : 1.75} />
                {item.alert && (
                  <span
                    aria-hidden="true"
                    className="absolute -top-0.5 -right-1 w-2 h-2 rounded-full bg-red-600 dark:bg-red-400 ring-2 ring-surface"
                  />
                )}
                {!item.alert && mobileBadge && (
                  <span
                    aria-hidden="true"
                    className="absolute -top-1.5 -right-2.5 px-1 min-w-[16px] h-4 rounded-full bg-accent text-accent-fg text-[9px] font-semibold tabular-nums inline-flex items-center justify-center leading-none ring-1 ring-surface"
                  >
                    {mobileBadge}
                  </span>
                )}
              </span>
              <span className="mt-0.5 truncate max-w-full px-0.5">{item.shortLabel}</span>
            </button>
          );
        })}
      </nav>

      <BackToTop />
      <AppearanceModal open={appearanceOpen} onClose={() => setAppearanceOpen(false)} isLabContext />
      <LabAccountSwitcherModal open={switcherOpen} onClose={() => setSwitcherOpen(false)} />
      <LabReauthModal open={reauthOpen} onClose={() => setReauthOpen(false)} />
    </div>
  );
};
