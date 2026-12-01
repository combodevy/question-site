import { describe, expect, it } from 'vitest';
import { ensureMotionBlurSvgDefs } from '@/components/ui/RollingNumber';

describe('RollingNumber directional vertical motion-blur SVG defs', () => {
  it('injects singleton vertical-only feGaussianBlur SVG filters (X=0, Y>0)', () => {
    ensureMotionBlurSvgDefs();
    ensureMotionBlurSvgDefs();

    const svgs = document.querySelectorAll('#qs-motion-blur-defs');
    expect(svgs.length).toBe(1);

    const peak = document.querySelector('#qs-vblur-peak feGaussianBlur');
    const mid = document.querySelector('#qs-vblur-mid feGaussianBlur');
    const light = document.querySelector('#qs-vblur-light feGaussianBlur');
    expect(peak?.getAttribute('stdDeviation')).toMatch(/^0\s+[1-9]/);
    expect(mid?.getAttribute('stdDeviation')).toMatch(/^0\s+/);
    expect(light?.getAttribute('stdDeviation')).toMatch(/^0\s+/);
  });
});
