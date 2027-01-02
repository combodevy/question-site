import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  BookOpen,
  FileSpreadsheet,
  LogOut,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Send,
  Shield,
  ShieldAlert,
  Users,
} from 'lucide-react';
import {
  TOKEN_STORAGE_KEY,
  authApi,
  getStoredToken,
  onSessionExpired,
  setStoredToken,
  type AuthUserSummary,
} from '@/lib/api';
import { isEditableEventTarget } from '@/lib/sidebar';
import { purgeUserLocalData } from '@/lib/localCleanup';
import { useUiStore } from '@/store/useUiStore';
import { Button } from '@/components/ui/Button';
import { ToastHost } from '@/components/ui/ToastHost';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { BackToTop } from '@/components/ui/BackToTop';
import { DayNightToggle } from '@/components/ui/DayNightToggle';
import { AppearanceModal } from '@/components/ui/AppearanceControls';
import { MobileDock, type MobileDockItem } from '@/components/layout/MobileDock';
import {
  AuthFloatingField,
  AuthSubmitMorphButton,
} from '@/components/ui/AuthFormPrimitives';
import { AdminOpsView } from './AdminOpsView';
import { AdminUsersView } from './AdminUsersView';
import { AdminBankEditorView } from './AdminBankEditorView';
import { AdminBroadcastView } from './AdminBroadcastView';
import { AdminLogsView } from './AdminLogsView';

export type AdminTab = 'ops' | 'users' | 'bank' | 'broadcast' | 'logs';

const ADMIN_SIDEBAR_KEY = 'qs_admin_sidebar_collapsed';

function readAdminSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem(ADMIN_SIDEBAR_KEY) === '1';
  } catch {
    return false;
  }
}

export const AdminApp: React.FC = () => {
  const { pushToast, bindAccountPrefs } = useUiStore();

  const [state, setState] = useState<'loading' | 'unauth' | 'forbidden' | 'ready'>('loading');
  const [user, setUser] = useState<AuthUserSummary | null>(null);
  const [tab, setTab] = useState<AdminTab>('ops');
  const [bankTargetUid, setBankTargetUid] = useState<string | undefined>(undefined);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(readAdminSidebarCollapsed);
  const [appearanceOpen, setAppearanceOpen] = useState(false);

  // Kinetic Login Form state
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [loginPhase, setLoginPhase] = useState<'idle' | 'busy' | 'ok'>('idle');
  const [loginErr, setLoginErr] = useState('');
  const [loginErrField, setLoginErrField] = useState<'username' | 'password' | null>(null);
  const [shakeSeq, setShakeSeq] = useState(0);
  const loginErrId = useId();
  const userInputRef = useRef<HTMLInputElement | null>(null);
  const pwInputRef = useRef<HTMLInputElement | null>(null);

  const sessionSeqRef = useRef(0);
  const stateRef = useRef(state);
  stateRef.current = state;

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(ADMIN_SIDEBAR_KEY, next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const checkSession = useCallback(async () => {
    const seq = ++sessionSeqRef.current;
    setState('loading');
    try {
      if (!getStoredToken()) {
        const refreshed = await authApi.refresh();
        if (seq !== sessionSeqRef.current) return;
        if (refreshed?.token) setStoredToken(refreshed.token);
      }
      const me = await authApi.me();
      if (seq !== sessionSeqRef.current) return;
      setUser(me.user);
      bindAccountPrefs(me.user.id, me.user.uiPrefs);
      setState(me.user.isAdmin ? 'ready' : 'forbidden');
    } catch {
      if (seq !== sessionSeqRef.current) return;
      setUser(null);
      setState('unauth');
    }
  }, [bindAccountPrefs]);

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  useEffect(() => {
    const unsub = onSessionExpired(() => {
      sessionSeqRef.current += 1;
      const wasReady = stateRef.current === 'ready';
      useUiStore.getState().dismissDialog();
      bindAccountPrefs(null);
      setUser(null);
      setPassword('');
      setLoginPhase('idle');
      setState('unauth');
      if (wasReady) {
        pushToast('登录状态已过期，请重新登录', 'warning');
      }
    });
    const onStorage = (ev: StorageEvent) => {
      if (ev.key !== null && ev.key !== TOKEN_STORAGE_KEY) return;
      const nextToken = ev.key === null ? getStoredToken() : ev.newValue;
      if (!nextToken) {
        sessionSeqRef.current += 1;
        useUiStore.getState().dismissDialog();
        bindAccountPrefs(null);
        setUser(null);
        setPassword('');
        setBankTargetUid(undefined);
        setLoginPhase('idle');
        setState('unauth');
        return;
      }
      void checkSession();
    };
    window.addEventListener('storage', onStorage);
    return () => {
      unsub();
      window.removeEventListener('storage', onStorage);
    };
  }, [bindAccountPrefs, checkSession, pushToast]);

  // Keyboard shortcuts: `[` collapses desktop sidebar, `1`-`5` switches admin tabs
  useEffect(() => {
    if (state !== 'ready') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableEventTarget(e.target)) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (e.key === '[') {
        e.preventDefault();
        toggleSidebar();
      } else if (e.key === '1') {
        setBankTargetUid(undefined);
        setTab('ops');
      } else if (e.key === '2') {
        setBankTargetUid(undefined);
        setTab('users');
      } else if (e.key === '3') {
        setBankTargetUid(undefined);
        setTab('bank');
      } else if (e.key === '4') {
        setBankTargetUid(undefined);
        setTab('broadcast');
      } else if (e.key === '5') {
        setBankTargetUid(undefined);
        setTab('logs');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [state, toggleSidebar]);

  const triggerLoginError = (field: 'username' | 'password', message: string) => {
    setLoginErr(message);
    setLoginErrField(field);
    setShakeSeq((s) => s + 1);
    requestAnimationFrame(() => {
      (field === 'username' ? userInputRef : pwInputRef).current?.focus({ preventScroll: true });
    });
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loginPhase !== 'idle') return;
    const u = username.trim();
    setLoginErr('');
    setLoginErrField(null);
    if (!u) {
      triggerLoginError('username', '请输入管理员用户名');
      return;
    }
    if (!password) {
      triggerLoginError('password', '请输入登录密码');
      return;
    }
    setLoginPhase('busy');
    try {
      const res = await authApi.login(u, password);
      setStoredToken(res.token);
      setLoginPhase('ok');
      setPassword('');
      await new Promise((r) => setTimeout(r, 320));
      setLoginPhase('idle');
      await checkSession();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLoginPhase('idle');
      const lower = msg.toLowerCase();
      triggerLoginError(
        lower.includes('用户') || lower.includes('user') ? 'username' : 'password',
        msg,
      );
    }
  };

  const handleLogout = async () => {
    const uid = user?.id;
    sessionSeqRef.current += 1;
    useUiStore.getState().dismissDialog();
    bindAccountPrefs(null);
    try {
      await authApi.logout(false);
    } finally {
      setStoredToken(null);
    }
    await purgeUserLocalData(uid, { includeAdminKeys: true });
    setUser(null);
    setPassword('');
    setBankTargetUid(undefined);
    setLoginPhase('idle');
    setState('unauth');
    pushToast('已退出管理控制台', 'info');
  };

  if (state === 'loading') {
    return (
      <div className="min-h-screen bg-canvas flex flex-col items-center justify-center gap-3 text-xs text-ink-muted">
        <span className="w-9 h-9 rounded-xl bg-accent-soft text-accent inline-flex items-center justify-center animate-pulse">
          <Shield className="w-4 h-4" />
        </span>
        <span>正在验证管理员身份…</span>
      </div>
    );
  }

  if (state === 'unauth' || state === 'forbidden') {
    return (
      <div className="min-h-screen bg-canvas flex flex-col justify-between px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] sm:p-8">
        <div className="max-w-5xl w-full mx-auto flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-accent text-accent-fg flex items-center justify-center shadow-sm flex-shrink-0">
              <Shield className="w-4 h-4" />
            </div>
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-sm font-semibold tracking-tight text-ink truncate">Question Bank</span>
              <span className="px-1.5 py-0.5 rounded-md bg-accent-soft text-accent text-[10px] font-semibold">
                Admin
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            <a
              href="/index.html"
              className="h-8 px-2.5 rounded-lg border border-line bg-surface text-xs font-medium text-ink-muted hover:text-ink inline-flex items-center gap-1"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              返回前台
            </a>
            <DayNightToggle size="sm" testId="admin-auth-day-night-toggle" />
          </div>
        </div>

        <main className="max-w-sm w-full mx-auto my-8 anim-page-in">
          <div className="bg-surface border border-line rounded-2xl p-6 space-y-4 shadow-sm">
            <div className="space-y-1">
              <h1 className="text-base font-semibold text-ink">管理控制台登录</h1>
              <p className="text-xs text-ink-muted">仅授权管理员可访问系统运维与资产控制面板</p>
            </div>

            {state === 'forbidden' && (
              <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-700 dark:text-amber-300 flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 flex-shrink-0 mt-0.5" />
                <span>当前账号 "{user?.username}" 没有管理员权限，请使用管理员账号登录。</span>
              </div>
            )}

            <form onSubmit={handleLogin} noValidate className="space-y-3">
              <AuthFloatingField
                inputRef={userInputRef}
                testId="admin-username-input"
                label="管理员用户名"
                value={username}
                autoComplete="username"
                error={loginErrField === 'username'}
                shakeSeq={loginErrField === 'username' ? shakeSeq : 0}
                describedBy={loginErr && loginErrField === 'username' ? loginErrId : undefined}
                onChange={(v) => {
                  setUsername(v);
                  if (loginErrField === 'username') {
                    setLoginErr('');
                    setLoginErrField(null);
                  }
                }}
              />
              <AuthFloatingField
                inputRef={pwInputRef}
                testId="admin-password-input"
                label="登录密码"
                value={password}
                type="password"
                autoComplete="current-password"
                error={loginErrField === 'password'}
                shakeSeq={loginErrField === 'password' ? shakeSeq : 0}
                describedBy={loginErr && loginErrField === 'password' ? loginErrId : undefined}
                showPasswordToggle
                passwordVisible={showPw}
                onTogglePasswordVisible={() => setShowPw((v) => !v)}
                togglePasswordLabel="切换密码显示"
                onChange={(v) => {
                  setPassword(v);
                  if (loginErrField === 'password') {
                    setLoginErr('');
                    setLoginErrField(null);
                  }
                }}
              />
              <p
                id={loginErrId}
                aria-live="polite"
                className={`auth-err-msg ${loginErr ? 'is-on' : ''}`}
              >
                {loginErr || '\u00A0'}
              </p>
              <AuthSubmitMorphButton
                label="进入控制台"
                phase={loginPhase}
                awake={(username.trim().length > 0 && password.length > 0) || loginPhase !== 'idle'}
                testId="admin-login-submit-btn"
              />
            </form>

            {state === 'forbidden' && (
              <div className="pt-2 border-t border-line flex justify-end">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => void handleLogout()}
                >
                  <LogOut className="w-3.5 h-3.5" />
                  退出当前账号
                </Button>
              </div>
            )}
          </div>
        </main>

        <footer className="max-w-5xl w-full mx-auto text-center text-[11px] text-ink-muted">
          quiz.devy.cc.cd - Admin Console
        </footer>
        <ToastHost />
        <ConfirmDialog />
      </div>
    );
  }

  const navItems: Array<{
    key: AdminTab;
    label: string;
    shortLabel: string;
    shortcut: string;
    icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  }> = [
    { key: 'ops', label: '概览与运维', shortLabel: '运维', shortcut: '1', icon: Activity },
    { key: 'users', label: '用户档案', shortLabel: '用户', shortcut: '2', icon: Users },
    { key: 'bank', label: '题库编辑', shortLabel: '题库', shortcut: '3', icon: BookOpen },
    { key: 'broadcast', label: '广播下发', shortLabel: '广播', shortcut: '4', icon: Send },
    { key: 'logs', label: '审计日志', shortLabel: '日志', shortcut: '5', icon: FileSpreadsheet },
  ];

  const mobileDockItems: MobileDockItem[] = navItems.map((item) => ({
    key: item.key,
    label: item.label,
    shortLabel: item.shortLabel,
    icon: item.icon,
  }));

  const selectAdminTab = (next: AdminTab) => {
    setBankTargetUid(undefined);
    setTab(next);
  };

  return (
    <div className="min-h-screen bg-canvas flex flex-col md:flex-row">
      {/* Desktop Collapsible Left Sidebar */}
      <aside
        data-testid="admin-desktop-sidebar"
        data-collapsed={sidebarCollapsed ? 'true' : 'false'}
        aria-label="管理控制台侧边栏"
        className={`hidden md:flex md:flex-col md:fixed md:inset-y-0 md:left-0 bg-surface border-r border-line/90 z-30 transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          sidebarCollapsed ? 'md:w-[68px]' : 'md:w-[236px]'
        }`}
      >
        {/* Brand & Collapse Header */}
        <div
          className={`h-16 border-b border-line/80 flex items-center ${
            sidebarCollapsed ? 'justify-center px-2' : 'justify-between px-4'
          }`}
        >
          {!sidebarCollapsed && (
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="w-8 h-8 rounded-xl bg-accent text-accent-fg inline-flex items-center justify-center flex-shrink-0 shadow-sm">
                <Shield className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-sm font-semibold tracking-tight text-ink truncate">
                    Question Bank
                  </span>
                </div>
                <div className="flex items-center gap-1.5 text-[11px] text-ink-muted">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                  <span className="truncate">{user?.username}</span>
                </div>
              </div>
            </div>
          )}

          <button
            type="button"
            data-testid="admin-sidebar-toggle"
            onClick={toggleSidebar}
            title={sidebarCollapsed ? '展开侧边栏 ([)' : '收起侧边栏 ([)'}
            aria-label={sidebarCollapsed ? '展开侧边栏' : '收起侧边栏'}
            className="w-8 h-8 rounded-lg text-ink-muted hover:text-ink hover:bg-surface-muted inline-flex items-center justify-center transition-colors cursor-pointer flex-shrink-0"
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="w-4 h-4" />
            ) : (
              <PanelLeftClose className="w-4 h-4" />
            )}
          </button>
        </div>

        {/* Navigation Links */}
        <nav aria-label="控制台导航" className="flex-1 p-2.5 space-y-1 overflow-y-auto custom-scroll">
          {!sidebarCollapsed && (
            <div className="px-2.5 pt-1 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-ink-muted/75">
              控制中心
            </div>
          )}
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                data-testid={`admin-nav-${item.key}`}
                aria-current={active ? 'page' : undefined}
                title={sidebarCollapsed ? `${item.label} (${item.shortcut})` : undefined}
                onClick={() => selectAdminTab(item.key)}
                className={`group relative w-full flex items-center rounded-xl text-sm font-medium transition-all cursor-pointer ${
                  sidebarCollapsed ? 'justify-center h-10 px-0' : 'justify-between px-3 py-2.5'
                } ${
                  active
                    ? 'bg-accent-soft text-accent font-semibold shadow-[inset_0_0_0_1px_rgb(var(--accent-rgb)/0.16)]'
                    : 'text-ink-muted hover:text-ink hover:bg-surface-muted/80'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon className="w-[18px] h-[18px] flex-shrink-0" strokeWidth={active ? 2.1 : 1.85} />
                  {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
                </span>
                {!sidebarCollapsed && (
                  <kbd
                    className={`text-[10px] font-mono px-1.5 py-0.5 rounded-md border transition-opacity ${
                      active
                        ? 'border-accent/25 bg-surface/80 text-accent'
                        : 'border-line bg-canvas/70 text-ink-muted/70 opacity-0 group-hover:opacity-100'
                    }`}
                  >
                    {item.shortcut}
                  </kbd>
                )}
              </button>
            );
          })}
        </nav>

        {/* Footer Controls */}
        <div
          className={`p-3 border-t border-line/80 space-y-2.5 ${
            sidebarCollapsed ? 'flex flex-col items-center' : ''
          }`}
        >
          {!sidebarCollapsed ? (
            <>
              <div className="flex items-center justify-between gap-2 px-1">
                <a
                  href="/index.html"
                  className="text-xs font-medium text-ink-muted hover:text-ink inline-flex items-center gap-1.5 transition-colors"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  返回前台
                </a>
                <DayNightToggle size="sm" testId="admin-sidebar-day-night-toggle" />
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setAppearanceOpen(true)}
                  className="flex-1 h-8 px-2.5 rounded-xl border border-line bg-canvas/70 hover:bg-surface-muted text-xs font-medium text-ink-muted hover:text-ink inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Palette className="w-3.5 h-3.5 text-accent" />
                  <span>外观配色</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  title="退出登录"
                  aria-label="退出登录"
                  className="w-8 h-8 rounded-xl border border-line bg-canvas/70 text-ink-muted hover:text-red-500 hover:border-red-500/40 inline-flex items-center justify-center transition-colors cursor-pointer flex-shrink-0"
                >
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              </div>
            </>
          ) : (
            <div className="flex flex-col items-center gap-2">
              <a
                href="/index.html"
                title="返回前台"
                aria-label="返回前台"
                className="w-9 h-9 rounded-xl border border-line text-ink-muted hover:text-ink hover:bg-surface-muted inline-flex items-center justify-center"
              >
                <ArrowLeft className="w-4 h-4" />
              </a>
              <button
                type="button"
                onClick={() => setAppearanceOpen(true)}
                title="外观与深色模式"
                aria-label="外观与深色模式"
                className="w-9 h-9 rounded-xl border border-line text-ink-muted hover:text-accent hover:bg-surface-muted inline-flex items-center justify-center cursor-pointer"
              >
                <Palette className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => void handleLogout()}
                title="退出登录"
                aria-label="退出登录"
                className="w-9 h-9 rounded-xl border border-line text-ink-muted hover:text-red-500 hover:border-red-500/40 inline-flex items-center justify-center cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      </aside>

      {/* Mobile Top Header */}
      <header className="md:hidden sticky top-0 z-30 ios-glass-bar border-b border-line/80 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <div className="px-3.5 pb-2.5 flex items-center justify-between gap-2">
          <div className="min-w-0 flex items-center gap-2">
            <span className="w-7 h-7 rounded-lg bg-accent text-accent-fg inline-flex items-center justify-center flex-shrink-0">
              <Shield className="w-3.5 h-3.5" />
            </span>
            <span className="text-sm font-semibold text-ink truncate">Admin</span>
            {user?.username && (
              <span className="text-[11px] text-ink-muted truncate max-w-[84px]">{user.username}</span>
            )}
          </div>
          <div className="flex items-center gap-1.5 flex-shrink-0">
            <a
              href="/index.html"
              className="h-7 px-2 rounded-lg border border-line bg-surface/80 text-[11px] text-ink-muted hover:text-ink inline-flex items-center gap-1 whitespace-nowrap"
            >
              <ArrowLeft className="w-3 h-3" />
              前台
            </a>
            <button
              type="button"
              onClick={() => setAppearanceOpen(true)}
              aria-label="外观与主题配色"
              className="w-7 h-7 rounded-lg border border-line bg-surface/80 text-ink-muted hover:text-accent inline-flex items-center justify-center cursor-pointer"
            >
              <Palette className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void handleLogout()}
              aria-label="退出登录"
              className="w-7 h-7 rounded-lg border border-line bg-surface/80 text-ink-muted hover:text-red-500 inline-flex items-center justify-center cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </header>

      {/* Outer sidebar-offset wrapper (NEVER mixed with responsive p-* utilities!) */}
      <div
        data-testid="admin-content-wrapper"
        className={`flex-1 min-w-0 flex flex-col transition-[padding] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          sidebarCollapsed ? 'md:pl-[68px]' : 'md:pl-[236px]'
        }`}
      >
        <main
          data-testid="admin-main-content"
          className="flex-1 w-full max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 pt-5 sm:pt-7 pb-[calc(6rem+env(safe-area-inset-bottom))] md:pb-10"
        >
          <div key={tab} className="anim-page-in">
            {tab === 'ops' && (
              <AdminOpsView
                onNavigate={(nextTab) => selectAdminTab(nextTab)}
              />
            )}
            {tab === 'users' && (
              <AdminUsersView
                onInspectBank={(uid) => {
                  setBankTargetUid(uid);
                  setTab('bank');
                }}
              />
            )}
            {tab === 'bank' && <AdminBankEditorView initialUserId={bankTargetUid} />}
            {tab === 'broadcast' && <AdminBroadcastView />}
            {tab === 'logs' && <AdminLogsView />}
          </div>
        </main>
      </div>

      {/* Floating Expanding-Capsule Mobile Bottom Dock */}
      <MobileDock
        items={mobileDockItems}
        activeKey={tab}
        onSelect={(k) => selectAdminTab(k as AdminTab)}
        ariaLabel="管理控制台底部导航"
        testId="admin-mobile-dock"
      />

      <AppearanceModal open={appearanceOpen} onClose={() => setAppearanceOpen(false)} />
      <BackToTop />
      <ToastHost />
      <ConfirmDialog />
    </div>
  );
};
