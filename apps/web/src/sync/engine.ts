import {
  SyncMutationSchema,
  isSafeKey,
  type HistoryEntry,
  type Question,
  type SyncMutation,
} from '@qs/shared';
import { ApiError, getStoredToken, parseJwtSub, syncApi } from '@/lib/api';
import { sanitizeImportedBank } from '@/lib/parsers';
import {
  closeUserDb,
  getUserDb,
  type LocalEnglishProgress,
  type LocalQuestion,
  type OutboxEntry,
  type QsDatabase,
} from '@/db';
import { useSyncStore } from '@/store/useSyncStore';
import { useUiStore } from '@/store/useUiStore';

const BROADCAST_CHANNEL = 'qs_v2_sync';
const PUSH_BATCH_SIZE = 1000;
const HISTORY_CHUNK_SIZE = 1000;
const MAX_PUSH_HISTORY_ENTRIES = 5000;
const MAX_PUSH_BATCH_BYTES = 4 * 1024 * 1024;
const QUARANTINED_OPS_META_KEY = 'quarantinedOps';

export interface QuarantinedOutboxOp {
  opId: string;
  op: string;
  reason: string;
  mutation: unknown;
  quarantinedAt: number;
}

export type UnsyncedStatus =
  | { ok: true; pendingCount: number; quarantinedCount: number }
  | { ok: false; error: string };

export type BackupRestoreValidationResult =
  | { ok: true; kind: 'bank'; questions: Question[] }
  | {
      ok: true;
      kind: 'history';
      history: HistoryEntry[];
      starred: string[] | null;
      hiddenMistakeIds: string[] | null;
      lastPracticeTime: number | null | undefined;
    }
  | { ok: false; error: string; needsEmptyConfirm?: boolean };

/**
 * Validates a backup payload BEFORE touching local IndexedDB or cloud state (R3).
 * Rejects malformed/corrupt questions, missing history array, duplicate normalized rids,
 * invalid starred/hiddenMistakeIds elements, and requires explicit `allowEmpty: true`
 * whenever restoring would clear existing non-empty fields or apply an empty backup.
 */
export function validateBackupRestorePayload(
  type: 'bank' | 'history',
  payload: unknown,
  opts?: {
    allowEmpty?: boolean;
    currentCounts?: { bankCount?: number; historyCount?: number; starredCount?: number };
  },
): BackupRestoreValidationResult {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, error: '备份内容无效或已损坏' };
  }

  if (type === 'bank') {
    const sanitized = sanitizeImportedBank(payload);
    if (sanitized.stats.ignored > 0 || sanitized.stats.invalidItems.length > 0) {
      const first = sanitized.stats.invalidItems[0];
      const detail = first ? `（首项 ${first.loc}：${first.reason}）` : '';
      return {
        ok: false,
        error: `题库备份包含 ${sanitized.stats.ignored} 道无效题目${detail}，已中止恢复以保护现有题库`,
      };
    }

    if (sanitized.questions.length === 0) {
      if (!opts?.allowEmpty) {
        const curBank = opts?.currentCounts?.bankCount;
        const countText =
          typeof curBank === 'number' && curBank > 0 ? `（当前本地共有 ${curBank} 题）` : '';
        return {
          ok: false,
          needsEmptyConfirm: true,
          error: `该题库备份包含 0 道题目，恢复将清空当前全部题库${countText}，请单独确认后再执行`,
        };
      }
    }

    return { ok: true, kind: 'bank', questions: sanitized.questions };
  }

  // History backup
  if (Array.isArray(payload)) {
    return { ok: false, error: '刷题记录备份格式无效：应为包含 history 数组的对象' };
  }
  const p = payload as Record<string, unknown>;
  if (!Array.isArray(p.history)) {
    return { ok: false, error: '刷题记录备份缺少 history 数组字段，已中止恢复以保护现有历史' };
  }
  if (p.starred !== undefined && !Array.isArray(p.starred)) {
    return { ok: false, error: '刷题记录备份的 starred 字段格式无效' };
  }
  if (p.hiddenMistakeIds !== undefined && !Array.isArray(p.hiddenMistakeIds)) {
    return { ok: false, error: '刷题记录备份的 hiddenMistakeIds 字段格式无效' };
  }

  // Strictly validate every element in starred / hiddenMistakeIds (never silently drop [5, null] into [])
  let starred: string[] | null = null;
  if (Array.isArray(p.starred)) {
    const cleanStarred = new Set<string>();
    for (let i = 0; i < p.starred.length; i += 1) {
      const item = p.starred[i];
      if (typeof item !== 'string' || !item.trim()) {
        return {
          ok: false,
          error: `刷题记录备份的 starred 字段第 ${i + 1} 项不是有效的题目 ID，已中止恢复以防误清收藏`,
        };
      }
      cleanStarred.add(item.trim());
    }
    starred = Array.from(cleanStarred);
  }

  let hiddenMistakeIds: string[] | null = null;
  if (Array.isArray(p.hiddenMistakeIds)) {
    const cleanHidden = new Set<string>();
    for (let i = 0; i < p.hiddenMistakeIds.length; i += 1) {
      const item = p.hiddenMistakeIds[i];
      if (typeof item !== 'string' || !item.trim()) {
        return {
          ok: false,
          error: `刷题记录备份的 hiddenMistakeIds 字段第 ${i + 1} 项不是有效的题目 ID，已中止恢复`,
        };
      }
      cleanHidden.add(item.trim());
    }
    hiddenMistakeIds = Array.from(cleanHidden);
  }

  const validHist: HistoryEntry[] = [];
  const seenRids = new Map<string, number>();
  for (let i = 0; i < p.history.length; i += 1) {
    const h = p.history[i];
    if (!h || typeof h !== 'object' || Array.isArray(h)) {
      return { ok: false, error: `刷题记录备份第 ${i + 1} 条记录无效，已中止恢复` };
    }
    const r = h as Record<string, unknown>;
    if (
      typeof r.id !== 'string' ||
      !r.id.trim() ||
      typeof r.r !== 'boolean' ||
      typeof r.t !== 'number' ||
      !Number.isFinite(r.t)
    ) {
      return { ok: false, error: `刷题记录备份第 ${i + 1} 条缺少合法的 id / r / t 字段，已中止恢复` };
    }
    if (r.d !== undefined && (typeof r.d !== 'number' || !Number.isFinite(r.d) || r.d < 0)) {
      return { ok: false, error: `刷题记录备份第 ${i + 1} 条的耗时字段 d 无效，已中止恢复` };
    }
    const normalizedRid =
      typeof r.rid === 'string' && r.rid.trim() ? r.rid.trim() : `${r.id.trim()}::${r.t}::${i}`;
    const prevRow = seenRids.get(normalizedRid);
    if (prevRow !== undefined) {
      return {
        ok: false,
        error: `刷题记录备份第 ${prevRow} 条与第 ${i + 1} 条存在重复记录标识 rid "${normalizedRid}"，已中止恢复以防数据丢失`,
      };
    }
    seenRids.set(normalizedRid, i + 1);
    validHist.push({
      rid: normalizedRid,
      id: r.id.trim(),
      r: r.r,
      t: r.t,
      ...(typeof r.d === 'number' && r.d >= 0 ? { d: r.d } : {}),
      ...(r.capped ? { capped: true } : {}),
    });
  }

  if (!opts?.allowEmpty) {
    const curHist = opts?.currentCounts?.historyCount ?? 0;
    const curStar = opts?.currentCounts?.starredCount ?? 0;
    const clearReasons: string[] = [];
    if (validHist.length === 0 && curHist > 0) {
      clearReasons.push(`清空当前本地 ${curHist} 条刷题记录`);
    }
    if (starred !== null && starred.length === 0 && curStar > 0) {
      clearReasons.push(`清空当前本地 ${curStar} 条收藏`);
    }
    if (clearReasons.length > 0) {
      return {
        ok: false,
        needsEmptyConfirm: true,
        error: `恢复该备份将会${clearReasons.join('并')}，请单独确认后再继续`,
      };
    }
    if (validHist.length === 0 && (!starred || starred.length === 0)) {
      return {
        ok: false,
        needsEmptyConfirm: true,
        error: '该刷题记录备份包含 0 条历史记录，恢复将清空当前刷题记录，请单独确认后再执行',
      };
    }
  }

  const lastPracticeTime =
    p.lastPracticeTime === null ||
    (typeof p.lastPracticeTime === 'number' && Number.isFinite(p.lastPracticeTime))
      ? p.lastPracticeTime
      : undefined;

  return {
    ok: true,
    kind: 'history',
    history: validHist,
    starred,
    hiddenMistakeIds,
    lastPracticeTime,
  };
}

function utf8ByteLength(str: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str).byteLength;
  }
  return str.length * 2;
}

function makeOpId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export class SyncEngine {
  readonly userId: string;
  readonly db: QsDatabase;
  private syncTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private inFlightSync: Promise<boolean> | null = null;
  private lastPullAt = 0;
  private destroyed = false;
  private writesPaused = false;
  private channel: BroadcastChannel | null = null;
  private onOnlineBound = () => {
    void this.syncNow();
  };
  private onVisibleBound = () => {
    if (document.visibilityState === 'visible' && Date.now() - this.lastPullAt > 15_000) {
      void this.syncNow();
    }
  };

  constructor(userId: string) {
    this.userId = userId;
    this.db = getUserDb(userId);

    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.onOnlineBound);
      document.addEventListener('visibilitychange', this.onVisibleBound);
      this.pollTimer = setInterval(() => {
        if (document.visibilityState === 'visible') {
          void this.syncNow({ quiet: true });
        }
      }, 60_000);

      if (typeof BroadcastChannel !== 'undefined') {
        try {
          this.channel = new BroadcastChannel(BROADCAST_CHANNEL);
          this.channel.onmessage = (ev) => {
            const msg = ev.data as { userId?: string } | null;
            if (msg?.userId === this.userId) {
              void this.refreshMetaAndNotify();
            }
          };
        } catch {
          this.channel = null;
        }
      }
    }
  }

  destroy(): void {
    this.destroyed = true;
    if (this.syncTimer) clearTimeout(this.syncTimer);
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.onOnlineBound);
      document.removeEventListener('visibilitychange', this.onVisibleBound);
    }
    try {
      this.channel?.close();
    } catch {
      // ignore
    }
    void closeUserDb(this.userId);
  }

  private broadcast(): void {
    try {
      this.channel?.postMessage({ userId: this.userId, ts: Date.now() });
    } catch {
      // ignore
    }
  }

  pauseWrites(): void {
    this.writesPaused = true;
    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
  }

  resumeWrites(): void {
    this.writesPaused = false;
  }

  private assertWritable(): void {
    if (this.destroyed || this.writesPaused) {
      throw new Error('同步引擎已暂停写入，请稍后重试');
    }
  }

  /**
   * Returns exact pending outbox count, or `null` when unavailable / query failed.
   * Callers MUST NEVER treat `null` as zero (R7).
   */
  async getPendingCount(): Promise<number | null> {
    if (this.destroyed) return null;
    try {
      return await this.db.outbox.count();
    } catch {
      return null;
    }
  }

  /**
   * Returns full unsynced status including BOTH normal outbox AND unrepaired quarantined ops (R5+R7).
   * Quarantined ops are NOT uploaded to cloud and must block silent local-DB wipe on sign-out.
   */
  async getUnsyncedStatus(): Promise<UnsyncedStatus> {
    if (this.destroyed) {
      return { ok: false, error: '同步引擎已停止' };
    }
    try {
      const [pendingCount, qRow] = await Promise.all([
        this.db.outbox.count(),
        this.db.meta.get(QUARANTINED_OPS_META_KEY),
      ]);
      const quarantinedCount = Array.isArray(qRow?.value) ? qRow.value.length : 0;
      return { ok: true, pendingCount, quarantinedCount };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  async readQuarantinedOpsStrict(): Promise<
    { ok: true; ops: QuarantinedOutboxOp[] } | { ok: false; error: string }
  > {
    if (this.destroyed) {
      return { ok: false, error: '同步引擎已停止' };
    }
    try {
      const row = await this.db.meta.get(QUARANTINED_OPS_META_KEY);
      return {
        ok: true,
        ops: Array.isArray(row?.value) ? (row.value as QuarantinedOutboxOp[]) : [],
      };
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  async getQuarantinedOps(): Promise<QuarantinedOutboxOp[]> {
    const res = await this.readQuarantinedOpsStrict();
    return res.ok ? res.ops : [];
  }

  async discardQuarantinedOp(
    opId: string,
  ): Promise<{ ok: boolean; removed: boolean; error?: string }> {
    if (this.destroyed || this.writesPaused) {
      return {
        ok: false,
        removed: false,
        error: this.destroyed ? '同步引擎已停止' : '同步引擎已暂停写入，请稍后重试',
      };
    }
    try {
      let removed = false;
      // Atomic read-modify-write inside a single transaction; read failure aborts without touching stored list (P2)
      await this.db.transaction('rw', this.db.meta, async () => {
        const row = await this.db.meta.get(QUARANTINED_OPS_META_KEY);
        const list = Array.isArray(row?.value) ? (row.value as QuarantinedOutboxOp[]) : [];
        const next = list.filter((item) => item.opId !== opId);
        if (next.length !== list.length) {
          removed = true;
          await this.db.meta.put({ key: QUARANTINED_OPS_META_KEY, value: next });
        }
      });
      if (removed) {
        await this.refreshMetaAndNotify();
        this.broadcast();
      }
      return { ok: true, removed };
    } catch (e) {
      return {
        ok: false,
        removed: false,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  async repairAndRetryQuarantinedOp(opId: string): Promise<boolean> {
    this.assertWritable();
    const now = Date.now();
    let newOpId: string | null = null;

    try {
      await this.db.transaction('rw', this.db.outbox, this.db.meta, this.db.questions, async () => {
        const row = await this.db.meta.get(QUARANTINED_OPS_META_KEY);
        const list = Array.isArray(row?.value) ? (row.value as QuarantinedOutboxOp[]) : [];
        const target = list.find((item) => item.opId === opId);
        if (!target || !target.mutation || typeof target.mutation !== 'object') return;

        const raw = structuredClone(target.mutation) as Record<string, unknown>;
        if (raw.op === 'upsert_question' && raw.question && typeof raw.question === 'object') {
          const q = raw.question as Record<string, unknown>;
          if (typeof q.sub === 'string' && q.sub.length > 200) q.sub = q.sub.slice(0, 200);
          if (typeof q.chap === 'string' && q.chap.length > 200) q.chap = q.chap.slice(0, 200);
          if (typeof q.q === 'string' && q.q.length > 20000) q.q = q.q.slice(0, 20000);
          if (typeof q.a === 'string' && q.a.length > 20000) q.a = q.a.slice(0, 20000);
        }
        raw.opId = makeOpId();
        const parsed = SyncMutationSchema.safeParse(raw);
        if (!parsed.success) return;

        if (parsed.data.op === 'upsert_question') {
          const existing = await this.db.questions.get(parsed.data.question.id);
          if (existing) {
            await this.db.questions.put({
              ...existing,
              sub: parsed.data.question.sub,
              chap: parsed.data.question.chap,
              q: parsed.data.question.q,
              a: parsed.data.question.a,
              updatedAt: now,
            });
          }
        }
        await this.db.outbox.add({
          opId: parsed.data.opId,
          op: parsed.data.op,
          mutation: parsed.data,
          createdAt: now,
        });
        await this.db.meta.put({
          key: QUARANTINED_OPS_META_KEY,
          value: list.filter((item) => item.opId !== opId),
        });
        newOpId = parsed.data.opId;
      });
    } catch {
      return false;
    }

    if (!newOpId) return false;
    await this.refreshMetaAndNotify();
    this.broadcast();
    return this.syncAndConfirmOps([newOpId]);
  }

  async refreshMetaAndNotify(): Promise<void> {
    if (this.destroyed) return;
    try {
      const [pendingCount, cursorMeta, versionMeta] = await Promise.all([
        this.db.outbox.count(),
        this.db.meta.get('cursor'),
        this.db.meta.get('version'),
      ]);
      if (this.destroyed) return;
      useSyncStore.getState().setStatus({
        pendingCount,
        cursor: typeof cursorMeta?.value === 'number' ? cursorMeta.value : 0,
        version: typeof versionMeta?.value === 'number' ? versionMeta.value : 0,
      });
      useSyncStore.getState().bumpRevision();
    } catch {
      if (this.destroyed) return;
    }
  }

  private schedulePush(): void {
    if (this.destroyed || this.writesPaused) return;
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => {
      this.syncTimer = null;
      if (this.destroyed || this.writesPaused) return;
      void this.syncNow({ quiet: true });
    }, 400);
  }

  private async enqueueAndNotify(mutations: SyncMutation[]): Promise<void> {
    if (mutations.length > 0) {
      const now = Date.now();
      const rows: OutboxEntry[] = mutations.map((m) => ({
        opId: m.opId,
        op: m.op,
        mutation: m,
        createdAt: now,
      }));
      await this.db.outbox.bulkAdd(rows);
    }
    await this.refreshMetaAndNotify();
    this.broadcast();
    this.schedulePush();
  }

  /* ---------- Optimistic Mutations ---------- */

  async upsertQuestions(questions: Question[], useBaseVersion = false): Promise<void> {
    if (!questions.length) return;
    this.assertWritable();
    const now = Date.now();
    const prepared: Array<{ q: Question; mutation: SyncMutation }> = [];

    for (let i = 0; i < questions.length; i += 1) {
      const q = questions[i];
      const candidateMutation: SyncMutation = {
        opId: makeOpId(),
        op: 'upsert_question',
        question: {
          id: q.id,
          type: q.type,
          q: q.q,
          o: q.o || [],
          a: q.a,
          sub: q.sub,
          chap: q.chap,
          d: q.d || '',
          ...(q.media ? { media: q.media } : {}),
          ...(q.psg ? { psg: q.psg } : {}),
          ...(typeof q.selfCheck === 'boolean' ? { selfCheck: q.selfCheck } : {}),
          _editedAt: q._editedAt ?? now,
        },
      };
      const check = SyncMutationSchema.safeParse(candidateMutation);
      if (!check.success) {
        throw new Error(
          `第 ${i + 1} 题不符合同步契约，已拒绝入队：${check.error.issues[0]?.message || '字段无效'}`,
        );
      }
      prepared.push({ q, mutation: check.data });
    }

    await this.db.transaction('rw', this.db.questions, this.db.outbox, async () => {
      // If a pending bank reset, purge, or unversioned upsert exists in outbox, local version
      // may not match server's monotonically bumped purged version; omit baseVersion to avoid false conflicts.
      let hasBankWideReset = false;
      const unversionedOrPurgedIds = new Set<string>();
      if (useBaseVersion) {
        const pendingOps = await this.db.outbox.toArray();
        for (const p of pendingOps) {
          if (p.mutation.op === 'clear_bank' || p.mutation.op === 'empty_trash') {
            hasBankWideReset = true;
          } else if (p.mutation.op === 'destroy_question') {
            unversionedOrPurgedIds.add(p.mutation.questionId);
          } else if (
            p.mutation.op === 'upsert_question' &&
            p.mutation.baseVersion === undefined
          ) {
            unversionedOrPurgedIds.add(p.mutation.question.id);
          }
        }
      }

      const finalMutations: SyncMutation[] = [];
      for (const item of prepared) {
        const { q } = item;
        const existing = await this.db.questions.get(q.id);
        const allowBaseVersion =
          useBaseVersion &&
          Boolean(existing) &&
          !hasBankWideReset &&
          !unversionedOrPurgedIds.has(q.id);
        const baseVersion = allowBaseVersion && existing ? existing.version : undefined;
        const nextLocal: LocalQuestion = {
          ...q,
          version: (existing?.version ?? 0) + 1,
          deletedAt: null,
          deleteReason: null,
          originalPath: undefined,
          wasStarred: false,
          updatedAt: now,
          _editedAt: q._editedAt ?? now,
        };
        await this.db.questions.put(nextLocal);
        finalMutations.push(
          typeof baseVersion === 'number' && item.mutation.op === 'upsert_question'
            ? { ...item.mutation, baseVersion }
            : item.mutation,
        );
      }
      await this.db.outbox.bulkAdd(
        finalMutations.map((m) => ({ opId: m.opId, op: m.op, mutation: m, createdAt: now })),
      );
    });

    await this.refreshMetaAndNotify();
    this.broadcast();
    this.schedulePush();
  }

  async softDeleteQuestions(ids: string[], reason = 'manual-delete'): Promise<void> {
    if (!ids.length) return;
    this.assertWritable();
    const now = Date.now();
    const mutations: SyncMutation[] = [];

    await this.db.transaction('rw', this.db.questions, this.db.flags, this.db.outbox, async () => {
      for (const id of ids) {
        const existing = await this.db.questions.get(id);
        if (!existing || existing.deletedAt !== null) continue;
        const flag = await this.db.flags.get(id);
        const wasStarred = Boolean(flag?.starred);
        await this.db.questions.put({
          ...existing,
          deletedAt: now,
          deleteReason: reason,
          originalPath: existing.originalPath ?? { sub: existing.sub, chap: existing.chap },
          wasStarred,
          version: existing.version + 1,
          updatedAt: now,
        });
        if (wasStarred && flag) {
          await this.db.flags.put({ ...flag, starred: false, updatedAt: now });
        }
        mutations.push({
          opId: makeOpId(),
          op: 'delete_question',
          questionId: id,
          reason,
          deletedBy: 'user',
          deletedAt: now,
        });
      }
      if (mutations.length) {
        await this.db.outbox.bulkAdd(
          mutations.map((m) => ({ opId: m.opId, op: m.op, mutation: m, createdAt: now })),
        );
      }
    });

    await this.refreshMetaAndNotify();
    this.broadcast();
    this.schedulePush();
  }

  async restoreQuestion(questionId: string, sub?: string, chap?: string): Promise<void> {
    this.assertWritable();
    const now = Date.now();
    let mutation: SyncMutation | null = null;

    await this.db.transaction('rw', this.db.questions, this.db.flags, this.db.outbox, async () => {
      const existing = await this.db.questions.get(questionId);
      if (!existing) return;
      const nextSub = sub?.trim() || existing.originalPath?.sub || existing.sub;
      const nextChap = chap?.trim() || existing.originalPath?.chap || existing.chap;
      await this.db.questions.put({
        ...existing,
        sub: nextSub,
        chap: nextChap,
        deletedAt: null,
        deleteReason: null,
        originalPath: undefined,
        wasStarred: false,
        version: existing.version + 1,
        updatedAt: now,
      });
      if (existing.wasStarred) {
        const flag = await this.db.flags.get(questionId);
        await this.db.flags.put({
          questionId,
          starred: true,
          mistakeHidden: flag?.mistakeHidden ?? false,
          updatedAt: now,
        });
      }
      mutation = {
        opId: makeOpId(),
        op: 'restore_question',
        questionId,
        sub: nextSub,
        chap: nextChap,
      };
      await this.db.outbox.add({ opId: mutation.opId, op: mutation.op, mutation, createdAt: now });
    });

    if (mutation) {
      await this.refreshMetaAndNotify();
      this.broadcast();
      this.schedulePush();
    }
  }

  async restoreQuestionsBatch(questionIds: string[]): Promise<void> {
    if (!questionIds.length) return;
    this.assertWritable();
    const now = Date.now();
    const mutations: SyncMutation[] = [];

    await this.db.transaction('rw', this.db.questions, this.db.flags, this.db.outbox, async () => {
      for (const questionId of questionIds) {
        const existing = await this.db.questions.get(questionId);
        if (!existing) continue;
        const nextSub = existing.originalPath?.sub || existing.sub;
        const nextChap = existing.originalPath?.chap || existing.chap;
        await this.db.questions.put({
          ...existing,
          sub: nextSub,
          chap: nextChap,
          deletedAt: null,
          deleteReason: null,
          originalPath: undefined,
          wasStarred: false,
          version: existing.version + 1,
          updatedAt: now,
        });
        if (existing.wasStarred) {
          const flag = await this.db.flags.get(questionId);
          await this.db.flags.put({
            questionId,
            starred: true,
            mistakeHidden: flag?.mistakeHidden ?? false,
            updatedAt: now,
          });
        }
        mutations.push({
          opId: makeOpId(),
          op: 'restore_question',
          questionId,
          sub: nextSub,
          chap: nextChap,
        });
      }
      if (mutations.length) {
        await this.db.outbox.bulkAdd(
          mutations.map((m) => ({ opId: m.opId, op: m.op, mutation: m, createdAt: now })),
        );
      }
    });

    if (mutations.length) {
      await this.refreshMetaAndNotify();
      this.broadcast();
      this.schedulePush();
    }
  }

  async destroyQuestion(questionId: string): Promise<void> {
    await this.destroyQuestionsBatch([questionId]);
  }

  async destroyQuestionsBatch(questionIds: string[]): Promise<void> {
    if (!questionIds.length) return;
    this.assertWritable();
    const now = Date.now();
    const mutations: SyncMutation[] = [];
    await this.db.transaction('rw', this.db.questions, this.db.flags, this.db.outbox, async () => {
      await this.db.questions.bulkDelete(questionIds);
      for (const questionId of questionIds) {
        const flag = await this.db.flags.get(questionId);
        if (flag?.starred) {
          await this.db.flags.put({ ...flag, starred: false, updatedAt: now });
        }
        mutations.push({ opId: makeOpId(), op: 'destroy_question', questionId });
      }
      await this.db.outbox.bulkAdd(
        mutations.map((m) => ({ opId: m.opId, op: m.op, mutation: m, createdAt: now })),
      );
    });
    await this.refreshMetaAndNotify();
    this.broadcast();
    this.schedulePush();
  }

  async emptyTrash(): Promise<void> {
    this.assertWritable();
    const now = Date.now();
    await this.db.transaction('rw', this.db.questions, this.db.outbox, async () => {
      const trashIds = await this.db.questions
        .filter((q) => q.deletedAt !== null)
        .primaryKeys();
      await this.db.questions.bulkDelete(trashIds);
      const m: SyncMutation = { opId: makeOpId(), op: 'empty_trash' };
      await this.db.outbox.add({ opId: m.opId, op: m.op, mutation: m, createdAt: now });
    });
    await this.refreshMetaAndNotify();
    this.broadcast();
    this.schedulePush();
  }

  async appendHistory(entries: HistoryEntry[]): Promise<void> {
    if (!entries.length) return;
    this.assertWritable();
    const now = Date.now();
    let maxT = 0;
    for (const e of entries) if (e.t > maxT) maxT = e.t;

    await this.db.transaction('rw', this.db.history, this.db.meta, this.db.outbox, async () => {
      await this.db.history.bulkPut(entries);
      const prevMeta = await this.db.meta.get('lastPracticeTime');
      const prevT = typeof prevMeta?.value === 'number' ? prevMeta.value : 0;
      const nextT = Math.max(prevT, maxT);
      await this.db.meta.put({ key: 'lastPracticeTime', value: nextT });
      const rows: OutboxEntry[] = [];
      for (let i = 0; i < entries.length; i += HISTORY_CHUNK_SIZE) {
        const chunk = entries.slice(i, i + HISTORY_CHUNK_SIZE);
        const m: SyncMutation = {
          opId: makeOpId(),
          op: 'append_history',
          entries: chunk,
          lastPracticeTime: nextT,
        };
        rows.push({ opId: m.opId, op: m.op, mutation: m, createdAt: now });
      }
      await this.db.outbox.bulkAdd(rows);
    });

    await this.refreshMetaAndNotify();
    this.broadcast();
    this.schedulePush();
  }

  async updateHistoryEntry(
    rid: string,
    patch: { r: boolean; expectedQuestionId?: string; expectedAnsweredAt?: number },
  ): Promise<{ ok: boolean; reason?: 'not_found' | 'target_mismatch' }> {
    if (!rid) return { ok: false, reason: 'not_found' };
    this.assertWritable();
    const now = Date.now();
    let outcome: { ok: boolean; reason?: 'not_found' | 'target_mismatch' } = {
      ok: false,
      reason: 'not_found',
    };
    await this.db.transaction('rw', this.db.history, this.db.outbox, async () => {
      const existing = await this.db.history.get(rid);
      if (!existing) {
        outcome = { ok: false, reason: 'not_found' };
        return;
      }
      // Round-7 P1: Verify local history row still represents the caller's exact question & timestamp
      // before mutating or constructing update_history (never infer target from a pulled replacement row!)
      if (
        (patch.expectedQuestionId !== undefined && existing.id !== patch.expectedQuestionId) ||
        (patch.expectedAnsweredAt !== undefined && existing.t !== patch.expectedAnsweredAt)
      ) {
        outcome = { ok: false, reason: 'target_mismatch' };
        return;
      }

      const verifiedQuestionId = patch.expectedQuestionId ?? existing.id;
      const verifiedAnsweredAt = patch.expectedAnsweredAt ?? existing.t;
      await this.db.history.put({ ...existing, r: patch.r });

      // Bind update_history to the exact attempt (questionId + answeredAt) and any pending append opId
      const pendingOps = await this.db.outbox.orderBy('seq').toArray();
      let dependsOnOpId: string | undefined;
      for (let i = pendingOps.length - 1; i >= 0; i -= 1) {
        const pm = pendingOps[i].mutation;
        if (
          pm.op === 'append_history' &&
          pm.entries.some(
            (e) => e.rid === rid && e.id === verifiedQuestionId && e.t === verifiedAnsweredAt,
          )
        ) {
          dependsOnOpId = pm.opId;
          break;
        }
      }

      const m: SyncMutation = {
        opId: makeOpId(),
        op: 'update_history',
        rid,
        r: patch.r,
        questionId: verifiedQuestionId,
        answeredAt: verifiedAnsweredAt,
        ...(dependsOnOpId ? { dependsOnOpId } : {}),
      };
      await this.db.outbox.add({ opId: m.opId, op: m.op, mutation: m, createdAt: now });
      outcome = { ok: true };
    });
    if (outcome.ok) {
      await this.refreshMetaAndNotify();
      this.broadcast();
      this.schedulePush();
    }
    return outcome;
  }

  /**
   * Compatibility helper for legacy unfinished quiz snapshots that predated `historyRid` (F10).
   * Locates the most recent history entry for `questionId` (preferring an exact/near timestamp match)
   * so self-override can update in-place instead of appending a duplicate record.
   */
  async findLatestHistoryRidForQuestion(
    questionId: string,
    nearTimestamp?: number,
  ): Promise<string | null> {
    if (this.destroyed || !questionId) return null;
    try {
      const rows = await this.db.history.where('id').equals(questionId).toArray();
      if (!rows.length) return null;
      if (typeof nearTimestamp === 'number' && Number.isFinite(nearTimestamp)) {
        rows.sort(
          (a, b) =>
            Math.abs(a.t - nearTimestamp) - Math.abs(b.t - nearTimestamp) || b.t - a.t,
        );
        return rows[0]?.rid ?? null;
      }
      rows.sort((a, b) => b.t - a.t);
      return rows[0]?.rid ?? null;
    } catch {
      return null;
    }
  }

  async clearHistory(): Promise<void> {
    this.assertWritable();
    const now = Date.now();
    await this.db.transaction(
      'rw',
      this.db.history,
      this.db.flags,
      this.db.meta,
      this.db.outbox,
      async () => {
        await this.db.history.clear();
        const hiddenFlags = await this.db.flags.filter((f) => f.mistakeHidden).toArray();
        for (const f of hiddenFlags) {
          await this.db.flags.put({ ...f, mistakeHidden: false, updatedAt: now });
        }
        await this.db.meta.put({ key: 'lastPracticeTime', value: null });
        const m: SyncMutation = { opId: makeOpId(), op: 'clear_history' };
        await this.db.outbox.add({ opId: m.opId, op: m.op, mutation: m, createdAt: now });
      },
    );
    await this.refreshMetaAndNotify();
    this.broadcast();
    this.schedulePush();
  }

  async clearBank(): Promise<void> {
    this.assertWritable();
    const now = Date.now();
    await this.db.transaction('rw', this.db.questions, this.db.flags, this.db.outbox, async () => {
      const activeIds = await this.db.questions
        .filter((q) => q.deletedAt === null)
        .primaryKeys();
      await this.db.questions.bulkDelete(activeIds);
      const starred = await this.db.flags.filter((f) => f.starred).toArray();
      for (const f of starred) {
        await this.db.flags.put({ ...f, starred: false, updatedAt: now });
      }
      const m: SyncMutation = { opId: makeOpId(), op: 'clear_bank' };
      await this.db.outbox.add({ opId: m.opId, op: m.op, mutation: m, createdAt: now });
    });
    await this.refreshMetaAndNotify();
    this.broadcast();
    this.schedulePush();
  }

  async setFlag(
    questionId: string,
    patch: { starred?: boolean; mistakeHidden?: boolean },
  ): Promise<void> {
    await this.setFlagsBatch([questionId], patch);
  }

  async setFlagsBatch(
    questionIds: string[],
    patch: { starred?: boolean; mistakeHidden?: boolean },
  ): Promise<void> {
    if (!questionIds.length) return;
    this.assertWritable();
    const now = Date.now();
    const mutations: SyncMutation[] = [];
    await this.db.transaction('rw', this.db.flags, this.db.outbox, async () => {
      for (const questionId of questionIds) {
        const existing = await this.db.flags.get(questionId);
        const next = {
          questionId,
          starred: patch.starred !== undefined ? patch.starred : (existing?.starred ?? false),
          mistakeHidden:
            patch.mistakeHidden !== undefined
              ? patch.mistakeHidden
              : (existing?.mistakeHidden ?? false),
          updatedAt: now,
        };
        await this.db.flags.put(next);
        mutations.push({
          opId: makeOpId(),
          op: 'set_flag',
          questionId,
          ...(patch.starred !== undefined ? { starred: patch.starred } : {}),
          ...(patch.mistakeHidden !== undefined ? { mistakeHidden: patch.mistakeHidden } : {}),
          updatedAt: now,
        });
      }
      await this.db.outbox.bulkAdd(
        mutations.map((m) => ({ opId: m.opId, op: m.op, mutation: m, createdAt: now })),
      );
    });
    await this.refreshMetaAndNotify();
    this.broadcast();
    this.schedulePush();
  }

  async restoreHiddenMistakes(): Promise<void> {
    this.assertWritable();
    const now = Date.now();
    await this.db.transaction('rw', this.db.flags, this.db.outbox, async () => {
      const hidden = await this.db.flags.filter((f) => f.mistakeHidden).toArray();
      for (const f of hidden) {
        await this.db.flags.put({ ...f, mistakeHidden: false, updatedAt: now });
      }
      const m: SyncMutation = { opId: makeOpId(), op: 'restore_hidden_mistakes' };
      await this.db.outbox.add({ opId: m.opId, op: m.op, mutation: m, createdAt: now });
    });
    await this.refreshMetaAndNotify();
    this.broadcast();
    this.schedulePush();
  }

  async renameSubject(oldSub: string, newSub: string): Promise<void> {
    const clean = newSub.trim();
    if (!clean || clean === oldSub) return;
    if (clean.length > 200) {
      throw new Error('科目名称不能超过 200 字符');
    }
    if (!isSafeKey(clean)) {
      throw new Error('科目名称不合法');
    }
    const targets = await this.db.questions
      .filter((q) => q.deletedAt === null && q.sub === oldSub)
      .toArray();
    if (!targets.length) return;
    const updated = targets.map((q) => ({ ...q, sub: clean, _editedAt: Date.now() }));
    await this.upsertQuestions(updated, false);
  }

  async renameChapter(sub: string, oldChap: string, newChap: string): Promise<void> {
    const clean = newChap.trim();
    if (!clean || clean === oldChap) return;
    if (clean.length > 200) {
      throw new Error('章节名称不能超过 200 字符');
    }
    if (!isSafeKey(clean)) {
      throw new Error('章节名称不合法');
    }
    const targets = await this.db.questions
      .filter((q) => q.deletedAt === null && q.sub === sub && q.chap === oldChap)
      .toArray();
    if (!targets.length) return;
    const updated = targets.map((q) => ({ ...q, chap: clean, _editedAt: Date.now() }));
    await this.upsertQuestions(updated, false);
  }

  async updateMeta(patch: { bankName?: string | null; lastPracticeTime?: number | null }): Promise<void> {
    this.assertWritable();
    const now = Date.now();
    await this.db.transaction('rw', this.db.meta, this.db.outbox, async () => {
      if (patch.bankName !== undefined) {
        await this.db.meta.put({ key: 'bankName', value: patch.bankName });
      }
      if (patch.lastPracticeTime !== undefined) {
        await this.db.meta.put({ key: 'lastPracticeTime', value: patch.lastPracticeTime });
      }
      const m: SyncMutation = {
        opId: makeOpId(),
        op: 'update_meta',
        ...(patch.bankName !== undefined ? { bankName: patch.bankName } : {}),
        ...(patch.lastPracticeTime !== undefined ? { lastPracticeTime: patch.lastPracticeTime } : {}),
      };
      await this.db.outbox.add({ opId: m.opId, op: m.op, mutation: m, createdAt: now });
    });
    await this.refreshMetaAndNotify();
    this.broadcast();
    this.schedulePush();
  }

  async saveEnglishProgress(
    paperId: string,
    payload: { answers: Record<string, string>; graded: boolean; result: Record<string, unknown> | null },
  ): Promise<void> {
    this.assertWritable();
    const now = Date.now();
    const record: LocalEnglishProgress = {
      paperId,
      answers: payload.answers,
      graded: payload.graded,
      result: payload.result,
      updatedAt: now,
    };
    await this.db.transaction('rw', this.db.englishProgress, this.db.outbox, async () => {
      await this.db.englishProgress.put(record);
      const m: SyncMutation = {
        opId: makeOpId(),
        op: 'upsert_english_progress',
        paperId,
        answers: payload.answers,
        graded: payload.graded,
        result: payload.result,
        updatedAt: now,
      };
      await this.db.outbox.add({ opId: m.opId, op: m.op, mutation: m, createdAt: now });
    });
    await this.refreshMetaAndNotify();
    this.broadcast();
    this.schedulePush();
  }

  /**
   * Ensures every mutation in `opIds` has actually been pushed and acknowledged
   * (removed from outbox). If an earlier in-flight sync was already past its push
   * phase when these ops were enqueued, runs a fresh follow-up sync round (R6).
   */
  async syncAndConfirmOps(opIds: string[]): Promise<boolean> {
    if (this.destroyed) return false;
    if (!opIds.length) return this.syncNow();
    const targetSet = new Set(opIds);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const ok = await this.syncNow();
      if (this.destroyed) return false;
      let remaining: number;
      try {
        remaining = await this.db.outbox.where('opId').anyOf(opIds).count();
      } catch {
        return false;
      }
      const qRes = await this.readQuarantinedOpsStrict();
      if (!qRes.ok) return false;
      // Any target op moved to quarantine was rejected and NEVER counts as synced (P1)
      if (qRes.ops.some((q) => targetSet.has(q.opId))) return false;
      if (remaining === 0) return ok;
      if (!ok) return false;
      // Earlier in-flight sync completed without pushing these newly enqueued ops -> loop once more
    }

    let stillRemaining: number;
    try {
      stillRemaining = await this.db.outbox.where('opId').anyOf(opIds).count();
    } catch {
      return false;
    }
    const qRes = await this.readQuarantinedOpsStrict();
    if (!qRes.ok) return false;
    return stillRemaining === 0 && !qRes.ops.some((q) => targetSet.has(q.opId));
  }

  async restoreFromBackup(
    type: 'bank' | 'history',
    payload: unknown,
    opts?: { allowEmpty?: boolean },
  ): Promise<{ synced: boolean }> {
    this.assertWritable();
    const [curBankCount, curHistoryCount, curStarredCount] = await Promise.all([
      this.db.questions.filter((q) => q.deletedAt === null).count(),
      this.db.history.count(),
      this.db.flags.filter((f) => f.starred).count(),
    ]);
    const validated = validateBackupRestorePayload(type, payload, {
      ...opts,
      currentCounts: {
        bankCount: curBankCount,
        historyCount: curHistoryCount,
        starredCount: curStarredCount,
      },
    });
    if (!validated.ok) {
      throw new Error(validated.error);
    }

    const now = Date.now();
    const restoreOpIds: string[] = [];

    if (validated.kind === 'bank') {
      const mutations: SyncMutation[] = [{ opId: makeOpId(), op: 'clear_bank' }];
      for (const q of validated.questions) {
        const m: SyncMutation = {
          opId: makeOpId(),
          op: 'upsert_question',
          question: {
            id: q.id,
            type: q.type,
            q: q.q,
            o: q.o || [],
            a: q.a,
            sub: q.sub,
            chap: q.chap,
            d: q.d || '',
            ...(q.media ? { media: q.media } : {}),
            ...(q.psg ? { psg: q.psg } : {}),
            ...(typeof q.selfCheck === 'boolean' ? { selfCheck: q.selfCheck } : {}),
            _editedAt: q._editedAt ?? now,
          },
        };
        const checked = SyncMutationSchema.safeParse(m);
        if (!checked.success) {
          throw new Error(
            `备份题目 "${q.id}" 不符合同步契约：${checked.error.issues[0]?.message || '格式无效'}`,
          );
        }
        mutations.push(checked.data);
      }

      // Single atomic local IndexedDB transaction (R3)
      await this.db.transaction('rw', this.db.questions, this.db.flags, this.db.outbox, async () => {
        const activeIds = await this.db.questions
          .filter((q) => q.deletedAt === null)
          .primaryKeys();
        if (activeIds.length) {
          await this.db.questions.bulkDelete(activeIds);
        }
        const starred = await this.db.flags.filter((f) => f.starred).toArray();
        for (const f of starred) {
          await this.db.flags.put({ ...f, starred: false, updatedAt: now });
        }

        const localRows: LocalQuestion[] = validated.questions.map((q) => ({
          ...q,
          version: 1,
          deletedAt: null,
          deleteReason: null,
          originalPath: undefined,
          wasStarred: false,
          updatedAt: now,
          _editedAt: q._editedAt ?? now,
        }));
        if (localRows.length) {
          await this.db.questions.bulkPut(localRows);
        }

        // Read-back verification inside the same transaction (R3)
        const storedActiveIds = new Set(
          await this.db.questions.filter((q) => q.deletedAt === null).primaryKeys(),
        );
        if (
          storedActiveIds.size !== validated.questions.length ||
          validated.questions.some((q) => !storedActiveIds.has(q.id))
        ) {
          throw new Error('题库本地写入核对失败，已回滚本次恢复');
        }

        const outboxRows: OutboxEntry[] = mutations.map((m) => {
          restoreOpIds.push(m.opId);
          return { opId: m.opId, op: m.op, mutation: m, createdAt: now };
        });
        await this.db.outbox.bulkAdd(outboxRows);
      });
    } else {
      let maxT = 0;
      for (const e of validated.history) if (e.t > maxT) maxT = e.t;
      const nextLastPractice =
        validated.history.length > 0
          ? Math.max(
              maxT,
              typeof validated.lastPracticeTime === 'number' ? validated.lastPracticeTime : 0,
            )
          : (validated.lastPracticeTime ?? null);

      // Single atomic local IndexedDB transaction (R3)
      await this.db.transaction(
        'rw',
        this.db.history,
        this.db.flags,
        this.db.meta,
        this.db.outbox,
        async () => {
          const mutations: SyncMutation[] = [{ opId: makeOpId(), op: 'clear_history' }];

          await this.db.history.clear();
          const hiddenFlags = await this.db.flags.filter((f) => f.mistakeHidden).toArray();
          for (const f of hiddenFlags) {
            await this.db.flags.put({ ...f, mistakeHidden: false, updatedAt: now });
          }
          await this.db.meta.put({ key: 'lastPracticeTime', value: nextLastPractice });

          if (validated.history.length) {
            await this.db.history.bulkPut(validated.history);
            for (let i = 0; i < validated.history.length; i += HISTORY_CHUNK_SIZE) {
              mutations.push({
                opId: makeOpId(),
                op: 'append_history',
                entries: validated.history.slice(i, i + HISTORY_CHUNK_SIZE),
                lastPracticeTime: nextLastPractice,
              });
            }
          }

          // Read-back verification inside the same transaction (R3)
          const storedRids = new Set(await this.db.history.toCollection().primaryKeys());
          if (
            storedRids.size !== validated.history.length ||
            validated.history.some((h) => !storedRids.has(h.rid))
          ) {
            throw new Error('刷题记录本地写入核对失败（存在丢失或标识冲突），已回滚本次恢复');
          }

          if (validated.starred !== null) {
            const targetStarred = new Set(validated.starred);
            const currentStarredRows = await this.db.flags.filter((f) => f.starred).toArray();
            const currentStarredSet = new Set(currentStarredRows.map((f) => f.questionId));
            const toUnstar = currentStarredRows
              .map((f) => f.questionId)
              .filter((qid) => !targetStarred.has(qid));
            const toStar = Array.from(targetStarred).filter((qid) => !currentStarredSet.has(qid));

            for (const qid of toUnstar) {
              const existing = await this.db.flags.get(qid);
              await this.db.flags.put({
                questionId: qid,
                starred: false,
                mistakeHidden: existing?.mistakeHidden ?? false,
                updatedAt: now,
              });
              mutations.push({
                opId: makeOpId(),
                op: 'set_flag',
                questionId: qid,
                starred: false,
                updatedAt: now,
              });
            }
            for (const qid of toStar) {
              const existing = await this.db.flags.get(qid);
              await this.db.flags.put({
                questionId: qid,
                starred: true,
                mistakeHidden: existing?.mistakeHidden ?? false,
                updatedAt: now,
              });
              mutations.push({
                opId: makeOpId(),
                op: 'set_flag',
                questionId: qid,
                starred: true,
                updatedAt: now,
              });
            }
          }

          if (validated.hiddenMistakeIds && validated.hiddenMistakeIds.length > 0) {
            for (const qid of validated.hiddenMistakeIds) {
              const existing = await this.db.flags.get(qid);
              await this.db.flags.put({
                questionId: qid,
                starred: existing?.starred ?? false,
                mistakeHidden: true,
                updatedAt: now,
              });
              mutations.push({
                opId: makeOpId(),
                op: 'set_flag',
                questionId: qid,
                mistakeHidden: true,
                updatedAt: now,
              });
            }
          }

          const outboxRows: OutboxEntry[] = mutations.map((m) => {
            restoreOpIds.push(m.opId);
            return { opId: m.opId, op: m.op, mutation: m, createdAt: now };
          });
          await this.db.outbox.bulkAdd(outboxRows);
        },
      );
    }

    await this.refreshMetaAndNotify();
    this.broadcast();
    const synced = await this.syncAndConfirmOps(restoreOpIds);
    return { synced };
  }

  /* ---------- Core Two-Phase Sync ---------- */

  async migrateLegacyEnglishLocalStorage(): Promise<void> {
    if (this.destroyed || this.writesPaused) return;
    const done = await this.db.meta.get('migratedLegacyEnglish');
    if (done?.value === true) return;
    try {
      if (localStorage.getItem('qs_eng_session_migrated_global') === '1') {
        await this.db.meta.put({ key: 'migratedLegacyEnglish', value: true });
        return;
      }
    } catch {
      // ignore localStorage access failures
    }

    const toMigrate: Array<{
      storageKey: string;
      paperId: string;
      answers: Record<string, string>;
      graded: boolean;
      result: Record<string, unknown> | null;
    }> = [];

    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key || !key.startsWith('qs_eng_session_')) continue;
        if (key === 'qs_eng_session_migrated_global') continue;
        const paperId = key.slice('qs_eng_session_'.length);
        if (!paperId) continue;
        const existing = await this.db.englishProgress.get(paperId);
        if (existing) continue;
        const raw = JSON.parse(localStorage.getItem(key) || 'null') as {
          answers?: Record<string, string>;
          graded?: boolean;
          result?: Record<string, unknown> | null;
        } | null;
        if (raw && raw.answers && Object.keys(raw.answers).length > 0) {
          toMigrate.push({
            storageKey: key,
            paperId,
            answers: raw.answers,
            graded: Boolean(raw.graded),
            result: raw.result || null,
          });
        }
      }
    } catch {
      // ignore localStorage access failures
    }

    for (const item of toMigrate) {
      if (this.destroyed || this.writesPaused) return;
      await this.saveEnglishProgress(item.paperId, {
        answers: item.answers,
        graded: item.graded,
        result: item.result,
      });
      try {
        localStorage.removeItem(item.storageKey);
      } catch {
        // ignore
      }
    }
    if (this.destroyed || this.writesPaused) return;
    try {
      localStorage.setItem('qs_eng_session_migrated_global', '1');
    } catch {
      // ignore
    }
    await this.db.meta.put({ key: 'migratedLegacyEnglish', value: true });
  }

  syncNow(opts?: { quiet?: boolean }): Promise<boolean> {
    if (this.inFlightSync) return this.inFlightSync;
    this.inFlightSync = this._doSyncNow(opts).finally(() => {
      this.inFlightSync = null;
    });
    return this.inFlightSync;
  }

  private async _doSyncNow(opts?: { quiet?: boolean }): Promise<boolean> {
    if (this.destroyed) return false;
    const currentToken = getStoredToken();
    const tokenClaims = currentToken ? parseJwtSub(currentToken) : null;
    if (tokenClaims && tokenClaims.id !== this.userId) {
      return false;
    }

    const syncStore = useSyncStore.getState();

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      syncStore.setStatus({ status: 'offline' });
      return false;
    }

    syncStore.setStatus({ status: 'syncing', lastError: null });

    try {
      // 0. Self-heal any legacy oversized append_history op (> 2000 entries) before pushing
      const headOversized = await this.db.outbox
        .filter((o) => o.mutation.op === 'append_history' && o.mutation.entries.length > 2000)
        .toArray();
      if (headOversized.length > 0) {
        await this.db.transaction('rw', this.db.outbox, async () => {
          const allOps = await this.db.outbox.orderBy('seq').toArray();
          const rebuilt: OutboxEntry[] = [];
          const splitChunkMap = new Map<string, { byRid: Map<string, string>; fallback: string }>();
          for (const item of allOps) {
            if (item.mutation.op === 'append_history' && item.mutation.entries.length > 2000) {
              const { entries, lastPracticeTime } = item.mutation;
              const byRid = new Map<string, string>();
              let firstChunkOpId = '';
              for (let i = 0; i < entries.length; i += HISTORY_CHUNK_SIZE) {
                const chunkEntries = entries.slice(i, i + HISTORY_CHUNK_SIZE);
                const chunkOpId = makeOpId();
                if (!firstChunkOpId) firstChunkOpId = chunkOpId;
                for (const ce of chunkEntries) {
                  if (ce && typeof ce.rid === 'string' && !byRid.has(ce.rid)) {
                    byRid.set(ce.rid, chunkOpId);
                  }
                }
                const m: SyncMutation = {
                  opId: chunkOpId,
                  op: 'append_history',
                  entries: chunkEntries,
                  ...(lastPracticeTime !== undefined ? { lastPracticeTime } : {}),
                };
                rebuilt.push({ opId: m.opId, op: m.op, mutation: m, createdAt: item.createdAt });
              }
              if (firstChunkOpId) {
                splitChunkMap.set(item.opId, { byRid, fallback: firstChunkOpId });
              }
            } else if (
              item.mutation.op === 'update_history' &&
              item.mutation.dependsOnOpId &&
              splitChunkMap.has(item.mutation.dependsOnOpId)
            ) {
              const mapped = splitChunkMap.get(item.mutation.dependsOnOpId)!;
              const reboundOpId = mapped.byRid.get(item.mutation.rid) || mapped.fallback;
              rebuilt.push({
                opId: item.opId,
                op: item.op,
                mutation: { ...item.mutation, dependsOnOpId: reboundOpId },
                createdAt: item.createdAt,
              });
            } else {
              rebuilt.push({
                opId: item.opId,
                op: item.op,
                mutation: item.mutation,
                createdAt: item.createdAt,
              });
            }
          }
          await this.db.outbox.clear();
          if (rebuilt.length) await this.db.outbox.bulkAdd(rebuilt);
        });
      }

      // 1. Push Outbox in count- and byte-bounded batches, quarantining any legacy invalid ops
      //    or server-rejected ops atomically so healthy ops still push without losing rejected data (R5/P1).
      let hadRejectedOps = false;
      while (!this.destroyed) {
        const candidates = await this.db.outbox.orderBy('seq').limit(PUSH_BATCH_SIZE).toArray();
        if (!candidates.length) break;

        const invalidOps: QuarantinedOutboxOp[] = [];
        const validCandidates: OutboxEntry[] = [];
        for (const item of candidates) {
          const parsed = SyncMutationSchema.safeParse(item.mutation);
          if (!parsed.success) {
            invalidOps.push({
              opId: item.opId,
              op: item.op,
              reason: parsed.error.issues[0]?.message || '不符合云端同步契约',
              mutation: item.mutation,
              quarantinedAt: Date.now(),
            });
          } else {
            validCandidates.push({ ...item, mutation: parsed.data });
          }
        }

        if (invalidOps.length > 0) {
          hadRejectedOps = true;
          await this.db.transaction('rw', this.db.outbox, this.db.meta, async () => {
            const existingRow = await this.db.meta.get(QUARANTINED_OPS_META_KEY);
            const existingList = Array.isArray(existingRow?.value)
              ? (existingRow.value as QuarantinedOutboxOp[])
              : [];
            const seen = new Set(existingList.map((x) => x.opId));
            // Never cap/truncate quarantined ops — retain all entries until user repairs, exports, or discards (R5)
            const merged = [
              ...existingList,
              ...invalidOps.filter((x) => !seen.has(x.opId)),
            ];
            await this.db.meta.put({ key: QUARANTINED_OPS_META_KEY, value: merged });
            await this.db.outbox.where('opId').anyOf(invalidOps.map((x) => x.opId)).delete();
          });
          if (!opts?.quiet && !this.destroyed) {
            useUiStore
              .getState()
              .pushToast(
                `已隔离 ${invalidOps.length} 条格式异常的同步项（保留原内容，可在账户页修复或导出），其余改动已继续同步`,
                'warning',
              );
          }
          if (!validCandidates.length) continue;
        }

        const batch: OutboxEntry[] = [];
        let batchBytes = 64;
        let batchHistoryEntries = 0;
        for (const item of validCandidates) {
          const itemBytes = utf8ByteLength(JSON.stringify(item.mutation)) + 2;
          const itemHistCount =
            item.mutation.op === 'append_history' ? item.mutation.entries.length : 0;
          if (
            batch.length > 0 &&
            (batchBytes + itemBytes > MAX_PUSH_BATCH_BYTES ||
              batchHistoryEntries + itemHistCount > MAX_PUSH_HISTORY_ENTRIES)
          ) {
            break;
          }
          batch.push(item);
          batchBytes += itemBytes;
          batchHistoryEntries += itemHistCount;
        }

        const batchByOpId = new Map(batch.map((b) => [b.opId, b]));
        const res = await syncApi.push(
          batch.map((b) => b.mutation),
          this.userId,
        );
        if (this.destroyed) return false;

        let conflictNotified = false;
        let removedCount = 0;
        let serverRejectedCount = 0;

        await this.db.transaction(
          'rw',
          this.db.outbox,
          this.db.questions,
          this.db.meta,
          async () => {
            const opsToRemove: string[] = [];
            const rejectedToQuarantine: QuarantinedOutboxOp[] = [];

            for (const item of res.results) {
              if (item.status === 'conflict' && item.serverQuestion) {
                if (item.serverQuestion.purged) {
                  await this.db.questions.delete(item.serverQuestion.id);
                } else {
                  await this.db.questions.put({
                    ...item.serverQuestion,
                    version: item.serverQuestion.version ?? item.serverVersion ?? 1,
                    deletedAt:
                      item.serverQuestion.deletedAt !== undefined
                        ? item.serverQuestion.deletedAt
                        : item.serverDeleted
                          ? Date.now()
                          : null,
                    updatedAt: item.serverQuestion.updatedAt ?? Date.now(),
                  });
                }
                conflictNotified = true;
                opsToRemove.push(item.opId);
              } else if (
                item.status === 'applied' ||
                item.status === 'duplicate' ||
                (item.status === 'not_found' && item.op !== 'update_history')
              ) {
                if (item.status === 'applied' && item.op === 'upsert_question' && typeof item.version === 'number') {
                  const orig = batchByOpId.get(item.opId);
                  const qid =
                    orig?.mutation.op === 'upsert_question' ? orig.mutation.question.id : null;
                  if (qid) {
                    const localRow = await this.db.questions.get(qid);
                    if (localRow && localRow.version !== item.version) {
                      await this.db.questions.update(qid, { version: item.version });
                    }
                  }
                }
                opsToRemove.push(item.opId);
              } else {
                // P1 & P2: Server rejected this op (invalid, non-question conflict, or update_history not_found).
                // Move atomically into quarantinedOps with original payload + reason; NEVER treat as applied
                // and NEVER recreate deleted history on not_found!
                const orig = batchByOpId.get(item.opId);
                rejectedToQuarantine.push({
                  opId: item.opId,
                  op: item.op,
                  reason:
                    item.error ||
                    (item.status === 'not_found'
                      ? '目标作答记录在云端已不存在（可能已在其他设备清空），本次改判未生效'
                      : item.status === 'conflict'
                        ? '服务端检测到记录冲突，已拒绝写入'
                        : '服务端校验拒绝该同步操作'),
                  mutation: orig?.mutation ?? { opId: item.opId, op: item.op },
                  quarantinedAt: Date.now(),
                });
                opsToRemove.push(item.opId);
              }
            }

            if (rejectedToQuarantine.length > 0) {
              serverRejectedCount = rejectedToQuarantine.length;
              hadRejectedOps = true;
              const existingRow = await this.db.meta.get(QUARANTINED_OPS_META_KEY);
              const existingList = Array.isArray(existingRow?.value)
                ? (existingRow.value as QuarantinedOutboxOp[])
                : [];
              const seen = new Set(existingList.map((x) => x.opId));
              const merged = [
                ...existingList,
                ...rejectedToQuarantine.filter((x) => !seen.has(x.opId)),
              ];
              await this.db.meta.put({ key: QUARANTINED_OPS_META_KEY, value: merged });
            }

            removedCount = opsToRemove.length;
            if (opsToRemove.length) {
              await this.db.outbox.where('opId').anyOf(opsToRemove).delete();
            }
          },
        );

        if (serverRejectedCount > 0 && !opts?.quiet && !this.destroyed) {
          useUiStore
            .getState()
            .pushToast(
              `有 ${serverRejectedCount} 条记录被服务端拒绝并转入隔离区（其余正常记录已同步），请在账户页查看或导出`,
              'warning',
            );
        }
        if (conflictNotified && !opts?.quiet && !this.destroyed) {
          useUiStore.getState().pushToast('检测到云端较新版本，已自动合并更新', 'warning');
        }
        if (removedCount === 0) break;
      }

      if (this.destroyed) return false;

      // 2. Pull incremental changes since cursor
      const cursorRow = await this.db.meta.get('cursor');
      const curCursor = typeof cursorRow?.value === 'number' ? cursorRow.value : 0;
      const pull = await syncApi.pull(curCursor, this.userId);
      if (this.destroyed) return false;
      this.lastPullAt = Date.now();

      await this.db.transaction(
        'rw',
        [this.db.questions, this.db.history, this.db.flags, this.db.englishProgress, this.db.meta, this.db.outbox],
        async () => {
          // Guard against overwriting any items created/modified *while* pull was in flight
          const stillPending = await this.db.outbox.orderBy('seq').toArray();
          const pendingQuestionIds = new Set<string>();
          const pendingFlagIds = new Set<string>();
          const pendingEnglishIds = new Set<string>();
          let hasPendingClearBank = false;
          let hasPendingEmptyTrash = false;
          let hasPendingClearHistory = false;
          let hasPendingRestoreHidden = false;
          let hasPendingBankName = false;
          let pendingMaxLastPracticeTime: number | null = null;
          let hasPendingNullLastPracticeTime = false;
          let pendingHistoryEntries: HistoryEntry[] = [];
          const pendingHistoryUpdates = new Map<string, boolean>();

          for (const p of stillPending) {
            if (p.mutation.op === 'upsert_question') pendingQuestionIds.add(p.mutation.question.id);
            else if (
              p.mutation.op === 'delete_question' ||
              p.mutation.op === 'restore_question' ||
              p.mutation.op === 'destroy_question'
            ) {
              pendingQuestionIds.add(p.mutation.questionId);
              pendingFlagIds.add(p.mutation.questionId);
            } else if (p.mutation.op === 'set_flag') {
              pendingFlagIds.add(p.mutation.questionId);
            } else if (p.mutation.op === 'upsert_english_progress') {
              pendingEnglishIds.add(p.mutation.paperId);
            } else if (p.mutation.op === 'clear_bank') {
              hasPendingClearBank = true;
            } else if (p.mutation.op === 'empty_trash') {
              hasPendingEmptyTrash = true;
            } else if (p.mutation.op === 'clear_history') {
              hasPendingClearHistory = true;
              pendingHistoryEntries = [];
              pendingHistoryUpdates.clear();
              pendingMaxLastPracticeTime = null;
              hasPendingNullLastPracticeTime = true;
            } else if (p.mutation.op === 'restore_hidden_mistakes') {
              hasPendingRestoreHidden = true;
            } else if (p.mutation.op === 'append_history') {
              pendingHistoryEntries.push(...p.mutation.entries);
              for (const e of p.mutation.entries) {
                if (typeof e.t === 'number' && Number.isFinite(e.t)) {
                  pendingMaxLastPracticeTime = Math.max(pendingMaxLastPracticeTime ?? 0, e.t);
                  hasPendingNullLastPracticeTime = false;
                }
              }
              if (typeof p.mutation.lastPracticeTime === 'number' && Number.isFinite(p.mutation.lastPracticeTime)) {
                pendingMaxLastPracticeTime = Math.max(
                  pendingMaxLastPracticeTime ?? 0,
                  p.mutation.lastPracticeTime,
                );
                hasPendingNullLastPracticeTime = false;
              }
            } else if (p.mutation.op === 'update_history') {
              pendingHistoryUpdates.set(p.mutation.rid, p.mutation.r);
            } else if (p.mutation.op === 'update_meta') {
              if (p.mutation.bankName !== undefined) {
                hasPendingBankName = true;
              }
              if (p.mutation.lastPracticeTime === null) {
                pendingMaxLastPracticeTime = null;
                hasPendingNullLastPracticeTime = true;
              } else if (
                typeof p.mutation.lastPracticeTime === 'number' &&
                Number.isFinite(p.mutation.lastPracticeTime)
              ) {
                pendingMaxLastPracticeTime = Math.max(
                  pendingMaxLastPracticeTime ?? 0,
                  p.mutation.lastPracticeTime,
                );
                hasPendingNullLastPracticeTime = false;
              }
            }
          }

          if (pull.historyResetRequired) {
            await this.db.history.clear();
          }

          for (const q of pull.questions) {
            if (pendingQuestionIds.has(q.id)) continue;
            if (hasPendingClearBank && !q.purged && q.deletedAt === null) continue;
            if (hasPendingEmptyTrash && !q.purged && q.deletedAt !== null) continue;
            if (q.purged) {
              await this.db.questions.delete(q.id);
            } else {
              await this.db.questions.put({
                ...q,
                version: q.version ?? 1,
                deletedAt: q.deletedAt ?? null,
                updatedAt: q.updatedAt ?? Date.now(),
              });
            }
          }

          if (!hasPendingClearHistory && pull.history.length > 0) {
            await this.db.history.bulkPut(
              pull.history.map((h) => ({
                rid: h.rid,
                id: h.id,
                r: pendingHistoryUpdates.has(h.rid) ? pendingHistoryUpdates.get(h.rid)! : h.r,
                t: h.t,
                ...(typeof h.d === 'number' ? { d: h.d } : {}),
                ...(h.capped ? { capped: h.capped } : {}),
              })),
            );
          }

          if (pull.historyResetRequired && pendingHistoryEntries.length > 0) {
            await this.db.history.bulkPut(
              pendingHistoryEntries.map((h) =>
                pendingHistoryUpdates.has(h.rid) ? { ...h, r: pendingHistoryUpdates.get(h.rid)! } : h,
              ),
            );
          }

          for (const f of pull.flags) {
            if (pendingFlagIds.has(f.questionId)) continue;
            await this.db.flags.put({
              questionId: f.questionId,
              starred: hasPendingClearBank ? false : f.starred,
              mistakeHidden:
                hasPendingRestoreHidden || hasPendingClearHistory ? false : f.mistakeHidden,
              updatedAt: f.updatedAt,
            });
          }

          for (const ep of pull.englishProgress) {
            if (pendingEnglishIds.has(ep.paperId)) continue;
            await this.db.englishProgress.put({
              paperId: ep.paperId,
              answers: ep.answers || {},
              graded: Boolean(ep.graded),
              result: ep.result || null,
              updatedAt: ep.updatedAt,
            });
          }

          await this.db.meta.put({ key: 'cursor', value: pull.cursor });
          await this.db.meta.put({ key: 'version', value: pull.version });
          if (pull.meta.bankName !== undefined && !hasPendingBankName) {
            await this.db.meta.put({ key: 'bankName', value: pull.meta.bankName });
          }
          if (!hasPendingClearHistory && !hasPendingNullLastPracticeTime && pull.meta.lastPracticeTime !== undefined) {
            const nextLastPrac =
              pendingMaxLastPracticeTime !== null
                ? Math.max(
                    pendingMaxLastPracticeTime,
                    typeof pull.meta.lastPracticeTime === 'number' ? pull.meta.lastPracticeTime : 0,
                  )
                : pull.meta.lastPracticeTime;
            await this.db.meta.put({ key: 'lastPracticeTime', value: nextLastPrac });
          }
        },
      );

      if (this.destroyed) return false;
      await this.migrateLegacyEnglishLocalStorage();
      if (this.destroyed) return false;

      const pendingCount = await this.db.outbox.count();
      const cursorNow = (await this.db.meta.get('cursor'))?.value;
      const versionNow = (await this.db.meta.get('version'))?.value;
      if (this.destroyed) return false;

      useSyncStore.getState().setStatus({
        status: hadRejectedOps ? 'error' : 'synced',
        pendingCount,
        lastSyncedAt: Date.now(),
        lastError: hadRejectedOps
          ? '部分同步项被服务端拒绝或格式异常，已转入隔离区等待处理'
          : null,
        cursor: typeof cursorNow === 'number' ? cursorNow : 0,
        version: typeof versionNow === 'number' ? versionNow : 0,
      });
      useSyncStore.getState().bumpRevision();
      if (pendingCount > 0 && !this.writesPaused) {
        this.schedulePush();
      }
      // P1: Never report full sync success when ops in this round were rejected/quarantined
      return !hadRejectedOps;
    } catch (err) {
      if (this.destroyed) return false;
      if (err instanceof ApiError && err.status === 409 && err.message === 'ACCOUNT_MISMATCH') {
        return false;
      }
      const pendingCount = await this.db.outbox.count().catch(() => 0);
      if (this.destroyed) return false;
      if (err instanceof ApiError && err.status === 401) {
        useSyncStore.getState().setStatus({
          status: 'auth_expired',
          pendingCount,
          lastError: '登录凭证已过期，请重新登录以同步变更',
        });
        return false;
      }
      const msg = err instanceof Error ? err.message : String(err);
      useSyncStore.getState().setStatus({
        status: typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'error',
        pendingCount,
        lastError: msg,
      });
      return false;
    }
  }
}

let activeEngine: SyncEngine | null = null;

export function startSyncEngine(userId: string): SyncEngine {
  if (activeEngine && activeEngine.userId === userId) {
    return activeEngine;
  }
  if (activeEngine) {
    activeEngine.destroy();
  }
  activeEngine = new SyncEngine(userId);
  void activeEngine.refreshMetaAndNotify().then(() => activeEngine?.syncNow({ quiet: true }));
  return activeEngine;
}

export function getSyncEngine(): SyncEngine | null {
  return activeEngine;
}

export function stopSyncEngine(): void {
  if (activeEngine) {
    activeEngine.destroy();
    activeEngine = null;
  }
  useSyncStore.getState().reset();
}
