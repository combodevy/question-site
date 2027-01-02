import crypto from 'node:crypto';
import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import {
    ChangePasswordSchema,
    DeleteAccountSchema,
    LoginSchema,
    PasswordSchema,
    SignupSchema,
    UpdateUiPrefsSchema,
    UsernameSchema,
    normalizeUserUiPrefs,
    type UserUiPrefs,
} from '@qs/shared';
import {
    MAX_AUTH_BYTES,
    decryptVaultPayload,
    encryptVaultPayload,
    generateSalt,
    hashPassword,
    randomTokenHex,
    readJsonBody,
    sha256Hex,
    signJwt,
    timingSafeEqualStr,
    verifyJwt,
} from '../lib/crypto.js';
import {
    checkRateLimit,
    clientIp,
    deleteRateBucket,
    isRateBucketLocked,
    rateLimitIpKey,
} from '../middleware/rate-limit.js';
import { isOriginAllowed } from '../middleware/cors.js';
import { requireAuth } from '../middleware/auth.js';
import { removeUserMediaBucket } from './media.js';
import type { AppEnv } from '../types.js';

const REFRESH_COOKIE_NAME = 'qs_refresh';
const VAULT_COOKIE_NAME = 'qs_vault';
const MAX_VAULT_ACCOUNTS = 6;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const JWT_TTL_SECONDS = 3600; // 1 hour (auto-refreshed via HttpOnly refresh cookie)

interface VaultEntry {
    u: string;
    t: string;
}

function readVault(c: Parameters<typeof getCookie>[0], secret: string): VaultEntry[] {
    const raw = getCookie(c, VAULT_COOKIE_NAME);
    if (!raw) return [];
    try {
        const decoded = decryptVaultPayload(raw, secret);
        if (!decoded) return [];
        const parsed = JSON.parse(decoded);
        if (!Array.isArray(parsed)) return [];
        const seen = new Set<string>();
        const out: VaultEntry[] = [];
        for (const item of parsed) {
            if (
                item &&
                typeof item === 'object' &&
                typeof item.u === 'string' &&
                typeof item.t === 'string' &&
                item.u &&
                item.t &&
                !seen.has(item.u)
            ) {
                seen.add(item.u);
                out.push({ u: item.u, t: item.t });
                if (out.length >= MAX_VAULT_ACCOUNTS) break;
            }
        }
        return out;
    } catch {
        return [];
    }
}

function clearAuthCookie(
    c: Parameters<typeof deleteCookie>[0],
    req: Request,
    name: string,
    forceSecure = false
): void {
    deleteCookie(c, name, {
        path: '/api/auth',
        httpOnly: true,
        sameSite: 'Strict',
        secure: forceSecure || isHttpsRequest(req),
    });
}

function writeVault(
    c: Parameters<typeof setCookie>[0],
    req: Request,
    entries: VaultEntry[],
    secret: string,
    forceSecure = false
): void {
    if (!entries.length) {
        clearAuthCookie(c, req, VAULT_COOKIE_NAME, forceSecure);
        return;
    }
    const encoded = encryptVaultPayload(
        JSON.stringify(entries.slice(0, MAX_VAULT_ACCOUNTS)),
        secret
    );
    setCookie(c, VAULT_COOKIE_NAME, encoded, {
        httpOnly: true,
        sameSite: 'Strict',
        path: '/api/auth',
        secure: forceSecure || isHttpsRequest(req),
        maxAge: Math.floor(REFRESH_TTL_MS / 1000),
    });
}

function upsertVault(
    c: Parameters<typeof setCookie>[0],
    req: Request,
    userId: string,
    rawToken: string,
    secret: string,
    forceSecure = false
): void {
    const existing = readVault(c, secret).filter((e) => e.u !== userId);
    writeVault(
        c,
        req,
        [{ u: userId, t: rawToken }, ...existing].slice(0, MAX_VAULT_ACCOUNTS),
        secret,
        forceSecure
    );
}

function removeFromVault(
    c: Parameters<typeof setCookie>[0],
    req: Request,
    userId: string,
    secret: string,
    forceSecure = false
): void {
    const remaining = readVault(c, secret).filter((e) => e.u !== userId);
    writeVault(c, req, remaining, secret, forceSecure);
}

function setAuthCookies(
    c: Parameters<typeof setCookie>[0],
    req: Request,
    userId: string,
    refreshRaw: string,
    secret: string,
    forceSecure = false
): void {
    setCookie(c, REFRESH_COOKIE_NAME, refreshRaw, {
        httpOnly: true,
        sameSite: 'Strict',
        path: '/api/auth',
        secure: forceSecure || isHttpsRequest(req),
        maxAge: Math.floor(REFRESH_TTL_MS / 1000),
    });
    upsertVault(c, req, userId, refreshRaw, secret, forceSecure);
}

function parseUiPrefsJson(raw: string | null | undefined): UserUiPrefs {
    if (!raw || typeof raw !== 'string') return {};
    try {
        return normalizeUserUiPrefs(JSON.parse(raw));
    } catch {
        return {};
    }
}

function isHttpsRequest(req: Request): boolean {
    const proto = req.headers.get('x-forwarded-proto');
    if (proto) {
        const parts = proto
            .split(',')
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean);
        if (parts.length > 0) return parts[parts.length - 1] === 'https';
    }
    return req.url.startsWith('https://');
}

function issueRefreshToken(
    rawDb: AppEnv['Variables']['rawDb'],
    userId: string,
    request: Request,
    ipOpts?: { trustCfProxy?: boolean; socketIp?: string },
    familyId?: string | null
): string {
    const rawToken = randomTokenHex(32);
    const tokenHash = sha256Hex(rawToken);
    const now = Date.now();
    const expiresAt = now + REFRESH_TTL_MS;
    const ua = (request.headers.get('user-agent') || 'unknown').slice(0, 200);
    const ip = clientIp(request, ipOpts);
    const resolvedFamilyId = familyId && familyId.trim() ? familyId.trim() : crypto.randomUUID();

    rawDb
        .prepare(
            `INSERT INTO v2_refresh_tokens (id, user_id, token_hash, family_id, user_agent, ip, expires_at, revoked_at, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`
        )
        .run(crypto.randomUUID(), userId, tokenHash, resolvedFamilyId, ua, ip, expiresAt, now);

    // 保留整个 30 天有效期内的最近 200 条已撤销令牌用于检测窃取重放，同时限制单用户最多 15 个活跃会话
    rawDb
        .prepare(
            `DELETE FROM v2_refresh_tokens
             WHERE user_id = ? AND (
                 expires_at <= ?
                 OR (revoked_at IS NOT NULL AND id NOT IN (
                     SELECT id FROM v2_refresh_tokens
                     WHERE user_id = ? AND revoked_at IS NOT NULL
                     ORDER BY revoked_at DESC LIMIT 200
                 ))
                 OR (revoked_at IS NULL AND id NOT IN (
                     SELECT id FROM v2_refresh_tokens
                     WHERE user_id = ? AND revoked_at IS NULL
                     ORDER BY created_at DESC LIMIT 15
                 ))
             )`
        )
        .run(userId, now, userId, userId);

    return rawToken;
}

function handleRevokedRefreshTokenReplay(
    rawDb: AppEnv['Variables']['rawDb'],
    row: { user_id: string; family_id: string | null; revoked_at: number | null; expires_at: number },
    now: number,
    ip: string,
    ua: string
): 'grace' | 'revoked_family' | 'none' {
    if (row.revoked_at === null || row.expires_at <= now) return 'none';
    if (now - row.revoked_at <= 15_000) {
        const newerActive = row.family_id
            ? rawDb
                  .prepare(
                      `SELECT 1 FROM v2_refresh_tokens
                       WHERE user_id = ? AND family_id = ? AND revoked_at IS NULL AND expires_at > ? AND created_at >= ?
                       LIMIT 1`
                  )
                  .get(row.user_id, row.family_id, now, row.revoked_at)
            : rawDb
                  .prepare(
                      `SELECT 1 FROM v2_refresh_tokens
                       WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? AND created_at >= ?
                       LIMIT 1`
                  )
                  .get(row.user_id, now, row.revoked_at);
        if (newerActive) return 'grace';
    }

    // Post-grace replay of an already-rotated refresh token -> suspected token theft!
    // Immediately revoke all active tokens in the compromised session family AND bump token_version
    // so any already-minted 1h access JWT is invalidated immediately.
    rawDb.transaction(() => {
        if (row.family_id) {
            rawDb
                .prepare(
                    'UPDATE v2_refresh_tokens SET revoked_at = ? WHERE user_id = ? AND family_id = ? AND revoked_at IS NULL'
                )
                .run(now, row.user_id, row.family_id);
        } else {
            rawDb
                .prepare(
                    'UPDATE v2_refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL'
                )
                .run(now, row.user_id);
        }
        rawDb
            .prepare('UPDATE users SET token_version = token_version + 1 WHERE id = ?')
            .run(row.user_id);
    })();
    recordSecurityLog(
        rawDb,
        row.user_id,
        'security-alert',
        {
            event: 'refresh_token_replay_detected',
            familyId: row.family_id || 'legacy',
            ip,
            ua: ua.slice(0, 200),
        },
        'Detected replay of revoked refresh token; session family and active JWTs revoked'
    );
    return 'revoked_family';
}

function recordSecurityLog(
    rawDb: AppEnv['Variables']['rawDb'],
    userId: string,
    status: string,
    delta: Record<string, unknown>,
    error: string | null = null
): void {
    try {
        rawDb
            .prepare('INSERT INTO sync_logs (user_id, delta, status, error) VALUES (?, ?, ?, ?)')
            .run(userId, JSON.stringify(delta), status, error);
    } catch {
        // non-fatal audit logging failure
    }
}

export function createAuthRouter(): Hono<AppEnv> {
    const router = new Hono<AppEnv>();

    // 1. SIGNUP
    router.post('/signup', async (c) => {
        const config = c.get('config');
        const rawDb = c.get('rawDb');
        const ipOpts = { trustCfProxy: config.trustCfProxy, socketIp: c.get('socketIp') };
        const ip = clientIp(c.req.raw, ipOpts);
        const ipKey = rateLimitIpKey(ip);

        // Coarse pre-parse rate limit prevents unauthenticated body/enumeration spam
        if (!checkRateLimit('signup-attempt:' + ipKey, 30, 15 * 60 * 1000).ok) {
            return c.json({ error: '注册过于频繁，请稍后再试' }, 429);
        }

        const body = await readJsonBody<Record<string, unknown>>(c.req.raw, MAX_AUTH_BYTES, {
            allowGzip: false,
        });
        if (!body) return c.json({ error: '无效的 JSON 请求体或体积超限' }, 400);

        const parsedBody = SignupSchema.safeParse(body);
        if (!parsedBody.success) {
            return c.json({ error: '请输入用户名和密码' }, 400);
        }

        const rawUsername = String(parsedBody.data.username || parsedBody.data.email || '').trim();
        const password = parsedBody.data.password;
        if (!rawUsername || !password) {
            return c.json({ error: '请输入用户名和密码' }, 400);
        }

        const uCheck = UsernameSchema.safeParse(rawUsername);
        if (!uCheck.success) {
            return c.json({ error: uCheck.error.issues[0]?.message || '用户名格式不合法' }, 400);
        }

        const pCheck = PasswordSchema.safeParse(password);
        if (!pCheck.success) {
            return c.json({ error: pCheck.error.issues[0]?.message || '密码长度不合法' }, 400);
        }

        const normalizedName = rawUsername.toLowerCase();
        // Do not disclose reserved admin usernames via distinct error text
        if (config.adminUsernames.includes(normalizedName)) {
            return c.json({ error: '该用户名不可用，请换一个' }, 400);
        }

        if (!checkRateLimit('signup:' + ipKey, 5, 60 * 60 * 1000).ok) {
            return c.json({ error: '注册过于频繁，请稍后再试' }, 429);
        }

        const existing = rawDb
            .prepare('SELECT id FROM users WHERE username = ?')
            .get(normalizedName);
        if (existing) {
            return c.json({ error: '该用户名已被注册' }, 400);
        }

        const userId = crypto.randomUUID();
        const salt = generateSalt();
        const passwordHash = await hashPassword(password, salt);

        try {
            rawDb
                .prepare(
                    'INSERT INTO users (id, username, password_hash, salt, token_version) VALUES (?, ?, ?, ?, 1)'
                )
                .run(userId, normalizedName, passwordHash, salt);
        } catch (err) {
            if (String((err as Error)?.message || '').includes('UNIQUE')) {
                return c.json({ error: '该用户名已被注册' }, 400);
            }
            return c.json({ error: '注册失败，请稍后重试' }, 500);
        }

        const refreshRaw = issueRefreshToken(rawDb, userId, c.req.raw, ipOpts);
        setAuthCookies(c, c.req.raw, userId, refreshRaw, config.jwtSecret, config.isProduction);

        const token = signJwt(
            {
                sub: userId,
                username: normalizedName,
                role: config.adminUsernames.includes(normalizedName) ? 'admin' : 'user',
                tv: 1,
                exp: Math.floor(Date.now() / 1000) + JWT_TTL_SECONDS,
            },
            config.jwtSecret
        );

        return c.json(
            { ok: true, token, user: { id: userId, username: normalizedName, uiPrefs: {} } },
            200
        );
    });

    // 2. LOGIN
    router.post('/login', async (c) => {
        const config = c.get('config');
        const rawDb = c.get('rawDb');
        const ipOpts = { trustCfProxy: config.trustCfProxy, socketIp: c.get('socketIp') };
        const ip = clientIp(c.req.raw, ipOpts);
        const ipKey = rateLimitIpKey(ip);

        if (!checkRateLimit('login:' + ipKey, 30, 15 * 60 * 1000).ok) {
            return c.json({ error: '尝试过于频繁，请 15 分钟后再试' }, 429);
        }

        const body = await readJsonBody<Record<string, unknown>>(c.req.raw, MAX_AUTH_BYTES, {
            allowGzip: false,
        });
        if (!body) return c.json({ error: '无效的 JSON 请求体或体积超限' }, 400);

        const parsedBody = LoginSchema.safeParse(body);
        if (!parsedBody.success) {
            return c.json({ error: '请输入用户名和密码' }, 400);
        }

        const rawUsername = String(parsedBody.data.username || parsedBody.data.email || '').trim();
        const password = parsedBody.data.password;
        if (!rawUsername || typeof password !== 'string' || !password) {
            return c.json({ error: '请输入用户名和密码' }, 400);
        }
        if (password.length > 128 || rawUsername.length > 64) {
            return c.json({ error: '用户不存在或密码错误' }, 400);
        }

        let queryName = rawUsername.toLowerCase();
        if (queryName.includes('@user.local')) {
            queryName = queryName.split('@')[0];
        }

        const user = rawDb
            .prepare(
                'SELECT id, username, password_hash, salt, token_version, ui_prefs_json FROM users WHERE username = ?'
            )
            .get(queryName) as
            | {
                  id: string;
                  username: string;
                  password_hash: string;
                  salt: string;
                  token_version: number;
                  ui_prefs_json?: string;
              }
            | undefined;

        const failKey = `fail\0${ipKey}\0${queryName}`;
        const acctFailKey = `fail_acct:${queryName}`;
        if (isRateBucketLocked(failKey, 10) || (user && isRateBucketLocked(acctFailKey, 20))) {
            return c.json({ error: '失败次数过多，该账号已临时锁定，请 15 分钟后再试' }, 429);
        }

        // Reserve failure counters synchronously BEFORE async PBKDF2 so concurrent bursts cannot bypass lockouts.
        // Only allocate per-account buckets for real existing users so fake-username spray cannot fill protected slots.
        const failRes = checkRateLimit(failKey, 10, 15 * 60 * 1000);
        const acctFailRes = user
            ? checkRateLimit(acctFailKey, 20, 15 * 60 * 1000)
            : { ok: true, retryAfter: 0 };
        if (!failRes.ok || !acctFailRes.ok) {
            return c.json({ error: '失败次数过多，该账号已临时锁定，请 15 分钟后再试' }, 429);
        }

        if (!user) {
            await hashPassword(password, '00000000000000000000000000000000');
            return c.json({ error: '用户不存在或密码错误' }, 400);
        }

        const currentHash = await hashPassword(password, user.salt);
        if (!timingSafeEqualStr(currentHash, user.password_hash)) {
            return c.json({ error: '用户不存在或密码错误' }, 400);
        }

        // Re-verify password_hash and token_version atomically after async PBKDF2 to close TOCTOU window
        // against concurrent password changes / admin password resets.
        const mintResult = rawDb.transaction(() => {
            const latest = rawDb
                .prepare('SELECT password_hash, token_version, ui_prefs_json FROM users WHERE id = ?')
                .get(user.id) as
                | { password_hash: string; token_version: number; ui_prefs_json?: string }
                | undefined;
            if (
                !latest ||
                latest.password_hash !== user.password_hash ||
                latest.token_version !== user.token_version
            ) {
                return null;
            }
            const refreshRaw = issueRefreshToken(rawDb, user.id, c.req.raw, ipOpts);
            return {
                refreshRaw,
                tv: typeof latest.token_version === 'number' ? latest.token_version : 1,
                uiPrefsJson: latest.ui_prefs_json,
            };
        })();

        if (!mintResult) {
            return c.json({ error: '账号凭证已变更，请使用最新密码重新登录' }, 401);
        }

        deleteRateBucket(failKey);
        deleteRateBucket(acctFailKey);

        setAuthCookies(
            c,
            c.req.raw,
            user.id,
            mintResult.refreshRaw,
            config.jwtSecret,
            config.isProduction
        );

        const token = signJwt(
            {
                sub: user.id,
                username: user.username,
                role: config.adminUsernames.includes(user.username.toLowerCase()) ? 'admin' : 'user',
                tv: mintResult.tv,
                exp: Math.floor(Date.now() / 1000) + JWT_TTL_SECONDS,
            },
            config.jwtSecret
        );

        return c.json(
            {
                ok: true,
                token,
                user: {
                    id: user.id,
                    username: user.username,
                    uiPrefs: parseUiPrefsJson(mintResult.uiPrefsJson),
                },
            },
            200
        );
    });

    // 2.1 REFRESH SESSION (via HttpOnly Refresh Cookie with DB rotation + replay family revocation)
    router.post('/refresh', async (c) => {
        const config = c.get('config');
        const rawDb = c.get('rawDb');
        const ipOpts = { trustCfProxy: config.trustCfProxy, socketIp: c.get('socketIp') };
        const ip = clientIp(c.req.raw, ipOpts);
        const ipKey = rateLimitIpKey(ip);
        if (!checkRateLimit('refresh:' + ipKey, 60, 15 * 60 * 1000).ok) {
            return c.json({ error: '刷新会话过于频繁，请稍后再试' }, 429);
        }

        const refreshRaw = getCookie(c, REFRESH_COOKIE_NAME);
        if (!refreshRaw) {
            return c.json({ error: 'Unauthorized' }, 401);
        }

        const tokenHash = sha256Hex(refreshRaw);
        const now = Date.now();
        const row = rawDb
            .prepare(
                `SELECT rt.id AS rt_id, rt.user_id, rt.family_id, rt.expires_at, rt.revoked_at, u.username, u.token_version, u.ui_prefs_json
                 FROM v2_refresh_tokens rt
                 JOIN users u ON u.id = rt.user_id
                 WHERE rt.token_hash = ?`
            )
            .get(tokenHash) as
            | {
                  rt_id: string;
                  user_id: string;
                  family_id: string | null;
                  expires_at: number;
                  revoked_at: number | null;
                  username: string;
                  token_version: number;
                  ui_prefs_json?: string;
              }
            | undefined;

        if (!row || row.revoked_at !== null || row.expires_at <= now) {
            if (row) {
                const replayOutcome = handleRevokedRefreshTokenReplay(
                    rawDb,
                    row,
                    now,
                    ip,
                    c.req.header('user-agent') || 'unknown'
                );
                if (replayOutcome === 'grace') {
                    return c.json({ error: 'Unauthorized', code: 'REFRESH_ROTATED' }, 401);
                }
            }
            if (row?.user_id) {
                removeFromVault(c, c.req.raw, row.user_id, config.jwtSecret, config.isProduction);
            }
            clearAuthCookie(c, c.req.raw, REFRESH_COOKIE_NAME, config.isProduction);
            return c.json({ error: 'Unauthorized' }, 401);
        }

        const rotateTx = rawDb.transaction(() => {
            const upd = rawDb
                .prepare(
                    'UPDATE v2_refresh_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL'
                )
                .run(now, row.rt_id);
            if (upd.changes === 0) return null;
            return issueRefreshToken(rawDb, row.user_id, c.req.raw, ipOpts, row.family_id);
        });
        const nextRefreshRaw = rotateTx();
        if (!nextRefreshRaw) {
            return c.json({ error: 'Unauthorized', code: 'REFRESH_ROTATED' }, 401);
        }

        setAuthCookies(
            c,
            c.req.raw,
            row.user_id,
            nextRefreshRaw,
            config.jwtSecret,
            config.isProduction
        );

        const tv = typeof row.token_version === 'number' ? row.token_version : 1;
        const token = signJwt(
            {
                sub: row.user_id,
                username: row.username,
                role: config.adminUsernames.includes(row.username.toLowerCase()) ? 'admin' : 'user',
                tv,
                exp: Math.floor(Date.now() / 1000) + JWT_TTL_SECONDS,
            },
            config.jwtSecret
        );

        return c.json(
            {
                ok: true,
                token,
                user: {
                    id: row.user_id,
                    username: row.username,
                    uiPrefs: parseUiPrefsJson(row.ui_prefs_json),
                },
            },
            200
        );
    });

    // 2.2 LOGOUT (revokes current refresh cookie + active JWT jti; keeps other vault accounts unless all=true)
    router.post('/logout', async (c) => {
        const rawDb = c.get('rawDb');
        const config = c.get('config');
        const ipOpts = { trustCfProxy: config.trustCfProxy, socketIp: c.get('socketIp') };
        const ip = clientIp(c.req.raw, ipOpts);
        if (!checkRateLimit('logout:' + rateLimitIpKey(ip), 60, 15 * 60 * 1000).ok) {
            return c.json({ error: '操作过于频繁，请稍后再试' }, 429);
        }
        const body = await readJsonBody<{ all?: unknown }>(c.req.raw, MAX_AUTH_BYTES, {
            allowEmpty: true,
            allowGzip: false,
        });
        if (!body) {
            return c.json({ error: '无效的 JSON 请求体或体积超限' }, 400);
        }
        const logoutAll = Boolean(body.all);

        const now = Date.now();
        const nowSec = Math.floor(now / 1000);
        const refreshRaw = getCookie(c, REFRESH_COOKIE_NAME);
        let targetUserId: string | null = null;
        let authenticatedUserId: string | null = null;

        if (refreshRaw) {
            const tokenHash = sha256Hex(refreshRaw);
            const rtRow = rawDb
                .prepare(
                    'SELECT user_id, revoked_at, expires_at FROM v2_refresh_tokens WHERE token_hash = ?'
                )
                .get(tokenHash) as
                | { user_id: string; revoked_at: number | null; expires_at: number }
                | undefined;
            if (rtRow) {
                targetUserId = rtRow.user_id;
                if (rtRow.revoked_at === null && rtRow.expires_at > now) {
                    authenticatedUserId = rtRow.user_id;
                }
            }
            rawDb
                .prepare(
                    'UPDATE v2_refresh_tokens SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL'
                )
                .run(now, tokenHash);
        }

        const authHeader = c.req.header('authorization') || '';
        const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
        const payload = bearer ? verifyJwt(bearer, config.jwtSecret) : null;
        if (payload?.jti && typeof payload.jti === 'string' && typeof payload.exp === 'number') {
            rawDb
                .prepare('INSERT OR REPLACE INTO v2_revoked_jti (jti, expires_at) VALUES (?, ?)')
                .run(payload.jti, Math.floor(payload.exp));
            rawDb.prepare('DELETE FROM v2_revoked_jti WHERE expires_at <= ?').run(nowSec);
        }
        if (!targetUserId && payload?.sub) targetUserId = payload.sub;
        if (!authenticatedUserId && payload?.sub) {
            const uRow = rawDb
                .prepare('SELECT id, token_version FROM users WHERE id = ?')
                .get(payload.sub) as { id: string; token_version: number } | undefined;
            if (uRow) {
                const tokenTv = typeof payload.tv === 'number' ? payload.tv : undefined;
                if (
                    tokenTv !== undefined
                        ? tokenTv === uRow.token_version
                        : uRow.token_version <= 1
                ) {
                    authenticatedUserId = uRow.id;
                }
            }
        }

        if (logoutAll) {
            const vault = readVault(c, config.jwtSecret);
            const userIdsToRevokeAll = new Set<string>();
            if (authenticatedUserId) userIdsToRevokeAll.add(authenticatedUserId);
            for (const entry of vault) {
                const hash = sha256Hex(entry.t);
                const vRow = rawDb
                    .prepare(
                        'SELECT user_id, revoked_at, expires_at FROM v2_refresh_tokens WHERE token_hash = ? AND user_id = ?'
                    )
                    .get(hash, entry.u) as
                    | { user_id: string; revoked_at: number | null; expires_at: number }
                    | undefined;
                rawDb
                    .prepare(
                        'UPDATE v2_refresh_tokens SET revoked_at = ? WHERE token_hash = ? AND user_id = ? AND revoked_at IS NULL'
                    )
                    .run(now, hash, entry.u);
                if (
                    vRow &&
                    vRow.revoked_at === null &&
                    vRow.expires_at > now &&
                    vRow.user_id === entry.u
                ) {
                    userIdsToRevokeAll.add(vRow.user_id);
                }
            }
            if (userIdsToRevokeAll.size > 0) {
                rawDb.transaction(() => {
                    for (const uid of userIdsToRevokeAll) {
                        rawDb
                            .prepare(
                                'UPDATE v2_refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL'
                            )
                            .run(now, uid);
                        rawDb
                            .prepare('UPDATE users SET token_version = token_version + 1 WHERE id = ?')
                            .run(uid);
                    }
                })();
                for (const uid of userIdsToRevokeAll) {
                    recordSecurityLog(rawDb, uid, 'auth-logout-all', {
                        ip,
                        ua: (c.req.header('user-agent') || 'unknown').slice(0, 200),
                    });
                }
            }
            clearAuthCookie(c, c.req.raw, VAULT_COOKIE_NAME, config.isProduction);
        } else if (targetUserId) {
            const vault = readVault(c, config.jwtSecret);
            const entry = vault.find((e) => e.u === targetUserId);
            if (entry) {
                rawDb
                    .prepare(
                        'UPDATE v2_refresh_tokens SET revoked_at = ? WHERE token_hash = ? AND user_id = ? AND revoked_at IS NULL'
                    )
                    .run(now, sha256Hex(entry.t), targetUserId);
            }
            removeFromVault(c, c.req.raw, targetUserId, config.jwtSecret, config.isProduction);
        }

        clearAuthCookie(c, c.req.raw, REFRESH_COOKIE_NAME, config.isProduction);
        return c.json({ ok: true }, 200);
    });

    // 2.3 LIST SAVED VAULT ACCOUNTS
    router.get('/accounts', (c) => {
        const config = c.get('config');
        const rawDb = c.get('rawDb');
        const fetchSite = (c.req.header('sec-fetch-site') || '').trim().toLowerCase();
        const requestOrigin = (c.req.header('origin') || '').trim();
        if (
            (fetchSite === 'cross-site' || fetchSite === 'same-site') &&
            !isOriginAllowed(requestOrigin, config)
        ) {
            return c.json({ error: 'Forbidden' }, 403);
        }
        const ipOpts = { trustCfProxy: config.trustCfProxy, socketIp: c.get('socketIp') };
        const ip = clientIp(c.req.raw, ipOpts);
        if (!checkRateLimit('accounts:' + rateLimitIpKey(ip), 120, 15 * 60 * 1000).ok) {
            return c.json({ error: '请求过于频繁，请稍后再试' }, 429);
        }
        const now = Date.now();

        const authHeader = c.req.header('authorization') || '';
        const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
        const bearerPayload = bearer ? verifyJwt(bearer, config.jwtSecret) : null;
        let currentSub = bearerPayload?.sub || '';

        const vault = readVault(c, config.jwtSecret);
        const refreshRaw = getCookie(c, REFRESH_COOKIE_NAME);
        const candidates: VaultEntry[] = [...vault];
        let modifiedVault = false;

        if (refreshRaw) {
            const rtRow = rawDb
                .prepare(
                    `SELECT rt.user_id, rt.revoked_at, rt.expires_at
                     FROM v2_refresh_tokens rt
                     WHERE rt.token_hash = ?`
                )
                .get(sha256Hex(refreshRaw)) as
                | { user_id: string; revoked_at: number | null; expires_at: number }
                | undefined;
            if (rtRow && rtRow.revoked_at === null && rtRow.expires_at > now) {
                if (!currentSub) currentSub = rtRow.user_id;
                if (!candidates.some((x) => x.u === rtRow.user_id)) {
                    candidates.unshift({ u: rtRow.user_id, t: refreshRaw });
                    modifiedVault = true;
                }
            }
        }

        const validVault: VaultEntry[] = [];
        const accounts: Array<{
            id: string;
            username: string;
            isAdmin: boolean;
            questionCount: number;
            isCurrent: boolean;
        }> = [];

        const lookupStmt = rawDb.prepare(
            `SELECT rt.user_id, rt.expires_at, rt.revoked_at, u.username
             FROM v2_refresh_tokens rt
             JOIN users u ON u.id = rt.user_id
             WHERE rt.token_hash = ?`
        );
        const countStmt = rawDb.prepare(
            'SELECT COUNT(*) AS c FROM v2_questions WHERE user_id = ? AND deleted_at IS NULL AND purged = 0'
        );

        for (const item of candidates) {
            const row = lookupStmt.get(sha256Hex(item.t)) as
                | { user_id: string; expires_at: number; revoked_at: number | null; username: string }
                | undefined;
            if (!row || row.revoked_at !== null || row.expires_at <= now || row.user_id !== item.u) {
                modifiedVault = true;
                continue;
            }
            validVault.push(item);
            const qCount = countStmt.get(row.user_id) as { c: number } | undefined;
            accounts.push({
                id: row.user_id,
                username: row.username,
                isAdmin: config.adminUsernames.includes(row.username.toLowerCase()),
                questionCount: qCount?.c || 0,
                isCurrent: row.user_id === currentSub,
            });
        }

        if (modifiedVault) {
            writeVault(c, c.req.raw, validVault, config.jwtSecret, config.isProduction);
        }

        return c.json({ ok: true, accounts }, 200);
    });

    // 2.4 SWITCH ACTIVE ACCOUNT FROM VAULT
    router.post('/switch', async (c) => {
        const config = c.get('config');
        const rawDb = c.get('rawDb');
        const ipOpts = { trustCfProxy: config.trustCfProxy, socketIp: c.get('socketIp') };
        const ip = clientIp(c.req.raw, ipOpts);
        if (!checkRateLimit('switch:' + rateLimitIpKey(ip), 30, 15 * 60 * 1000).ok) {
            return c.json({ error: '切换账号过于频繁，请稍后再试' }, 429);
        }
        const body = await readJsonBody<{ userId?: unknown }>(c.req.raw, MAX_AUTH_BYTES, {
            allowGzip: false,
        });
        const targetUserId = typeof body?.userId === 'string' ? body.userId.trim() : '';
        if (!targetUserId) {
            return c.json({ error: '缺少目标账号参数' }, 400);
        }

        const vault = readVault(c, config.jwtSecret);
        const refreshRaw = getCookie(c, REFRESH_COOKIE_NAME);
        let rawToken = vault.find((e) => e.u === targetUserId)?.t || '';

        if (!rawToken && refreshRaw) {
            const rt = rawDb
                .prepare('SELECT user_id FROM v2_refresh_tokens WHERE token_hash = ?')
                .get(sha256Hex(refreshRaw)) as { user_id: string } | undefined;
            if (rt?.user_id === targetUserId) rawToken = refreshRaw;
        }

        if (!rawToken) {
            return c.json({ error: '该账号会话尚未保存或已过期，请重新登录' }, 401);
        }

        const now = Date.now();
        const row = rawDb
            .prepare(
                `SELECT rt.id AS rt_id, rt.user_id, rt.family_id, rt.expires_at, rt.revoked_at, u.username, u.token_version, u.ui_prefs_json
                 FROM v2_refresh_tokens rt
                 JOIN users u ON u.id = rt.user_id
                 WHERE rt.token_hash = ?`
            )
            .get(sha256Hex(rawToken)) as
            | {
                  rt_id: string;
                  user_id: string;
                  family_id: string | null;
                  expires_at: number;
                  revoked_at: number | null;
                  username: string;
                  token_version: number;
                  ui_prefs_json?: string;
              }
            | undefined;

        if (!row || row.revoked_at !== null || row.expires_at <= now || row.user_id !== targetUserId) {
            if (row && row.user_id === targetUserId) {
                const replayOutcome = handleRevokedRefreshTokenReplay(
                    rawDb,
                    row,
                    now,
                    ip,
                    c.req.header('user-agent') || 'unknown'
                );
                if (replayOutcome === 'grace') {
                    return c.json({ error: '该账号凭证已被轮换，请重试', code: 'REFRESH_ROTATED' }, 401);
                }
            }
            removeFromVault(c, c.req.raw, targetUserId, config.jwtSecret, config.isProduction);
            return c.json({ error: '该账号凭证已失效，请重新登录' }, 401);
        }

        const nextRefreshRaw = rawDb.transaction(() => {
            const upd = rawDb
                .prepare('UPDATE v2_refresh_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
                .run(now, row.rt_id);
            if (upd.changes === 0) return null;
            return issueRefreshToken(rawDb, row.user_id, c.req.raw, ipOpts, row.family_id);
        })();
        if (!nextRefreshRaw) {
            return c.json({ error: '该账号凭证已被轮换，请重试' }, 401);
        }

        setAuthCookies(
            c,
            c.req.raw,
            row.user_id,
            nextRefreshRaw,
            config.jwtSecret,
            config.isProduction
        );

        const tv = typeof row.token_version === 'number' ? row.token_version : 1;
        const isAdmin = config.adminUsernames.includes(row.username.toLowerCase());
        const token = signJwt(
            {
                sub: row.user_id,
                username: row.username,
                role: isAdmin ? 'admin' : 'user',
                tv,
                exp: Math.floor(now / 1000) + JWT_TTL_SECONDS,
            },
            config.jwtSecret
        );

        return c.json(
            {
                ok: true,
                token,
                user: {
                    id: row.user_id,
                    username: row.username,
                    isAdmin,
                    uiPrefs: parseUiPrefsJson(row.ui_prefs_json),
                },
            },
            200
        );
    });

    // 2.5 REMOVE A SAVED ACCOUNT FROM VAULT
    router.post('/remove-account', async (c) => {
        const config = c.get('config');
        const rawDb = c.get('rawDb');
        const ipOpts = { trustCfProxy: config.trustCfProxy, socketIp: c.get('socketIp') };
        const ip = clientIp(c.req.raw, ipOpts);
        if (!checkRateLimit('remove-acct:' + rateLimitIpKey(ip), 30, 15 * 60 * 1000).ok) {
            return c.json({ error: '操作过于频繁，请稍后再试' }, 429);
        }
        const body = await readJsonBody<{ userId?: unknown }>(c.req.raw, MAX_AUTH_BYTES, {
            allowGzip: false,
        });
        const targetUserId = typeof body?.userId === 'string' ? body.userId.trim() : '';
        if (!targetUserId) {
            return c.json({ error: '缺少目标账号参数' }, 400);
        }

        const now = Date.now();
        const vault = readVault(c, config.jwtSecret);
        const targetEntry = vault.find((e) => e.u === targetUserId);
        if (targetEntry) {
            rawDb
                .prepare(
                    'UPDATE v2_refresh_tokens SET revoked_at = ? WHERE token_hash = ? AND user_id = ? AND revoked_at IS NULL'
                )
                .run(now, sha256Hex(targetEntry.t), targetUserId);
        }

        const refreshRaw = getCookie(c, REFRESH_COOKIE_NAME);
        if (refreshRaw) {
            const refreshHash = sha256Hex(refreshRaw);
            const rt = rawDb
                .prepare('SELECT user_id FROM v2_refresh_tokens WHERE token_hash = ?')
                .get(refreshHash) as { user_id: string } | undefined;
            if (rt?.user_id === targetUserId) {
                rawDb
                    .prepare(
                        'UPDATE v2_refresh_tokens SET revoked_at = ? WHERE token_hash = ? AND user_id = ? AND revoked_at IS NULL'
                    )
                    .run(now, refreshHash, targetUserId);
                clearAuthCookie(c, c.req.raw, REFRESH_COOKIE_NAME, config.isProduction);
            }
        }

        removeFromVault(c, c.req.raw, targetUserId, config.jwtSecret, config.isProduction);
        return c.json({ ok: true }, 200);
    });

    // 3. ME
    router.get('/me', requireAuth, async (c) => {
        const rawDb = c.get('rawDb');
        const authUser = c.get('authUser');

        if (!checkRateLimit('me:' + authUser.id, 120, 60 * 1000).ok) {
            return c.json({ error: '请求过于频繁，请稍后再试' }, 429);
        }

        const user = rawDb
            .prepare('SELECT id, username, created_at, ui_prefs_json FROM users WHERE id = ?')
            .get(authUser.id) as
            | { id: string; username: string; created_at: string; ui_prefs_json?: string }
            | undefined;
        if (!user) return c.json({ error: '账户不存在' }, 404);

        const meta = rawDb
            .prepare('SELECT version FROM v2_user_sync_meta WHERE user_id = ?')
            .get(authUser.id) as { version: number } | undefined;

        const qCountRow = rawDb
            .prepare(
                'SELECT COUNT(*) AS c FROM v2_questions WHERE user_id = ? AND deleted_at IS NULL AND purged = 0'
            )
            .get(authUser.id) as { c: number } | undefined;

        return c.json(
            {
                ok: true,
                user: {
                    id: user.id,
                    username: user.username,
                    createdAt: user.created_at,
                    isAdmin: authUser.isAdmin,
                    questionSets: meta ? 1 : 0,
                    questionCount: qCountRow?.c || 0,
                    lastVersion: meta ? meta.version : 0,
                    uiPrefs: parseUiPrefsJson(user.ui_prefs_json),
                },
            },
            200
        );
    });

    // 3.1 UPDATE UI PREFERENCES (theme, palette, quizFontSize synced per account)
    router.patch('/preferences', requireAuth, async (c) => {
        const rawDb = c.get('rawDb');
        const authUser = c.get('authUser');

        if (!checkRateLimit('uiprefs:' + authUser.id, 120, 60 * 1000).ok) {
            return c.json({ error: '保存偏好过于频繁，请稍后再试' }, 429);
        }

        const body = await readJsonBody<Record<string, unknown>>(c.req.raw, MAX_AUTH_BYTES);
        if (!body) return c.json({ error: '无效的 JSON 请求体或体积超限' }, 400);

        const parsed = UpdateUiPrefsSchema.safeParse(body);
        if (!parsed.success) {
            return c.json(
                { error: parsed.error.issues[0]?.message || '偏好参数格式无效' },
                400
            );
        }

        const row = rawDb
            .prepare('SELECT ui_prefs_json FROM users WHERE id = ?')
            .get(authUser.id) as { ui_prefs_json?: string } | undefined;
        if (!row) return c.json({ error: '账户不存在' }, 404);

        const current = parseUiPrefsJson(row.ui_prefs_json);
        const merged: UserUiPrefs = {
            ...current,
            ...(parsed.data.theme !== undefined ? { theme: parsed.data.theme } : {}),
            ...(parsed.data.palette !== undefined ? { palette: parsed.data.palette } : {}),
            ...(parsed.data.quizFontSize !== undefined
                ? { quizFontSize: parsed.data.quizFontSize }
                : {}),
            updatedAt: Date.now(),
        };

        rawDb
            .prepare('UPDATE users SET ui_prefs_json = ? WHERE id = ?')
            .run(JSON.stringify(merged), authUser.id);

        return c.json({ ok: true, uiPrefs: merged }, 200);
    });

    // 4. CHANGE PASSWORD (increments token_version + revokes all refresh tokens)
    router.post('/change-password', requireAuth, async (c) => {
        const config = c.get('config');
        const rawDb = c.get('rawDb');
        const authUser = c.get('authUser');

        if (!checkRateLimit('chgpw:' + authUser.id, 10, 15 * 60 * 1000).ok) {
            return c.json({ error: '修改密码尝试过于频繁，请 15 分钟后再试' }, 429);
        }

        const body = await readJsonBody<Record<string, unknown>>(c.req.raw, MAX_AUTH_BYTES, {
            allowGzip: false,
        });
        if (!body) return c.json({ error: '无效的 JSON 请求体或体积超限' }, 400);

        const parsed = ChangePasswordSchema.safeParse(body);
        if (!parsed.success) {
            return c.json(
                { error: parsed.error.issues[0]?.message || '请填写原密码和新密码' },
                400
            );
        }

        const { oldPassword, newPassword } = parsed.data;
        if (newPassword === oldPassword) {
            return c.json({ error: '新密码不能与原密码相同' }, 400);
        }

        const row = rawDb
            .prepare('SELECT password_hash, salt FROM users WHERE id = ?')
            .get(authUser.id) as { password_hash: string; salt: string } | undefined;
        if (!row) {
            return c.json({ error: '账户不存在或已被删除' }, 401);
        }

        const oldHash = await hashPassword(oldPassword, row.salt);
        if (!timingSafeEqualStr(oldHash, row.password_hash)) {
            return c.json({ error: '原密码不正确' }, 400);
        }

        const newSalt = generateSalt();
        const newHash = await hashPassword(newPassword, newSalt);
        const now = Date.now();
        const ipOpts = { trustCfProxy: config.trustCfProxy, socketIp: c.get('socketIp') };

        const changeOutcome = rawDb.transaction(() => {
            // Atomically verify token_version & password_hash did not change during async PBKDF2
            const upd = rawDb
                .prepare(
                    'UPDATE users SET password_hash = ?, salt = ?, token_version = token_version + 1 WHERE id = ? AND token_version = ? AND password_hash = ? RETURNING token_version'
                )
                .get(newHash, newSalt, authUser.id, authUser.tokenVersion, row.password_hash) as
                | { token_version: number }
                | undefined;
            if (!upd) return null;
            rawDb
                .prepare(
                    'UPDATE v2_refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL'
                )
                .run(now, authUser.id);
            const freshRefresh = issueRefreshToken(rawDb, authUser.id, c.req.raw, ipOpts);
            return { nextTv: upd.token_version, freshRefresh };
        })();

        if (!changeOutcome) {
            return c.json({ error: '会话已失效或密码已被变更，请重新登录' }, 401);
        }

        setAuthCookies(
            c,
            c.req.raw,
            authUser.id,
            changeOutcome.freshRefresh,
            config.jwtSecret,
            config.isProduction
        );
        recordSecurityLog(rawDb, authUser.id, 'auth-password-changed', {
            ip: clientIp(c.req.raw, ipOpts),
            ua: (c.req.header('user-agent') || 'unknown').slice(0, 200),
        });

        const freshToken = signJwt(
            {
                sub: authUser.id,
                username: authUser.username,
                role: authUser.isAdmin ? 'admin' : 'user',
                tv: changeOutcome.nextTv,
                exp: Math.floor(Date.now() / 1000) + JWT_TTL_SECONDS,
            },
            config.jwtSecret
        );

        return c.json({ ok: true, token: freshToken }, 200);
    });

    // 5. DELETE ACCOUNT
    router.post('/delete-account', requireAuth, async (c) => {
        const config = c.get('config');
        const rawDb = c.get('rawDb');
        const authUser = c.get('authUser');

        if (authUser.isAdmin) {
            return c.json({ error: '管理员账号不能自助注销，请联系其他管理员处理' }, 403);
        }

        if (!checkRateLimit('delacct:' + authUser.id, 5, 15 * 60 * 1000).ok) {
            return c.json({ error: '注销尝试过于频繁，请 15 分钟后再试' }, 429);
        }

        const body = await readJsonBody<Record<string, unknown>>(c.req.raw, MAX_AUTH_BYTES, {
            allowGzip: false,
        });
        if (!body) return c.json({ error: '无效的 JSON 请求体或体积超限' }, 400);

        const parsed = DeleteAccountSchema.safeParse(body);
        if (!parsed.success) {
            return c.json({ error: '请输入密码确认注销' }, 400);
        }

        const delUser = rawDb
            .prepare('SELECT id, password_hash, salt FROM users WHERE id = ?')
            .get(authUser.id) as { id: string; password_hash: string; salt: string } | undefined;
        if (!delUser) {
            return c.json({ error: '账户不存在或已被删除' }, 404);
        }

        const delHash = await hashPassword(parsed.data.password, delUser.salt);
        if (!timingSafeEqualStr(delHash, delUser.password_hash)) {
            return c.json({ error: '密码不正确，注销已取消' }, 400);
        }

        const deleted = rawDb.transaction(() => {
            const stillValid = rawDb
                .prepare('SELECT 1 FROM users WHERE id = ? AND token_version = ? AND password_hash = ?')
                .get(delUser.id, authUser.tokenVersion, delUser.password_hash);
            if (!stillValid) return false;

            const setRows = rawDb
                .prepare('SELECT id FROM question_sets WHERE user_id = ?')
                .all(delUser.id) as Array<{ id: number }>;
            for (const s of setRows) {
                rawDb.prepare('DELETE FROM questions WHERE question_set_id = ?').run(s.id);
            }
            rawDb.prepare('DELETE FROM question_sets WHERE user_id = ?').run(delUser.id);
            rawDb.prepare('DELETE FROM sync_logs WHERE user_id = ?').run(delUser.id);
            rawDb.prepare('DELETE FROM bank_snapshots WHERE user_id = ?').run(delUser.id);
            rawDb.prepare('DELETE FROM user_backups WHERE user_id = ?').run(delUser.id);
            const info = rawDb
                .prepare('DELETE FROM users WHERE id = ? AND token_version = ? AND password_hash = ?')
                .run(delUser.id, authUser.tokenVersion, delUser.password_hash);
            return info.changes > 0;
        })();

        if (!deleted) {
            return c.json({ error: '会话已失效或密码已被变更，请重新登录' }, 401);
        }

        removeUserMediaBucket(config.mediaDir, delUser.id);
        removeFromVault(c, c.req.raw, delUser.id, config.jwtSecret, config.isProduction);
        clearAuthCookie(c, c.req.raw, REFRESH_COOKIE_NAME, config.isProduction);
        return c.json({ ok: true }, 200);
    });

    return router;
}
