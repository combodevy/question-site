import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ComboSelect } from '../src/components/ui/ComboSelect';

beforeAll(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

describe('ComboSelect editable dropdown', () => {
  const containers: HTMLElement[] = [];

  afterEach(() => {
    while (containers.length) {
      const el = containers.pop()!;
      el.remove();
    }
    document.body.innerHTML = '';
  });

  function mount(node: React.ReactElement) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    containers.push(container);
    const root = createRoot(container);
    act(() => {
      root.render(node);
    });
    return {
      container,
      unmount: () => {
        act(() => {
          root.unmount();
        });
      },
    };
  }

  it('opens ALL existing options when clicking a pre-filled input (fixing the native datalist lock bug)', () => {
    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });

    const onSelectOption = vi.fn();
    const Harness: React.FC = () => {
      const [val, setVal] = useState('International Trade');
      return (
        <ComboSelect
          ariaLabel="科目"
          testId="sub-input"
          dropdownTestId="sub-dropdown"
          value={val}
          onChange={setVal}
          onSelectOption={onSelectOption}
          options={['International Trade', 'E-Commerce 14e', 'Macroeconomics']}
        />
      );
    };

    const { unmount } = mount(<Harness />);
    const input = document.querySelector('[data-testid="sub-input"]') as HTMLInputElement;
    expect(input.value).toBe('International Trade');

    // Clicking the pre-filled input must reveal ALL 3 subjects, not hide the other 2
    act(() => {
      input.click();
    });

    const listbox = document.querySelector('[data-testid="sub-dropdown"]') as HTMLElement;
    expect(listbox).not.toBeNull();
    const optionTexts = Array.from(listbox.querySelectorAll('[role="option"]')).map((el) =>
      el.textContent?.trim(),
    );
    expect(optionTexts).toEqual(['International Trade', 'E-Commerce 14e', 'Macroeconomics']);

    // Selecting another option updates value, invokes onSelectOption, and closes dropdown
    const targetBtn = Array.from(listbox.querySelectorAll('[role="option"]')).find(
      (el) => el.textContent?.trim() === 'E-Commerce 14e',
    ) as HTMLButtonElement;
    act(() => {
      targetBtn.click();
    });

    expect(input.value).toBe('E-Commerce 14e');
    expect(onSelectOption).toHaveBeenCalledWith('E-Commerce 14e');
    unmount();
  });

  it('filters while actively typing and offers creating a brand-new value', () => {
    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });

    const Harness: React.FC = () => {
      const [val, setVal] = useState('Chapter 5');
      return (
        <ComboSelect
          ariaLabel="章节"
          testId="chap-input"
          dropdownTestId="chap-dropdown"
          value={val}
          onChange={setVal}
          options={['Chapter 1', 'Chapter 2', 'Chapter 5']}
          createLabelPrefix="使用新章节"
        />
      );
    };

    const { unmount } = mount(<Harness />);
    const input = document.querySelector('[data-testid="chap-input"]') as HTMLInputElement;

    act(() => {
      input.click();
    });
    expect(
      document.querySelectorAll('[data-testid="chap-dropdown"] [role="option"]').length,
    ).toBe(3);

    // Actively typing a brand-new chapter name filters existing options and shows create row
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(input, 'Chapter 9');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const opts = Array.from(
      document.querySelectorAll('[data-testid="chap-dropdown"] [role="option"]'),
    ).map((el) => el.textContent?.trim());
    expect(opts).toEqual(['使用新章节 “Chapter 9”']);

    // Pressing Escape closes dropdown without clearing the typed value
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(input.value).toBe('Chapter 9');
    expect(
      document.querySelector('[data-select-open="true"]'),
    ).toBeNull();
    unmount();
  });
});
