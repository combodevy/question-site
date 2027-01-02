import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DayNightToggle } from '@/components/ui/DayNightToggle';
import {
  evaluateAuthPasswordStrength,
  isSignupUsernameValid,
} from '@/components/ui/AuthFormPrimitives';
import { AuthGate } from '@/features/auth/AuthGate';
import { useUiStore } from '@/store/useUiStore';
import { useAuthStore } from '@/store/useAuthStore';
import { authApi } from '@/lib/api';

beforeAll(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

function setNativeInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('DayNightToggle silent system default & cloud preference sync', () => {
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
    useUiStore.getState().bindAccountPrefs(null);
    useUiStore.setState({ theme: 'system', systemDark: false, palette: 'default', quizFontSize: 'base' });
  });

  afterEach(() => {
    while (roots.length) roots.pop()?.unmount();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('follows system preference silently by default, toggles light/dark locally, and syncs to cloud', async () => {
    vi.useFakeTimers();
    const updateSpy = vi.spyOn(authApi, 'updatePreferences').mockResolvedValue({
      ok: true,
      uiPrefs: { theme: 'dark', palette: 'default', quizFontSize: 'base', updatedAt: 1000 },
    });

    // Fresh user starts in 'system' mode; reflects systemDark=true automatically
    useUiStore.setState({ theme: 'system', systemDark: true });
    useUiStore.getState().bindAccountPrefs('u-dn-1', {});

    const view = mount(<DayNightToggle />);
    const btn = view.container.querySelector('[data-testid="day-night-toggle"]') as HTMLButtonElement;
    expect(btn.getAttribute('aria-checked')).toBe('true');

    // Click -> explicitly switches to light and syncs to cloud
    act(() => {
      btn.click();
    });
    expect(useUiStore.getState().theme).toBe('light');
    expect(localStorage.getItem('qs_theme')).toBe('light');
    expect(btn.getAttribute('aria-checked')).toBe('false');

    await vi.advanceTimersByTimeAsync(350);
    expect(updateSpy).toHaveBeenCalledWith(
      { theme: 'light', palette: 'default', quizFontSize: 'base' },
      'u-dn-1',
    );

    // Click again -> dark and syncs to cloud
    act(() => {
      btn.click();
    });
    expect(useUiStore.getState().theme).toBe('dark');
    expect(btn.getAttribute('aria-checked')).toBe('true');
    await vi.advanceTimersByTimeAsync(350);
    expect(updateSpy).toHaveBeenLastCalledWith(
      { theme: 'dark', palette: 'default', quizFontSize: 'base' },
      'u-dn-1',
    );
  });

  it('syncs pre-login dark mode choice to cloud once user finishes signing up', async () => {
    vi.useFakeTimers();
    const updateSpy = vi.spyOn(authApi, 'updatePreferences').mockResolvedValue({
      ok: true,
      uiPrefs: { theme: 'dark', palette: 'default', quizFontSize: 'base', updatedAt: 2000 },
    });

    // User toggles dark mode on AuthGate before signing up
    useUiStore.getState().setTheme('dark');
    expect(useUiStore.getState().theme).toBe('dark');

    // Brand-new account binds with empty serverPrefs -> preserves & syncs dark mode to cloud
    useUiStore.getState().bindAccountPrefs('u-new-signup', {});
    await vi.advanceTimersByTimeAsync(350);
    expect(updateSpy).toHaveBeenCalledWith(
      { theme: 'dark', palette: 'default', quizFontSize: 'base' },
      'u-new-signup',
    );
  });
});

describe('Kinetic AuthGate login/signup interactions (preserving current 6-char password rules)', () => {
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
    useUiStore.setState({ theme: 'light', systemDark: false, palette: 'default', quizFontSize: 'base' });
    useAuthStore.setState({ savedAccounts: [], switchingAccount: false });
  });

  afterEach(() => {
    while (roots.length) roots.pop()?.unmount();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('keeps existing 6-char password strength evaluation and username validation rules', () => {
    expect(evaluateAuthPasswordStrength('').level).toBe(0);
    expect(evaluateAuthPasswordStrength('12345').level).toBe(1);
    expect(evaluateAuthPasswordStrength('123456').level).toBe(2);
    expect(evaluateAuthPasswordStrength('Abcd1234').level).toBe(3);
    expect(evaluateAuthPasswordStrength('Abcd1234!@#').level).toBe(4);
    expect(isSignupUsernameValid('alice_01')).toBe(true);
    expect(isSignupUsernameValid('a')).toBe(false);
    expect(isSignupUsernameValid('bad@name')).toBe(false);
  });

  it('supports eyelid password toggle, error shake validation, and awakens signup with a 6-char password', async () => {
    const signupMock = vi.fn().mockResolvedValue(undefined);
    useAuthStore.setState({ signup: signupMock });

    const view = mount(<AuthGate />);
    const pwInput = view.container.querySelector('[data-testid="auth-password-input"]') as HTMLInputElement;
    const eyeBtn = view.container.querySelector('[data-testid="auth-password-input-eye"]') as HTMLButtonElement;

    // Eyelid toggle flips password visibility
    expect(pwInput.type).toBe('password');
    expect(eyeBtn.getAttribute('aria-pressed')).toBe('false');
    act(() => {
      eyeBtn.click();
    });
    expect(pwInput.type).toBe('text');
    expect(eyeBtn.getAttribute('aria-pressed')).toBe('true');

    // Empty login submit triggers inline error message
    const form = view.container.querySelector('form') as HTMLFormElement;
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    const errEl = view.container.querySelector('[data-testid="auth-error-msg"]');
    expect(errEl?.classList.contains('is-on')).toBe(true);

    // Switch to signup tab
    const signupTab = view.container.querySelector('[data-testid="auth-tab-signup"]') as HTMLButtonElement;
    act(() => {
      signupTab.click();
    });

    const userInput = view.container.querySelector('[data-testid="auth-username-input"]') as HTMLInputElement;
    const confirmInput = view.container.querySelector('[data-testid="auth-confirm-input"]') as HTMLInputElement;
    const submitBtn = view.container.querySelector('[data-testid="auth-submit-btn"]') as HTMLButtonElement;
    expect(submitBtn.getAttribute('data-awake')).toBe('false');

    // Fill valid username + simple 6-char password (must satisfy current rules without demanding symbols!)
    act(() => {
      setNativeInputValue(userInput, 'study_user');
      setNativeInputValue(pwInput, '123456');
      setNativeInputValue(confirmInput, '123456');
    });

    expect(submitBtn.getAttribute('data-awake')).toBe('true');
    const ruleItems = Array.from(view.container.querySelectorAll('[data-testid="auth-signup-rules"] li'));
    expect(ruleItems).toHaveLength(3);
    expect(ruleItems.every((li) => li.getAttribute('data-ok') === 'true')).toBe(true);

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(signupMock).toHaveBeenCalledWith('study_user', '123456');
    expect(submitBtn.getAttribute('data-phase')).toBe('ok');
  });
});
