export const LAB_BADGE_STORAGE_KEY = 'qs_lab_new_badge_v1';
export const LAB_BADGE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

interface LabBadgeState {
  firstSeenAt: number;
  clicked?: boolean;
}

function getDefaultStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function formatCompactCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return '';
  const n = Math.floor(count);
  if (n < 1000) return String(n);
  if (n < 999_950) {
    const k = (n / 1000).toFixed(1).replace(/\.0$/, '');
    return `${k}k`;
  }
  const m = (n / 1_000_000).toFixed(1).replace(/\.0$/, '');
  return `${m}m`;
}

export function shouldShowLabNewBadge(
  now: number = Date.now(),
  storage: Storage | null = getDefaultStorage(),
): boolean {
  if (!storage) return true;
  try {
    const raw = storage.getItem(LAB_BADGE_STORAGE_KEY);
    if (!raw) {
      const init: LabBadgeState = { firstSeenAt: now, clicked: false };
      storage.setItem(LAB_BADGE_STORAGE_KEY, JSON.stringify(init));
      return true;
    }
    const parsed = JSON.parse(raw) as Partial<LabBadgeState>;
    if (parsed.clicked) return false;
    const firstSeenAt = typeof parsed.firstSeenAt === 'number' && Number.isFinite(parsed.firstSeenAt)
      ? parsed.firstSeenAt
      : now;
    if (firstSeenAt !== parsed.firstSeenAt) {
      storage.setItem(LAB_BADGE_STORAGE_KEY, JSON.stringify({ firstSeenAt, clicked: false }));
    }
    return now - firstSeenAt < LAB_BADGE_TTL_MS;
  } catch {
    return true;
  }
}

export function markLabNewBadgeClicked(
  now: number = Date.now(),
  storage: Storage | null = getDefaultStorage(),
): void {
  if (!storage) return;
  try {
    let firstSeenAt = now;
    const raw = storage.getItem(LAB_BADGE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LabBadgeState>;
      if (typeof parsed.firstSeenAt === 'number' && Number.isFinite(parsed.firstSeenAt)) {
        firstSeenAt = parsed.firstSeenAt;
      }
    }
    const next: LabBadgeState = { firstSeenAt, clicked: true };
    storage.setItem(LAB_BADGE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
}

export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const inputType = ((target as HTMLInputElement).type || 'text').toLowerCase();
    return !['checkbox', 'radio', 'button', 'submit', 'reset'].includes(inputType);
  }
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"]'));
}
