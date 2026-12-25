import {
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

const LAB_BROADCAST_CHANNEL = 'qs_lab_sync';
const PUSH_BATCH_SIZE = 400;
const HISTORY_CHUNK_SIZE = 1000;
const MAX_PUSH_BATCH_BYTES = 4 * 1024 * 1024;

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
  }

  private schedulePush(): void {
    if (this.destroyed) return;
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => {
      this.syncTimer = null;
      void this.syncNow({ quiet: true });
    }, 350);
  }

  private async enqueueAndNotify(mutations: LabSyncMutation[]): Promise<void> {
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

  async appendHistory(entries: LabHistoryEntry[]): Promise<void> {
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
    patch: { r?: boolean; conf?: LabConfidence; rating?: FsrsRating },
  ): Promise<void> {
    if (!rid) return;
    const now = Date.now();
    let updated = false;
    await this.db.transaction('rw', this.db.history, this.db.outbox, async () => {
      const existing = await this.db.history.get(rid);
      if (!existing) return;
      const nextEntry: LabHistoryEntry = {
        ...existing,
        ...(patch.r !== undefined ? { r: patch.r } : {}),
        ...(patch.conf !== undefined ? { conf: patch.conf } : {}),
        ...(patch.rating !== undefined ? { rating: patch.rating } : {}),
      };
      await this.db.history.put(nextEntry);
      const m: LabSyncMutation = {
        opId: makeOpId(),
        op: 'lab_update_history',
        rid,
        ...(patch.r !== undefined ? { r: patch.r } : {}),
        ...(patch.conf !== undefined ? { conf: patch.conf } : {}),
        ...(patch.rating !== undefined ? { rating: patch.rating } : {}),
      };
      await this.db.outbox.add({ opId: m.opId, op: m.op, mutation: m, createdAt: now });
      updated = true;
    });
    if (updated) {
      await this.refreshMetaAndNotify();
      this.broadcast();
      this.schedulePush();
    }
  }

  async clearHistory(): Promise<void> {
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
    const clean = parseLabSettings(next);
    await this.db.meta.put({ key: 'settings', value: clean });
    await this.enqueueAndNotify([
      {
        opId: makeOpId(),
        op: 'lab_update_settings',
        settings: clean,
      },
    ]);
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
          for (const item of allOps) {
            if (item.mutation.op === 'lab_append_history' && item.mutation.entries.length > 2000) {
              const { entries, lastPracticeTime } = item.mutation;
              for (let i = 0; i < entries.length; i += HISTORY_CHUNK_SIZE) {
                const m: LabSyncMutation = {
                  opId: makeOpId(),
                  op: 'lab_append_history',
                  entries: entries.slice(i, i + HISTORY_CHUNK_SIZE),
                  ...(lastPracticeTime !== undefined ? { lastPracticeTime } : {}),
                };
                rebuilt.push({ opId: m.opId, op: m.op, mutation: m, createdAt: item.createdAt });
              }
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

      while (!this.destroyed) {
        const candidates = await this.db.outbox.orderBy('seq').limit(PUSH_BATCH_SIZE).toArray();
        if (!candidates.length) break;

        const batch: LabOutboxEntry[] = [];
        let batchBytes = 64;
        for (const item of candidates) {
          const itemBytes = utf8ByteLength(JSON.stringify(item.mutation)) + 2;
          if (batch.length > 0 && batchBytes + itemBytes > MAX_PUSH_BATCH_BYTES) break;
          batch.push(item);
          batchBytes += itemBytes;
        }

        const res = await labSyncApi.push(
          batch.map((b) => b.mutation),
          this.userId,
        );
        if (this.destroyed) return false;

        const opsToRemove = res.results.map((r) => r.opId);
        if (opsToRemove.length) {
          await this.db.outbox.where('opId').anyOf(opsToRemove).delete();
        } else {
          break;
        }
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
          const pendingHistoryPatches = new Map<
            string,
            { r?: boolean; conf?: LabConfidence; rating?: FsrsRating }
          >();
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
              const prev = pendingHistoryPatches.get(p.mutation.rid) || {};
              pendingHistoryPatches.set(p.mutation.rid, {
                ...prev,
                ...(p.mutation.r !== undefined ? { r: p.mutation.r } : {}),
                ...(p.mutation.conf !== undefined ? { conf: p.mutation.conf } : {}),
                ...(p.mutation.rating !== undefined ? { rating: p.mutation.rating } : {}),
              });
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
                const patch = pendingHistoryPatches.get(h.rid);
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
                const patch = pendingHistoryPatches.get(h.rid);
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
        status: 'synced',
        pendingCount,
        lastSyncedAt: Date.now(),
        lastError: null,
        cursor: typeof cursorNow?.value === 'number' ? cursorNow.value : 0,
        bankCursor: typeof bankCursorNow?.value === 'number' ? bankCursorNow.value : 0,
        version: typeof versionNow?.value === 'number' ? versionNow.value : 0,
      });
      useLabSyncStore.getState().bumpRevision();
      return true;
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
