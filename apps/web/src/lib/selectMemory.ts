const STORAGE_PREFIX = 'qs_select_mem_v1:';

function getStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readSelectMemory(
  key: string,
  fallback: string,
  validValues?: readonly string[],
  storage: Storage | null = getStorage(),
): string {
  if (!key || !storage) return fallback;
  try {
    const raw = storage.getItem(`${STORAGE_PREFIX}${key}`);
    if (raw === null) return fallback;
    if (validValues && validValues.length > 0 && !validValues.includes(raw)) {
      return fallback;
    }
    return raw;
  } catch {
    return fallback;
  }
}

export function writeSelectMemory(
  key: string,
  value: string,
  storage: Storage | null = getStorage(),
): void {
  if (!key || !storage) return;
  try {
    storage.setItem(`${STORAGE_PREFIX}${key}`, value);
  } catch {
    // ignore quota / private-mode storage errors
  }
}

export function readNumericSelectMemory(
  key: string,
  fallback: number,
  validValues?: readonly number[],
  storage: Storage | null = getStorage(),
): number {
  const raw = readSelectMemory(
    key,
    String(fallback),
    validValues ? validValues.map(String) : undefined,
    storage,
  );
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  if (validValues && validValues.length > 0 && !validValues.includes(num)) return fallback;
  return num;
}
