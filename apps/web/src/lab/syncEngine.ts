import {
  LabSyncMutationSchema,
  parseLabSettings,
  type FsrsRating,
  type LabConfidence,
  type LabHistoryEntry,
  type LabSettings,
  type LabSyncMutation,
} from '@qs/shared';
import { ApiError, getStoredToken, labSyncApi, parseJwtSub } from '@/lib/api';
import {
  closeLabDb,
  getLabDb,
  type LabOutboxEntry,
  type QsLabDatabase,
} from '@/lab/db';
import { useLabSyncStore } from '@/lab/useLabSyncStore';
import { useUiStore } from '@/store/useUiStore';

const LAB_BROADCAST_CHANNEL = 'qs_lab_sync';
const PUSH_BATCH_SIZE = 400;
const HISTORY_CHUNK_SIZE = 1000;
const MAX_PUSH_BATCH_BYTES = 4 * 1024 * 1024;
const MAX_PUSH_HISTORY_ENTRIES = 5000;
const LAB_QUARANTINED_OPS_META_KEY = 'labQuarantinedOps';

export interface LabQuarantinedOutboxOp {
  opId: string;
  op: string;
  reason: string;
  mutation: unknown;
  quarantinedAt: number;
}

export type LabUnsyncedStatus =
  | { ok: true; pendingCount: number; quarantinedCount: number }
  | { ok: false; error: string };

export interface LabSplitRetryResult {
  status: 'synced' | 'partial' | 'pending' | 'unconfirmed' | 'failed';
  confirmedCount: number;
  pendingCount: number;
  quarantinedCount: number;
  dependentConfirmedCount?: number;
  dependentPendingCount?: number;
  dependentQuarantinedCount?: number;
  error?: string;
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
  return `lab-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export class LabSyncEngine {
  readonly userId: string;
  readonly db: QsLabDatabase;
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
      void this.syncNow({ quiet: true });
    }
  };

  constructor(userId: string) {
    this.userId = userId;
    this.db = getLabDb(userId);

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
          this.channel = new BroadcastChannel(LAB_BROADCAST_CHANNEL);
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
    void closeLabDb(this.userId);
  }

  private broadcast(): void {
    try {
      this.channel?.postMessage({ userId: this.userId, ts: Date.now() });
    } catch {
      // ignore
    }
  }

  async refreshMetaAndNotify(): Promise<void> {
    if (this.destroyed) return;
    try {
      const [pendingCount, cursorMeta, bankCursorMeta, versionMeta] = await Promise.all([
        this.db.outbox.count(),
        this.db.meta.get('labCursor'),
        this.db.meta.get('bankCursor'),
        this.db.meta.get('version'),
      ]);
      if (this.destroyed) return;
      useLabSyncStore.getState().setStatus({
        pendingCount,
        cursor: typeof cursorMeta?.value === 'number' ? cursorMeta.value : 0,
        bankCursor: typeof bankCursorMeta?.value === 'number' ? bankCursorMeta.value : 0,
        version: typeof versionMeta?.value === 'number' ? versionMeta.value : 0,
      });
      useLabSyncStore.getState().bumpRevision();
    } catch {
      if (this.destroyed) return;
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
      throw new Error('精练同步引擎已暂停写入，请稍后重试');
    }
  }

  private schedulePush(): void {
    if (this.destroyed || this.writesPaused) return;
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => {
      this.syncTimer = null;
      void this.syncNow({ quiet: true });
    }, 350);
  }

  private async enqueueAndNotify(mutations: LabSyncMutation[]): Promise<void> {
    this.assertWritable();
    if (mutations.length > 0) {
      const now = Date.now();
      const rows: LabOutboxEntry[] = mutations.map((m) => ({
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

  /* ---------- Isolated Lab Mutations ---------- */

  async getPendingCount(): Promise<number | null> {
    if (this.destroyed) return null;
    try {
      return await this.db.outbox.count();
    } catch {
      return null;
    }
  }

  async getUnsyncedStatus(): Promise<LabUnsyncedStatus> {
    if (this.destroyed) {
      return { ok: false, error: '精练同步引擎已停止' };
    }
    try {
      const [pendingCount, qRow] = await Promise.all([
        this.db.outbox.count(),
        this.db.meta.get(LAB_QUARANTINED_OPS_META_KEY),
      ]);
      const quarantinedCount = Array.isArray(qRow?.value) ? qRow.value.length : 0;
      return { ok: true, pendingCount, quarantinedCount };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  async readQuarantinedOpsStrict(): Promise<
    { ok: true; ops: LabQuarantinedOutboxOp[] } | { ok: false; error: string }
  > {
    if (this.destroyed) {
      return { ok: false, error: '精练同步引擎已停止' };
    }
    try {
      const row = await this.db.meta.get(LAB_QUARANTINED_OPS_META_KEY);
      return {
        ok: true,
        ops: Array.isArray(row?.value) ? (row.value as LabQuarantinedOutboxOp[]) : [],
      };
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  async getQuarantinedOps(): Promise<LabQuarantinedOutboxOp[]> {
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
        error: this.writesPaused ? '精练同步引擎已暂停写入，请稍后重试' : '精练同步引擎已停止',
      };
    }
    try {
      let removed = false;
      await this.db.transaction('rw', this.db.meta, async () => {
        const row = await this.db.meta.get(LAB_QUARANTINED_OPS_META_KEY);
        const list = Array.isArray(row?.value) ? (row.value as LabQuarantinedOutboxOp[]) : [];
        const next = list.filter((item) => item.opId !== opId);
        if (next.length !== list.length) {
          removed = true;
          await this.db.meta.put({ key: LAB_QUARANTINED_OPS_META_KEY, value: next });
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

  /**
   * Ensures every mutation in `opIds` (and any co-scheduled `dependentOpIds`) has been processed
   * by a push round, even if an earlier `syncNow()` was paused on `pull` when `opIds` were enqueued
   * (Round-7 P2). Distinguishes IndexedDB read errors (`confirmed: false`) from empty quarantine
   * (Round-8 P2-01).
   */
  async syncAndConfirmOps(
    opIds: string[],
    opts?: { quiet?: boolean; dependentOpIds?: string[] },
  ): Promise<{
    confirmed: boolean;
    confirmedCount: number;
    pendingCount: number;
    quarantinedCount: number;
    dependentConfirmedCount: number;
    dependentPendingCount: number;
    dependentQuarantinedCount: number;
    error?: string;
  }> {
    const depIds = opts?.dependentOpIds ?? [];
    const allIds = depIds.length ? [...opIds, ...depIds] : opIds;
    if (this.destroyed) {
      return {
        confirmed: false,
        confirmedCount: 0,
        pendingCount: opIds.length,
        quarantinedCount: 0,
        dependentConfirmedCount: 0,
        dependentPendingCount: depIds.length,
        dependentQuarantinedCount: 0,
        error: '精练同步引擎已停止',
      };
    }
    if (!allIds.length) {
      return {
        confirmed: true,
        confirmedCount: 0,
        pendingCount: 0,
        quarantinedCount: 0,
        dependentConfirmedCount: 0,
        dependentPendingCount: 0,
        dependentQuarantinedCount: 0,
      };
    }
    const targetSet = new Set(opIds);
    const depSet = new Set(depIds);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const joinedExisting = Boolean(this.inFlightSync);
      const ok = await this.syncNow(opts?.quiet ? { quiet: true } : undefined);
      if (this.destroyed) {
        return {
          confirmed: false,
          confirmedCount: 0,
          pendingCount: opIds.length,
          quarantinedCount: 0,
          dependentConfirmedCount: 0,
          dependentPendingCount: depIds.length,
          dependentQuarantinedCount: 0,
          error: '精练同步引擎已停止',
        };
      }
      let stillInOutboxAll: number;
      try {
        stillInOutboxAll = await this.db.outbox.where('opId').anyOf(allIds).count();
      } catch (e) {
        return {
          confirmed: false,
          confirmedCount: 0,
          pendingCount: opIds.length,
          quarantinedCount: 0,
          dependentConfirmedCount: 0,
          dependentPendingCount: depIds.length,
          dependentQuarantinedCount: 0,
          error: e instanceof Error ? e.message : String(e),
        };
      }
      if (stillInOutboxAll === 0) break;
      if (!ok && !joinedExisting) break;
      // Earlier in-flight sync completed its pull without pushing these new opIds -> run one fresh round
    }

    let stillPrimaryPending: number;
    let stillDepPending: number;
    try {
      stillPrimaryPending = opIds.length
        ? await this.db.outbox.where('opId').anyOf(opIds).count()
        : 0;
      stillDepPending = depIds.length
        ? await this.db.outbox.where('opId').anyOf(depIds).count()
        : 0;
    } catch (e) {
      return {
        confirmed: false,
        confirmedCount: 0,
        pendingCount: opIds.length,
        quarantinedCount: 0,
        dependentConfirmedCount: 0,
        dependentPendingCount: depIds.length,
        dependentQuarantinedCount: 0,
        error: e instanceof Error ? e.message : String(e),
      };
    }
    const qRes = await this.readQuarantinedOpsStrict();
    if (!qRes.ok) {
      return {
        confirmed: false,
        confirmedCount: 0,
        pendingCount: stillPrimaryPending,
        quarantinedCount: 0,
        dependentConfirmedCount: 0,
        dependentPendingCount: stillDepPending,
        dependentQuarantinedCount: 0,
        error: qRes.error,
      };
    }
    const quarantinedTargetCount = qRes.ops.filter((q) => targetSet.has(q.opId)).length;
    const confirmedCount = Math.max(0, opIds.length - stillPrimaryPending - quarantinedTargetCount);
    const depQuarantinedCount = depSet.size
      ? qRes.ops.filter((q) => depSet.has(q.opId)).length
      : 0;
    const depConfirmedCount = Math.max(0, depIds.length - stillDepPending - depQuarantinedCount);
    return {
      confirmed: true,
      confirmedCount,
      pendingCount: stillPrimaryPending,
      quarantinedCount: quarantinedTargetCount,
      dependentConfirmedCount: depConfirmedCount,
      dependentPendingCount: stillDepPending,
      dependentQuarantinedCount: depQuarantinedCount,
    };
  }

  /**
   * Splits a rejected multi-entry `lab_append_history` batch into individual single-entry ops
   * (or re-enqueues a single op with a fresh opId):
   * - Valid sub-items are enqueued into outbox.
   * - Schema-invalid sub-items (e.g. conf=4) are atomically retained as child quarantined entries
   *   with their raw values and validation errors (Round-7 P1: NEVER dropped!).
   * - Any dependent quarantined `lab_update_history` pointing at this parent `opId` is rebound
   *   to its matching split child `opId` by `(rid, questionId, answeredAt)` (Round-7 conditional fix).
   * - Waits via `syncAndConfirmOps(newOpIds)` so an in-flight pull never causes premature success (Round-7 P2).
   */
  async splitAndRetryQuarantinedOp(opId: string): Promise<LabSplitRetryResult> {
    if (this.destroyed || this.writesPaused) {
      return {
        status: 'failed',
        confirmedCount: 0,
        pendingCount: 0,
        quarantinedCount: 0,
        ...(this.writesPaused ? { error: '精练同步引擎已暂停写入，请稍后重试' } : {}),
      };
    }
    // Round-9 P2: Wait for any in-flight sync round to settle before reordering/rebinding
    // outbox and quarantine records so an active push never races with our transaction.
    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    while (this.inFlightSync && !this.destroyed) {
      try {
        await this.inFlightSync;
      } catch {
        // ignore prior sync failure; we only need the round settled
      }
    }
    if (this.destroyed) {
      return { status: 'failed', confirmedCount: 0, pendingCount: 0, quarantinedCount: 0 };
    }

    const now = Date.now();
    const newOpIds: string[] = [];
    const reboundPendingOpIds: string[] = [];
    let invalidChildrenCount = 0;
    let found = false;

    try {
      await this.db.transaction('rw', this.db.outbox, this.db.meta, async () => {
        const row = await this.db.meta.get(LAB_QUARANTINED_OPS_META_KEY);
        const list = Array.isArray(row?.value) ? (row.value as LabQuarantinedOutboxOp[]) : [];
        const target = list.find((item) => item.opId === opId);
        if (!target || !target.mutation || typeof target.mutation !== 'object') return;
        found = true;

        const raw = structuredClone(target.mutation) as Record<string, unknown>;
        const outboxRows: LabOutboxEntry[] = [];
        const invalidChildren: LabQuarantinedOutboxOp[] = [];
        const childOpIdByAttempt = new Map<string, string>();

        if (raw.op === 'lab_append_history' && Array.isArray(raw.entries) && raw.entries.length > 1) {
          for (const entry of raw.entries) {
            const childOpId = makeOpId();
            const candidate = {
              opId: childOpId,
              op: 'lab_append_history' as const,
              entries: [entry],
              ...(raw.lastPracticeTime !== undefined
                ? { lastPracticeTime: raw.lastPracticeTime }
                : {}),
            };
            const parsed = LabSyncMutationSchema.safeParse(candidate);
            if (parsed.success) {
              newOpIds.push(parsed.data.opId);
              outboxRows.push({
                opId: parsed.data.opId,
                op: parsed.data.op,
                mutation: parsed.data,
                createdAt: now,
              });
              if (parsed.data.op === 'lab_append_history' && parsed.data.entries[0]) {
                const e0 = parsed.data.entries[0];
                childOpIdByAttempt.set(`${e0.rid}::${e0.id}::${e0.t}`, parsed.data.opId);
              }
            } else {
              invalidChildren.push({
                opId: childOpId,
                op: 'lab_append_history',
                reason: parsed.error.issues[0]?.message || '拆分后子项不符合精练同步契约',
                mutation: candidate,
                quarantinedAt: now,
              });
            }
          }
        } else {
          const nextOpId = makeOpId();
          raw.opId = nextOpId;
          const parsed = LabSyncMutationSchema.safeParse(raw);
          if (parsed.success) {
            newOpIds.push(parsed.data.opId);
            outboxRows.push({
              opId: parsed.data.opId,
              op: parsed.data.op,
              mutation: parsed.data,
              createdAt: now,
            });
            // Round-8 P2-02: single-entry lab_append_history retry must also rebind dependent updates
            if (parsed.data.op === 'lab_append_history') {
              for (const entry of parsed.data.entries) {
                childOpIdByAttempt.set(`${entry.rid}::${entry.id}::${entry.t}`, parsed.data.opId);
              }
            }
          } else {
            invalidChildren.push({
              opId: target.opId,
              op: target.op,
              reason: parsed.error.issues[0]?.message || target.reason,
              mutation: target.mutation,
              quarantinedAt: target.quarantinedAt,
            });
          }
        }

        invalidChildrenCount = invalidChildren.length;
        if (outboxRows.length > 0) {
          await this.db.outbox.bulkAdd(outboxRows);
        }

        // Round-9 P2: Rebind any pending outbox lab_update_history ops that depended on this
        // parent opId AND re-append them strictly AFTER `outboxRows` (delete old seq + add new seq),
        // preserving their relative order while leaving all unrelated outbox ops untouched.
        if (childOpIdByAttempt.size > 0) {
          const pendingUpdates = await this.db.outbox
            .where('op')
            .equals('lab_update_history')
            .toArray();
          pendingUpdates.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
          for (const row of pendingUpdates) {
            if (row.mutation.op !== 'lab_update_history') continue;
            const m = row.mutation;
            if (
              m.dependsOnOpId === opId &&
              typeof m.questionId === 'string' &&
              typeof m.answeredAt === 'number'
            ) {
              const rebound = childOpIdByAttempt.get(`${m.rid}::${m.questionId}::${m.answeredAt}`);
              if (rebound && row.seq !== undefined) {
                await this.db.outbox.delete(row.seq);
                await this.db.outbox.add({
                  opId: row.opId,
                  op: row.op,
                  mutation: { ...m, dependsOnOpId: rebound },
                  createdAt: row.createdAt,
                });
                reboundPendingOpIds.push(row.opId);
              }
            }
          }
        }

        // Rebind any other quarantined lab_update_history ops that depended on this parent opId
        const remainingList = list
          .filter((item) => item.opId !== opId)
          .map((item) => {
            if (
              childOpIdByAttempt.size > 0 &&
              item.op === 'lab_update_history' &&
              item.mutation &&
              typeof item.mutation === 'object'
            ) {
              const m = item.mutation as Record<string, unknown>;
              if (
                m.dependsOnOpId === opId &&
                typeof m.rid === 'string' &&
                typeof m.questionId === 'string' &&
                typeof m.answeredAt === 'number'
              ) {
                const rebound = childOpIdByAttempt.get(`${m.rid}::${m.questionId}::${m.answeredAt}`);
                if (rebound) {
                  return {
                    ...item,
                    mutation: { ...m, dependsOnOpId: rebound },
                  };
                }
              }
            }
            return item;
          });

        await this.db.meta.put({
          key: LAB_QUARANTINED_OPS_META_KEY,
          value: [...remainingList, ...invalidChildren],
        });
      });
    } catch {
      return { status: 'failed', confirmedCount: 0, pendingCount: 0, quarantinedCount: 0 };
    }

    if (!found) {
      return { status: 'failed', confirmedCount: 0, pendingCount: 0, quarantinedCount: 0 };
    }

    await this.refreshMetaAndNotify();
    this.broadcast();

    if (!newOpIds.length) {
      return {
        status: 'failed',
        confirmedCount: 0,
        pendingCount: 0,
        quarantinedCount: invalidChildrenCount,
      };
    }

    const syncRes = await this.syncAndConfirmOps(newOpIds, {
      quiet: true,
      dependentOpIds: reboundPendingOpIds,
    });
    const hasDependents = reboundPendingOpIds.length > 0;
    const depExtra = hasDependents
      ? {
          dependentConfirmedCount: syncRes.dependentConfirmedCount,
          dependentPendingCount: syncRes.dependentPendingCount,
          dependentQuarantinedCount: syncRes.dependentQuarantinedCount,
        }
      : {};

    if (!syncRes.confirmed) {
      return {
        status: 'unconfirmed',
        confirmedCount: 0,
        pendingCount: syncRes.pendingCount + syncRes.dependentPendingCount,
        quarantinedCount: invalidChildrenCount,
        ...depExtra,
        error: syncRes.error,
      };
    }

    const totalQuarantined =
      invalidChildrenCount + syncRes.quarantinedCount + syncRes.dependentQuarantinedCount;
    const totalPending = syncRes.pendingCount + syncRes.dependentPendingCount;
    let status: LabSplitRetryResult['status'];
    if (syncRes.pendingCount > 0 && syncRes.confirmedCount === 0 && totalQuarantined === 0) {
      status = 'pending';
    } else if (
      totalPending === 0 &&
      totalQuarantined === 0 &&
      syncRes.confirmedCount === newOpIds.length &&
      syncRes.dependentConfirmedCount === reboundPendingOpIds.length
    ) {
      status = 'synced';
    } else if (syncRes.confirmedCount > 0 || syncRes.dependentConfirmedCount > 0) {
      status = 'partial';
    } else if (totalPending > 0) {
      status = 'pending';
    } else {
      status = 'failed';
    }

    return {
      status,
      confirmedCount: syncRes.confirmedCount,
      pendingCount: totalPending,
      quarantinedCount: totalQuarantined,
      ...depExtra,
    };
  }

  async appendHistory(entries: LabHistoryEntry[]): Promise<void> {
    this.assertWritable();
    if (!entries.length) return;
    const now = Date.now();
    let maxT = 0;
    for (const e of entries) if (e.t > maxT) maxT = e.t;

    await this.db.transaction('rw', this.db.history, this.db.meta, this.db.outbox, async () => {
      await this.db.history.bulkPut(entries);
      const prevMeta = await this.db.meta.get('lastPracticeTime');
      const prevT = typeof prevMeta?.value === 'number' ? prevMeta.value : 0;
      const nextT = Math.max(prevT, maxT);
      await this.db.meta.put({ key: 'lastPracticeTime', value: nextT });
      const rows: LabOutboxEntry[] = [];
      for (let i = 0; i < entries.length; i += HISTORY_CHUNK_SIZE) {
        const m: LabSyncMutation = {
          opId: makeOpId(),
          op: 'lab_append_history',
          entries: entries.slice(i, i + HISTORY_CHUNK_SIZE),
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
    patch: {
      r?: boolean;
      conf?: LabConfidence;
      rating?: FsrsRating;
      expectedQuestionId?: string;
      expectedAnsweredAt?: number;
    },
  ): Promise<{ ok: boolean; reason?: 'not_found' | 'target_mismatch' }> {
    this.assertWritable();
    if (!rid) return { ok: false, reason: 'not_found' };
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
      // Round-7 P1: Verify local history row still matches caller's exact question & timestamp
      if (
        (patch.expectedQuestionId !== undefined && existing.id !== patch.expectedQuestionId) ||
        (patch.expectedAnsweredAt !== undefined && existing.t !== patch.expectedAnsweredAt)
      ) {
        outcome = { ok: false, reason: 'target_mismatch' };
        return;
      }

      const verifiedQuestionId = patch.expectedQuestionId ?? existing.id;
      const verifiedAnsweredAt = patch.expectedAnsweredAt ?? existing.t;
      const nextEntry: LabHistoryEntry = {
        ...existing,
        ...(patch.r !== undefined ? { r: patch.r } : {}),
        ...(patch.conf !== undefined ? { conf: patch.conf } : {}),
        ...(patch.rating !== undefined ? { rating: patch.rating } : {}),
      };
      await this.db.history.put(nextEntry);

      // Bind lab_update_history to the exact attempt (questionId + answeredAt) and any pending append opId
      const pendingOps = await this.db.outbox.orderBy('seq').toArray();
      let dependsOnOpId: string | undefined;
      for (let i = pendingOps.length - 1; i >= 0; i -= 1) {
        const pm = pendingOps[i].mutation;
        if (
          pm.op === 'lab_append_history' &&
          pm.entries.some(
            (e) => e.rid === rid && e.id === verifiedQuestionId && e.t === verifiedAnsweredAt,
          )
        ) {
          dependsOnOpId = pm.opId;
          break;
        }
      }

      const m: LabSyncMutation = {
        opId: makeOpId(),
        op: 'lab_update_history',
        rid,
        ...(patch.r !== undefined ? { r: patch.r } : {}),
        ...(patch.conf !== undefined ? { conf: patch.conf } : {}),
        ...(patch.rating !== undefined ? { rating: patch.rating } : {}),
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
        const m: LabSyncMutation = { opId: makeOpId(), op: 'lab_clear_history' };
        await this.db.outbox.add({ opId: m.opId, op: m.op, mutation: m, createdAt: now });
      },
    );
    await this.refreshMetaAndNotify();
    this.broadcast();
    this.schedulePush();
  }

  async setFlag(
    questionId: string,
    patch: { starred?: boolean; mistakeHidden?: boolean },
  ): Promise<void> {
    this.assertWritable();
    const now = Date.now();
    await this.db.transaction('rw', this.db.flags, this.db.outbox, async () => {
      const existing = await this.db.flags.get(questionId);
      const next = {
        questionId,
        starred: patch.starred !== undefined ? patch.starred : (existing?.starred ?? false),
        mistakeHidden:
          patch.mistakeHidden !== undefined ? patch.mistakeHidden : (existing?.mistakeHidden ?? false),
        updatedAt: now,
      };
      await this.db.flags.put(next);
      const m: LabSyncMutation = {
        opId: makeOpId(),
        op: 'lab_set_flag',
        questionId,
        ...(patch.starred !== undefined ? { starred: patch.starred } : {}),
        ...(patch.mistakeHidden !== undefined ? { mistakeHidden: patch.mistakeHidden } : {}),
        updatedAt: now,
      };
      await this.db.outbox.add({ opId: m.opId, op: m.op, mutation: m, createdAt: now });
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
      const m: LabSyncMutation = { opId: makeOpId(), op: 'lab_restore_hidden_mistakes' };
      await this.db.outbox.add({ opId: m.opId, op: m.op, mutation: m, createdAt: now });
    });
    await this.refreshMetaAndNotify();
    this.broadcast();
    this.schedulePush();
  }

  async updateSettings(next: LabSettings): Promise<void> {
    this.assertWritable();
    const clean = parseLabSettings(next);
    const now = Date.now();
    await this.db.transaction('rw', this.db.meta, this.db.outbox, async () => {
      await this.db.meta.put({ key: 'settings', value: clean });
      // Coalesce any existing pending settings mutations so rapid drags/toggles stay atomic and compact
      const existingSettingsOps = await this.db.outbox
        .filter((o) => o.mutation.op === 'lab_update_settings')
        .toArray();
      if (existingSettingsOps.length > 0) {
        await this.db.outbox
          .where('opId')
          .anyOf(existingSettingsOps.map((o) => o.opId))
          .delete();
      }
      const m: LabSyncMutation = {
        opId: makeOpId(),
        op: 'lab_update_settings',
        settings: clean,
      };
      await this.db.outbox.add({ opId: m.opId, op: m.op, mutation: m, createdAt: now });
    });
    await this.refreshMetaAndNotify();
    this.broadcast();
    this.schedulePush();
  }

  syncNow(opts?: { quiet?: boolean }): Promise<boolean> {
    if (this.inFlightSync) return this.inFlightSync;
    this.inFlightSync = this._doSyncNow(opts).finally(() => {
      this.inFlightSync = null;
    });
    return this.inFlightSync;
  }

  private async _doSyncNow(_opts?: { quiet?: boolean }): Promise<boolean> {
    if (this.destroyed) return false;
    const currentToken = getStoredToken();
    const tokenClaims = currentToken ? parseJwtSub(currentToken) : null;
    if (tokenClaims && tokenClaims.id !== this.userId) {
      return false;
    }

    const syncStore = useLabSyncStore.getState();

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      syncStore.setStatus({ status: 'offline' });
      return false;
    }

    syncStore.setStatus({ status: 'syncing', lastError: null });

    try {
      const headOversized = await this.db.outbox
        .filter((o) => o.mutation.op === 'lab_append_history' && o.mutation.entries.length > 2000)
        .toArray();
      if (headOversized.length > 0) {
        await this.db.transaction('rw', this.db.outbox, async () => {
          const allOps = await this.db.outbox.orderBy('seq').toArray();
          const rebuilt: LabOutboxEntry[] = [];
          const reboundExact = new Map<string, string>();
          const reboundByRid = new Map<string, string>();
          for (const item of allOps) {
            if (item.mutation.op === 'lab_append_history' && item.mutation.entries.length > 2000) {
              const oldOpId = item.opId;
              const { entries, lastPracticeTime } = item.mutation;
              for (let i = 0; i < entries.length; i += HISTORY_CHUNK_SIZE) {
                const slice = entries.slice(i, i + HISTORY_CHUNK_SIZE);
                const m: LabSyncMutation = {
                  opId: makeOpId(),
                  op: 'lab_append_history',
                  entries: slice,
                  ...(lastPracticeTime !== undefined ? { lastPracticeTime } : {}),
                };
                for (const entry of slice) {
                  reboundExact.set(`${oldOpId}::${entry.rid}::${entry.id}::${entry.t}`, m.opId);
                  reboundByRid.set(`${oldOpId}::${entry.rid}`, m.opId);
                }
                rebuilt.push({ opId: m.opId, op: m.op, mutation: m, createdAt: item.createdAt });
              }
            } else if (item.mutation.op === 'lab_update_history' && item.mutation.dependsOnOpId) {
              const oldDep = item.mutation.dependsOnOpId;
              const exactKey =
                item.mutation.questionId !== undefined && item.mutation.answeredAt !== undefined
                  ? `${oldDep}::${item.mutation.rid}::${item.mutation.questionId}::${item.mutation.answeredAt}`
                  : null;
              const nextDep =
                (exactKey ? reboundExact.get(exactKey) : undefined) ??
                reboundByRid.get(`${oldDep}::${item.mutation.rid}`) ??
                oldDep;
              const nextMutation: LabSyncMutation =
                nextDep !== oldDep ? { ...item.mutation, dependsOnOpId: nextDep } : item.mutation;
              rebuilt.push({
                opId: item.opId,
                op: item.op,
                mutation: nextMutation,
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

      let hadRejectedOps = false;
      while (!this.destroyed) {
        const candidates = await this.db.outbox.orderBy('seq').limit(PUSH_BATCH_SIZE).toArray();
        if (!candidates.length) break;

        const invalidOps: LabQuarantinedOutboxOp[] = [];
        const validCandidates: LabOutboxEntry[] = [];
        for (const item of candidates) {
          const parsed = LabSyncMutationSchema.safeParse(item.mutation);
          if (!parsed.success) {
            invalidOps.push({
              opId: item.opId,
              op: item.op,
              reason: parsed.error.issues[0]?.message || '不符合精练云端同步契约',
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
            const existingRow = await this.db.meta.get(LAB_QUARANTINED_OPS_META_KEY);
            const existingList = Array.isArray(existingRow?.value)
              ? (existingRow.value as LabQuarantinedOutboxOp[])
              : [];
            const seen = new Set(existingList.map((x) => x.opId));
            const merged = [
              ...existingList,
              ...invalidOps.filter((x) => !seen.has(x.opId)),
            ];
            await this.db.meta.put({ key: LAB_QUARANTINED_OPS_META_KEY, value: merged });
            await this.db.outbox.where('opId').anyOf(invalidOps.map((x) => x.opId)).delete();
          });
          if (!validCandidates.length) continue;
        }

        const batch: LabOutboxEntry[] = [];
        let batchBytes = 64;
        let batchHistoryEntries = 0;
        for (const item of validCandidates) {
          const itemBytes = utf8ByteLength(JSON.stringify(item.mutation)) + 2;
          const itemHistEntries =
            item.mutation.op === 'lab_append_history' ? item.mutation.entries.length : 0;
          if (
            batch.length > 0 &&
            (batchBytes + itemBytes > MAX_PUSH_BATCH_BYTES ||
              batchHistoryEntries + itemHistEntries > MAX_PUSH_HISTORY_ENTRIES)
          ) {
            break;
          }
          batch.push(item);
          batchBytes += itemBytes;
          batchHistoryEntries += itemHistEntries;
        }

        const batchByOpId = new Map(batch.map((b) => [b.opId, b]));
        const res = await labSyncApi.push(
          batch.map((b) => b.mutation),
          this.userId,
        );
        if (this.destroyed) return false;

        let removedCount = 0;
        let serverRejectedCount = 0;

        await this.db.transaction('rw', this.db.outbox, this.db.meta, async () => {
          const opsToRemove: string[] = [];
          const rejectedToQuarantine: LabQuarantinedOutboxOp[] = [];

          for (const item of res.results) {
            if (item.status === 'applied' || item.status === 'duplicate') {
              opsToRemove.push(item.opId);
            } else {
              // Round-6 P1 & P2: Never silently drop rejected/conflict/not_found Lab ops!
              // Atomically save original batch + reason into quarantine before removing from outbox.
              const orig = batchByOpId.get(item.opId);
              rejectedToQuarantine.push({
                opId: item.opId,
                op: item.op,
                reason:
                  item.error ||
                  (item.status === 'not_found'
                    ? '目标精练作答记录在云端已不存在（可能已在其他设备清空），本次改判未生效'
                    : item.status === 'conflict'
                      ? '服务端检测到精练记录冲突，已拒绝写入'
                      : '服务端拒绝该精练同步操作'),
                mutation: orig?.mutation ?? { opId: item.opId, op: item.op },
                quarantinedAt: Date.now(),
              });
              opsToRemove.push(item.opId);
            }
          }

          if (rejectedToQuarantine.length > 0) {
            serverRejectedCount = rejectedToQuarantine.length;
            hadRejectedOps = true;
            const existingRow = await this.db.meta.get(LAB_QUARANTINED_OPS_META_KEY);
            const existingList = Array.isArray(existingRow?.value)
              ? (existingRow.value as LabQuarantinedOutboxOp[])
              : [];
            const seen = new Set(existingList.map((x) => x.opId));
            const merged = [
              ...existingList,
              ...rejectedToQuarantine.filter((x) => !seen.has(x.opId)),
            ];
            await this.db.meta.put({ key: LAB_QUARANTINED_OPS_META_KEY, value: merged });
          }

          removedCount = opsToRemove.length;
          if (opsToRemove.length) {
            await this.db.outbox.where('opId').anyOf(opsToRemove).delete();
          }
        });

        if (serverRejectedCount > 0 && !_opts?.quiet && !this.destroyed) {
          useUiStore
            .getState()
            .pushToast(
              `有 ${serverRejectedCount} 批精练记录未成功入库并已转入隔离区，可在“设置与数据”页拆分重传或导出`,
              'warning',
            );
        }
        if (removedCount === 0) break;
      }

      if (this.destroyed) return false;

      const [cursorRow, bankCursorRow] = await Promise.all([
        this.db.meta.get('labCursor'),
        this.db.meta.get('bankCursor'),
      ]);
      if (this.destroyed) return false;
      const curCursor = typeof cursorRow?.value === 'number' ? cursorRow.value : 0;
      const curBankCursor = typeof bankCursorRow?.value === 'number' ? bankCursorRow.value : 0;

      const pull = await labSyncApi.pull(curCursor, curBankCursor, this.userId);
      if (this.destroyed) return false;
      this.lastPullAt = Date.now();

      await this.db.transaction(
        'rw',
        [this.db.questions, this.db.history, this.db.flags, this.db.meta, this.db.outbox],
        async () => {
          const stillPending = await this.db.outbox.orderBy('seq').toArray();
          const pendingFlagIds = new Set<string>();
          let hasPendingSettings = false;
          let hasPendingClearHistory = false;
          let hasPendingRestoreHidden = false;
          let pendingHistoryEntries: LabHistoryEntry[] = [];
          type PendingHistoryPatch = {
            r?: boolean;
            conf?: LabConfidence;
            rating?: FsrsRating;
            questionId?: string;
            answeredAt?: number;
          };
          const pendingHistoryPatches = new Map<string, PendingHistoryPatch[]>();
          const resolveMatchingPatch = (
            rid: string,
            questionId: string,
            answeredAt: number,
          ): { r?: boolean; conf?: LabConfidence; rating?: FsrsRating } | undefined => {
            const list = pendingHistoryPatches.get(rid);
            if (!list || !list.length) return undefined;
            let merged: { r?: boolean; conf?: LabConfidence; rating?: FsrsRating } | undefined;
            for (const p of list) {
              if (p.questionId !== undefined && p.questionId !== questionId) continue;
              if (p.answeredAt !== undefined && p.answeredAt !== answeredAt) continue;
              merged = {
                ...merged,
                ...(p.r !== undefined ? { r: p.r } : {}),
                ...(p.conf !== undefined ? { conf: p.conf } : {}),
                ...(p.rating !== undefined ? { rating: p.rating } : {}),
              };
            }
            return merged;
          };
          for (const p of stillPending) {
            if (p.mutation.op === 'lab_set_flag') {
              pendingFlagIds.add(p.mutation.questionId);
            } else if (p.mutation.op === 'lab_update_settings') {
              hasPendingSettings = true;
            } else if (p.mutation.op === 'lab_clear_history') {
              hasPendingClearHistory = true;
              pendingHistoryEntries = [];
              pendingHistoryPatches.clear();
            } else if (p.mutation.op === 'lab_restore_hidden_mistakes') {
              hasPendingRestoreHidden = true;
            } else if (p.mutation.op === 'lab_append_history') {
              pendingHistoryEntries.push(...p.mutation.entries);
            } else if (p.mutation.op === 'lab_update_history') {
              const list = pendingHistoryPatches.get(p.mutation.rid) || [];
              list.push({
                ...(p.mutation.r !== undefined ? { r: p.mutation.r } : {}),
                ...(p.mutation.conf !== undefined ? { conf: p.mutation.conf } : {}),
                ...(p.mutation.rating !== undefined ? { rating: p.mutation.rating } : {}),
                ...(p.mutation.questionId !== undefined ? { questionId: p.mutation.questionId } : {}),
                ...(p.mutation.answeredAt !== undefined ? { answeredAt: p.mutation.answeredAt } : {}),
              });
              pendingHistoryPatches.set(p.mutation.rid, list);
            }
          }

          if (pull.historyResetRequired) {
            await this.db.history.clear();
          }

          for (const q of pull.questions) {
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
              pull.history.map((h) => {
                const patch = resolveMatchingPatch(h.rid, h.id, h.t);
                const mergedR = patch?.r !== undefined ? patch.r : h.r;
                const mergedConf = patch?.conf !== undefined ? patch.conf : h.conf;
                const mergedRating = patch?.rating !== undefined ? patch.rating : h.rating;
                return {
                  rid: h.rid,
                  id: h.id,
                  r: mergedR,
                  t: h.t,
                  ...(typeof h.d === 'number' ? { d: h.d } : {}),
                  ...(h.capped ? { capped: h.capped } : {}),
                  ...(mergedConf ? { conf: mergedConf } : {}),
                  ...(mergedRating ? { rating: mergedRating } : {}),
                  ...(h.mode ? { mode: h.mode } : {}),
                  ...(h.blind ? { blind: h.blind } : {}),
                  ...(h.requeued ? { requeued: h.requeued } : {}),
                };
              }),
            );
          }

          if (pull.historyResetRequired && pendingHistoryEntries.length > 0) {
            await this.db.history.bulkPut(
              pendingHistoryEntries.map((h) => {
                const patch = resolveMatchingPatch(h.rid, h.id, h.t);
                return patch ? { ...h, ...patch } : h;
              }),
            );
          }

          for (const f of pull.flags) {
            if (pendingFlagIds.has(f.questionId)) continue;
            await this.db.flags.put({
              questionId: f.questionId,
              starred: f.starred,
              mistakeHidden:
                hasPendingRestoreHidden || hasPendingClearHistory ? false : f.mistakeHidden,
              updatedAt: f.updatedAt,
            });
          }

          await this.db.meta.put({ key: 'labCursor', value: pull.cursor });
          await this.db.meta.put({ key: 'bankCursor', value: pull.bankCursor });
          await this.db.meta.put({ key: 'version', value: pull.version });
          if (pull.meta.bankName !== undefined) {
            await this.db.meta.put({ key: 'bankName', value: pull.meta.bankName });
          }
          if (!hasPendingClearHistory && pull.meta.lastPracticeTime !== undefined) {
            await this.db.meta.put({ key: 'lastPracticeTime', value: pull.meta.lastPracticeTime });
          }
          if (!hasPendingSettings && pull.settings) {
            await this.db.meta.put({ key: 'settings', value: parseLabSettings(pull.settings) });
          }
        },
      );

      if (this.destroyed) return false;
      const pendingCount = await this.db.outbox.count();
      const [cursorNow, bankCursorNow, versionNow] = await Promise.all([
        this.db.meta.get('labCursor'),
        this.db.meta.get('bankCursor'),
        this.db.meta.get('version'),
      ]);
      if (this.destroyed) return false;

      useLabSyncStore.getState().setStatus({
        status: hadRejectedOps ? 'error' : 'synced',
        pendingCount,
        lastSyncedAt: Date.now(),
        lastError: hadRejectedOps
          ? '部分精练记录被服务端拒绝或目标已清空，已转入隔离区等待处理'
          : null,
        cursor: typeof cursorNow?.value === 'number' ? cursorNow.value : 0,
        bankCursor: typeof bankCursorNow?.value === 'number' ? bankCursorNow.value : 0,
        version: typeof versionNow?.value === 'number' ? versionNow.value : 0,
      });
      useLabSyncStore.getState().bumpRevision();
      if (pendingCount > 0) {
        this.schedulePush();
      }
      return !hadRejectedOps;
    } catch (err) {
      if (this.destroyed) return false;
      if (err instanceof ApiError && err.status === 409 && err.message === 'ACCOUNT_MISMATCH') {
        return false;
      }
      const pendingCount = await this.db.outbox.count().catch(() => 0);
      if (this.destroyed) return false;
      if (err instanceof ApiError && err.status === 401) {
        useLabSyncStore.getState().setStatus({
          status: 'auth_expired',
          pendingCount,
          lastError: '登录凭证已过期，请重新登录后继续同步',
        });
        return false;
      }
      const msg = err instanceof Error ? err.message : String(err);
      useLabSyncStore.getState().setStatus({
        status: typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'error',
        pendingCount,
        lastError: msg,
      });
      return false;
    }
  }
}

let activeLabEngine: LabSyncEngine | null = null;

export function startLabSyncEngine(userId: string): LabSyncEngine {
  if (activeLabEngine && activeLabEngine.userId === userId) {
    return activeLabEngine;
  }
  if (activeLabEngine) {
    activeLabEngine.destroy();
  }
  activeLabEngine = new LabSyncEngine(userId);
  void activeLabEngine.refreshMetaAndNotify().then(() => activeLabEngine?.syncNow({ quiet: true }));
  return activeLabEngine;
}

export function getLabSyncEngine(): LabSyncEngine | null {
  return activeLabEngine;
}

export function stopLabSyncEngine(): void {
  if (activeLabEngine) {
    activeLabEngine.destroy();
    activeLabEngine = null;
  }
  useLabSyncStore.getState().reset();
}
