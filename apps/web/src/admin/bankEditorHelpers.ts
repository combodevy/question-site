import { validateStrictQuestion, type Question } from '@qs/shared';

export interface LoadedBankContext {
  userId: string;
  setId: number;
  version: number;
  bankName: string;
  serverQuestionIds: string[];
}

export interface AdminSaveSnapshot {
  userId: string;
  setId: number;
  loadSeq: number;
  draftRev: number;
  sentQuestions: Question[];
  sentDeleteIds: string[];
}

export type ReconciledAdminSaveAction =
  | { kind: 'ignore_stale_context' }
  | {
      kind: 'apply_baseline_preserve_draft';
      nextVersion: number;
      nextServerQuestionIds: string[];
      committedDeleteSet: Set<string>;
    }
  | {
      kind: 'apply_clean';
      nextVersion: number;
      nextServerQuestionIds: string[];
      savedQuestions: Question[];
    };

export const LEGACY_QUESTION_ALIAS_KEYS = ['stem', 'options', 'ans', 'analysis'] as const;

/**
 * Strips legacy duplicate alias fields appended by GET /api/admin/set-details so Raw JSON
 * edits to canonical fields (e.g. clearing `d: ""`) are never resurrected by stale aliases.
 */
export function stripLegacyQuestionAliases<T>(raw: T): T {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const copy = { ...(raw as Record<string, unknown>) };
  for (const key of LEGACY_QUESTION_ALIAS_KEYS) {
    delete copy[key];
  }
  return copy as T;
}

export function stripLegacyQuestionsAliases<T>(items: T[]): T[] {
  return items.map((item) => stripLegacyQuestionAliases(item));
}

export function isAdminSaveSnapshotCurrent(params: {
  snapshot: AdminSaveSnapshot;
  currentLoadSeq: number;
  currentSelectedUid: string;
  currentLoadedCtx: LoadedBankContext | null;
  currentDraftRev: number;
}): boolean {
  const { snapshot, currentLoadSeq, currentSelectedUid, currentLoadedCtx, currentDraftRev } =
    params;
  return Boolean(
    currentLoadSeq === snapshot.loadSeq &&
      currentSelectedUid === snapshot.userId &&
      currentLoadedCtx &&
      currentLoadedCtx.userId === snapshot.userId &&
      currentLoadedCtx.setId === snapshot.setId &&
      currentDraftRev === snapshot.draftRev,
  );
}

export function validateQuestionListStrict(
  items: unknown[],
): { ok: true; questions: Question[] } | { ok: false; error: string } {
  const normalized: Question[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < items.length; i += 1) {
    const checked = validateStrictQuestion(items[i], {
      requireId: true,
      strictLabels: true,
    });
    if (!checked.ok) {
      return { ok: false, error: `第 ${i + 1} 题校验失败：${checked.error}` };
    }
    if (seenIds.has(checked.question.id)) {
      return {
        ok: false,
        error: `第 ${i + 1} 题 ID "${checked.question.id}" 与前面题目重复，已拒绝保存`,
      };
    }
    seenIds.add(checked.question.id);
    normalized.push(checked.question);
  }
  return { ok: true, questions: normalized };
}

export function parseRawQuestionsJson(
  raw: string,
): { ok: true; questions: Question[] } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? `JSON 语法错误：${e.message}` : 'JSON 解析失败',
    };
  }
  if (!Array.isArray(parsed)) {
    return { ok: false, error: 'JSON 必须是题目数组 [...]' };
  }
  return validateQuestionListStrict(parsed);
}

/**
 * Computes the exact set of existing server question IDs that will be permanently removed
 * by saving `nextQuestions`. Both Visual and Raw JSON modes pass through the SAME
 * pre-save confirmation gate whenever the returned list is non-empty (R1).
 */
export function computePendingAdminDeletes(params: {
  mode: 'visual' | 'json';
  serverQuestionIds: string[];
  nextQuestions: Question[];
  explicitDeletedIds: string[];
}): string[] {
  const serverSet = new Set(params.serverQuestionIds);
  const nextIdSet = new Set(params.nextQuestions.map((q) => q.id));
  if (params.mode === 'json') {
    return params.serverQuestionIds.filter((id) => !nextIdSet.has(id));
  }
  return Array.from(
    new Set(
      params.explicitDeletedIds.filter((id) => serverSet.has(id) && !nextIdSet.has(id)),
    ),
  );
}

/**
 * Reconciles an in-flight admin bank save response against current editor state.
 * - Ignores responses belonging to another user, setId, or older loadSeq (R4).
 * - If the admin continued editing while the save was in flight (draftRev advanced),
 *   updates ONLY the confirmed server version & serverQuestionIds baseline without
 *   clobbering newer local drafts or clearing dirty markers (R4).
 */
export function reconcileAdminSaveResponse(params: {
  snapshot: AdminSaveSnapshot;
  currentLoadSeq: number;
  currentSelectedUid: string;
  currentLoadedCtx: LoadedBankContext | null;
  currentDraftRev: number;
  serverVersion: number;
}): ReconciledAdminSaveAction {
  const {
    snapshot,
    currentLoadSeq,
    currentSelectedUid,
    currentLoadedCtx,
    currentDraftRev,
    serverVersion,
  } = params;

  if (
    currentLoadSeq !== snapshot.loadSeq ||
    currentSelectedUid !== snapshot.userId ||
    !currentLoadedCtx ||
    currentLoadedCtx.userId !== snapshot.userId ||
    currentLoadedCtx.setId !== snapshot.setId
  ) {
    return { kind: 'ignore_stale_context' };
  }

  const deletedSet = new Set(snapshot.sentDeleteIds);
  const nextServerSet = new Set<string>(
    currentLoadedCtx.serverQuestionIds.filter((id) => !deletedSet.has(id)),
  );
  for (const q of snapshot.sentQuestions) {
    nextServerSet.add(q.id);
  }
  const nextServerQuestionIds = Array.from(nextServerSet);

  if (currentDraftRev !== snapshot.draftRev) {
    return {
      kind: 'apply_baseline_preserve_draft',
      nextVersion: serverVersion,
      nextServerQuestionIds,
      committedDeleteSet: deletedSet,
    };
  }

  return {
    kind: 'apply_clean',
    nextVersion: serverVersion,
    nextServerQuestionIds,
    savedQuestions: snapshot.sentQuestions,
  };
}
