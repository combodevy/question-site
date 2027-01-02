import React from 'react';
import { resolveIsDark, useUiStore } from '@/store/useUiStore';
import { useBi } from '@/i18n/useBi';

export interface DayNightToggleProps {
  size?: 'sm' | 'md';
  testId?: string;
  className?: string;
}

/**
 * Tactile Day-Sky / Starry-Night dark mode switch (inspired by Lucian UX #447).
 * - Silently follows system preference by default when `theme === 'system'`.
 * - Clicking explicitly persists 'light' or 'dark' locally AND syncs to the user's cloud account.
 */
export const DayNightToggle: React.FC<DayNightToggleProps> = ({
  size = 'md',
  testId = 'day-night-toggle',
  className = '',
}) => {
  const { bi } = useBi();
  const { theme, systemDark, setTheme } = useUiStore();
  const isDark = resolveIsDark(theme, systemDark);

  const handleToggle = () => {
    setTheme(isDark ? 'light' : 'dark');
  };

  return (
    <button
      type="button"
      role="switch"
      aria-checked={isDark}
      aria-label={isDark ? bi('切换至浅色模式', 'Switch to light mode') : bi('切换至深色模式', 'Switch to dark mode')}
      title={isDark ? bi('当前：深色模式（点击切换浅色）', 'Dark mode (click for light)') : bi('当前：浅色模式（点击切换深色）', 'Light mode (click for dark)')}
      data-testid={testId}
      data-size={size}
      onClick={handleToggle}
      className={`dn-toggle ${size === 'sm' ? 'dn-toggle-sm' : 'dn-toggle-md'} ${className}`}
    >
      <span className="dn-sky" aria-hidden="true" />
      <span className="dn-night" aria-hidden="true" />
      <svg className="dn-stars" viewBox="0 0 90 58" aria-hidden="true">
        <path d="M14 9Q14 14 19 14Q14 14 14 19Q14 14 9 14Q14 14 14 9Z" />
        <path d="M42 6Q42 10 46 10Q42 10 42 14Q42 10 38 10Q42 10 42 6Z" />
        <path d="M28 31Q28 35 32 35Q28 35 28 39Q28 35 24 35Q28 35 28 31Z" />
        <path d="M60 23Q60 26 63 26Q60 26 60 29Q60 26 57 26Q60 26 60 23Z" />
        <circle cx="7" cy="31" r="1.3" />
        <circle cx="50" cy="42" r="1.1" />
        <circle cx="68" cy="10" r="1.3" />
        <circle cx="36" cy="51" r="1" />
        <circle cx="76" cy="38" r="1" />
      </svg>
      <span className="dn-halo" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <svg className="dn-clouds" viewBox="0 0 136 68" aria-hidden="true">
        <g fill="#CFE7FF">
          <circle cx="34" cy="46" r="18" />
          <circle cx="58" cy="36" r="20" />
          <circle cx="86" cy="40" r="18" />
          <circle cx="110" cy="28" r="21" />
          <circle cx="132" cy="40" r="18" />
        </g>
        <g fill="#FFFFFF">
          <circle cx="22" cy="60" r="16" />
          <circle cx="46" cy="52" r="18" />
          <circle cx="74" cy="56" r="18" />
          <circle cx="98" cy="46" r="19" />
          <circle cx="124" cy="54" r="19" />
        </g>
      </svg>
      <span className="dn-thumb" aria-hidden="true">
        <svg viewBox="0 0 62 62">
          <circle cx="22" cy="24" r="6.5" />
          <circle cx="40" cy="38" r="8" />
          <circle cx="39" cy="18" r="3.6" />
        </svg>
      </span>
    </button>
  );
};
