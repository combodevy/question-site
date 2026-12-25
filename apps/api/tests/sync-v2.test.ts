import { afterEach, describe, expect, it } from 'vitest';
import { createTestContext, reqJson } from './test-helper.js';

describe('Normalized v2 incremental sync protocol (/api/sync/push & /api/sync/pull)', () => {
    const cleanups: Array<() => void> = [];
    afterEach(() => {
        while (cleanups.length) cleanups.pop()?.();
    });

    it('handles idempotent opIds, row conflicts, soft-delete/restore/destroy, non-resurrecting flags, history reset, and English progress', async () => {
        const { db, app } = createTestContext();
        cleanups.push(() => db.close());

        const su = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'syncer', password: 'Password123' },
        });
        const token = su.json?.token as string;

        // 1. 推送建题 + 收藏 + 隐藏错题 + 做题记录 + 英语进度
        const push1 = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    {
                        opId: 'op-q1',
                        op: 'upsert_question',
                        question: {
                            id: 'q1',
                            type: 'fill',
                            q: 'Formula?',
                            o: [],
                            a: 'H2SO4',
                            sub: 'Chem',
                            chap: 'Ch1',
                            d: 'acid',
                        },
                    },
                    {
                        opId: 'op-flag1',
                        op: 'set_flag',
                        questionId: 'q1',
                        starred: true,
                        mistakeHidden: true,
                    },
                    {
                        opId: 'op-hist1',
                        op: 'append_history',
                        entries: [{ rid: 'r1', id: 'q1', r: false, t: 1700000010000 }],
                    },
                    {
                        opId: 'op-eng1',
                        op: 'upsert_english_progress',
                        paperId: 'cet4-2026-06-03',
                        answers: { '26': 'I', '27': 'L' },
                        graded: true,
                        result: { correct: 2, total: 2 },
                    },
                ],
            },
        });
        expect(push1.status).toBe(200);
        const cursor1 = push1.json?.cursor as number;
        expect(cursor1).toBe(4);

        // 2. 重放 op-q1 必须幂等跳过（不返回冲突）
        const replay = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    {
                        opId: 'op-q1',
                        op: 'upsert_question',
                        question: {
                            id: 'q1',
                            type: 'fill',
                            q: 'Should be ignored duplicate',
                            o: [],
                            a: 'X',
                            sub: 'Chem',
                            chap: 'Ch1',
                            d: '',
                        },
                    },
                ],
            },
        });
        expect(replay.status).toBe(200);
        expect((replay.json?.results as Array<{ status: string }>)[0].status).toBe('duplicate');
        expect(replay.json?.cursor).toBe(cursor1);

        // 3. 基于过期 baseVersion 修改 q1 返回行级 conflict
        const rowConflict = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    {
                        opId: 'op-q1-stale',
                        op: 'upsert_question',
                        baseVersion: 99,
                        question: {
                            id: 'q1',
                            type: 'fill',
                            q: 'Stale',
                            o: [],
                            a: 'X',
                            sub: 'Chem',
                            chap: 'Ch1',
                            d: '',
                        },
                    },
                ],
            },
        });
        expect((rowConflict.json?.results as Array<{ status: string }>)[0].status).toBe('conflict');

        // 4. 取消收藏 + 恢复隐藏错题（布尔覆盖，永不复活）
        const push2 = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    { opId: 'op-unstar', op: 'set_flag', questionId: 'q1', starred: false },
                    { opId: 'op-unhide', op: 'restore_hidden_mistakes' },
                ],
            },
        });
        expect(push2.status).toBe(200);
        const cursor2 = push2.json?.cursor as number;

        // 仅拉取 cursor1 之后的增量
        const pullDelta = await reqJson(app, `/api/sync/pull?cursor=${cursor1}`, { token });
        expect(pullDelta.status).toBe(200);
        expect(pullDelta.json?.cursor).toBe(cursor2);
        expect((pullDelta.json?.questions as unknown[]).length).toBe(0);
        const pulledFlags = pullDelta.json?.flags as Array<{
            questionId: string;
            starred: boolean;
            mistakeHidden: boolean;
        }>;
        expect(pulledFlags).toEqual([
            expect.objectContaining({ questionId: 'q1', starred: false, mistakeHidden: false }),
        ]);

        // 5. 软删除 → 恢复（含还原收藏）→ 彻底销毁墓碑 → 清空历史标记
        const push3 = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    { opId: 'op-re-star', op: 'set_flag', questionId: 'q1', starred: true },
                    { opId: 'op-del', op: 'delete_question', questionId: 'q1' },
                ],
            },
        });
        expect(push3.status).toBe(200);

        const push4 = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    { opId: 'op-rest', op: 'restore_question', questionId: 'q1' },
                ],
            },
        });
        expect(push4.status).toBe(200);

        // 确认还原后 was_starred 自动恢复为 starred=true
        const pullAll = await reqJson(app, '/api/sync/pull?cursor=0', { token });
        expect((pullAll.json?.questions as Array<{ deletedAt: number | null }>)[0].deletedAt).toBeNull();
        expect((pullAll.json?.flags as Array<{ starred: boolean }>)[0].starred).toBe(true);
        expect((pullAll.json?.englishProgress as Array<{ paperId: string }>)[0].paperId).toBe(
            'cet4-2026-06-03'
        );

        const push5 = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    { opId: 'op-destroy', op: 'destroy_question', questionId: 'q1' },
                    { opId: 'op-clr-hist', op: 'clear_history' },
                ],
            },
        });
        expect(push5.status).toBe(200);

        const pullAfterDestroy = await reqJson(app, `/api/sync/pull?cursor=${cursor2}`, { token });
        expect(pullAfterDestroy.json?.historyResetRequired).toBe(true);
        expect((pullAfterDestroy.json?.questions as Array<{ purged: boolean }>)[0].purged).toBe(
            true
        );
    });

    it('F10: update_history modifies existing attempt in-place without inflating attempt count or altering duration', async () => {
        const { db, app } = createTestContext();
        cleanups.push(() => db.close());

        const su = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'updater', password: 'Password123' },
        });
        const token = su.json?.token as string;

        const push1 = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    {
                        opId: 'uh-add',
                        op: 'append_history',
                        entries: [{ rid: 'rid-1', id: 'q1', r: false, t: 1700000010000, d: 4500 }],
                    },
                ],
            },
        });
        expect(push1.status).toBe(200);
        const c1 = push1.json?.cursor as number;

        const push2 = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [{ opId: 'uh-fix', op: 'update_history', rid: 'rid-1', r: true }],
            },
        });
        expect(push2.status).toBe(200);
        expect((push2.json?.results as Array<{ status: string }>)[0].status).toBe('applied');

        const pullDelta = await reqJson(app, `/api/sync/pull?cursor=${c1}`, { token });
        expect(pullDelta.status).toBe(200);
        expect(pullDelta.json?.history).toEqual([
            expect.objectContaining({ rid: 'rid-1', id: 'q1', r: true, t: 1700000010000, d: 4500 }),
        ]);

        const pullAll = await reqJson(app, '/api/sync/pull?cursor=0', { token });
        expect((pullAll.json?.history as unknown[]).length).toBe(1);
    });

    it('roundtrips Q&A questions with long multiline answers (>500 chars) and multi-blank fill questions', async () => {
        const { db, app } = createTestContext();
        cleanups.push(() => db.close());

        const su = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'qa_syncer', password: 'Password123' },
        });
        const token = su.json?.token as string;
        const longQaAnswer = (
            'MCP (Model Context Protocol) 是一种开放协议：\n' + '1. 标准化模型与外部工具、数据源之间的上下文交互；\n'.repeat(25)
        ).trim();
        expect(longQaAnswer.length).toBeGreaterThan(600);

        const pushRes = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    {
                        opId: 'op-qa-1',
                        op: 'upsert_question',
                        question: {
                            id: 'qa-1',
                            type: 'qa',
                            q: '简述一下 MCP 协议的核心作用。',
                            o: [],
                            a: longQaAnswer,
                            sub: 'AI 工程',
                            chap: '第一章',
                            d: '关注 Client/Server/Host 架构与 Tools/Resources/Prompts 原语。',
                        },
                    },
                    {
                        opId: 'op-fill-multi-1',
                        op: 'upsert_question',
                        question: {
                            id: 'fill-multi-1',
                            type: 'fill',
                            q: '网页安全传输协议缩写是 __，默认端口为 __。',
                            o: [],
                            a: 'HTTPS|超文本传输安全协议;;443|四四三',
                            sub: '计算机网络',
                            chap: '应用层',
                            d: 'HTTPS 默认端口 443，HTTP 默认 80。',
                        },
                    },
                ],
            },
        });
        expect(pushRes.status).toBe(200);
        expect((pushRes.json?.results as Array<{ status: string }>).map((r) => r.status)).toEqual([
            'applied',
            'applied',
        ]);

        const pullRes = await reqJson(app, '/api/sync/pull?cursor=0', { token });
        expect(pullRes.status).toBe(200);
        const qs = pullRes.json?.questions as Array<{ id: string; type: string; a: string }>;
        const qa = qs.find((q) => q.id === 'qa-1');
        const fill = qs.find((q) => q.id === 'fill-multi-1');
        expect(qa?.type).toBe('qa');
        expect(qa?.a).toBe(longQaAnswer);
        expect(fill?.type).toBe('fill');
        expect(fill?.a).toBe('HTTPS|超文本传输安全协议;;443|四四三');
    });

    it('returns full version and deletedAt metadata in conflict serverQuestion', async () => {
        const { db, app } = createTestContext();
        cleanups.push(() => db.close());

        const su = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'conflict_meta', password: 'Password123' },
        });
        const token = su.json?.token as string;

        await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    {
                        opId: 'cm-1',
                        op: 'upsert_question',
                        question: {
                            id: 'q-meta',
                            type: 'tf',
                            q: 'V1',
                            o: [],
                            a: 'T',
                            sub: 'S',
                            chap: 'C',
                            d: '',
                        },
                    },
                    {
                        opId: 'cm-2',
                        op: 'delete_question',
                        questionId: 'q-meta',
                        reason: 'manual-delete',
                    },
                ],
            },
        });

        const conflict = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    {
                        opId: 'cm-3',
                        op: 'upsert_question',
                        baseVersion: 1,
                        question: {
                            id: 'q-meta',
                            type: 'tf',
                            q: 'Stale edit',
                            o: [],
                            a: 'F',
                            sub: 'S',
                            chap: 'C',
                            d: '',
                        },
                    },
                ],
            },
        });
        expect(conflict.status).toBe(200);
        const item = (
            conflict.json?.results as Array<{
                status: string;
                serverVersion: number;
                serverDeleted: boolean;
                serverQuestion: { version: number; deletedAt: number | null; updatedAt: number };
            }>
        )[0];
        expect(item.status).toBe('conflict');
        expect(item.serverVersion).toBe(2);
        expect(item.serverDeleted).toBe(true);
        expect(item.serverQuestion.version).toBe(2);
        expect(typeof item.serverQuestion.deletedAt).toBe('number');
        expect(typeof item.serverQuestion.updatedAt).toBe('number');
    });

    it('R3 & Round-5 P1: rejects intra-batch, same-request cross-op, and cross-request conflicting rids while keeping same-attempt retries idempotent without clobbering update_history', async () => {
        const { db, app } = createTestContext();
        cleanups.push(() => db.close());

        const su = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'rid_conflict_user', password: 'Password123' },
        });
        const token = su.json?.token as string;

        // 1. Intra-batch duplicate rid conflict -> status: 'conflict', 0 rows written
        const pushBad = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    {
                        opId: 'dup-rid-batch-1',
                        op: 'append_history',
                        entries: [
                            { rid: 'same', id: 'q1', r: true, t: 100 },
                            { rid: 'same', id: 'q2', r: false, t: 200 },
                        ],
                    },
                ],
            },
        });
        expect(pushBad.status).toBe(200);
        const res0 = (pushBad.json?.results as Array<{ status: string; error?: string }>)[0];
        expect(res0.status).toBe('conflict');
        expect(res0.error).toContain('same');
        expect(((await reqJson(app, '/api/sync/pull?cursor=0', { token })).json?.history as unknown[]).length).toBe(0);

        // 2. Same HTTP request, 2 different opIds sharing rid 'cross-1' with different (id, t)
        const crossSameReq = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    {
                        opId: 'cross-op-1',
                        op: 'append_history',
                        entries: [{ rid: 'cross-1', id: 'q1', r: false, t: 100 }],
                    },
                    {
                        opId: 'cross-op-2',
                        op: 'append_history',
                        entries: [{ rid: 'cross-1', id: 'q2', r: true, t: 200 }],
                    },
                ],
            },
        });
        expect(crossSameReq.status).toBe(200);
        const crossResults = crossSameReq.json?.results as Array<{ opId: string; status: string }>;
        expect(crossResults.map((r) => [r.opId, r.status])).toEqual([
            ['cross-op-1', 'applied'],
            ['cross-op-2', 'conflict'],
        ]);

        // 3. Separate HTTP request with conflicting rid 'cross-1' -> conflict
        const crossNextReq = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    {
                        opId: 'cross-op-3',
                        op: 'append_history',
                        entries: [{ rid: 'cross-1', id: 'q3', r: true, t: 300 }],
                    },
                ],
            },
        });
        expect((crossNextReq.json?.results as Array<{ status: string }>)[0].status).toBe('conflict');

        // 4. Later update_history overrides r: false -> true; BOTH same-opId retry AND new-opId retry
        //    of the exact same attempt (q1 @ t=100, r: false) stay idempotent and NEVER clobber r: true!
        const overrideRes = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [{ opId: 'override-cross-1', op: 'update_history', rid: 'cross-1', r: true }],
            },
        });
        expect((overrideRes.json?.results as Array<{ status: string }>)[0].status).toBe('applied');

        const sameOpRetry = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    {
                        opId: 'cross-op-1',
                        op: 'append_history',
                        entries: [{ rid: 'cross-1', id: 'q1', r: false, t: 100 }],
                    },
                ],
            },
        });
        expect((sameOpRetry.json?.results as Array<{ status: string }>)[0].status).toBe('duplicate');

        const newOpSameAttempt = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    {
                        opId: 'cross-op-1-retry-new-id',
                        op: 'append_history',
                        entries: [{ rid: 'cross-1', id: 'q1', r: false, t: 100 }],
                    },
                ],
            },
        });
        expect((newOpSameAttempt.json?.results as Array<{ status: string }>)[0].status).toBe('applied');

        // Verify DB still has exactly 1 row for cross-1 with q1, t=100, and overridden r=true
        const finalPull = await reqJson(app, '/api/sync/pull?cursor=0', { token });
        expect(finalPull.json?.history).toEqual([
            expect.objectContaining({ rid: 'cross-1', id: 'q1', r: true, t: 100 }),
        ]);
    });

    it('Round-6 P1: rejected append_history prevents subsequent update_history from mutating an older record (same-batch, legacy, cross-request, replay, and valid Q1 override)', async () => {
        const { db, app } = createTestContext();
        cleanups.push(() => db.close());

        const su = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'classic_upd_guard', password: 'Password123' },
        });
        const token = su.json?.token as string;

        // Seed Q1 with rid 'r', r=false, t=100
        const seed = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    {
                        opId: 'seed-q1',
                        op: 'append_history',
                        entries: [{ rid: 'r', id: 'q1', r: false, t: 100 }],
                    },
                ],
            },
        });
        expect((seed.json?.results as Array<{ status: string }>)[0].status).toBe('applied');

        // 1. Same batch (new client with questionId + answeredAt + dependsOnOpId)
        const sameBatchNew = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    {
                        opId: 'bad-q2-append',
                        op: 'append_history',
                        entries: [{ rid: 'r', id: 'q2', r: false, t: 200 }],
                    },
                    {
                        opId: 'bad-q2-update',
                        op: 'update_history',
                        rid: 'r',
                        r: true,
                        questionId: 'q2',
                        answeredAt: 200,
                        dependsOnOpId: 'bad-q2-append',
                    },
                ],
            },
        });
        expect((sameBatchNew.json?.results as Array<{ status: string }>).map((x) => x.status)).toEqual([
            'conflict',
            'conflict',
        ]);

        // 2. Same batch (legacy client without questionId/answeredAt/dependsOnOpId)
        const sameBatchLegacy = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    {
                        opId: 'legacy-bad-append',
                        op: 'append_history',
                        entries: [{ rid: 'r', id: 'q2', r: false, t: 200 }],
                    },
                    {
                        opId: 'legacy-bad-update',
                        op: 'update_history',
                        rid: 'r',
                        r: true,
                    },
                ],
            },
        });
        expect((sameBatchLegacy.json?.results as Array<{ status: string }>).map((x) => x.status)).toEqual([
            'conflict',
            'conflict',
        ]);

        // 3. Cross-request / reconnect replay with Q2 target or unapplied dependsOnOpId -> conflict
        const crossReqUpd = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    {
                        opId: 'cross-q2-upd',
                        op: 'update_history',
                        rid: 'r',
                        r: true,
                        questionId: 'q2',
                        answeredAt: 200,
                    },
                    {
                        opId: 'replay-dep-upd',
                        op: 'update_history',
                        rid: 'r',
                        r: true,
                        dependsOnOpId: 'bad-q2-append',
                    },
                ],
            },
        });
        expect((crossReqUpd.json?.results as Array<{ status: string }>).map((x) => x.status)).toEqual([
            'conflict',
            'conflict',
        ]);

        // Q1 must still be untouched (r: false)
        const checkUnchanged = await reqJson(app, '/api/sync/pull?cursor=0', { token });
        expect(checkUnchanged.json?.history).toEqual([
            expect.objectContaining({ rid: 'r', id: 'q1', r: false, t: 100 }),
        ]);

        // 4. Legitimate override explicitly targeting Q1 (id='q1', t=100) -> applied!
        const validQ1Upd = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    {
                        opId: 'valid-q1-upd',
                        op: 'update_history',
                        rid: 'r',
                        r: true,
                        questionId: 'q1',
                        answeredAt: 100,
                    },
                ],
            },
        });
        expect((validQ1Upd.json?.results as Array<{ status: string }>)[0].status).toBe('applied');
        const checkUpdated = await reqJson(app, '/api/sync/pull?cursor=0', { token });
        expect(checkUpdated.json?.history).toEqual([
            expect.objectContaining({ rid: 'r', id: 'q1', r: true, t: 100 }),
        ]);
    });
});
