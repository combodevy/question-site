import { describe, expect, it } from 'vitest';
import {
  formatCompactCount,
  isEditableEventTarget,
  LAB_BADGE_STORAGE_KEY,
  LAB_BADGE_TTL_MS,
  markLabNewBadgeClicked,
  shouldShowLabNewBadge,
} from '../src/lib/sidebar';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

describe('sidebar helpers', () => {
  it('formats compact counts and hides zero/negative values', () => {
    expect(formatCompactCount(0)).toBe('');
    expect(formatCompactCount(-5)).toBe('');
    expect(formatCompactCount(12)).toBe('12');
    expect(formatCompactCount(356)).toBe('356');
    expect(formatCompactCount(999)).toBe('999');
    expect(formatCompactCount(1000)).toBe('1k');
    expect(formatCompactCount(1234)).toBe('1.2k');
    expect(formatCompactCount(12500)).toBe('12.5k');
    expect(formatCompactCount(1_200_000)).toBe('1.2m');
  });

  it('expires the science lab new-mode badge after 14 days', () => {
    const storage = createMemoryStorage();
    const t0 = 1_700_000_000_000;

    expect(shouldShowLabNewBadge(t0, storage)).toBe(true);
    expect(storage.getItem(LAB_BADGE_STORAGE_KEY)).toBeTruthy();

    // Still visible at day 13
    expect(shouldShowLabNewBadge(t0 + LAB_BADGE_TTL_MS - 1000, storage)).toBe(true);
    // Expired at day 14
    expect(shouldShowLabNewBadge(t0 + LAB_BADGE_TTL_MS, storage)).toBe(false);
  });

  it('hides the science lab new-mode badge immediately after first click', () => {
    const storage = createMemoryStorage();
    const t0 = 1_700_000_000_000;

    expect(shouldShowLabNewBadge(t0, storage)).toBe(true);
    markLabNewBadgeClicked(t0 + 5000, storage);
    expect(shouldShowLabNewBadge(t0 + 6000, storage)).toBe(false);
  });

  it('treats text inputs as editable but allows shortcuts when focus is on checkboxes', () => {
    const textInput = document.createElement('input');
    textInput.type = 'text';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    const textarea = document.createElement('textarea');

    expect(isEditableEventTarget(textInput)).toBe(true);
    expect(isEditableEventTarget(textarea)).toBe(true);
    expect(isEditableEventTarget(checkbox)).toBe(false);
  });
});
