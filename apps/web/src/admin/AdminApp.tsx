import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  BookOpen,
  FileSpreadsheet,
  LogOut,
  Moon,
  Send,
  ShieldAlert,
  Sun,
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
import { resolveIsDark, useUiStore } from '@/store/useUiStore';
import { Button } from '@/components/ui/Button';
import { ToastHost } from '@/components/ui/ToastHost';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { BackToTop } from '@/components/ui/BackToTop';
import { AdminOpsView } from './AdminOpsView';
import { AdminUsersView } from './AdminUsersView';
import { AdminBankEditorView } from './AdminBankEditorView';
import { AdminBroadcastView } from './AdminBroadcastView';
import { AdminLogsView } from './AdminLogsView';

type AdminTab = 'ops' | 'users' | 'bank' | 'broadcast' | 'logs';

export const AdminApp: React.FC = () => {
  const { theme, setTheme, pushToast } = useUiStore();

  const [state, setState] = useState<'loading' | 'unauth' | 'forbidden' | 'ready'>('loading');
  const [user, setUser] = useState<AuthUserSummary | null>(null);
  const [tab, setTab] = useState<AdminTab>('ops');
  const [bankTargetUid, setBankTargetUid] = useState<string | undefined>(undefined);

  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);

  const sessionSeqRef = useRef(0);
  const stateRef = useRef(state);
  stateRef.current = state;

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
      setState(me.user.isAdmin ? 'ready' : 'forbidden');
    } catch {
      if (seq !== sessionSeqRef.current) return;
      setUser(null);
      setState('unauth');
    }
  }, []);

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  useEffect(() => {
    const unsub = onSessionExpired(() => {
      sessionSeqRef.current += 1;
      const wasReady = stateRef.current === 'ready';
      setUser(null);
      setPassword('');
      setState('unauth');
      if (wasReady) {
        pushToast('登录状态已过期，请重新登录', 'warning');
      }
    });
    const onStorage = (ev: StorageEvent) => {
      if (ev.key !== TOKEN_STORAGE_KEY) return;
      if (!ev.newValue) {
        sessionSeqRef.current += 1;
        setUser(null);
        setPassword('');
        setBankTargetUid(undefined);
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
  }, [checkSession, pushToast]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginBusy(true);
    try {
      const res = await authApi.login(username.trim(), password);
      setStoredToken(res.token);
      setPassword('');
      await checkSession();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleLogout = async () => {
    sessionSeqRef.current += 1;
    await authApi.logout(false);
    setStoredToken(null);
    setUser(null);
    setPassword('');
    setBankTargetUid(undefined);
    setState('unauth');
    pushToast('已退出管理控制台', 'info');
  };

  const isDarkActive = resolveIsDark(theme);
  const toggleDark = () => {
    setTheme(isDarkActive ? 'light' : 'dark');
  };

  if (state === 'loading') {
    return (
      <div className="min-h-screen bg-canvas flex items-center justify-center text-xs text-ink-muted">
        正在验证管理员身份…
      </div>
    );
  }

  if (state === 'unauth' || state === 'forbidden') {
    return (
      <div className="min-h-screen bg-canvas flex items-center justify-center px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))]">
        <div className="max-w-sm w-full bg-surface border border-line rounded-2xl p-6 space-y-4 shadow-sm">
          <div className="flex items-center justify-between">
            <h1 className="text-base font-semibold text-ink">管理控制台登录</h1>
            <button
              type="button"
              onClick={toggleDark}
              className="w-8 h-8 rounded-lg border border-line text-ink-muted hover:text-ink flex items-center justify-center"
            >
              {isDarkActive ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>

          {state === 'forbidden' && (
            <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-700 dark:text-amber-300 flex items-start gap-2">
              <ShieldAlert className="w-4 h-4 flex-shrink-0 mt-0.5" />
              <span>当前账号 "{user?.username}" 没有管理员权限，请使用管理员账号登录。</span>
            </div>
          )}

          <form onSubmit={handleLogin} className="space-y-3">
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="管理员用户名"
              className="w-full h-10 px-3 rounded-xl bg-canvas border border-line text-sm text-ink outline-none focus:border-accent"
            />
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="密码"
              className="w-full h-10 px-3 rounded-xl bg-canvas border border-line text-sm text-ink outline-none focus:border-accent"
            />
            <Button type="submit" variant="primary" className="w-full" loading={loginBusy}>
              登录控制台
            </Button>
          </form>

          <div className="flex items-center justify-between text-xs pt-1">
            <a href="/index.html" className="text-ink-muted hover:text-ink">
              ← 返回刷题前台
            </a>
            {state === 'forbidden' && (
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="text-ink-muted hover:text-ink inline-flex items-center gap-1"
              >
                <LogOut className="w-3.5 h-3.5" />
                退出登录
              </button>
            )}
          </div>
        </div>
        <ToastHost />
        <ConfirmDialog />
      </div>
    );
  }

  const nav: Array<{ key: AdminTab; label: string; shortLabel: string; icon: React.ReactNode }> = [
    { key: 'ops', label: '概览与运维', shortLabel: '运维', icon: <Activity className="w-4 h-4" /> },
    { key: 'users', label: '用户档案', shortLabel: '用户', icon: <Users className="w-4 h-4" /> },
    { key: 'bank', label: '题库编辑', shortLabel: '题库', icon: <BookOpen className="w-4 h-4" /> },
    { key: 'broadcast', label: '广播下发', shortLabel: '广播', icon: <Send className="w-4 h-4" /> },
    { key: 'logs', label: '审计日志', shortLabel: '日志', icon: <FileSpreadsheet className="w-4 h-4" /> },
  ];

  const selectAdminTab = (next: AdminTab) => {
    setBankTargetUid(undefined);
    setTab(next);
  };

  return (
    <div className="min-h-screen bg-canvas flex flex-col md:flex-row">
      <aside className="hidden md:flex md:w-60 md:flex-col md:fixed md:inset-y-0 bg-surface border-r border-line">
        <div className="px-5 py-5 border-b border-line">
          <div className="text-sm font-semibold text-ink">Question Site Admin</div>
          <div className="text-xs text-ink-muted mt-0.5">{user?.username}</div>
        </div>
        <nav className="flex-1 p-3 space-y-1">
          {nav.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => selectAdminTab(item.key)}
              className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                tab === item.key
                  ? 'bg-accent-soft text-accent'
                  : 'text-ink-muted hover:text-ink hover:bg-surface-muted'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
        <div className="p-3 border-t border-line flex items-center justify-between gap-2">
          <a href="/index.html" className="text-xs text-ink-muted hover:text-ink inline-flex items-center gap-1">
            <ArrowLeft className="w-3.5 h-3.5" />
            返回前台
          </a>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleLogout()}
              title="退出登录"
              aria-label="退出登录"
              className="w-8 h-8 rounded-lg border border-line text-ink-muted hover:text-red-500 hover:border-red-500/40 flex items-center justify-center"
            >
              <LogOut className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={toggleDark}
              title="切换主题"
              aria-label="切换主题"
              className="w-8 h-8 rounded-lg border border-line text-ink-muted hover:text-ink flex items-center justify-center"
            >
              {isDarkActive ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </aside>

      <header className="md:hidden sticky top-0 z-30 bg-surface/95 backdrop-blur border-b border-line pt-[calc(0.5rem+env(safe-area-inset-top))]">
        <div className="px-3 pb-2 flex items-center justify-between gap-2">
          <div className="min-w-0 flex items-center gap-2">
            <span className="text-sm font-semibold text-ink whitespace-nowrap">Admin Console</span>
            {user?.username && (
              <span className="text-[11px] text-ink-muted truncate max-w-[90px]">{user.username}</span>
            )}
          </div>
          <div className="flex items-center gap-1.5 flex-shrink-0">
            <a
              href="/index.html"
              className="h-7 px-2 rounded-lg border border-line text-[11px] text-ink-muted hover:text-ink inline-flex items-center gap-1 whitespace-nowrap"
            >
              <ArrowLeft className="w-3 h-3" />
              前台
            </a>
            <button
              type="button"
              onClick={toggleDark}
              title="切换主题"
              aria-label="切换主题"
              className="w-7 h-7 rounded-lg border border-line text-ink-muted hover:text-ink flex items-center justify-center flex-shrink-0"
            >
              {isDarkActive ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => void handleLogout()}
              title="退出登录"
              aria-label="退出登录"
              className="w-7 h-7 rounded-lg border border-line text-ink-muted hover:text-red-500 flex items-center justify-center flex-shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
        <nav
          aria-label="管理控制台导航"
          className="px-2 pb-2 grid grid-cols-5 gap-1"
        >
          {nav.map((item) => (
            <button
              key={item.key}
              type="button"
              aria-current={tab === item.key ? 'page' : undefined}
              aria-label={item.label}
              onClick={() => selectAdminTab(item.key)}
              className={`px-1 py-1.5 rounded-lg text-[11px] font-medium whitespace-nowrap flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1 transition-colors ${
                tab === item.key
                  ? 'bg-accent text-accent-fg shadow-sm'
                  : 'text-ink-muted hover:text-ink hover:bg-surface-muted'
              }`}
            >
              {item.icon}
              <span className="truncate">{item.shortLabel}</span>
            </button>
          ))}
        </nav>
      </header>

      <main className="flex-1 min-w-0 md:pl-60 p-4 pb-[calc(1.5rem+env(safe-area-inset-bottom))] sm:p-6 lg:p-8 max-w-6xl w-full mx-auto">
        <div key={tab} className="anim-page-in">
          {tab === 'ops' && <AdminOpsView />}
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

      <BackToTop compactBottom />
      <ToastHost />
      <ConfirmDialog />
    </div>
  );
};
