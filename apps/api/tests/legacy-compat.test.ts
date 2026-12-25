import { afterEach, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { createTestContext, reqJson } from './test-helper.js';
import { generateSalt, hashPassword } from '../src/lib/crypto.js';

describe('Legacy API compatibility, admin console & merged server-ops', () => {
    const cleanups: Array<() => void> = [];
    afterEach(() => {
        while (cleanups.length) cleanups.pop()?.();
    });

    it('handles load-question-set ETag 304, gzipped save-question-set, replaceFields, clearBank, 409 conflicts, and admin dossier', async () => {
        const { db, app } = createTestContext();
        cleanups.push(() => db.close());

        const adminId = crypto.randomUUID();
        const salt = generateSalt();
        const hash = await hashPassword('AdminPass123!', salt);
        db.prepare(
            'INSERT INTO users (id, username, password_hash, salt, token_version) VALUES (?, ?, ?, ?, 1)'
        ).run(adminId, 'admin', hash, salt);

        const admLogin = await reqJson(app, '/api/auth/login', {
            method: 'POST',
            body: { username: 'admin', password: 'AdminPass123!' },
        });
        const adminToken = admLogin.json?.token as string;

        const su = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'student1', password: 'Password123' },
        });
        const userToken = su.json?.token as string;
        const userId = (su.json?.user as { id: string }).id;

        const q1 = {
            id: 'q1',
            type: 'mcq',
            q: '看 [图1] 选答案',
            o: ['A', 'B'],
            a: 'A',
            sub: 'S1',
            chap: 'C1',
            d: '',
            media: [{ type: 'img', key: '图1', src: 'https://example.com/1.png' }],
        };
        const q2 = {
            id: 'q2',
            type: 'mcq',
            q: '看 [图1] 选答案',
            o: ['A', 'B'],
            a: 'B',
            sub: 'S1',
            chap: 'C1',
            d: '',
            media: [{ type: 'img', key: '图1', src: 'https://example.com/2.png' }],
        };
        const qFill = {
            id: 'q3',
            type: 'fill',
            q: '公式?',
            o: [],
            a: 'NaCl',
            sub: 'S1',
            chap: 'C1',
            d: '',
        };
        const nowTs = Date.now();
        const hist = [
            { rid: 'r1', id: 'q1', r: true, t: nowTs - 86_400_000 },
            { rid: 'r2', id: 'q3', r: false, t: nowTs - 1000 },
        ];

        // Gzip 压缩上传 save-question-set
        const gzipPayload = zlib.gzipSync(
            JSON.stringify({
                name: '主库',
                version: 0,
                questions: [q1, q2, qFill],
                state: {
                    bankName: '主库',
                    history: hist,
                    starred: ['q1', 'q2'],
                    hiddenMistakeIds: ['q3'],
                    trash: { S1: { C1: [{ id: 'qt1', q: 'old', o: ['x', 'y'], a: 'A' }] } },
                    lastPracticeTime: nowTs,
                },
            })
        );
        const gzipRes = await app.fetch(
            new Request('https://quiz.devy.cc.cd/api/save-question-set', {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${userToken}`,
                    'Content-Type': 'application/json',
                    'Content-Encoding': 'gzip',
                },
                body: gzipPayload,
            })
        );
        expect(gzipRes.status).toBe(200);
        const saveJson = (await gzipRes.json()) as { setId: number; version: number };
        expect(saveJson.version).toBe(1);

        // ETag 命中 304
        const load1 = await reqJson(app, '/api/load-question-set', { token: userToken });
        expect(load1.status).toBe(200);
        const etag = load1.headers.get('etag')!;
        expect(etag).toBeTruthy();

        const load304 = await reqJson(app, '/api/load-question-set', {
            token: userToken,
            headers: { 'If-None-Match': etag },
        });
        expect(load304.status).toBe(304);

        // 版本不匹配返 409
        const conflict = await reqJson(app, '/api/save-question-set', {
            method: 'POST',
            token: userToken,
            body: {
                name: '主库',
                version: 0,
                skipQuestionsUpdate: false,
                questions: [q1],
                state: { history: hist, starred: [], trash: {} },
            },
        });
        expect(conflict.status).toBe(409);

        // replaceFields 取消收藏 & 恢复错题不复活
        const inc = await reqJson(app, '/api/save-question-set', {
            method: 'POST',
            token: userToken,
            body: {
                name: '主库',
                version: 1,
                statePartial: true,
                skipQuestionsUpdate: true,
                historyAppend: null,
                partialFields: ['lastPracticeTime', 'hiddenMistakeIds', 'starred'],
                replaceFields: ['starred', 'hiddenMistakeIds'],
                partialValues: {
                    lastPracticeTime: nowTs,
                    starred: ['q1'],
                    hiddenMistakeIds: [],
                },
            },
        });
        expect(inc.status).toBe(200);

        // 管理端用户 360° 档案统计准确
        const dossier = await reqJson(app, `/api/admin/user-dossier?userId=${encodeURIComponent(userId)}`, {
            token: adminToken,
        });
        expect(dossier.status).toBe(200);
        expect(dossier.json?.studyStats).toMatchObject({
            totalQuestions: 3,
            answeredCount: 2,
            correctCount: 1,
            wrongCount: 1,
            accuracyPercent: 50,
            favoritesCount: 1,
            trashCount: 1,
            sm2DueCount: 2,
        });

        const beforeAdmLoad = await reqJson(app, '/api/load-question-set', { token: userToken });
        const versionBeforeAdm = beforeAdmLoad.json?.version as number;

        // F01: 缺少 expectedVersion 或版本过期时必须返回 409 且不清除用户新题
        const admMissingVer = await reqJson(app, '/api/admin/users-update-bank', {
            method: 'POST',
            token: adminToken,
            body: {
                userId,
                setId: saveJson.setId,
                name: '主库',
                questions: [q1, q2, qFill],
            },
        });
        expect(admMissingVer.status).toBe(409);

        const admStaleVer = await reqJson(app, '/api/admin/users-update-bank', {
            method: 'POST',
            token: adminToken,
            body: {
                userId,
                setId: saveJson.setId,
                name: '主库',
                expectedVersion: versionBeforeAdm - 1,
                questions: [q1],
            },
        });
        expect(admStaleVer.status).toBe(409);
        expect(admStaleVer.json?.code).toBe('VERSION_CONFLICT');

        // 管理员携带正确 expectedVersion 编辑保留 media 与 fill 大小写
        const admUpd = await reqJson(app, '/api/admin/users-update-bank', {
            method: 'POST',
            token: adminToken,
            body: {
                userId,
                setId: saveJson.setId,
                name: '主库',
                expectedVersion: versionBeforeAdm,
                questions: [q1, q2, qFill],
            },
        });
        expect(admUpd.status).toBe(200);
        expect(admUpd.json?.version).toBe(versionBeforeAdm + 1);

        const afterAdm = await reqJson(app, '/api/load-question-set', { token: userToken });
        const bank = (afterAdm.json?.state as Record<string, unknown>).bank as Record<
            string,
            Record<string, Array<{ a: string; media?: unknown[] }>>
        >;
        expect(bank.S1.C1.length).toBe(3);
        expect(bank.S1.C1[0].media?.length).toBe(1);
        expect(bank.S1.C1[2].a).toBe('NaCl');

        // clearBank 后清空 active bank 并保持 {}
        const clr = await reqJson(app, '/api/save-question-set', {
            method: 'POST',
            token: userToken,
            body: {
                name: '主库',
                version: afterAdm.json?.version,
                questions: [],
                skipQuestionsUpdate: false,
                state: { history: hist, trash: {}, starred: [], hiddenMistakeIds: [] },
            },
        });
        expect(clr.status).toBe(200);

        const afterClr = await reqJson(app, '/api/load-question-set', { token: userToken });
        expect((afterClr.json?.state as Record<string, unknown>).bank).toEqual({});

        // user-backups 创建与列表/单条读取
        const bkCreate = await reqJson(app, '/api/user-backups', {
            method: 'POST',
            token: userToken,
            body: { type: 'bank', payload: { S1: { C1: [q1] } } },
        });
        expect(bkCreate.status).toBe(200);
        const bkList = await reqJson(app, '/api/user-backups', { token: userToken });
        expect((bkList.json?.backups as unknown[]).length).toBe(1);

        // overview-stats & push-broadcast（含去重跳过）
        const stats = await reqJson(app, '/api/admin/overview-stats', { token: adminToken });
        expect(stats.status).toBe(200);
        expect((stats.json?.stats as { users: number }).users).toBeGreaterThanOrEqual(2);

        const pushBc = await reqJson(app, '/api/admin/push-broadcast', {
            method: 'POST',
            token: adminToken,
            body: {
                target: 'user',
                userId,
                bankName: '广播库',
                questions: [q1, q1], // 第2题应被指纹去重跳过
            },
        });
        expect(pushBc.status).toBe(200);
        expect((pushBc.json?.summary as { skippedDuplicate: number }).skippedDuplicate).toBe(1);

        // server-ops 未登录 401，普通用户 403
        expect((await reqJson(app, '/api/admin/server-ops/metrics')).status).toBe(401);
        expect(
            (await reqJson(app, '/api/admin/server-ops/metrics', { token: userToken })).status
        ).toBe(403);
    });

    it('F02: protects oldest backup target from retention pruning during safety backup', async () => {
        const { db, app } = createTestContext();
        cleanups.push(() => db.close());

        const su = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'bktester', password: 'Password123' },
        });
        const token = su.json?.token as string;

        const createdIds: number[] = [];
        for (let i = 1; i <= 5; i += 1) {
            const res = await reqJson(app, '/api/user-backups', {
                method: 'POST',
                token,
                body: { type: 'bank', payload: { S1: { C1: [{ id: `q-${i}`, q: `Q${i}`, o: [], a: 'T' }] } } },
            });
            expect(res.status).toBe(200);
            createdIds.push(res.json?.id as number);
        }

        const oldestId = createdIds[0];
        // Creating a 6th safety backup while protecting oldestId must NOT evict oldestId
        const safetyRes = await reqJson(app, '/api/user-backups', {
            method: 'POST',
            token,
            body: {
                type: 'bank',
                protectId: oldestId,
                payload: { S1: { C1: [{ id: 'q-cur', q: 'Current', o: [], a: 'T' }] } },
            },
        });
        expect(safetyRes.status).toBe(200);

        const fetchOldest = await reqJson(app, `/api/user-backups?id=${oldestId}`, { token });
        expect(fetchOldest.status).toBe(200);
        expect(fetchOldest.json?.id).toBe(oldestId);
        expect(JSON.stringify(fetchOldest.json?.payload)).toContain('q-1');
    });

    it('R1 & R2: admin users-update-bank never implicitly deletes missing items, rejects invalid/duplicate/empty-option payloads atomically, and remaps valid sparse options', async () => {
        const { db, app } = createTestContext();
        cleanups.push(() => db.close());

        const adminId = crypto.randomUUID();
        const salt = generateSalt();
        const hash = await hashPassword('AdminPass123!', salt);
        db.prepare(
            'INSERT INTO users (id, username, password_hash, salt, token_version) VALUES (?, ?, ?, ?, 1)'
        ).run(adminId, 'admin', hash, salt);
        const adminLogin = await reqJson(app, '/api/auth/login', {
            method: 'POST',
            body: { username: 'admin', password: 'AdminPass123!' },
        });
        const adminToken = adminLogin.json?.token as string;

        const su = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'r1user', password: 'Password123' },
        });
        const userToken = su.json?.token as string;
        const userId = (su.json?.user as { id: string }).id;

        const q1 = { id: 'q1', type: 'mcq', sub: 'Math', chap: 'C1', q: '1+1=?', o: ['1', '2'], a: 'B', d: '' };
        const q2 = { id: 'q2', type: 'mcq', sub: 'Math', chap: 'C1', q: '2+2=?', o: ['3', '4'], a: 'B', d: '' };
        const initSave = await reqJson(app, '/api/save-question-set', {
            method: 'POST',
            token: userToken,
            body: { name: 'R1Bank', questions: [q1, q2], skipQuestionsUpdate: false },
        });
        expect(initSave.status).toBe(200);
        const setId = initSave.json?.setId as number;

        const getDetails = async () => {
            const res = await reqJson(app, `/api/admin/set-details?setId=${setId}`, { token: adminToken });
            expect(res.status).toBe(200);
            return {
                version: (res.json?.bank_info as { version: number }).version,
                questions: (res.json?.questions as Array<{ id: string; o: string[]; a: string }>) || [],
            };
        };

        const d0 = await getDetails();
        expect(d0.questions.map((x) => x.id).sort()).toEqual(['q1', 'q2']);

        // 1. Submitting [] without explicitDeleteIds -> rejected (400), both questions preserved
        const emptyRes = await reqJson(app, '/api/admin/users-update-bank', {
            method: 'POST',
            token: adminToken,
            body: { userId, setId, name: 'R1Bank', expectedVersion: d0.version, questions: [] },
        });
        expect(emptyRes.status).toBe(400);
        expect((await getDetails()).questions.map((x) => x.id).sort()).toEqual(['q1', 'q2']);

        // 2. Submitting [{}] -> rejected (400), both questions preserved
        const blankObjRes = await reqJson(app, '/api/admin/users-update-bank', {
            method: 'POST',
            token: adminToken,
            body: { userId, setId, name: 'R1Bank', expectedVersion: d0.version, questions: [{}] },
        });
        expect(blankObjRes.status).toBe(400);
        expect((await getDetails()).questions.map((x) => x.id).sort()).toEqual(['q1', 'q2']);

        // 3. Submitting duplicate IDs -> rejected (400), nothing mutated
        const dupRes = await reqJson(app, '/api/admin/users-update-bank', {
            method: 'POST',
            token: adminToken,
            body: { userId, setId, name: 'R1Bank', expectedVersion: d0.version, questions: [q1, q1] },
        });
        expect(dupRes.status).toBe(400);
        expect(dupRes.json?.code).toBe('DUPLICATE_QUESTION_ID');
        expect((await getDetails()).questions.map((x) => x.id).sort()).toEqual(['q1', 'q2']);

        // 4. R2: Submitting MCQ answer pointing to empty option B -> rejected (400), batch untouched
        const emptyOptMcq = await reqJson(app, '/api/admin/users-update-bank', {
            method: 'POST',
            token: adminToken,
            body: {
                userId,
                setId,
                name: 'R1Bank',
                expectedVersion: d0.version,
                questions: [
                    q1,
                    { id: 'q2', type: 'mcq', sub: 'Math', chap: 'C1', q: '2+2=?', o: ['1', '', '4', '5'], a: 'B', d: '' },
                ],
            },
        });
        expect(emptyOptMcq.status).toBe(400);

        // 5. R2: Submitting Multi answer AB pointing to empty option B -> rejected (400)
        const emptyOptMulti = await reqJson(app, '/api/admin/users-update-bank', {
            method: 'POST',
            token: adminToken,
            body: {
                userId,
                setId,
                name: 'R1Bank',
                expectedVersion: d0.version,
                questions: [
                    q1,
                    { id: 'q2', type: 'multi', sub: 'Math', chap: 'C1', q: 'Pick', o: ['1', '', '4', '5'], a: 'AB', d: '' },
                ],
            },
        });
        expect(emptyOptMulti.status).toBe(400);

        // 6. R1: Submitting only [q1] WITHOUT explicitDeleteIds -> q2 MUST NOT be deleted
        const partialNoDel = await reqJson(app, '/api/admin/users-update-bank', {
            method: 'POST',
            token: adminToken,
            body: {
                userId,
                setId,
                name: 'R1Bank',
                expectedVersion: d0.version,
                questions: [{ ...q1, q: '1+1 equals?' }],
            },
        });
        expect(partialNoDel.status).toBe(200);
        const d1 = await getDetails();
        expect(d1.questions.map((x) => x.id).sort()).toEqual(['q1', 'q2']);

        // 7. R2 control: Valid sparse option C ("4") remaps to B ("4")
        const validRemap = await reqJson(app, '/api/admin/users-update-bank', {
            method: 'POST',
            token: adminToken,
            body: {
                userId,
                setId,
                name: 'R1Bank',
                expectedVersion: d1.version,
                questions: [
                    q1,
                    { id: 'q2', type: 'mcq', sub: 'Math', chap: 'C1', q: '2+2=?', o: ['1', '', '4', '5'], a: 'C', d: '' },
                ],
            },
        });
        expect(validRemap.status).toBe(200);
        const d2 = await getDetails();
        const savedQ2 = d2.questions.find((x) => x.id === 'q2')!;
        expect(savedQ2.o).toEqual(['1', '4', '5']);
        expect(savedQ2.a).toBe('B');
        expect(savedQ2.o[savedQ2.a.charCodeAt(0) - 65]).toBe('4');

        // 8. R1 explicit delete: Passing explicitDeleteIds: ['q2'] removes ONLY q2
        const explicitDel = await reqJson(app, '/api/admin/users-update-bank', {
            method: 'POST',
            token: adminToken,
            body: {
                userId,
                setId,
                name: 'R1Bank',
                expectedVersion: d2.version,
                questions: [q1],
                explicitDeleteIds: ['q2'],
            },
        });
        expect(explicitDel.status).toBe(200);
        const d3 = await getDetails();
        expect(d3.questions.map((x) => x.id)).toEqual(['q1']);
    });

    it('F17: admin user-export includes Classic, English progress, and Science Lab learning data', async () => {
        const { db, app } = createTestContext();
        cleanups.push(() => db.close());

        const adminId = crypto.randomUUID();
        const salt = generateSalt();
        const hash = await hashPassword('AdminPass123!', salt);
        db.prepare(
            'INSERT INTO users (id, username, password_hash, salt, token_version) VALUES (?, ?, ?, ?, 1)'
        ).run(adminId, 'admin', hash, salt);

        const admLogin = await reqJson(app, '/api/auth/login', {
            method: 'POST',
            body: { username: 'admin', password: 'AdminPass123!' },
        });
        const adminToken = admLogin.json?.token as string;

        const su = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'fullstudent', password: 'Password123' },
        });
        const userToken = su.json?.token as string;
        const userId = (su.json?.user as { id: string }).id;

        await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token: userToken,
            body: {
                mutations: [
                    {
                        opId: 'exp-q1',
                        op: 'upsert_question',
                        question: { id: 'q1', type: 'tf', q: 'Sky is blue', o: [], a: 'T', sub: 'Sci', chap: 'C1', d: '' },
                    },
                    {
                        opId: 'exp-eng1',
                        op: 'upsert_english_progress',
                        paperId: 'cet4-2026-06-03',
                        answers: { '26': 'A' },
                        graded: true,
                        result: { correct: 1, total: 1 },
                    },
                ],
            },
        });

        await reqJson(app, '/api/lab/sync/push', {
            method: 'POST',
            token: userToken,
            body: {
                mutations: [
                    {
                        opId: 'exp-lab-h1',
                        op: 'lab_append_history',
                        entries: [{ rid: 'lh-1', id: 'q1', r: true, t: 1700000100000, conf: 3 }],
                    },
                    {
                        opId: 'exp-lab-f1',
                        op: 'lab_set_flag',
                        questionId: 'q1',
                        starred: true,
                    },
                ],
            },
        });

        const exp = await reqJson(app, `/api/admin/user-export?userId=${encodeURIComponent(userId)}`, {
            token: adminToken,
        });
        expect(exp.status).toBe(200);
        const bundle = exp.json?.bundle as Record<string, unknown>;
        expect(bundle.schemaVersion).toBe(2);
        expect(bundle.scope).toMatchObject({
            includesClassic: true,
            includesEnglish: true,
            includesLab: true,
        });
        expect((bundle.english_progress as unknown[]).length).toBe(1);
        expect((bundle.lab_history as unknown[]).length).toBe(1);
        expect((bundle.lab_flags as unknown[]).length).toBe(1);
        expect(bundle.lab_meta).toBeTruthy();
        expect(bundle.counts).toMatchObject({
            questions: 1,
            englishProgress: 1,
            labHistory: 1,
            labFlags: 1,
        });
    });
});
