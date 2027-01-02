import React, { useId, useState } from 'react';
import { MIN_PASSWORD_LEN, UsernameSchema } from '@qs/shared';

export interface AuthFloatingFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: 'text' | 'password';
  autoComplete?: string;
  autoFocus?: boolean;
  spellCheck?: boolean;
  error?: boolean;
  shakeSeq?: number;
  describedBy?: string;
  inputRef?: React.Ref<HTMLInputElement>;
  testId?: string;
  showPasswordToggle?: boolean;
  passwordVisible?: boolean;
  onTogglePasswordVisible?: () => void;
  togglePasswordLabel?: string;
}

/**
 * Kinetic floating-label input with spring label lift, bottom error sweep,
 * horizontal validation shake, and animated eyelid/eyelash SVG password toggle.
 */
export const AuthFloatingField: React.FC<AuthFloatingFieldProps> = ({
  label,
  value,
  onChange,
  type = 'text',
  autoComplete,
  autoFocus = false,
  spellCheck = false,
  error = false,
  shakeSeq = 0,
  describedBy,
  inputRef,
  testId,
  showPasswordToggle = false,
  passwordVisible = false,
  onTogglePasswordVisible,
  togglePasswordLabel = 'Toggle password visibility',
}) => {
  const inputId = useId();
  const [focused, setFocused] = useState(false);
  const isUp = focused || value.length > 0;
  const resolvedType = showPasswordToggle ? (passwordVisible ? 'text' : 'password') : type;

  return (
    <div
      key={shakeSeq > 0 ? `shake-${shakeSeq}` : 'steady'}
      className={`auth-field ${showPasswordToggle ? 'auth-field-pw' : ''} ${focused ? 'is-f' : ''} ${
        isUp ? 'is-up' : ''
      } ${error ? 'is-err' : ''} ${error && shakeSeq > 0 ? 'is-shake' : ''}`}
    >
      <input
        ref={inputRef}
        id={inputId}
        type={resolvedType}
        value={value}
        autoComplete={autoComplete}
        autoFocus={autoFocus}
        spellCheck={spellCheck}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={describedBy}
        data-testid={testId}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(e) => onChange(e.target.value)}
        className="auth-field-in"
      />
      <label htmlFor={inputId} className="auth-field-label">
        {label}
      </label>

      {showPasswordToggle && onTogglePasswordVisible && (
        <button
          type="button"
          className="auth-eye-btn"
          aria-label={togglePasswordLabel}
          aria-pressed={passwordVisible}
          data-testid={testId ? `${testId}-eye` : 'auth-password-eye'}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onTogglePasswordVisible}
        >
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <g className="lid">
              <path d="M2 10s3-5.2 8-5.2S18 10 18 10s-3 5.2-8 5.2S2 10 2 10z" />
              <circle cx="10" cy="10" r="2.4" />
            </g>
            <g className="lash">
              <path d="M3 10.4c2 2.4 4.4 3.4 7 3.4s5-1 7-3.4M6 13l-1 1.6M10 14v1.8M14 13l1 1.6" />
            </g>
          </svg>
        </button>
      )}
    </div>
  );
};

export interface PasswordStrengthInfo {
  level: 0 | 1 | 2 | 3 | 4;
  labelZh: string;
  labelEn: string;
}

/**
 * Evaluates password strength strictly aligned with the existing backend rule (min 6 chars),
 * providing a smooth 4-tier visual meter without adding extra restrictions.
 */
export function evaluateAuthPasswordStrength(pw: string): PasswordStrengthInfo {
  if (!pw) return { level: 0, labelZh: '', labelEn: '' };
  if (pw.length < MIN_PASSWORD_LEN) {
    return { level: 1, labelZh: '不足 6 位', labelEn: 'Too short' };
  }
  let classes = 0;
  if (/[a-z]/.test(pw)) classes += 1;
  if (/[A-Z]/.test(pw)) classes += 1;
  if (/\d/.test(pw)) classes += 1;
  if (/[^a-zA-Z0-9]/.test(pw)) classes += 1;

  if (classes <= 1 || pw.length < 8) {
    return { level: 2, labelZh: '中等', labelEn: 'Fair' };
  }
  if (classes >= 3 && pw.length >= 10) {
    return { level: 4, labelZh: '很强', labelEn: 'Very strong' };
  }
  return { level: 3, labelZh: '较强', labelEn: 'Strong' };
}

export function isSignupUsernameValid(raw: string): boolean {
  return UsernameSchema.safeParse(raw).success;
}

export interface AuthStrengthChecklistProps {
  username: string;
  password: string;
  confirmPassword: string;
  lang: 'zh' | 'en';
}

/**
 * Animated 4-segment password strength meter + SVG ring/check rule checklist
 * matching the platform's existing signup criteria (2-32 valid username, >= 6 char password, match).
 */
export const AuthStrengthChecklist: React.FC<AuthStrengthChecklistProps> = ({
  username,
  password,
  confirmPassword,
  lang,
}) => {
  const strength = evaluateAuthPasswordStrength(password);
  const rules = [
    {
      key: 'username',
      ok: isSignupUsernameValid(username),
      label: lang === 'en' ? 'Valid username (2-32 chars, no @)' : '用户名 2-32 位（字母、数字、下划线或中文）',
    },
    {
      key: 'length',
      ok: password.length >= MIN_PASSWORD_LEN,
      label: lang === 'en' ? `At least ${MIN_PASSWORD_LEN} characters` : `密码至少 ${MIN_PASSWORD_LEN} 位字符`,
    },
    {
      key: 'match',
      ok: password.length >= MIN_PASSWORD_LEN && password === confirmPassword,
      label: lang === 'en' ? 'Passwords match' : '两次输入的密码一致',
    },
  ];

  const levelLabel = lang === 'en' ? strength.labelEn : strength.labelZh;

  return (
    <div className="auth-strength-wrap" data-lv={strength.level} data-testid="auth-strength-meter">
      <div className="auth-st-row">
        <div
          className="auth-st-bars"
          role="meter"
          aria-label={lang === 'en' ? 'Password strength' : '密码强度'}
          aria-valuemin={0}
          aria-valuemax={4}
          aria-valuenow={strength.level}
          aria-valuetext={levelLabel}
        >
          {[0, 1, 2, 3].map((idx) => (
            <i key={idx} className={idx < strength.level ? 'is-on' : ''} />
          ))}
        </div>
        <em>{levelLabel}</em>
      </div>

      <ul className="auth-rules" data-testid="auth-signup-rules">
        {rules.map((r) => (
          <li key={r.key} className={r.ok ? 'is-ok' : ''} data-rule={r.key} data-ok={r.ok ? 'true' : 'false'}>
            <svg viewBox="0 0 18 18" aria-hidden="true">
              <circle cx="9" cy="9" r="8" />
              <path d="M5.6 9.3l2.3 2.3 4.6-4.8" />
            </svg>
            <span>{r.label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
};

export interface AuthSubmitMorphButtonProps {
  label: string;
  phase: 'idle' | 'busy' | 'ok';
  awake?: boolean;
  testId?: string;
}

/**
 * Primary auth submit button that awakens with spring bounce when signup rules are satisfied,
 * collapses into a 48x48 circular spinner while submitting, and draws a green checkmark on success.
 */
export const AuthSubmitMorphButton: React.FC<AuthSubmitMorphButtonProps> = ({
  label,
  phase,
  awake = true,
  testId = 'auth-submit-btn',
}) => {
  const isBusy = phase === 'busy';
  const isOk = phase === 'ok';

  return (
    <div className="flex justify-center pt-1">
      <button
        type="submit"
        data-testid={testId}
        data-phase={phase}
        data-awake={awake ? 'true' : 'false'}
        aria-busy={isBusy ? 'true' : undefined}
        aria-disabled={!awake && phase === 'idle' ? 'true' : undefined}
        className={`auth-go-btn ${awake ? 'is-awake' : ''} ${isBusy ? 'is-busy' : ''} ${
          isOk ? 'is-ok' : ''
        }`}
      >
        <span>{label}</span>
        <i aria-hidden="true" />
        <svg viewBox="0 0 22 22" aria-hidden="true">
          <path d="M5.5 11.5l4 4L17 7.5" />
        </svg>
      </button>
    </div>
  );
};
