import React, { useEffect, useRef, useState } from 'react';

const SVG_FILTER_ID = 'qs-motion-blur-defs';

export function ensureMotionBlurSvgDefs(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById(SVG_FILTER_ID)) return;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('id', SVG_FILTER_ID);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.style.position = 'absolute';
  svg.style.width = '0';
  svg.style.height = '0';
  svg.style.pointerEvents = 'none';
  svg.style.overflow = 'hidden';

  const defs = document.createElementNS(ns, 'defs');
  const filters: Array<{ id: string; stdY: string; y: string; h: string }> = [
    { id: 'qs-vblur-peak', stdY: '3.4', y: '-65%', h: '230%' },
    { id: 'qs-vblur-mid', stdY: '1.9', y: '-45%', h: '190%' },
    { id: 'qs-vblur-light', stdY: '0.75', y: '-30%', h: '160%' },
  ];

  for (const f of filters) {
    const filter = document.createElementNS(ns, 'filter');
    filter.setAttribute('id', f.id);
    filter.setAttribute('x', '-10%');
    filter.setAttribute('y', f.y);
    filter.setAttribute('width', '120%');
    filter.setAttribute('height', f.h);
    const blur = document.createElementNS(ns, 'feGaussianBlur');
    blur.setAttribute('in', 'SourceGraphic');
    blur.setAttribute('stdDeviation', `0 ${f.stdY}`);
    filter.appendChild(blur);
    defs.appendChild(filter);
  }

  svg.appendChild(defs);
  document.body.appendChild(svg);
}

interface RollingDigitProps {
  char: string;
  durationMs: number;
  delayMs: number;
  animateInitial: boolean;
}

const RollingDigit: React.FC<RollingDigitProps> = ({
  char,
  durationMs,
  delayMs,
  animateInitial,
}) => {
  const [state, setState] = useState<{
    current: string;
    prev: string | null;
    animKey: number;
    rolling: boolean;
  }>(() => ({
    current: char,
    prev: null,
    animKey: animateInitial ? 1 : 0,
    rolling: animateInitial,
  }));

  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (char === state.current) return;
    setState((s) => ({
      current: char,
      prev: s.current,
      animKey: s.animKey + 1,
      rolling: true,
    }));
  }, [char, state.current]);

  useEffect(() => {
    if (!state.rolling) return;
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setState((s) => (s.rolling ? { ...s, prev: null, rolling: false } : s));
      timerRef.current = null;
    }, durationMs + delayMs + 40);
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [state.animKey, state.rolling, durationMs, delayMs]);

  const rollStyle = {
    '--qs-roll-ms': `${durationMs}ms`,
    animationDelay: delayMs > 0 ? `${delayMs}ms` : undefined,
  } as React.CSSProperties;

  return (
    <span
      className={`qs-digit-slot ${state.rolling ? 'is-rolling' : ''}`}
      data-rolling={state.rolling ? 'true' : 'false'}
    >
      {state.rolling && state.prev !== null && (
        <span
          key={`out-${state.animKey}`}
          aria-hidden="true"
          style={rollStyle}
          className="qs-digit-prev qs-digit-anim-out"
        >
          {state.prev}
        </span>
      )}
      <span
        key={state.rolling ? `in-${state.animKey}` : 'static'}
        style={state.rolling ? rollStyle : undefined}
        className={`qs-digit-current ${state.rolling ? 'qs-digit-anim-in' : ''}`}
      >
        {state.current}
      </span>
    </span>
  );
};

export interface RollingNumberProps {
  value: number | string;
  speed?: 'fast' | 'normal';
  durationMs?: number;
  prefix?: string;
  suffix?: string;
  className?: string;
}

export const RollingNumber: React.FC<RollingNumberProps> = ({
  value,
  speed = 'normal',
  durationMs,
  prefix = '',
  suffix = '',
  className = '',
}) => {
  const mountedRef = useRef(false);
  useEffect(() => {
    ensureMotionBlurSvgDefs();
    mountedRef.current = true;
  }, []);

  const raw = String(value);
  const chars = Array.from(raw);
  const resolvedDuration = durationMs ?? (speed === 'fast' ? 210 : 350);
  const staggerStep = speed === 'fast' ? 10 : 18;

  // Compute right-aligned place-value index for digits so 9 -> 10 keeps the ones place stable
  const totalDigits = chars.filter((c) => c >= '0' && c <= '9').length;
  let seenDigits = 0;

  return (
    <span
      className={`inline-flex items-baseline tabular-nums ${className}`}
      data-rolling-number="true"
    >
      {prefix && <span>{prefix}</span>}
      {chars.map((ch, idx) => {
        const isDigit = ch >= '0' && ch <= '9';
        if (!isDigit) {
          return (
            <span key={`sym-${chars.length - 1 - idx}-${ch}`} className="inline-block">
              {ch}
            </span>
          );
        }
        const placeFromRight = totalDigits - 1 - seenDigits;
        seenDigits++;
        return (
          <RollingDigit
            key={`d-${placeFromRight}`}
            char={ch}
            durationMs={resolvedDuration}
            delayMs={Math.min(3, placeFromRight) * staggerStep}
            animateInitial={mountedRef.current}
          />
        );
      })}
      {suffix && <span>{suffix}</span>}
    </span>
  );
};
