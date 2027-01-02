import { afterEach, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import { createTestContext, reqJson } from './test-helper.js';
import { generateSalt, hashPassword } from '../src/lib/crypto.js';

describe('Auth routes & token revocation', () => {
    const cleanups: Array<() => void> = [];
    afterEach(() => {
        while (cleanups.length) cleanups.pop()?.();
    });

    it('supports signup, login, me, refresh cookie rotation, and logout revocation', async () => {
        const { db, app } = createTestContext();
        cleanups.push(() => db.close());

        const signup = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'AliceDev', password: 'Password123' },
            headers: { 'x-real-ip': '198.51.100.10' },
        });
        expect(signup.status).toBe(200);
        expect(signup.json?.ok).toBe(true);
        const token1 = signup.json?.token as string;
        expect((signup.json?.user as { username: string }).username).toBe('alicedev');
        expect(signup.setCookies.some((c) => c.startsWith('qs_refresh='))).toBe(true);

        const me1 = await reqJson(app, '/api/auth/me', { token: token1 });
        expect(me1.status).toBe(200);
        expect((me1.json?.user as { isAdmin: boolean }).isAdmin).toBe(false);

        const refreshCookie = signup.setCookies
            .find((c) => c.startsWith('qs_refresh='))!
            .split(';')[0];

        const refreshed = await reqJson(app, '/api/auth/refresh', {
            method: 'POST',
            cookie: refreshCookie,
        });
        expect(refreshed.status).toBe(200);
        const token2 = refreshed.json?.token as string;
        expect(typeof token2).toBe('string');

        // 旧 refresh cookie 已被轮换撤销，不能重放
        const replayOld = await reqJson(app, '/api/auth/refresh', {
            method: 'POST',
            cookie: refreshCookie,
        });
        expect(replayOld.status).toBe(401);

        const rotatedCookie = refreshed.setCookies
            .find((c) => c.startsWith('qs_refresh='))!
            .split(';')[0];

        // logout 撤销当前 refresh token
        const logout = await reqJson(app, '/api/auth/logout', {
            method: 'POST',
            cookie: rotatedCookie,
        });
        expect(logout.status).toBe(200);

        const afterLogoutRefresh = await reqJson(app, '/api/auth/refresh', {
            method: 'POST',
            cookie: rotatedCookie,
        });
        expect(afterLogoutRefresh.status).toBe(401);
    });

    it('immediately revokes all old JWTs & refresh tokens on change-password and admin reset-user-password', async () => {
        const { db, app } = createTestContext();
        cleanups.push(() => db.close());

        // 创建管理员账户（预设用户名 admin）
        const adminId = crypto.randomUUID();
        const salt = generateSalt();
        const hash = await hashPassword('AdminPass123!', salt);
        db.prepare(
            'INSERT INTO users (id, username, password_hash, salt, token_version) VALUES (?, ?, ?, ?, 1)'
        ).run(adminId, 'admin', hash, salt);

        const su = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'bobuser', password: 'Password123' },
        });
        expect(su.status).toBe(200);
        const oldUserToken = su.json?.token as string;
        const userId = (su.json?.user as { id: string }).id;
        const cookie1 = su.setCookies.find((c) => c.startsWith('qs_refresh='))!.split(';')[0];

        // 用户修改密码 → token_version 升级为 2
        const chg = await reqJson(app, '/api/auth/change-password', {
            method: 'POST',
            token: oldUserToken,
            body: { oldPassword: 'Password123', newPassword: 'NewPassword456' },
        });
        expect(chg.status).toBe(200);
        const freshToken = chg.json?.token as string;

        // 旧 JWT 立刻 401，新 JWT 200，旧 refresh cookie 401
        expect((await reqJson(app, '/api/auth/me', { token: oldUserToken })).status).toBe(401);
        expect((await reqJson(app, '/api/auth/me', { token: freshToken })).status).toBe(200);
        expect(
            (await reqJson(app, '/api/auth/refresh', { method: 'POST', cookie: cookie1 })).status
        ).toBe(401);

        // 管理员重置密码 → token_version 再升级，freshToken 也立刻 401
        const admLogin = await reqJson(app, '/api/auth/login', {
            method: 'POST',
            body: { username: 'admin', password: 'AdminPass123!' },
        });
        const adminToken = admLogin.json?.token as string;

        const rst = await reqJson(app, '/api/admin/reset-user-password', {
            method: 'POST',
            token: adminToken,
            body: { userId, newPassword: 'ResetPass789!' },
        });
        expect(rst.status).toBe(200);
        expect((await reqJson(app, '/api/auth/me', { token: freshToken })).status).toBe(401);
    });

    it('cascades delete-account across all user tables and protects admin accounts', async () => {
        const { db, app } = createTestContext();
        cleanups.push(() => db.close());

        const su = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'charlie', password: 'Password123' },
        });
        const token = su.json?.token as string;
        const uid = (su.json?.user as { id: string }).id;

        await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    {
                        opId: 'op-1',
                        op: 'upsert_question',
                        question: {
                            id: 'q1',
                            type: 'mcq',
                            q: 'Test?',
                            o: ['A', 'B'],
                            a: 'A',
                            sub: 'Sub1',
                            chap: 'Chap1',
                            d: '',
                        },
                    },
                ],
            },
        });

        const del = await reqJson(app, '/api/auth/delete-account', {
            method: 'POST',
            token,
            body: { password: 'Password123' },
        });
        expect(del.status).toBe(200);

        const qCnt = db
            .prepare('SELECT COUNT(*) AS c FROM v2_questions WHERE user_id = ?')
            .get(uid) as { c: number };
        expect(qCnt.c).toBe(0);
        expect((await reqJson(app, '/api/auth/me', { token })).status).toBe(401);

        // 管理员账号不允许自助注销
        const adminId = crypto.randomUUID();
        const adminSalt = generateSalt();
        const adminHash = await hashPassword('AdminPass123!', adminSalt);
        db.prepare(
            'INSERT INTO users (id, username, password_hash, salt, token_version) VALUES (?, ?, ?, ?, 1)'
        ).run(adminId, 'admin', adminHash, adminSalt);
        const admLogin = await reqJson(app, '/api/auth/login', {
            method: 'POST',
            body: { username: 'admin', password: 'AdminPass123!' },
        });
        const adminToken = admLogin.json?.token as string;
        const admDel = await reqJson(app, '/api/auth/delete-account', {
            method: 'POST',
            token: adminToken,
            body: { password: 'AdminPass123!' },
        });
        expect(admDel.status).toBe(403);
        expect((await reqJson(app, '/api/auth/me', { token: adminToken })).status).toBe(200);
    });

    it('supports multi-account HttpOnly cookie vault: signup/login accumulation, accounts listing, switching with token rotation, remove, and scoped logout', async () => {
        const { db, app } = createTestContext();
        cleanups.push(() => db.close());

        const mergeCookies = (prevCookie: string, setCookies: string[]) => {
            const jar = new Map<string, string>();
            for (const part of prevCookie.split(';')) {
                const eq = part.indexOf('=');
                if (eq > 0) jar.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim());
            }
            for (const sc of setCookies) {
                const kv = sc.split(';')[0];
                const eq = kv.indexOf('=');
                if (eq <= 0) continue;
                const k = kv.slice(0, eq).trim();
                const v = kv.slice(eq + 1).trim();
                if (!v || sc.toLowerCase().includes('max-age=0')) jar.delete(k);
                else jar.set(k, v);
            }
            return Array.from(jar.entries())
                .map(([k, v]) => `${k}=${v}`)
                .join('; ');
        };

        const suA = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'user_a', password: 'Password123' },
        });
        expect(suA.status).toBe(200);
        const uidA = (suA.json?.user as { id: string }).id;
        let jar = mergeCookies('', suA.setCookies);
        expect(jar).toContain('qs_vault=');

        const suB = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            cookie: jar,
            body: { username: 'user_b', password: 'Password123' },
        });
        expect(suB.status).toBe(200);
        const uidB = (suB.json?.user as { id: string }).id;
        const tokenB = suB.json?.token as string;
        jar = mergeCookies(jar, suB.setCookies);

        const list1 = await reqJson(app, '/api/auth/accounts', {
            token: tokenB,
            cookie: jar,
        });
        expect(list1.status).toBe(200);
        const accs1 = list1.json?.accounts as Array<{ id: string; username: string; isCurrent: boolean }>;
        expect(accs1.length).toBe(2);
        expect(accs1.find((a) => a.id === uidB)?.isCurrent).toBe(true);
        expect(accs1.find((a) => a.id === uidA)?.isCurrent).toBe(false);

        const swToA = await reqJson(app, '/api/auth/switch', {
            method: 'POST',
            cookie: jar,
            body: { userId: uidA },
        });
        expect(swToA.status).toBe(200);
        const tokenA2 = swToA.json?.token as string;
        expect((swToA.json?.user as { username: string }).username).toBe('user_a');
        jar = mergeCookies(jar, swToA.setCookies);

        const meA = await reqJson(app, '/api/auth/me', { token: tokenA2 });
        expect(meA.status).toBe(200);
        expect((meA.json?.user as { username: string }).username).toBe('user_a');

        // Logout current account (user_a) keeps user_b in vault
        const loA = await reqJson(app, '/api/auth/logout', {
            method: 'POST',
            token: tokenA2,
            cookie: jar,
        });
        expect(loA.status).toBe(200);
        jar = mergeCookies(jar, loA.setCookies);

        const listAfterLogoutA = await reqJson(app, '/api/auth/accounts', { cookie: jar });
        const accsAfter = listAfterLogoutA.json?.accounts as Array<{ id: string }>;
        expect(accsAfter.map((a) => a.id)).toEqual([uidB]);

        // Remove user_b cleanly
        const remB = await reqJson(app, '/api/auth/remove-account', {
            method: 'POST',
            cookie: jar,
            body: { userId: uidB },
        });
        expect(remB.status).toBe(200);
        jar = mergeCookies(jar, remB.setCookies);

        const swB = await reqJson(app, '/api/auth/switch', {
            method: 'POST',
            cookie: jar,
            body: { userId: uidB },
        });
        expect(swB.status).toBe(401);
    });

    it('preserves fresh cookies & vault on concurrent refresh rotation race and never evicts active sessions via revoked tokens', async () => {
        const { db, app } = createTestContext();
        cleanups.push(() => db.close());

        const su = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'raceuser', password: 'Password123' },
        });
        expect(su.status).toBe(200);
        const cookieDevice1 = su.setCookies.find((c) => c.startsWith('qs_refresh='))!.split(';')[0];

        // Second device login
        const loginDev2 = await reqJson(app, '/api/auth/login', {
            method: 'POST',
            body: { username: 'raceuser', password: 'Password123' },
        });
        expect(loginDev2.status).toBe(200);
        const cookieDevice2 = loginDev2.setCookies
            .find((c) => c.startsWith('qs_refresh='))!
            .split(';')[0];

        // Tab A on Device 1 rotates cookieDevice1 -> rotated1
        const ref1 = await reqJson(app, '/api/auth/refresh', {
            method: 'POST',
            cookie: cookieDevice1,
        });
        expect(ref1.status).toBe(200);
        const rotated1 = ref1.setCookies.find((c) => c.startsWith('qs_refresh='))!.split(';')[0];

        // Tab B on Device 1 sends stale cookieDevice1 right after rotation
        const staleRace = await reqJson(app, '/api/auth/refresh', {
            method: 'POST',
            cookie: cookieDevice1,
        });
        expect(staleRace.status).toBe(401);
        expect(staleRace.json?.code).toBe('REFRESH_ROTATED');
        // Must NOT wipe qs_refresh or qs_vault cookies
        expect(staleRace.setCookies.length).toBe(0);

        // Rotate Device 1 18 times in a row — must NOT evict Device 2's active session
        let curCookie = rotated1;
        for (let i = 0; i < 18; i++) {
            const r = await reqJson(app, '/api/auth/refresh', {
                method: 'POST',
                cookie: curCookie,
            });
            expect(r.status).toBe(200);
            curCookie = r.setCookies.find((c) => c.startsWith('qs_refresh='))!.split(';')[0];
        }

        const dev2Refresh = await reqJson(app, '/api/auth/refresh', {
            method: 'POST',
            cookie: cookieDevice2,
        });
        expect(dev2Refresh.status).toBe(200);
    });

    it('persists and isolates per-account UI preferences (theme, palette, quizFontSize) across login/me/refresh/switch', async () => {
        const { db, app } = createTestContext();
        cleanups.push(() => db.close());

        const suA = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'prefusera', password: 'Password123' },
        });
        expect(suA.status).toBe(200);
        const tokenA = suA.json?.token as string;
        const userAId = (suA.json?.user as { id: string }).id;

        const suB = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'prefuserb', password: 'Password123' },
        });
        expect(suB.status).toBe(200);
        const tokenB = suB.json?.token as string;

        // Unauthenticated request rejected
        const unauth = await reqJson(app, '/api/auth/preferences', {
            method: 'PATCH',
            body: { palette: 'parchment' },
        });
        expect(unauth.status).toBe(401);

        // Invalid values rejected
        const badPalette = await reqJson(app, '/api/auth/preferences', {
            method: 'PATCH',
            token: tokenA,
            body: { palette: 'neon-invalid' },
        });
        expect(badPalette.status).toBe(400);

        const emptyBody = await reqJson(app, '/api/auth/preferences', {
            method: 'PATCH',
            token: tokenA,
            body: {},
        });
        expect(emptyBody.status).toBe(400);

        // Save preferences for user A
        const save1 = await reqJson(app, '/api/auth/preferences', {
            method: 'PATCH',
            token: tokenA,
            body: { theme: 'dark', palette: 'parchment', quizFontSize: 'lg' },
        });
        expect(save1.status).toBe(200);
        expect(save1.json?.uiPrefs).toMatchObject({
            theme: 'dark',
            palette: 'parchment',
            quizFontSize: 'lg',
        });

        // Partial update preserves existing theme & palette
        const save2 = await reqJson(app, '/api/auth/preferences', {
            method: 'PATCH',
            token: tokenA,
            body: { quizFontSize: 'xl' },
        });
        expect(save2.status).toBe(200);
        expect(save2.json?.uiPrefs).toMatchObject({
            theme: 'dark',
            palette: 'parchment',
            quizFontSize: 'xl',
        });

        // GET /me returns persisted prefs for A, empty for B
        const meA = await reqJson(app, '/api/auth/me', { token: tokenA });
        expect(meA.status).toBe(200);
        expect((meA.json?.user as { uiPrefs: Record<string, unknown> }).uiPrefs).toMatchObject({
            theme: 'dark',
            palette: 'parchment',
            quizFontSize: 'xl',
        });

        const meB = await reqJson(app, '/api/auth/me', { token: tokenB });
        expect(meB.status).toBe(200);
        expect((meB.json?.user as { uiPrefs: Record<string, unknown> }).uiPrefs).toEqual({});

        // Fresh login for A returns saved prefs immediately
        const loginA = await reqJson(app, '/api/auth/login', {
            method: 'POST',
            body: { username: 'prefusera', password: 'Password123' },
        });
        expect(loginA.status).toBe(200);
        expect((loginA.json?.user as { uiPrefs: Record<string, unknown> }).uiPrefs).toMatchObject({
            theme: 'dark',
            palette: 'parchment',
            quizFontSize: 'xl',
        });
        const cookieA = loginA.setCookies.find((c) => c.startsWith('qs_refresh='))!.split(';')[0];

        // Refresh returns saved prefs
        const refA = await reqJson(app, '/api/auth/refresh', {
            method: 'POST',
            cookie: cookieA,
        });
        expect(refA.status).toBe(200);
        expect((refA.json?.user as { uiPrefs: Record<string, unknown> }).uiPrefs).toMatchObject({
            theme: 'dark',
            palette: 'parchment',
            quizFontSize: 'xl',
        });
        const vaultCookie = refA.setCookies.find((c) => c.startsWith('qs_vault='))!.split(';')[0];

        // Switch returns saved prefs
        const swA = await reqJson(app, '/api/auth/switch', {
            method: 'POST',
            cookie: vaultCookie,
            body: { userId: userAId },
        });
        expect(swA.status).toBe(200);
        expect((swA.json?.user as { uiPrefs: Record<string, unknown> }).uiPrefs).toMatchObject({
            theme: 'dark',
            palette: 'parchment',
            quizFontSize: 'xl',
        });
    });
});
