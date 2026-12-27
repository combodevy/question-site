import { afterEach, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import { validateStrictQuestion } from '@qs/shared';
import { createTestContext, reqJson } from './test-helper.js';
import { generateSalt, hashPassword } from '../src/lib/crypto.js';
import {
    MAX_RATE_BUCKETS,
    checkRateLimit,
    clearAllRateBuckets,
    clientIp,
    getRateBucketCount,
    isRateBucketLocked,
} from '../src/middleware/rate-limit.js';

function decodeJwtPayload(token: string): Record<string, unknown> {
    const part = token.split('.')[1];
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;
}

async function seedAdmin(db: ReturnType<typeof createTestContext>['db'], username = 'admin', pass = 'AdminPass123!') {
    const adminId = crypto.randomUUID();
    const salt = generateSalt();
    const hash = await hashPassword(pass, salt);
    db.prepare(
        'INSERT INTO users (id, username, password_hash, salt, token_version) VALUES (?, ?, ?, ?, 1)'
    ).run(adminId, username, hash, salt);
    return adminId;
}

describe('Security & correctness audit fixes (P1/P2/P3)', () => {
    const cleanups: Array<() => void> = [];
    afterEach(() => {
        while (cleanups.length) cleanups.pop()?.();
    });

    it('P1-01: clientIp ignores CF-Connecting-IP unless trustCfProxy, prefers X-Real-IP -> first XFF -> socketIp', () => {
        const spoofed = new Request('https://quiz.devy.cc.cd/api/auth/login', {
            headers: {
                'cf-connecting-ip': '203.0.113.99',
                'x-real-ip': '198.51.100.10',
                'x-forwarded-for': '198.51.100.20, 198.51.100.30',
            },
        });
        expect(clientIp(spoofed, { trustCfProxy: false })).toBe('198.51.100.10');
        expect(clientIp(spoofed, { trustCfProxy: true })).toBe('203.0.113.99');

        const xffOnly = new Request('https://quiz.devy.cc.cd/api/auth/login', {
            headers: {
                'cf-connecting-ip': '203.0.113.99',
                'x-forwarded-for': '127.0.0.1, 198.51.100.41, 198.51.100.42',
            },
        });
        expect(clientIp(xffOnly, { trustCfProxy: false })).toBe('198.51.100.41');

        const noHeaders = new Request('https://quiz.devy.cc.cd/api/auth/login');
        expect(clientIp(noHeaders, { trustCfProxy: false, socketIp: '192.0.2.55' })).toBe(
            '192.0.2.55'
        );
    });

    it('P1-01: enforces global per-account lockout across rotating IPs and evicts oldest single-hit buckets without wiping lockouts', async () => {
        const { db, app } = createTestContext();
        cleanups.push(() => db.close());

        const su = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'spraytarget', password: 'CorrectPassword123' },
        });
        expect(su.status).toBe(200);

        for (let i = 0; i < 20; i += 1) {
            const res = await reqJson(app, '/api/auth/login', {
                method: 'POST',
                headers: { 'x-real-ip': `198.51.100.${i + 1}` },
                body: { username: 'spraytarget', password: 'WrongPassword!' },
            });
            expect(res.status).toBe(400);
        }

        // 21st attempt from a brand-new IP must be blocked by global fail_acct bucket
        const locked = await reqJson(app, '/api/auth/login', {
            method: 'POST',
            headers: { 'x-real-ip': '203.0.113.200' },
            body: { username: 'spraytarget', password: 'WrongPassword!' },
        });
        expect(locked.status).toBe(429);

        // Bucket eviction test: active lockout survives >50k single-hit spray keys
        clearAllRateBuckets();
        for (let i = 0; i < 10; i += 1) {
            checkRateLimit('fail_acct:victim', 10, 60_000);
        }
        expect(isRateBucketLocked('fail_acct:victim', 10)).toBe(true);
        for (let i = 0; i < MAX_RATE_BUCKETS + 25; i += 1) {
            checkRateLimit(`spray:${i}`, 10, 60_000);
        }
        expect(getRateBucketCount()).toBeLessThanOrEqual(MAX_RATE_BUCKETS);
        expect(isRateBucketLocked('fail_acct:victim', 10)).toBe(true);
    });

    it('P1-02: stale upsert_question conflicts against permanently purged questions instead of resurrecting them', async () => {
        const { db, app } = createTestContext();
        cleanups.push(() => db.close());

        const su = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'purger', password: 'Password123' },
        });
        const token = su.json?.token as string;

        await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    {
                        opId: 'p-add',
                        op: 'upsert_question',
                        question: {
                            id: 'q-purged',
                            type: 'tf',
                            q: 'Will be destroyed',
                            o: [],
                            a: 'T',
                            sub: 'S',
                            chap: 'C',
                            d: '',
                        },
                    },
                    {
                        opId: 'p-destroy',
                        op: 'destroy_question',
                        questionId: 'q-purged',
                    },
                ],
            },
        });

        const staleUpsert = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    {
                        opId: 'p-stale-edit',
                        op: 'upsert_question',
                        baseVersion: 1,
                        question: {
                            id: 'q-purged',
                            type: 'tf',
                            q: 'Offline stale edit',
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
        expect(staleUpsert.status).toBe(200);
        const item = (
            staleUpsert.json?.results as Array<{
                status: string;
                serverDeleted: boolean;
                serverQuestion: { purged: boolean };
            }>
        )[0];
        expect(item.status).toBe('conflict');
        expect(item.serverDeleted).toBe(true);
        expect(item.serverQuestion.purged).toBe(true);

        const row = db
            .prepare('SELECT purged FROM v2_questions WHERE id = ?')
            .get('q-purged') as { purged: number };
        expect(row.purged).toBe(1);
    });

    it('P2: auth logout bounds body, bumps token_version on authenticated all=true, shortens JWT TTL to 1h, fixes signup role claim, and rate-limits password ops', async () => {
        const { db, app } = createTestContext({
            adminUsernames: ['only-root-admin'],
            isProduction: true,
        });
        cleanups.push(() => db.close());

        // Signup as username 'admin' when adminUsernames excludes 'admin' -> role must still be 'user'
        const su = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'admin', password: 'Password123' },
        });
        expect(su.status).toBe(200);
        const token = su.json?.token as string;
        const claims = decodeJwtPayload(token);
        expect(claims.role).toBe('user');
        const nowSec = Math.floor(Date.now() / 1000);
        expect(Number(claims.exp) - nowSec).toBeLessThanOrEqual(3605);
        expect(Number(claims.exp) - nowSec).toBeGreaterThan(3500);

        // P3: production cookie always has Secure flag even on plain http:// request
        const httpLogin = await app.fetch(
            new Request('http://internal.local/api/auth/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username: 'admin', password: 'Password123' }),
            })
        );
        expect(httpLogin.status).toBe(200);
        const loginSetCookies = (
            httpLogin.headers as unknown as { getSetCookie: () => string[] }
        ).getSetCookie();
        expect(loginSetCookies.some((c) => c.startsWith('qs_refresh=') && /;\s*Secure/i.test(c))).toBe(
            true
        );

        // Oversized logout body rejected with 400
        const bigLogout = await app.fetch(
            new Request('https://quiz.devy.cc.cd/api/auth/logout', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ pad: 'x'.repeat(20_000) }),
            })
        );
        expect(bigLogout.status).toBe(400);

        // Unauthenticated logout all=true with bogus token must NOT bump token_version
        const fakeLogout = await reqJson(app, '/api/auth/logout', {
            method: 'POST',
            token: 'not-a-valid-jwt',
            body: { all: true },
        });
        expect(fakeLogout.status).toBe(200);
        expect((await reqJson(app, '/api/auth/me', { token })).status).toBe(200);

        // Authenticated logout all=true revokes all refresh tokens AND invalidates existing JWTs
        const cookie1 = su.setCookies.find((c) => c.startsWith('qs_refresh='))!.split(';')[0];
        const cookie2 = loginSetCookies.find((c) => c.startsWith('qs_refresh='))!.split(';')[0];
        const realLogoutAll = await reqJson(app, '/api/auth/logout', {
            method: 'POST',
            token,
            cookie: cookie1,
            body: { all: true },
        });
        expect(realLogoutAll.status).toBe(200);
        expect((await reqJson(app, '/api/auth/me', { token })).status).toBe(401);
        expect(
            (await reqJson(app, '/api/auth/refresh', { method: 'POST', cookie: cookie2 })).status
        ).toBe(401);

        // Per-user rate limit on change-password and delete-account
        const su2 = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'rluser', password: 'Password123' },
        });
        const tok2 = su2.json?.token as string;
        for (let i = 0; i < 10; i += 1) {
            const r = await reqJson(app, '/api/auth/change-password', {
                method: 'POST',
                token: tok2,
                body: { oldPassword: 'Wrong', newPassword: 'NewPassword456' },
            });
            expect(r.status).toBe(400);
        }
        expect(
            (
                await reqJson(app, '/api/auth/change-password', {
                    method: 'POST',
                    token: tok2,
                    body: { oldPassword: 'Wrong', newPassword: 'NewPassword456' },
                })
            ).status
        ).toBe(429);

        for (let i = 0; i < 5; i += 1) {
            const r = await reqJson(app, '/api/auth/delete-account', {
                method: 'POST',
                token: tok2,
                body: { password: 'Wrong' },
            });
            expect(r.status).toBe(400);
        }
        expect(
            (
                await reqJson(app, '/api/auth/delete-account', {
                    method: 'POST',
                    token: tok2,
                    body: { password: 'Wrong' },
                })
            ).status
        ).toBe(429);
    });

    it('P2: repeated delete_question preserves was_starred and push caps total history entries & rate-limits', async () => {
        const { db, app } = createTestContext();
        cleanups.push(() => db.close());

        const su = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'staruser', password: 'Password123' },
        });
        const token = su.json?.token as string;

        await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    {
                        opId: 's-1',
                        op: 'upsert_question',
                        question: {
                            id: 'qs1',
                            type: 'tf',
                            q: 'Star me',
                            o: [],
                            a: 'T',
                            sub: 'S',
                            chap: 'C',
                            d: '',
                        },
                    },
                    { opId: 's-2', op: 'set_flag', questionId: 'qs1', starred: true },
                    { opId: 's-3', op: 'delete_question', questionId: 'qs1' },
                    // Second offline delete must NOT overwrite was_starred from 1 to 0
                    { opId: 's-4', op: 'delete_question', questionId: 'qs1' },
                    { opId: 's-5', op: 'restore_question', questionId: 'qs1' },
                ],
            },
        });
        const pull = await reqJson(app, '/api/sync/pull?cursor=0', { token });
        expect((pull.json?.flags as Array<{ questionId: string; starred: boolean }>)[0]).toMatchObject({
            questionId: 'qs1',
            starred: true,
        });

        // Total history entries cap (>5000 across 3 mutations)
        const makeEntries = (prefix: string, n: number) =>
            Array.from({ length: n }, (_, i) => ({
                rid: `${prefix}-${i}`,
                id: 'qs1',
                r: true,
                t: 1700000000000 + i,
            }));
        const tooBigClassic = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    { opId: 'big-1', op: 'append_history', entries: makeEntries('a', 2000) },
                    { opId: 'big-2', op: 'append_history', entries: makeEntries('b', 2000) },
                    { opId: 'big-3', op: 'append_history', entries: makeEntries('c', 1001) },
                ],
            },
        });
        expect(tooBigClassic.status).toBe(400);

        const tooBigLab = await reqJson(app, '/api/lab/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    { opId: 'lb-1', op: 'lab_append_history', entries: makeEntries('la', 2000) },
                    { opId: 'lb-2', op: 'lab_append_history', entries: makeEntries('lb', 2000) },
                    { opId: 'lb-3', op: 'lab_append_history', entries: makeEntries('lc', 1001) },
                ],
            },
        });
        expect(tooBigLab.status).toBe(400);
    });

    it('P2: legacy save-question-set sets historyResetSeq on non-empty replace and preserves trash when state.trash is omitted', async () => {
        const { db, app } = createTestContext();
        cleanups.push(() => db.close());

        const su = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'leguser', password: 'Password123' },
        });
        const token = su.json?.token as string;

        const q1 = { id: 'q1', type: 'tf', q: 'Q1', o: [], a: 'T', sub: 'S', chap: 'C', d: '' };
        const save1 = await reqJson(app, '/api/save-question-set', {
            method: 'POST',
            token,
            body: {
                name: 'Bank',
                version: 0,
                questions: [q1],
                state: {
                    history: [
                        { rid: 'r1', id: 'q1', r: true, t: 100 },
                        { rid: 'r2', id: 'q1', r: false, t: 200 },
                    ],
                    trash: { S: { C: [{ id: 'qt1', type: 'tf', q: 'T1', o: [], a: 'F', sub: 'S', chap: 'C' }] } },
                },
            },
        });
        expect(save1.status).toBe(200);
        const pull1 = await reqJson(app, '/api/sync/pull?cursor=0', { token });
        const cursor1 = pull1.json?.cursor as number;

        // Replace history with NON-empty subset and omit state.trash
        const save2 = await reqJson(app, '/api/save-question-set', {
            method: 'POST',
            token,
            body: {
                name: 'Bank',
                version: save1.json?.version,
                questions: [q1],
                state: {
                    history: [{ rid: 'r1', id: 'q1', r: true, t: 100 }],
                },
            },
        });
        expect(save2.status).toBe(200);

        const pullDelta = await reqJson(app, `/api/sync/pull?cursor=${cursor1}`, { token });
        expect(pullDelta.json?.historyResetRequired).toBe(true);

        const qt1 = db
            .prepare('SELECT purged, deleted_at FROM v2_questions WHERE id = ?')
            .get('qt1') as { purged: number; deleted_at: number | null };
        expect(qt1.purged).toBe(0);
        expect(qt1.deleted_at).not.toBeNull();
    });

    it('P2: admin push-broadcast uses exact placeholders + strict validation; users-update-bank clears trash cols, skips unchanged rows, trims/caps name; validateStrictQuestion honors explicit empty d', async () => {
        const { db, app } = createTestContext();
        cleanups.push(() => db.close());

        // validateStrictQuestion: explicit d: "" must not fall back to legacy analysis
        const checked = validateStrictQuestion(
            {
                id: 'q-d',
                type: 'tf',
                q: 'Test?',
                o: [],
                a: 'T',
                sub: 'S',
                chap: 'C',
                d: '',
                analysis: 'old stale analysis',
            },
            { requireId: true }
        );
        expect(checked.ok).toBe(true);
        if (checked.ok) {
            expect(checked.question.d).toBe('');
        }

        await seedAdmin(db);
        const admLogin = await reqJson(app, '/api/auth/login', {
            method: 'POST',
            body: { username: 'admin', password: 'AdminPass123!' },
        });
        const adminToken = admLogin.json?.token as string;

        const su = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'admtarget', password: 'Password123' },
        });
        const userToken = su.json?.token as string;
        const userId = (su.json?.user as { id: string }).id;

        // Invalid broadcast rejected atomically before mutating users
        const badBc = await reqJson(app, '/api/admin/push-broadcast', {
            method: 'POST',
            token: adminToken,
            body: {
                target: 'user',
                userId,
                bankName: 'BC',
                questions: [{ type: 'mcq', q: 'Bad', o: ['A', 'B'], a: 'Z' }],
            },
        });
        expect(badBc.status).toBe(400);

        // Exact placeholders replaced; real names containing 'Chapter 1' / 'default' preserved
        const goodBc = await reqJson(app, '/api/admin/push-broadcast', {
            method: 'POST',
            token: adminToken,
            body: {
                target: 'user',
                userId,
                bankName: 'BroadcastBank',
                questions: [
                    {
                        type: 'tf',
                        q: 'Q10',
                        o: [],
                        a: 'T',
                        sub: 'SQL Default Values',
                        chap: 'Chapter 10',
                        d: '',
                    },
                    {
                        type: 'tf',
                        q: 'QPlaceholder',
                        o: [],
                        a: 'F',
                        sub: 'Default',
                        chap: 'Chapter 1',
                        d: '',
                    },
                ],
            },
        });
        expect(goodBc.status).toBe(200);

        const afterBc = await reqJson(app, '/api/sync/pull?cursor=0', { token: userToken });
        const bcQs = afterBc.json?.questions as Array<{ sub: string; chap: string; q: string }>;
        expect(bcQs.find((x) => x.q === 'Q10')).toMatchObject({
            sub: 'SQL Default Values',
            chap: 'Chapter 10',
        });
        expect(bcQs.find((x) => x.q === 'QPlaceholder')).toMatchObject({
            sub: 'BroadcastBank',
            chap: 'Imported',
        });

        // Set up trashed item + untouched active item for users-update-bank checks
        const setsRes = await reqJson(app, `/api/admin/users-sets?userId=${userId}`, {
            token: adminToken,
        });
        const setInfo = (setsRes.json?.sets as Array<{ id: number; version: number }>)[0];
        const pullBefore = await reqJson(app, '/api/sync/pull?cursor=0', { token: userToken });
        const activeQ = (
            pullBefore.json?.questions as Array<{
                id: string;
                type: string;
                q: string;
                o: string[];
                a: string;
                sub: string;
                chap: string;
                d: string;
                version: number;
                syncSeq: number;
            }>
        )[0];

        // Trash a separate question q-trashed with star
        await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token: userToken,
            body: {
                mutations: [
                    {
                        opId: 'tr-1',
                        op: 'upsert_question',
                        question: {
                            id: 'q-trashed',
                            type: 'tf',
                            q: 'Old trash',
                            o: [],
                            a: 'T',
                            sub: 'S',
                            chap: 'C',
                            d: '',
                        },
                    },
                    { opId: 'tr-2', op: 'set_flag', questionId: 'q-trashed', starred: true },
                    {
                        opId: 'tr-3',
                        op: 'delete_question',
                        questionId: 'q-trashed',
                        reason: 'manual-delete',
                        deletedBy: 'user',
                    },
                ],
            },
        });

        const details0 = await reqJson(app, `/api/admin/set-details?setId=${setInfo.id}`, {
            token: adminToken,
        });
        const currentVersion = (details0.json?.bank_info as { version: number }).version;

        // Invalid whitespace / >200 char bank name rejected
        const badName = await reqJson(app, '/api/admin/users-update-bank', {
            method: 'POST',
            token: adminToken,
            body: {
                userId,
                setId: setInfo.id,
                name: '   ',
                expectedVersion: currentVersion,
                questions: [activeQ],
            },
        });
        expect(badName.status).toBe(400);

        const longName = await reqJson(app, '/api/admin/users-update-bank', {
            method: 'POST',
            token: adminToken,
            body: {
                userId,
                setId: setInfo.id,
                name: 'N'.repeat(201),
                expectedVersion: currentVersion,
                questions: [activeQ],
            },
        });
        expect(longName.status).toBe(400);

        const activeBeforeRow = db
            .prepare('SELECT version, sync_seq FROM v2_questions WHERE user_id = ? AND id = ?')
            .get(userId, activeQ.id) as { version: number; sync_seq: number };

        // Resurrect q-trashed while leaving activeQ untouched
        const updRes = await reqJson(app, '/api/admin/users-update-bank', {
            method: 'POST',
            token: adminToken,
            body: {
                userId,
                setId: setInfo.id,
                name: '  TrimmedBank  ',
                expectedVersion: currentVersion,
                questions: [
                    activeQ,
                    {
                        id: 'q-trashed',
                        type: 'tf',
                        q: 'Resurrected',
                        o: [],
                        a: 'F',
                        sub: 'S2',
                        chap: 'C2',
                        d: '',
                    },
                ],
            },
        });
        expect(updRes.status).toBe(200);

        const activeAfterRow = db
            .prepare('SELECT version, sync_seq FROM v2_questions WHERE user_id = ? AND id = ?')
            .get(userId, activeQ.id) as { version: number; sync_seq: number };
        expect(activeAfterRow).toEqual(activeBeforeRow);

        const resurrectedRow = db
            .prepare(
                'SELECT deleted_at, deleted_by, delete_reason, original_sub, original_chap, was_starred, purged FROM v2_questions WHERE user_id = ? AND id = ?'
            )
            .get(userId, 'q-trashed') as Record<string, unknown>;
        expect(resurrectedRow).toEqual({
            deleted_at: null,
            deleted_by: null,
            delete_reason: null,
            original_sub: null,
            original_chap: null,
            was_starred: 0,
            purged: 0,
        });

        const metaRow = db
            .prepare('SELECT bank_name FROM v2_user_sync_meta WHERE user_id = ?')
            .get(userId) as { bank_name: string };
        expect(metaRow.bank_name).toBe('TrimmedBank');
    });

    it('P3: CORS omits Allow-Credentials when Origin is absent and ACAO is *', async () => {
        const { db, app } = createTestContext();
        cleanups.push(() => db.close());

        const noOrigin = await app.fetch(new Request('https://quiz.devy.cc.cd/api/auth/me'));
        expect(noOrigin.headers.get('access-control-allow-origin')).toBe('*');
        expect(noOrigin.headers.get('access-control-allow-credentials')).toBeNull();

        const allowed = await app.fetch(
            new Request('https://quiz.devy.cc.cd/api/auth/me', {
                headers: { Origin: 'https://quiz.devy.cc.cd' },
            })
        );
        expect(allowed.headers.get('access-control-allow-origin')).toBe('https://quiz.devy.cc.cd');
        expect(allowed.headers.get('access-control-allow-credentials')).toBe('true');
    });
});
