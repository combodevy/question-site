import React, { useState } from 'react';

export interface MobileDockItem {
  key: string;
  shortLabel: string;
  label: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  alert?: boolean;
  badge?: string | null;
}

export interface MobileDockProps {
  items: MobileDockItem[];
  activeKey: string;
  onSelect: (key: string) => void;
  ariaLabel: string;
  testId?: string;
}

const ACTIVE_BASIS_PCT = 34;

/**
 * Original theme-adaptive floating expanding-capsule mobile bottom dock.
 * - Uses deterministic slot geometry (active slot expands to 34%, inactive slots share the
 *   remaining 66%) so the gliding accent capsule translates purely on the GPU compositor
 *   without layout thrash or ResizeObserver flicker.
 * - Choreographed motion: active icon leads with a crisp spring pop, neighbors gently yield
 *   with a slight 18ms stagger, and the label smoothly reveals inside the expanding capsule.
 * - Fully adapts to all 10 Light & Dark color palettes via semantic CSS variables.
 */
export const MobileDock: React.FC<MobileDockProps> = ({
  items,
  activeKey,
  onSelect,
  ariaLabel,
  testId = 'mobile-dock',
}) => {
  const [pulseState, setPulseState] = useState<{ key: string; seq: number }>({
    key: activeKey,
    seq: 0,
  });

  const count = items.length;
  const activeIdx = items.findIndex((it) => it.key === activeKey);
  const hasActive = activeIdx >= 0 && count > 1;

  const inactiveBasisPct = hasActive ? (100 - ACTIVE_BASIS_PCT) / (count - 1) : 100 / Math.max(1, count);
  const pillTranslatePct = hasActive ? (activeIdx * inactiveBasisPct / ACTIVE_BASIS_PCT) * 100 : 0;

  const handleTap = (key: string) => {
    setPulseState((prev) => ({ key, seq: prev.seq + 1 }));
    if (key === activeKey) {
      if (typeof window !== 'undefined' && window.scrollY > 24) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
      return;
    }
    onSelect(key);
  };

  return (
    <div className="md:hidden fixed bottom-0 inset-x-0 z-30 pointer-events-none px-3.5 pb-[max(0.625rem,env(safe-area-inset-bottom))]">
      <nav
        aria-label={ariaLabel}
        data-testid={testId}
        className="pointer-events-auto mx-auto max-w-[392px] w-full rounded-full p-1.5 mobile-dock-shell"
      >
        <div className="relative flex items-center w-full h-12">
          {/* Gliding theme-accent active capsule */}
          <span
            aria-hidden="true"
            data-testid="mobile-dock-active-pill"
            className="mobile-dock-pill absolute inset-y-0 left-0 rounded-full pointer-events-none"
            style={{
              width: `${ACTIVE_BASIS_PCT}%`,
              opacity: hasActive ? 1 : 0,
              transform: hasActive
                ? `translate3d(${pillTranslatePct}%, 0, 0)`
                : 'translate3d(0, 0, 0) scale(0.92)',
            }}
          />

          {items.map((item) => {
            const active = item.key === activeKey;
            const Icon = item.icon;
            const basisPct = hasActive
              ? active
                ? ACTIVE_BASIS_PCT
                : inactiveBasisPct
              : 100 / Math.max(1, count);
            const iconAnimKey =
              active && pulseState.key === item.key ? `${item.key}-${pulseState.seq}` : item.key;

            return (
              <button
                key={item.key}
                type="button"
                data-testid={`mobile-dock-item-${item.key}`}
                data-active={active ? 'true' : 'false'}
                aria-current={active ? 'page' : undefined}
                aria-label={item.label}
                onClick={() => handleTap(item.key)}
                style={{ flexBasis: `${basisPct}%` }}
                className={`sidebar-focus mobile-dock-tab relative z-10 h-full min-w-0 flex-shrink-0 flex-grow-0 rounded-full flex items-center justify-center px-1 cursor-pointer select-none active:scale-95 ${
                  active ? 'text-accent-fg' : 'text-ink-muted hover:text-ink'
                }`}
              >
                <span
                  key={iconAnimKey}
                  className={`relative inline-flex items-center justify-center flex-shrink-0 ${
                    active ? 'mobile-dock-icon-pop' : ''
                  }`}
                >
                  <Icon
                    className="w-[20px] h-[20px]"
                    strokeWidth={active ? 2.15 : 1.85}
                  />
                  {item.alert && (
                    <span
                      aria-hidden="true"
                      className={`absolute -top-0.5 -right-1 w-2 h-2 rounded-full bg-red-500 ring-2 ${
                        active ? 'ring-[var(--accent)]' : 'ring-surface'
                      }`}
                    />
                  )}
                  {!item.alert && item.badge && !active && (
                    <span
                      aria-hidden="true"
                      className="absolute -top-1.5 -right-2.5 px-1 min-w-[16px] h-4 rounded-full bg-accent text-accent-fg text-[9px] font-semibold tabular-nums inline-flex items-center justify-center leading-none ring-1 ring-surface"
                    >
                      {item.badge}
                    </span>
                  )}
                </span>

                <span
                  className={`overflow-hidden whitespace-nowrap text-[13px] font-semibold tracking-[0.01em] leading-none ${
                    active
                      ? 'mobile-dock-label max-w-[74px] opacity-100 translate-x-0 ml-1.5'
                      : 'mobile-dock-label-hidden max-w-0 opacity-0 -translate-x-1.5 ml-0 pointer-events-none'
                  }`}
                >
                  {item.shortLabel}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
};
