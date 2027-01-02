import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExperimentalMenu } from '@/components/ui/ExperimentalMenu';
import { ShellLayout } from '@/components/layout/ShellLayout';

beforeAll(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

describe('Experimental modules architecture (Science Lab & English Past Papers)', () => {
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

  it('separates Experimental section in desktop sidebar with collapsible persistence and keeps 5-tab mobile dock', () => {
    const onSelectTab = vi.fn();
    const view = mount(
      <ShellLayout activeTab="dashboard" onSelectTab={onSelectTab}>
        <div>Body</div>
      </ShellLayout>,
    );

    // Desktop sidebar renders collapsible Experimental section expanded by default
    const expSection = view.container.querySelector('[data-testid="sidebar-exp-section"]');
    expect(expSection).toBeTruthy();
    const expToggle = view.container.querySelector(
      '[data-testid="sidebar-exp-toggle"]',
    ) as HTMLButtonElement;
    expect(expToggle.getAttribute('aria-expanded')).toBe('true');
    expect(view.container.querySelector('[data-testid="enter-science-lab-link"]')).toBeTruthy();
    expect(view.container.querySelector('[data-testid="nav-item-english"]')).toBeTruthy();
    // Removed loud mobile topbar Lab pill
    expect(view.container.querySelector('[data-testid="mobile-enter-science-lab-link"]')).toBeNull();

    // Mobile bottom dock now has exactly 5 core/account items (no cramped 6th English tab)
    const bottomNav = view.container.querySelector('nav[aria-label="底部导航"], nav[aria-label="Bottom navigation"]');
    expect(bottomNav?.querySelectorAll('button').length).toBe(5);

    // Collapsing Experimental section persists to localStorage and hides the 2 entries
    act(() => {
      expToggle.click();
    });
    expect(expToggle.getAttribute('aria-expanded')).toBe('false');
    expect(localStorage.getItem('qs_sidebar_exp_collapsed')).toBe('1');
    expect(view.container.querySelector('[data-testid="enter-science-lab-link"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="nav-item-english"]')).toBeNull();

    // Re-mounting remembers collapsed state
    view.unmount();
    const view2 = mount(
      <ShellLayout activeTab="dashboard" onSelectTab={onSelectTab}>
        <div>Body</div>
      </ShellLayout>,
    );
    const expToggle2 = view2.container.querySelector(
      '[data-testid="sidebar-exp-toggle"]',
    ) as HTMLButtonElement;
    expect(expToggle2.getAttribute('aria-expanded')).toBe('false');
  });

  it('opens ExperimentalMenu as frosted mobile bottom sheet on phones and desktop popover on desktop', () => {
    const onSelectEnglish = vi.fn();

    // Mobile viewport (<640px)
    Object.defineProperty(window, 'innerWidth', { value: 390, writable: true, configurable: true });
    const mobileView = mount(
      <ExperimentalMenu onSelectEnglish={onSelectEnglish} />,
    );
    const trigger = mobileView.container.querySelector(
      '[data-testid="experimental-menu-trigger"]',
    ) as HTMLButtonElement;
    act(() => {
      trigger.click();
    });
    const sheet = document.body.querySelector('[data-testid="experimental-menu-panel"]');
    expect(sheet?.getAttribute('data-mobile-sheet')).toBe('true');
    const labLink = document.body.querySelector(
      '[data-testid="exp-item-science-lab"]',
    ) as HTMLAnchorElement;
    expect(labLink?.getAttribute('href')).toBe('/lab.html');

    const engBtn = document.body.querySelector(
      '[data-testid="exp-item-english"]',
    ) as HTMLButtonElement;
    act(() => {
      engBtn.click();
    });
    expect(onSelectEnglish).toHaveBeenCalledTimes(1);
    mobileView.unmount();

    // Desktop viewport (>=640px) + activeKey highlight
    Object.defineProperty(window, 'innerWidth', { value: 1280, writable: true, configurable: true });
    const desktopView = mount(
      <ExperimentalMenu activeKey="english" onSelectEnglish={onSelectEnglish} />,
    );
    const dTrigger = desktopView.container.querySelector(
      '[data-testid="experimental-menu-trigger"]',
    ) as HTMLButtonElement;
    expect(dTrigger.className).toContain('text-accent');
    act(() => {
      dTrigger.click();
    });
    const pop = document.body.querySelector('[data-testid="experimental-menu-panel"]');
    expect(pop).toBeTruthy();
    expect(pop?.getAttribute('data-mobile-sheet')).toBeNull();
  });
});
