import { deleteUserDb } from '@/db';
import { deleteLabDb } from '@/lab/db';
import { clearUnfinishedQuizSnapshot } from '@/store/useQuizStore';
import { clearUnfinishedLabSnapshot } from '@/lab/useLabQuizStore';
import { useUiStore } from '@/store/useUiStore';

const PER_USER_LOCAL_PREFIXES = [
  'qs_eng_highlights_v1_',
  'qs_eng_flags_v1_',
  'qs_eng_attempts_v1_',
  'qs_v2_unfinished_quiz_',
  'qs_lab_unfinished_',
] as const;

const ADMIN_LOCAL_PREFIXES = ['admin_', 'qs_admin_'] as const;

/**
 * Purges all per-user local data across IndexedDB (Classic + Lab), Service Worker
 * media CacheStorage, per-user localStorage snapshots/preferences/English progress,
 * and transient UI toasts on logout or shared-device cleanup.
 */
export async function purgeUserLocalData(
  uid?: string | null,
  opts?: { includeAdminKeys?: boolean },
): Promise<void> {
  try {
    useUiStore.setState({ toasts: [] });
  } catch {
    // ignore store error
  }

  if (uid) {
    clearUnfinishedQuizSnapshot(uid);
    clearUnfinishedLabSnapshot(uid);
    await Promise.allSettled([deleteUserDb(uid), deleteLabDb(uid)]);
  }
  clearUnfinishedQuizSnapshot('');
  clearUnfinishedLabSnapshot('');

  if (typeof caches !== 'undefined' && typeof caches.delete === 'function') {
    await caches.delete('qs-user-media').catch(() => undefined);
  }

  if (typeof localStorage !== 'undefined') {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (!key) continue;

        if (uid) {
          if (
            key === `qs_ui_prefs_u:${uid}` ||
            key === `qs_v2_unfinished_quiz_${uid}` ||
            key === `qs_lab_unfinished_${uid}` ||
            key.startsWith(`qs_eng_highlights_v1_${uid}::`) ||
            key.startsWith(`qs_eng_flags_v1_${uid}::`) ||
            key.startsWith(`qs_eng_attempts_v1_${uid}::`) ||
            (key.startsWith('qs_select_mem_v1:') &&
              (key.includes(`:${uid}`) || key.endsWith(`_${uid}`)))
          ) {
            keysToRemove.push(key);
            continue;
          }
          if (key === 'qs_ui_prefs_owner' && localStorage.getItem(key) === uid) {
            keysToRemove.push(key);
            continue;
          }
        } else {
          // When no specific uid is supplied, sweep all per-user scoped prefixes
          if (
            PER_USER_LOCAL_PREFIXES.some((p) => key.startsWith(p)) ||
            key.startsWith('qs_ui_prefs_u:') ||
            key === 'qs_ui_prefs_owner' ||
            key.startsWith('qs_select_mem_v1:')
          ) {
            keysToRemove.push(key);
            continue;
          }
        }

        if (
          opts?.includeAdminKeys &&
          ADMIN_LOCAL_PREFIXES.some((p) => key.startsWith(p))
        ) {
          keysToRemove.push(key);
        }
      }

      for (const k of keysToRemove) {
        try {
          localStorage.removeItem(k);
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore localStorage access failure
    }
  }
}
