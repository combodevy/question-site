import crypto from 'node:crypto';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const gunzipAsync = promisify(zlib.gunzip);

export const MAX_JSON_BYTES = 10 * 1024 * 1024;
export const MAX_AUTH_BYTES = 16 * 1024;

export function generateSalt(): string {
    return crypto.randomBytes(16).toString('hex');
}

/**
 * 与旧 Worker 100% 兼容的 PBKDF2-HMAC-SHA256 哈希实现（100,000 次迭代，16 字节盐解析与旧实现一致）。
 */
export async function hashPassword(password: string, saltHex: string): Promise<string> {
    const cleanHex = String(saltHex || '').match(/.{1,2}/g) || [];
    const saltBytes = Uint8Array.from(cleanHex.map((b) => parseInt(b, 16) || 0));
    return await new Promise((resolve, reject) => {
        crypto.pbkdf2(password, saltBytes, 100000, 32, 'sha256', (err, derived) => {
            if (err) reject(err);
            else resolve(derived.toString('hex'));
        });
    });
}

export function timingSafeEqualStr(a: string, b: string): boolean {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

export function sha256Hex(input: string): string {
    return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

export function randomTokenHex(bytes = 32): string {
    return crypto.randomBytes(bytes).toString('hex');
}

const MAX_JWT_LENGTH = 4096;
const VAULT_ENC_PREFIX = 'v1.';
const PROTO_POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface JwtPayload {
    sub: string;
    username: string;
    role?: string;
    tv?: number;
    iat?: number;
    jti?: string;
    nbf?: number;
    exp?: number;
    [key: string]: unknown;
}

export function signJwt(payload: JwtPayload, secret: string): string {
    const nowSec = Math.floor(Date.now() / 1000);
    const enriched: JwtPayload = {
        iat: nowSec,
        jti: randomTokenHex(16),
        ...payload,
    };
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' }), 'utf8').toString(
        'base64url'
    );
    const body = Buffer.from(JSON.stringify(enriched), 'utf8').toString('base64url');
    const input = `${header}.${body}`;
    const sig = crypto.createHmac('sha256', secret).update(input, 'utf8').digest('base64url');
    return `${input}.${sig}`;
}

export function verifyJwt(token: string, secret: string): JwtPayload | null {
    if (!token || !secret || token.length > MAX_JWT_LENGTH) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts;
    if (!headerB64 || !payloadB64 || !sigB64) return null;

    // 1. Constant-time HMAC verification first
    const expectedSig = crypto
        .createHmac('sha256', secret)
        .update(`${headerB64}.${payloadB64}`, 'utf8')
        .digest('base64url');

    if (!timingSafeEqualStr(expectedSig, sigB64)) return null;

    try {
        // 2. Strictly validate JOSE header algorithm & type
        const header = JSON.parse(
            Buffer.from(headerB64, 'base64url').toString('utf8')
        ) as Record<string, unknown>;
        if (!header || typeof header !== 'object' || header.alg !== 'HS256') {
            return null;
        }
        if (header.typ !== undefined && header.typ !== 'JWT') {
            return null;
        }

        // 3. Validate claims & mandatory finite exp
        const payload = JSON.parse(
            Buffer.from(payloadB64, 'base64url').toString('utf8')
        ) as JwtPayload;
        if (!payload || typeof payload !== 'object' || typeof payload.sub !== 'string' || !payload.sub) {
            return null;
        }
        const nowSec = Math.floor(Date.now() / 1000);
        if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp <= nowSec) {
            return null;
        }
        if (
            payload.nbf !== undefined &&
            (typeof payload.nbf !== 'number' || !Number.isFinite(payload.nbf) || payload.nbf > nowSec + 60)
        ) {
            return null;
        }
        return payload;
    } catch {
        return null;
    }
}

function deriveVaultKey(secret: string): Buffer {
    return crypto.createHmac('sha256', secret).update('qs-vault-cookie-aes256gcm-v1', 'utf8').digest();
}

const VAULT_GCM_AAD = Buffer.from('qs-vault-v1', 'utf8');

/**
 * Authenticates & encrypts the multi-account vault cookie payload with AES-256-GCM + AAD
 * so raw refresh tokens are never exposed or tamperable in cookie storage.
 */
export function encryptVaultPayload(plaintextJson: string, secret: string): string {
    const key = deriveVaultKey(secret);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(VAULT_GCM_AAD);
    const encrypted = Buffer.concat([cipher.update(plaintextJson, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${VAULT_ENC_PREFIX}${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

/**
 * Strictly decrypts & verifies AES-256-GCM vault cookies (v1.*).
 * Rejects unauthenticated/forged non-v1 cookie payloads to eliminate sibling-subdomain cookie tossing.
 * Supports reading earlier v1.* tokens minted prior to AAD adoption and seamlessly re-encrypts them.
 */
export function decryptVaultPayload(rawCookie: string, secret: string): string | null {
    if (!rawCookie || rawCookie.length > 8192) return null;
    if (!rawCookie.startsWith(VAULT_ENC_PREFIX)) return null;
    const rest = rawCookie.slice(VAULT_ENC_PREFIX.length);
    const parts = rest.split('.');
    if (parts.length !== 3) return null;
    try {
        const iv = Buffer.from(parts[0], 'base64url');
        const tag = Buffer.from(parts[1], 'base64url');
        const ciphertext = Buffer.from(parts[2], 'base64url');
        if (iv.length !== 12 || tag.length !== 16) return null;
        const key = deriveVaultKey(secret);
        try {
            const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
            decipher.setAAD(VAULT_GCM_AAD);
            decipher.setAuthTag(tag);
            const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
            return decrypted.toString('utf8');
        } catch {
            // Backward-compatible verification for authenticated v1.* ciphertexts created without AAD
            const legacyDecipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
            legacyDecipher.setAuthTag(tag);
            const decrypted = Buffer.concat([legacyDecipher.update(ciphertext), legacyDecipher.final()]);
            return decrypted.toString('utf8');
        }
    } catch {
        return null;
    }
}

/**
 * Scrubs sensitive credential patterns (JWTs, Bearer/Basic headers, Cookie headers, query secrets,
 * and configured secrets) from operational log output before returning to Admin UI.
 */
export function redactSecretsFromText(input: string, extraSecrets: string[] = []): string {
    let out = String(input ?? '');
    if (!out) return out;
    out = out.replace(/(Bearer\s+|Basic\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[REDACTED]');
    out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]');
    out = out.replace(
        /((?:qs_refresh|qs_vault|authorization|cookie|token|password|passwd|secret|api_key|apikey)\s*[=:]\s*)([^\s;,&"']+)/gi,
        '$1[REDACTED]'
    );
    for (const sec of extraSecrets) {
        if (sec && sec.length >= 8) {
            out = out.split(sec).join('[REDACTED_SECRET]');
        }
    }
    return out;
}

export async function readStreamWithLimit(
    stream: ReadableStream<Uint8Array>,
    maxBytes: number
): Promise<Uint8Array | null> {
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
                total += value.byteLength;
                if (total > maxBytes) {
                    try {
                        await reader.cancel();
                    } catch {
                        // ignore cancel failure
                    }
                    return null;
                }
                chunks.push(value);
            }
        }
    } finally {
        try {
            reader.releaseLock();
        } catch {
            // ignore
        }
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
        merged.set(c, offset);
        offset += c.byteLength;
    }
    return merged;
}

function safeJsonParse(text: string): unknown {
    // Fast-path normal JSON payloads while guaranteeing __proto__/constructor/prototype
    // (including \uXXXX unicode-escaped variants) are always stripped.
    if (!/__proto__|constructor|prototype|\\u/i.test(text)) {
        return JSON.parse(text);
    }
    return JSON.parse(text, (key, value) => {
        if (PROTO_POLLUTION_KEYS.has(key)) return undefined;
        return value;
    });
}

const DISALLOWED_CSRF_SIMPLE_CT_RE = /^(?:text\/plain|application\/x-www-form-urlencoded|multipart\/form-data)(?:\s*;|$)/i;

export async function readJsonBody<T = Record<string, unknown>>(
    request: Request,
    maxBytes = MAX_JSON_BYTES,
    options?: { allowEmpty?: boolean; allowGzip?: boolean }
): Promise<T | null> {
    try {
        const ct = (request.headers.get('content-type') || '').trim();
        if (ct && DISALLOWED_CSRF_SIMPLE_CT_RE.test(ct)) {
            return null;
        }

        const len = parseInt(request.headers.get('content-length') || '0', 10);
        if (Number.isFinite(len) && len > maxBytes) return null;

        const encoding = (request.headers.get('content-encoding') || '').trim().toLowerCase();
        if (encoding === 'gzip' && options?.allowGzip === false) {
            return null;
        }

        let rawBytes: Uint8Array | null = null;

        if (request.body && typeof request.body.getReader === 'function') {
            rawBytes = await readStreamWithLimit(request.body, maxBytes);
        } else {
            const ab = await request.arrayBuffer();
            if (ab.byteLength <= maxBytes) {
                rawBytes = new Uint8Array(ab);
            }
        }
        if (!rawBytes) return null;

        let text: string;
        const bufView = Buffer.from(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
        if (encoding === 'gzip') {
            if (rawBytes.byteLength === 0 && options?.allowEmpty) {
                return {} as T;
            }
            const gunzipped = await gunzipAsync(bufView, { maxOutputLength: maxBytes });
            text = gunzipped.toString('utf8');
        } else {
            text = bufView.toString('utf8');
        }
        if (text.length > maxBytes) return null;

        if (options?.allowEmpty && text.trim() === '') {
            return {} as T;
        }

        const body = safeJsonParse(text);
        if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
        return body as T;
    } catch {
        return null;
    }
}
