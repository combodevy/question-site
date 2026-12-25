/**
 * Shared pure helpers for quiz keyboard guarding, unanswered navigation,
 * and unfinished-session snapshot recoverability.
 */

export function shouldIgnoreQuizKeydown(
  e: Pick<
    KeyboardEvent,
    'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'isComposing' | 'defaultPrevented' | 'repeat' | 'target'
  >,
  opts?: { blockRepeat?: boolean },
): boolean {
  if (e.defaultPrevented || e.isComposing) return true;
  if (e.ctrlKey || e.metaKey || e.altKey) return true;
  if (opts?.blockRepeat && e.repeat) return true;

  const target = e.target as HTMLElement | null;
  if (target) {
    const tag = target.tagName;
    if (
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      target.isContentEditable
    ) {
      return true;
    }
    if ((e.key === 'Enter' || e.key === ' ') && (tag === 'BUTTON' || tag === 'A')) {
      return true;
    }
  }
  return false;
}

export function findNextUnansweredIndex<T>(
  items: T[],
  getKey: (item: T) => string,
  answers: Record<string, { answered?: boolean } | undefined>,
  currentIdx: number,
): number {
  const n = items.length;
  if (n === 0) return -1;
  for (let i = currentIdx + 1; i < n; i += 1) {
    if (!answers[getKey(items[i])]?.answered) return i;
  }
  for (let i = 0; i < Math.min(currentIdx, n); i += 1) {
    if (!answers[getKey(items[i])]?.answered) return i;
  }
  return -1;
}

export function hasMeaningfulDraft(raw: string | undefined): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.some((v) => String(v ?? '').trim().length > 0);
      }
    } catch {
      // treat non-JSON string starting with '[' as normal draft text
    }
  }
  return true;
}

export function hasRecoverableQuizProgress(
  idx: number,
  answers: Record<string, { answered?: boolean } | undefined> | undefined,
  drafts: Record<string, string> | undefined,
): boolean {
  if (Number.isFinite(idx) && idx > 0) return true;
  if (answers && Object.values(answers).some((a) => Boolean(a?.answered))) return true;
  if (drafts && Object.values(drafts).some((v) => hasMeaningfulDraft(v))) return true;
  return false;
}
