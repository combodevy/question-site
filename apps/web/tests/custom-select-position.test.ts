import { describe, expect, it } from 'vitest';
import { computeSelectPopoverPosition } from '../src/components/ui/CustomSelect';

describe('CustomSelect viewport-safe positioning (iPad & Desktop)', () => {
  it('clamps right-edge trigger cleanly inside iPad portrait 768px viewport', () => {
    const pos = computeSelectPopoverPosition({
      rect: { left: 640, right: 748, top: 200, bottom: 236, width: 108 },
      vw: 768,
      vh: 1024,
      optionCount: 8,
      groupCount: 2,
      fullWidth: false,
      align: 'auto',
      measuredMenuW: 240,
    });
    expect(pos.placement).toBe('bottom');
    expect(pos.left).toBeGreaterThanOrEqual(12);
    expect(pos.left + 240).toBeLessThanOrEqual(768 - 12);
    expect(pos.top).toBe(242);
  });

  it('auto-flips upward when trigger is near the bottom of viewport', () => {
    const pos = computeSelectPopoverPosition({
      rect: { left: 420, right: 620, top: 920, bottom: 956, width: 200 },
      vw: 768,
      vh: 1024,
      optionCount: 6,
      groupCount: 0,
      fullWidth: true,
      align: 'right',
      measuredMenuW: 200,
    });
    expect(pos.placement).toBe('top');
    expect(pos.top).toBeUndefined();
    expect(pos.bottom).toBe(1024 - 920 + 6);
    expect(pos.maxHeight).toBeGreaterThanOrEqual(120);
    expect(pos.maxHeight).toBeLessThanOrEqual(320);
  });

  it('clamps left-edge right-aligned trigger so it never clips off the left edge', () => {
    const pos = computeSelectPopoverPosition({
      rect: { left: 20, right: 110, top: 140, bottom: 172, width: 90 },
      vw: 680,
      vh: 900,
      optionCount: 5,
      groupCount: 0,
      fullWidth: false,
      align: 'right',
      measuredMenuW: 260,
    });
    expect(pos.left).toBe(12);
    expect(pos.left + 260).toBeLessThanOrEqual(680 - 12);
  });
});
