import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SubjectChapterCascader,
  computeCascaderPosition,
  type CascaderSubjectNode,
} from '@/components/ui/SubjectChapterCascader';

beforeAll(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const SAMPLE_NODES: CascaderSubjectNode[] = [
  {
    sub: 'E-Commerce 14e',
    count: 120,
    chapters: [
      { chap: 'Chapter 1: Revolution', count: 50 },
      { chap: 'Chapter 2: Infrastructure', count: 70 },
    ],
  },
  {
    sub: 'Macroeconomics',
    count: 80,
    chapters: [
      { chap: 'GDP & Inflation', count: 35 },
      { chap: 'Monetary Policy', count: 45 },
    ],
  },
];

describe('computeCascaderPosition', () => {
  it('opens below and expands right by default, and flips cleanly near right/bottom edges', () => {
    const normal = computeCascaderPosition({
      rect: { left: 200, right: 340, top: 120, bottom: 156, width: 140 },
      vw: 1280,
      vh: 800,
      showSecondCol: true,
    });
    expect(normal.placement).toBe('bottom');
    expect(normal.flipHorizontal).toBe(false);
    expect(normal.left).toBe(200);
    expect(normal.chapColWidth).toBeGreaterThan(0);

    // Near right edge -> flips Level 2 to left so combined drawer stays inside viewport
    const nearRight = computeCascaderPosition({
      rect: { left: 1050, right: 1240, top: 120, bottom: 156, width: 190 },
      vw: 1280,
      vh: 800,
      showSecondCol: true,
    });
    expect(nearRight.flipHorizontal).toBe(true);
    expect(nearRight.left + nearRight.subColWidth + nearRight.chapColWidth).toBeLessThanOrEqual(
      1280 - 12,
    );

    // Near bottom edge -> opens upward
    const nearBottom = computeCascaderPosition({
      rect: { left: 200, right: 340, top: 720, bottom: 756, width: 140 },
      vw: 1280,
      vh: 800,
      showSecondCol: false,
    });
    expect(nearBottom.placement).toBe('top');
    expect(nearBottom.bottom).toBeGreaterThan(0);
  });
});

describe('SubjectChapterCascader desktop & mobile interactions', () => {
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
    Object.defineProperty(window, 'innerWidth', { value: 1280, writable: true, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 800, writable: true, configurable: true });
  });

  afterEach(() => {
    while (roots.length) {
      roots.pop()?.unmount();
    }
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('opens Level 1 subjects, reveals Level 2 chapters on hover or click, and commits subject/chapter selection', () => {
    const onChange = vi.fn();
    mount(
      <SubjectChapterCascader
        subject="all"
        chapter="all"
        nodes={SAMPLE_NODES}
        totalCount={200}
        onChange={onChange}
      />,
    );

    const trigger = document.querySelector(
      '[data-testid="lib-subject-chapter-cascader"]',
    ) as HTMLButtonElement;
    expect(trigger).toBeTruthy();

    act(() => {
      trigger.click();
    });

    expect(document.querySelector('[data-testid="lib-cascader-dropdown"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="cascader-level2-drawer"]')).toBeNull();

    // Clicking a subject opens its Level 2 chapter drawer
    const subBtn = document.querySelector(
      '[data-testid="cascader-sub-E-Commerce 14e"]',
    ) as HTMLButtonElement;
    expect(subBtn).toBeTruthy();
    act(() => {
      subBtn.click();
    });

    const level2 = document.querySelector('[data-testid="cascader-level2-drawer"]');
    expect(level2).toBeTruthy();

    // Select a specific chapter in Level 2 -> commits (subject, chapter) and closes
    const chapBtn = document.querySelector(
      '[data-testid="cascader-chap-Chapter 2: Infrastructure"]',
    ) as HTMLButtonElement;
    expect(chapBtn).toBeTruthy();
    act(() => {
      chapBtn.click();
    });

    expect(onChange).toHaveBeenCalledWith('E-Commerce 14e', 'Chapter 2: Infrastructure');
  });

  it('pre-opens Level 2 for currently selected subject and allows choosing All Chapters or resetting to All Subjects', () => {
    const onChange = vi.fn();
    mount(
      <SubjectChapterCascader
        subject="Macroeconomics"
        chapter="GDP & Inflation"
        nodes={SAMPLE_NODES}
        totalCount={200}
        onChange={onChange}
      />,
    );

    const trigger = document.querySelector(
      '[data-testid="lib-subject-chapter-cascader"]',
    ) as HTMLButtonElement;
    expect(trigger.textContent).toContain('Macroeconomics');
    expect(trigger.textContent).toContain('GDP & Inflation');

    act(() => {
      trigger.click();
    });

    // Level 2 automatically pre-opened for active subject
    expect(document.querySelector('[data-testid="cascader-level2-drawer"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="cascader-chap-Monetary Policy"]')).toBeTruthy();

    // Pick All Chapters for Macroeconomics
    const allChapBtn = document.querySelector(
      '[data-testid="cascader-chap-all"]',
    ) as HTMLButtonElement;
    act(() => {
      allChapBtn.click();
    });
    expect(onChange).toHaveBeenCalledWith('Macroeconomics', 'all');
  });

  it('uses a two-step drill-down bottom sheet with back navigation on mobile viewports', () => {
    Object.defineProperty(window, 'innerWidth', { value: 390, writable: true, configurable: true });
    const onChange = vi.fn();
    mount(
      <SubjectChapterCascader
        subject="all"
        chapter="all"
        nodes={SAMPLE_NODES}
        totalCount={200}
        onChange={onChange}
      />,
    );

    const trigger = document.querySelector(
      '[data-testid="lib-subject-chapter-cascader"]',
    ) as HTMLButtonElement;
    act(() => {
      trigger.click();
    });

    const sheet = document.querySelector('[data-testid="lib-cascader-dropdown"]');
    expect(sheet?.getAttribute('data-mobile-sheet')).toBe('true');

    // Tap subject -> drills into Level 2 chapters with back button
    const subBtn = document.querySelector(
      '[data-testid="cascader-sub-Macroeconomics"]',
    ) as HTMLButtonElement;
    act(() => {
      subBtn.click();
    });
    expect(document.querySelector('[data-testid="cascader-mobile-back"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="cascader-chap-Monetary Policy"]')).toBeTruthy();

    // Tap back -> returns to Level 1 subjects
    const backBtn = document.querySelector(
      '[data-testid="cascader-mobile-back"]',
    ) as HTMLButtonElement;
    act(() => {
      backBtn.click();
    });
    expect(document.querySelector('[data-testid="cascader-sub-E-Commerce 14e"]')).toBeTruthy();

    // Drill into E-Commerce 14e and select Chapter 1
    const sub1 = document.querySelector(
      '[data-testid="cascader-sub-E-Commerce 14e"]',
    ) as HTMLButtonElement;
    act(() => {
      sub1.click();
    });
    const chap1 = document.querySelector(
      '[data-testid="cascader-chap-Chapter 1: Revolution"]',
    ) as HTMLButtonElement;
    act(() => {
      chap1.click();
    });
    expect(onChange).toHaveBeenCalledWith('E-Commerce 14e', 'Chapter 1: Revolution');
  });
});
