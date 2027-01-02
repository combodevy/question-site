import { useRef } from 'react';
import type React from 'react';

interface HorizontalSwipeOptions {
  enabled?: boolean;
  minDistance?: number;
  maxDurationMs?: number;
  onSwipeLeft?: () => void;
  onSwipeRight?: () => void;
}

const IGNORED_TARGET_SELECTOR =
  'input, textarea, select, [contenteditable="true"], .media-table, [data-no-swipe="true"]';

function hasHorizontalScrollableAncestor(el: HTMLElement | null, stopAt: HTMLElement | null): boolean {
  let cur: HTMLElement | null = el;
  while (cur && cur !== stopAt) {
    if (cur.scrollWidth > cur.clientWidth + 6) {
      const style = window.getComputedStyle(cur);
      if (style.overflowX === 'auto' || style.overflowX === 'scroll') {
        return true;
      }
    }
    cur = cur.parentElement;
  }
  return false;
}

/**
 * Lightweight single-finger horizontal swipe detector for mobile question switching.
 * Never calls preventDefault(), preserving native vertical scroll and text selection.
 */
export function useHorizontalSwipe({
  enabled = true,
  minDistance = 72,
  maxDurationMs = 700,
  onSwipeLeft,
  onSwipeRight,
}: HorizontalSwipeOptions) {
  const startRef = useRef<{ x: number; y: number; t: number } | null>(null);

  const onTouchStart: React.TouchEventHandler<HTMLElement> = (e) => {
    if (!enabled || e.touches.length !== 1) {
      startRef.current = null;
      return;
    }
    if (typeof document !== 'undefined' && document.querySelector('[role="dialog"][aria-modal="true"]')) {
      startRef.current = null;
      return;
    }
    const target = e.target as HTMLElement | null;
    if (target?.closest(IGNORED_TARGET_SELECTOR)) {
      startRef.current = null;
      return;
    }
    if (typeof window !== 'undefined' && hasHorizontalScrollableAncestor(target, e.currentTarget)) {
      startRef.current = null;
      return;
    }
    const touch = e.touches[0];
    startRef.current = { x: touch.clientX, y: touch.clientY, t: Date.now() };
  };

  const onTouchEnd: React.TouchEventHandler<HTMLElement> = (e) => {
    const start = startRef.current;
    startRef.current = null;
    if (!enabled || !start || e.changedTouches.length !== 1) return;
    if (typeof window !== 'undefined') {
      const sel = window.getSelection?.()?.toString().trim();
      if (sel) return;
    }
    const dt = Date.now() - start.t;
    if (dt > maxDurationMs) return;
    const touch = e.changedTouches[0];
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) < minDistance) return;
    if (Math.abs(dx) < Math.abs(dy) * 1.8) return;
    if (dx < 0) onSwipeLeft?.();
    else onSwipeRight?.();
  };

  const onTouchCancel: React.TouchEventHandler<HTMLElement> = () => {
    startRef.current = null;
  };

  return { onTouchStart, onTouchEnd, onTouchCancel };
}
