import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { BarChart3, Home, Library, Play, User } from 'lucide-react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MobileDock, type MobileDockItem } from '@/components/layout/MobileDock';

beforeAll(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const ITEMS: MobileDockItem[] = [
  { key: 'dashboard', shortLabel: '概览', label: '概览', icon: Home },
  { key: 'library', shortLabel: '题库', label: '题库管理', icon: Library },
  { key: 'setup', shortLabel: '练习', label: '练习配置', icon: Play },
  { key: 'analytics', shortLabel: '分析', label: '学习分析', icon: BarChart3 },
  { key: 'profile', shortLabel: '我的', label: '账户与同步', icon: User, alert: true },
];

describe('MobileDock floating expanding-capsule navigation', () => {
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

  afterEach(() => {
    while (roots.length) {
      roots.pop()?.unmount();
    }
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('expands active slot to 34%, shrinks neighbors to 16.5%, and glides accent pill deterministically', () => {
    const onSelect = vi.fn();
    const view = mount(
      <MobileDock items={ITEMS} activeKey="setup" onSelect={onSelect} ariaLabel="底部导航" />,
    );

    const pill = view.container.querySelector('[data-testid="mobile-dock-active-pill"]') as HTMLElement;
    expect(pill).toBeTruthy();
    expect(pill.style.width).toBe('34%');
    expect(pill.style.opacity).toBe('1');
    // Index 2 -> 2 * (16.5 / 34) * 100 = 97.0588...%
    expect(pill.style.transform).toContain('translate3d(97.0588');

    const setupBtn = view.container.querySelector('[data-testid="mobile-dock-item-setup"]') as HTMLButtonElement;
    const homeBtn = view.container.querySelector('[data-testid="mobile-dock-item-dashboard"]') as HTMLButtonElement;
    expect(setupBtn.style.flexBasis).toBe('34%');
    expect(setupBtn.getAttribute('aria-current')).toBe('page');
    expect(homeBtn.style.flexBasis).toBe('16.5%');
    expect(homeBtn.getAttribute('aria-current')).toBeNull();

    // Tapping inactive tab invokes onSelect
    act(() => {
      homeBtn.click();
    });
    expect(onSelect).toHaveBeenCalledWith('dashboard');

    // Re-tapping active tab does NOT call onSelect again
    onSelect.mockClear();
    act(() => {
      setupBtn.click();
    });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('gracefully hides gliding capsule and equalizes all 5 slots when viewing an off-dock route (e.g. English)', () => {
    const view = mount(
      <MobileDock items={ITEMS} activeKey="english" onSelect={() => undefined} ariaLabel="底部导航" />,
    );

    const pill = view.container.querySelector('[data-testid="mobile-dock-active-pill"]') as HTMLElement;
    expect(pill.style.opacity).toBe('0');

    const buttons = view.container.querySelectorAll('button');
    expect(buttons.length).toBe(5);
    buttons.forEach((btn) => {
      expect((btn as HTMLButtonElement).style.flexBasis).toBe('20%');
    });
  });
});
