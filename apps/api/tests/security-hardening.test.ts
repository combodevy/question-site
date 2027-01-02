import { afterEach, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestContext, reqJson } from './test-helper.js';
import { loadConfig } from '../src/config.js';
import {
    decryptVaultPayload,
    encryptVaultPayload,
    generateSalt,
    hashPassword,
    redactSecretsFromText,
    signJwt,
    verifyJwt,
} from '../src/lib/crypto.js';
import { clearAllRateBuckets } from '../src/middleware/rate-limit.js';

function makeManualJwt(
    headerObj: Record<string, unknown>,
    payloadObj: Record<string, unknown>,
    secret: string
): string {
    const h = Buffer.from(JSON.stringify(headerObj), 'utf8').toString('base64url');
    const p = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(`${h}.${p}`, 'utf8').digest('base64url');
    return `${h}.${p}.${sig}`;
}

describe('Comprehensive API security hardening', () => {
    const cleanups: Array<() => void> = [];
    afterEach(() => {
        clearAllRateBuckets();
        while (cleanups.length) cleanups.pop()?.();
    });

    it('enforces strict JWT header alg, mandatory exp, nbf, max length, and suppresses X-Response-Time on /api/auth/*', async () => {
        const secret = 'super-strong-test-secret-key-at-least-32-chars';
        const nowSec = Math.floor(Date.now() / 1000);

        const valid = signJwt({ sub: 'u1', username: 'alice', exp: nowSec + 300 }, secret);
        const verified = verifyJwt(valid, secret);
        expect(verified?.sub).toBe('u1');
        expect(typeof verified?.iat).toBe('number');
        expect(typeof verified?.jti).toBe('string');

        // Algorithm confusion rejected even with matching HMAC signature
        const badAlg = makeManualJwt(
            { alg: 'none', typ: 'JWT' },
            { sub: 'u1', username: 'alice', exp: nowSec + 300 },
            secret
        );
        expect(verifyJwt(badAlg, secret)).toBeNull();

        const badAlg2 = makeManualJwt(
            { alg: 'HS512', typ: 'JWT' },
            { sub: 'u1', username: 'alice', exp: nowSec + 300 },
            secret
        );
        expect(verifyJwt(badAlg2, secret)).toBeNull();

        // Missing exp rejected (no immortal tokens)
        const noExp = makeManualJwt(
            { alg: 'HS256', typ: 'JWT' },
            { sub: 'u1', username: 'alice' },
            secret
        );
        expect(verifyJwt(noExp, secret)).toBeNull();

        // Future nbf rejected
        const futureNbf = signJwt(
            { sub: 'u1', username: 'alice', nbf: nowSec + 600, exp: nowSec + 900 },
            secret
        );
        expect(verifyJwt(futureNbf, secret)).toBeNull();

        // Oversized token rejected
        expect(verifyJwt('a'.repeat(5000), secret)).toBeNull();

        // X-Response-Time suppressed on auth routes, present on non-auth routes
        const { db, app } = createTestContext();
        cleanups.push(() => db.close());
        const authRes = await app.fetch(new Request('https://quiz.devy.cc.cd/api/auth/accounts'));
        expect(authRes.headers.get('x-response-time')).toBeNull();
        expect(authRes.headers.get('cache-control')).toContain('no-store');
        expect(authRes.headers.get('permissions-policy')).toContain('camera=()');
        expect(authRes.headers.get('cross-origin-opener-policy')).toBe('same-origin');
        expect(authRes.headers.get('x-permitted-cross-domain-policies')).toBe('none');
    });

    it('encrypts qs_vault with AES-256-GCM, uses SameSite=Strict, detects tamper, and upgrades legacy base64url vaults', async () => {
        const { db, app, config } = createTestContext();
        cleanups.push(() => db.close());

        const su = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'vaultsec', password: 'Password123' },
        });
        expect(su.status).toBe(200);
        const uid = (su.json?.user as { id: string }).id;

        const refreshSet = su.setCookies.find((c) => c.startsWith('qs_refresh='))!;
        const vaultSet = su.setCookies.find((c) => c.startsWith('qs_vault='))!;
        expect(refreshSet).toMatch(/SameSite=Strict/i);
        expect(vaultSet).toMatch(/SameSite=Strict/i);

        const vaultVal = vaultSet.split(';')[0].slice('qs_vault='.length);
        expect(vaultVal.startsWith('v1.')).toBe(true);
        // Tampering ciphertext fails AES-GCM auth tag verification
        const tampered = vaultVal.slice(0, -2) + (vaultVal.endsWith('AA') ? 'BB' : 'AA');
        expect(decryptVaultPayload(tampered, config.jwtSecret)).toBeNull();

        // Direct encrypt/decrypt round-trip
        const enc = encryptVaultPayload(JSON.stringify([{ u: 'u1', t: 'tok' }]), config.jwtSecret);
        expect(decryptVaultPayload(enc, config.jwtSecret)).toBe(JSON.stringify([{ u: 'u1', t: 'tok' }]));

        // Legacy unencrypted base64url vault cookie still works seamlessly and upgrades to v1.*
        const refreshVal = refreshSet.split(';')[0].slice('qs_refresh='.length);
        const legacyVault = Buffer.from(JSON.stringify([{ u: uid, t: refreshVal }]), 'utf8').toString('base64url');
        const sw = await reqJson(app, '/api/auth/switch', {
            method: 'POST',
            cookie: `qs_vault=${legacyVault}`,
            body: { userId: uid },
        });
        expect(sw.status).toBe(200);
        const upgradedVault = sw.setCookies.find((c) => c.startsWith('qs_vault='))!.split(';')[0].slice('qs_vault='.length);
        expect(upgradedVault.startsWith('v1.')).toBe(true);
    });

    it('revokes entire session family on post-grace refresh token replay without killing independent device sessions', async () => {
        const { db, app } = createTestContext();
        cleanups.push(() => db.close());

        const su = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'replayvictim', password: 'Password123' },
        });
        const uid = (su.json?.user as { id: string }).id;
        const dev1Token1 = su.setCookies.find((c) => c.startsWith('qs_refresh='))!.split(';')[0];

        // Independent second device login (separate session family)
        const dev2Login = await reqJson(app, '/api/auth/login', {
            method: 'POST',
            body: { username: 'replayvictim', password: 'Password123' },
        });
        const dev2Cookie = dev2Login.setCookies.find((c) => c.startsWith('qs_refresh='))!.split(';')[0];

        // Device 1 legitimately rotates token1 -> token2
        const rot = await reqJson(app, '/api/auth/refresh', {
            method: 'POST',
            cookie: dev1Token1,
        });
        expect(rot.status).toBe(200);
        const dev1Token2 = rot.setCookies.find((c) => c.startsWith('qs_refresh='))!.split(';')[0];

        // Simulate 30 seconds passing since rotation (past 15s multi-tab race grace window)
        db.prepare('UPDATE v2_refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NOT NULL').run(
            Date.now() - 30_000,
            uid
        );

        // Attacker replays stolen dev1Token1 -> 401 AND revokes dev1Token2 in same family!
        const attackerReplay = await reqJson(app, '/api/auth/refresh', {
            method: 'POST',
            cookie: dev1Token1,
        });
        expect(attackerReplay.status).toBe(401);

        // Device 1's active token2 is now revoked immediately!
        const dev1Followup = await reqJson(app, '/api/auth/refresh', {
            method: 'POST',
            cookie: dev1Token2,
        });
        expect(dev1Followup.status).toBe(401);

        // Security alert logged in sync_logs
        const alertLog = db
            .prepare("SELECT status FROM sync_logs WHERE user_id = ? AND status = 'security-alert'")
            .get(uid) as { status: string } | undefined;
        expect(alertLog?.status).toBe('security-alert');

        // Device 2's independent session family stays unaffected
        const dev2Refresh = await reqJson(app, '/api/auth/refresh', {
            method: 'POST',
            cookie: dev2Cookie,
        });
        expect(dev2Refresh.status).toBe(200);
    });

    it('blocks cross-origin & untrusted sibling-subdomain CSRF on state-changing routes while allowing trusted origins and PATCH', async () => {
        const { db, app } = createTestContext();
        cleanups.push(() => db.close());

        // Untrusted evil site blocked with 403
        const evilOrigin = await app.fetch(
            new Request('https://quiz.devy.cc.cd/api/auth/logout', {
                method: 'POST',
                headers: { Origin: 'https://evil.example' },
            })
        );
        expect(evilOrigin.status).toBe(403);

        // Compromised sibling subdomain (same-site but NOT trusted origin!) blocked with 403
        const siblingSub = await app.fetch(
            new Request('https://quiz.devy.cc.cd/api/auth/logout', {
                method: 'POST',
                headers: { Origin: 'https://file.devy.cc.cd' },
            })
        );
        expect(siblingSub.status).toBe(403);

        // Sec-Fetch-Site: cross-site without trusted Origin blocked with 403
        const crossSite = await app.fetch(
            new Request('https://quiz.devy.cc.cd/api/auth/logout', {
                method: 'POST',
                headers: { 'Sec-Fetch-Site': 'cross-site' },
            })
        );
        expect(crossSite.status).toBe(403);

        // Trusted production domains (both quiz.devy.cc.cd and quiz.combodevy.cv) allowed + PATCH in CORS
        const loadedCfg = loadConfig({
            NODE_ENV: 'production',
            JWT_SECRET: 'a-very-strong-production-secret-key-at-least-32-chars',
        });
        expect(loadedCfg.allowedOrigins).toContain('https://quiz.devy.cc.cd');
        expect(loadedCfg.allowedOrigins).toContain('https://quiz.combodevy.cv');

        const preflight = await app.fetch(
            new Request('https://quiz.combodevy.cv/api/auth/preferences', {
                method: 'OPTIONS',
                headers: { Origin: 'https://quiz.combodevy.cv' },
            })
        );
        expect(preflight.status).toBe(204);
        expect(preflight.headers.get('access-control-allow-origin')).toBe('https://quiz.combodevy.cv');
        expect(preflight.headers.get('access-control-allow-methods')).toContain('PATCH');
    });

    it('rejects decompression-bomb image dimensions, sandboxes media serving, strips unsafe media/tables at storage boundary, and strips prototype pollution', async () => {
        const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-sec-media-'));
        cleanups.push(() => fs.rmSync(mediaDir, { recursive: true, force: true }));
        const { db, app } = createTestContext({ mediaDir });
        cleanups.push(() => db.close());

        const su = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username: 'secmedia', password: 'Password123' },
        });
        const token = su.json?.token as string;

        // 1. Decompression bomb PNG claiming 30000 x 30000 pixels (900M pixels!) -> rejected 400
        const bombPng = new Uint8Array(24);
        bombPng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
        const dv = new DataView(bombPng.buffer);
        dv.setUint32(16, 30000, false);
        dv.setUint32(20, 30000, false);
        const fdBomb = new FormData();
        fdBomb.append('file', new Blob([bombPng], { type: 'image/png' }), 'bomb.png');
        const bombRes = await app.fetch(
            new Request('https://quiz.devy.cc.cd/api/media/upload', {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}` },
                body: fdBomb,
            })
        );
        expect(bombRes.status).toBe(400);

        // 2. Valid 1x1 PNG served with CSP sandbox header
        dv.setUint32(16, 1, false);
        dv.setUint32(20, 1, false);
        const fdOk = new FormData();
        fdOk.append('file', new Blob([bombPng], { type: 'image/png' }), 'ok.png');
        const okUp = await app.fetch(
            new Request('https://quiz.devy.cc.cd/api/media/upload', {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}` },
                body: fdOk,
            })
        );
        expect(okUp.status).toBe(200);
        const { url } = (await okUp.json()) as { url: string };
        const imgRes = await app.fetch(new Request(`https://quiz.devy.cc.cd${url}`));
        expect(imgRes.status).toBe(200);
        expect(imgRes.headers.get('content-security-policy')).toContain("default-src 'none'");
        expect(imgRes.headers.get('content-security-policy')).toContain('sandbox');

        // 3. Storage boundary strips SVG data URLs and XSS from table HTML
        const pushRes = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    {
                        opId: 'op-xss-media',
                        op: 'upsert_question',
                        question: {
                            id: 'q-xss',
                            type: 'tf',
                            q: 'Check table [表1] and svg [图1]',
                            o: [],
                            a: 'T',
                            sub: 'Sec',
                            chap: 'C1',
                            d: '',
                            media: [
                                {
                                    type: 'img',
                                    key: '图1',
                                    src: 'data:image/svg+xml;utf8,<svg onload="alert(1)"/>',
                                },
                                {
                                    type: 'table',
                                    key: '表1',
                                    html: '<table><tr><td colspan="999" onclick="alert(1)">Hi<script>alert(2)</script></td></tr></table>',
                                },
                            ],
                        },
                    },
                ],
            },
        });
        expect(pushRes.status).toBe(200);
        const stored = db
            .prepare('SELECT media_json FROM v2_questions WHERE id = ?')
            .get('q-xss') as { media_json: string };
        const parsedMedia = JSON.parse(stored.media_json) as Array<{ type: string; html?: string }>;
        expect(parsedMedia).toHaveLength(1); // SVG img stripped!
        expect(parsedMedia[0].type).toBe('table');
        expect(parsedMedia[0].html).not.toContain('<script');
        expect(parsedMedia[0].html).not.toContain('onclick');
        expect(parsedMedia[0].html).toContain('colspan="50"');

        // 4. Rejects javascript: image URLs at schema validation
        const badUrlPush = await reqJson(app, '/api/sync/push', {
            method: 'POST',
            token,
            body: {
                mutations: [
                    {
                        opId: 'op-js-url',
                        op: 'upsert_question',
                        question: {
                            id: 'q-js',
                            type: 'tf',
                            q: 'Bad',
                            o: [],
                            a: 'T',
                            sub: 'Sec',
                            chap: 'C1',
                            d: '',
                            media: [{ type: 'img', key: '图1', src: 'javascript:alert(1)' }],
                        },
                    },
                ],
            },
        });
        expect(badUrlPush.status).toBe(400);

        // 5. Prototype pollution keys stripped at ingress without polluting Object.prototype
        const protoPayload = '{"__proto__":{"polluted":true},"mutations":[]}';
        const protoRes = await app.fetch(
            new Request('https://quiz.devy.cc.cd/api/sync/push', {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${token}`,
                    'Content-Type': 'application/json',
                },
                body: protoPayload,
            })
        );
        expect(protoRes.status).toBe(200);
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    });

    it('records admin audit logs without passwords, redacts secrets from logs, and rejects weak prod JWT_SECRET', async () => {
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

        const createRes = await reqJson(app, '/api/admin/create-user', {
            method: 'POST',
            token: adminToken,
            body: { username: 'audited_user', password: 'SecretPassword999!' },
        });
        expect(createRes.status).toBe(200);

        const auditRow = db
            .prepare("SELECT status, delta FROM sync_logs WHERE user_id = ? AND status = 'admin:create-user'")
            .get(adminId) as { status: string; delta: string } | undefined;
        expect(auditRow?.status).toBe('admin:create-user');
        expect(auditRow?.delta).toContain('audited_user');
        expect(auditRow?.delta).not.toContain('SecretPassword999!');

        // Log secret redaction
        const fakeJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.abcdefgh12345678';
        const redacted = redactSecretsFromText(
            `Authorization: Bearer ${fakeJwt}; Cookie: qs_refresh=abcdef123; secret=MyProdJwtSecret123456`,
            ['MyProdJwtSecret123456']
        );
        expect(redacted).not.toContain(fakeJwt);
        expect(redacted).not.toContain('abcdef123');
        expect(redacted).not.toContain('MyProdJwtSecret123456');

        // Production config rejects weak/short JWT_SECRET
        expect(() => loadConfig({ NODE_ENV: 'production', JWT_SECRET: 'short-16-char-pw' })).toThrow(
            /32 characters/
        );
        expect(() =>
            loadConfig({ NODE_ENV: 'production', JWT_SECRET: 'question-site-secret' })
        ).toThrow();
    });
});
