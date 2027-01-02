import React, { useId, useRef, useState } from 'react';
import { BookOpenCheck, Globe, ShieldCheck } from 'lucide-react';
import { MIN_PASSWORD_LEN } from '@qs/shared';
import { useAuthStore } from '@/store/useAuthStore';
import { useUiStore } from '@/store/useUiStore';
import { useBi } from '@/i18n/useBi';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { DayNightToggle } from '@/components/ui/DayNightToggle';
import {
  AuthFloatingField,
  AuthStrengthChecklist,
  AuthSubmitMorphButton,
  isSignupUsernameValid,
} from '@/components/ui/AuthFormPrimitives';

type ErrorField = 'username' | 'password' | 'confirm' | null;

export const AuthGate: React.FC = () => {
  const { bi, lang } = useBi();
  const { setLang, pushToast } = useUiStore();
  const { login, signup, savedAccounts, switchAccount, switchingAccount } = useAuthStore();

  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [submitPhase, setSubmitPhase] = useState<'idle' | 'busy' | 'ok'>('idle');
  const [err, setErr] = useState('');
  const [errField, setErrField] = useState<ErrorField>(null);
  const [shakeSeq, setShakeSeq] = useState(0);

  const errMsgId = useId();
  const userRef = useRef<HTMLInputElement | null>(null);
  const pwRef = useRef<HTMLInputElement | null>(null);
  const confirmRef = useRef<HTMLInputElement | null>(null);

  const signupReady =
    isSignupUsernameValid(username) &&
    password.length >= MIN_PASSWORD_LEN &&
    password === confirmPw;
  const loginReady = username.trim().length > 0 && password.length > 0;

  const triggerFieldError = (field: ErrorField, message: string) => {
    setErr(message);
    setErrField(field);
    setShakeSeq((s) => s + 1);
    const targetRef = field === 'username' ? userRef : field === 'confirm' ? confirmRef : pwRef;
    requestAnimationFrame(() => targetRef.current?.focus({ preventScroll: true }));
  };

  const clearErrorFor = (field: ErrorField) => {
    if (errField === field || errField === null) {
      if (err) setErr('');
      if (errField === field) setErrField(null);
    }
  };

  const switchMode = (next: 'login' | 'signup') => {
    if (next === mode) return;
    setMode(next);
    setErr('');
    setErrField(null);
    setSubmitPhase('idle');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitPhase !== 'idle') return;
    setErr('');
    setErrField(null);

    const u = username.trim();
    if (!u) {
      triggerFieldError('username', bi('请输入用户名', 'Please enter your username'));
      return;
    }
    if (mode === 'signup' && !isSignupUsernameValid(u)) {
      triggerFieldError(
        'username',
        bi('用户名需为 2-32 位字母、数字、下划线或中文（不含 @）', 'Username must be 2-32 valid chars without @'),
      );
      return;
    }
    if (!password) {
      triggerFieldError('password', bi('请输入密码', 'Please enter your password'));
      return;
    }
    if (mode === 'signup') {
      if (password.length < MIN_PASSWORD_LEN) {
        triggerFieldError('password', bi('密码至少需要 6 位', 'Password must be at least 6 characters'));
        return;
      }
      if (password !== confirmPw) {
        triggerFieldError('confirm', bi('两次输入的密码不一致', 'Passwords do not match'));
        return;
      }
    }

    setSubmitPhase('busy');
    try {
      if (mode === 'login') await login(u, password);
      else await signup(u, password);
      setSubmitPhase('ok');
      pushToast(mode === 'login' ? bi('欢迎回来', 'Welcome back') : bi('注册成功', 'Account created'), 'success');
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setSubmitPhase('idle');
      const lower = msg.toLowerCase();
      const targetField: ErrorField =
        lower.includes('用户') || lower.includes('user') || lower.includes('账号')
          ? 'username'
          : 'password';
      triggerFieldError(targetField, msg);
    }
  };

  return (
    <div className="min-h-screen bg-canvas flex flex-col justify-between px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] sm:p-8">
      <div className="max-w-5xl w-full mx-auto flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <div className="w-9 h-9 rounded-xl bg-accent text-accent-fg flex items-center justify-center shadow-sm flex-shrink-0">
            <BookOpenCheck className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-ink truncate">{bi('在线刷题平台', 'Question Bank')}</div>
            <div className="text-[11px] text-ink-muted truncate">{bi('个人题库 / 智能间隔复习 / 跨端云同步', 'Question Bank / Spaced Repetition / Cloud Sync')}</div>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          <button
            type="button"
            onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}
            className="h-8 px-2.5 rounded-lg border border-line bg-surface text-xs font-medium text-ink-muted hover:text-ink inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Globe className="w-3.5 h-3.5 flex-shrink-0" />
            {lang === 'zh' ? 'EN' : '中文'}
          </button>
          <DayNightToggle size="sm" testId="auth-day-night-toggle" />
        </div>
      </div>

      <main className="max-w-md w-full mx-auto my-8 space-y-3 anim-page-in">
        {savedAccounts.length > 0 && (
          <div className="bg-surface border border-line rounded-2xl p-4 shadow-sm space-y-2.5 anim-slide-down" data-testid="auth-saved-accounts">
            <div className="text-xs font-semibold text-ink">{bi('快速切换已保存账号', 'Quick Sign-In')}</div>
            <div className="flex flex-wrap gap-2">
              {savedAccounts.map((acc) => (
                <button
                  key={acc.id}
                  type="button"
                  disabled={switchingAccount}
                  onClick={() => void switchAccount(acc.id).catch((e) => pushToast(String(e), 'error'))}
                  className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-line bg-canvas hover:border-accent hover:bg-accent-soft/40 transition-all text-xs font-medium text-ink cursor-pointer"
                >
                  <span className="w-5 h-5 rounded-md bg-accent text-accent-fg font-semibold text-[11px] flex items-center justify-center">
                    {acc.username[0]?.toUpperCase() || '?'}
                  </span>
                  <span>{acc.username}</span>
                  <span className="text-[10px] text-ink-muted tabular-nums">{acc.questionCount}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="bg-surface border border-line rounded-2xl p-6 shadow-sm">
          {/* Sliding mode segmented tab */}
          <div className="relative grid grid-cols-2 p-1 rounded-xl bg-surface-muted mb-5">
            <span
              aria-hidden="true"
              className="absolute inset-y-1 left-1 w-[calc(50%-4px)] rounded-lg bg-surface shadow-sm transition-transform duration-300 ease-[cubic-bezier(0.34,1.35,0.64,1)]"
              style={{ transform: mode === 'signup' ? 'translateX(100%)' : 'translateX(0)' }}
            />
            <button
              type="button"
              data-testid="auth-tab-login"
              onClick={() => switchMode('login')}
              className={`relative z-10 py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                mode === 'login' ? 'text-ink' : 'text-ink-muted hover:text-ink'
              }`}
            >
              {bi('账号登录', 'Sign In')}
            </button>
            <button
              type="button"
              data-testid="auth-tab-signup"
              onClick={() => switchMode('signup')}
              className={`relative z-10 py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                mode === 'signup' ? 'text-ink' : 'text-ink-muted hover:text-ink'
              }`}
            >
              {bi('注册新账号', 'Create Account')}
            </button>
          </div>

          <form onSubmit={handleSubmit} noValidate className="space-y-3">
            <AuthFloatingField
              inputRef={userRef}
              testId="auth-username-input"
              label={bi('用户名', 'Username')}
              value={username}
              autoComplete="username"
              error={errField === 'username'}
              shakeSeq={errField === 'username' ? shakeSeq : 0}
              describedBy={err && errField === 'username' ? errMsgId : undefined}
              onChange={(v) => {
                setUsername(v);
                clearErrorFor('username');
              }}
            />

            <AuthFloatingField
              inputRef={pwRef}
              testId="auth-password-input"
              label={bi('密码', 'Password')}
              value={password}
              type="password"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              error={errField === 'password'}
              shakeSeq={errField === 'password' ? shakeSeq : 0}
              describedBy={err && errField === 'password' ? errMsgId : undefined}
              showPasswordToggle
              passwordVisible={showPw}
              onTogglePasswordVisible={() => setShowPw((v) => !v)}
              togglePasswordLabel={bi('切换密码显示', 'Toggle password visibility')}
              onChange={(v) => {
                setPassword(v);
                clearErrorFor('password');
              }}
            />

            {mode === 'signup' && (
              <div className="space-y-3 anim-fade-in">
                <AuthFloatingField
                  inputRef={confirmRef}
                  testId="auth-confirm-input"
                  label={bi('确认密码', 'Confirm Password')}
                  value={confirmPw}
                  type="password"
                  autoComplete="new-password"
                  error={errField === 'confirm'}
                  shakeSeq={errField === 'confirm' ? shakeSeq : 0}
                  describedBy={err && errField === 'confirm' ? errMsgId : undefined}
                  showPasswordToggle
                  passwordVisible={showPw}
                  onTogglePasswordVisible={() => setShowPw((v) => !v)}
                  togglePasswordLabel={bi('切换密码显示', 'Toggle password visibility')}
                  onChange={(v) => {
                    setConfirmPw(v);
                    clearErrorFor('confirm');
                  }}
                />

                <AuthStrengthChecklist
                  username={username}
                  password={password}
                  confirmPassword={confirmPw}
                  lang={lang}
                />
              </div>
            )}

            <p
              id={errMsgId}
              aria-live="polite"
              data-testid="auth-error-msg"
              className={`auth-err-msg ${err ? 'is-on' : ''}`}
            >
              {err || '\u00A0'}
            </p>

            <AuthSubmitMorphButton
              label={mode === 'login' ? bi('登录并开始学习', 'Sign In') : bi('创建账号并开始', 'Create Account')}
              phase={submitPhase}
              awake={mode === 'signup' ? signupReady : loginReady || submitPhase !== 'idle'}
              testId="auth-submit-btn"
            />
          </form>

          <div className="mt-5 pt-3.5 border-t border-line flex items-center justify-between text-[11px] text-ink-muted">
            <span className="inline-flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5 text-accent" />
              {bi('加密传输 / 本地备份保护', 'Encrypted session / Local-first backup')}
            </span>
            <a href="/admin.html" className="hover:text-ink transition-colors">
              {bi('管理后台', 'Admin')}
            </a>
          </div>
        </div>
      </main>

      <footer className="max-w-5xl w-full mx-auto text-center text-[11px] text-ink-muted">
        quiz.devy.cc.cd - Question Bank
      </footer>
    </div>
  );
};

export const ReauthModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const { bi } = useBi();
  const { user, login, logout } = useAuthStore();
  const { pushToast } = useUiStore();
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [phase, setPhase] = useState<'idle' | 'busy' | 'ok'>('idle');
  const [err, setErr] = useState('');
  const [shakeSeq, setShakeSeq] = useState(0);

  const handleReauth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user?.username || phase !== 'idle') return;
    if (!password) {
      setErr(bi('请输入登录密码', 'Please enter your password'));
      setShakeSeq((s) => s + 1);
      return;
    }
    setErr('');
    setPhase('busy');
    try {
      await login(user.username, password);
      setPhase('ok');
      setPassword('');
      pushToast(bi('身份验证已恢复，正在同步本地变更…', 'Session restored, syncing…'), 'success');
      setTimeout(() => {
        setPhase('idle');
        onClose();
      }, 420);
    } catch (error) {
      setPhase('idle');
      setErr(error instanceof Error ? error.message : String(error));
      setShakeSeq((s) => s + 1);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={bi('重新验证身份', 'Re-authenticate Session')}
      subtitle={bi('本地未同步的记录已完整保留，登录后自动继续上传。', 'Local changes are preserved safely and will sync once signed in.')}
      size="sm"
    >
      <form onSubmit={handleReauth} noValidate className="space-y-3">
        <div className="text-xs text-ink-muted">
          {bi('当前账号：', 'Account: ')}
          <span className="font-semibold text-ink">{user?.username}</span>
        </div>
        <AuthFloatingField
          autoFocus
          label={bi('输入登录密码', 'Enter password')}
          value={password}
          type="password"
          autoComplete="current-password"
          error={Boolean(err)}
          shakeSeq={shakeSeq}
          showPasswordToggle
          passwordVisible={showPw}
          onTogglePasswordVisible={() => setShowPw((v) => !v)}
          togglePasswordLabel={bi('切换密码显示', 'Toggle password visibility')}
          onChange={(v) => {
            setPassword(v);
            if (err) setErr('');
          }}
        />
        <p aria-live="polite" className={`auth-err-msg ${err ? 'is-on' : ''}`}>
          {err || '\u00A0'}
        </p>
        <AuthSubmitMorphButton
          label={bi('验证并恢复同步', 'Verify & Sync')}
          phase={phase}
          awake={password.length > 0 || phase !== 'idle'}
          testId="reauth-submit-btn"
        />
        <div className="flex justify-center pt-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              onClose();
              void logout(false);
            }}
          >
            {bi('切换其他账号', 'Switch Account')}
          </Button>
        </div>
      </form>
    </Modal>
  );
};
