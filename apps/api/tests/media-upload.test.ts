import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestContext, reqJson } from './test-helper.js';
import { detectImageFormat } from '../src/routes/media.js';

// Minimal valid binary payloads with real magic headers + valid 1x1 dimensions
const TINY_PNG = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
]);
const TINY_JPEG = new Uint8Array([
    0xff, 0xd8, // SOI
    0xff, 0xc0, 0x00, 0x0b, // SOF0, length 11
    0x08, // precision 8
    0x00, 0x01, // height = 1
    0x00, 0x01, // width = 1
    0x01, 0x01, 0x11, 0x00, // 1 component
    0xff, 0xd9, // EOI
]);
const TINY_WEBP = new Uint8Array([
    0x52, 0x49, 0x46, 0x46, // RIFF
    0x11, 0x00, 0x00, 0x00, // RIFF size = 17
    0x57, 0x45, 0x42, 0x50, // WEBP
    0x56, 0x50, 0x38, 0x4c, // VP8L
    0x05, 0x00, 0x00, 0x00, // chunk size = 5
    0x2f, // VP8L signature byte
    0x00, 0x00, 0x00, 0x00, // width=1, height=1
]);
const TINY_GIF = new Uint8Array([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00,
    0x01, 0x00, 0x00, 0x00, 0x00, 0x3b,
]);

describe('POST /api/media/upload & /media/u fallback', () => {
    let mediaDir: string;

    beforeEach(() => {
        mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-media-test-'));
    });

    afterEach(() => {
        fs.rmSync(mediaDir, { recursive: true, force: true });
    });

    async function signupUser(app: ReturnType<typeof createTestContext>['app'], username: string) {
        const res = await reqJson(app, '/api/auth/signup', {
            method: 'POST',
            body: { username, password: 'Password123!' },
        });
        expect(res.status).toBe(200);
        return res.json!.token as string;
    }

    async function uploadFile(
        app: ReturnType<typeof createTestContext>['app'],
        bytes: Uint8Array,
        opts?: { token?: string; filename?: string; mime?: string }
    ) {
        const fd = new FormData();
        const blob = new Blob([Buffer.from(bytes)], { type: opts?.mime || 'image/png' });
        fd.append('file', blob, opts?.filename || 'diagram.png');
        const headers: Record<string, string> = {};
        if (opts?.token) headers['Authorization'] = `Bearer ${opts.token}`;
        const req = new Request('https://quiz.devy.cc.cd/api/media/upload', {
            method: 'POST',
            headers,
            body: fd,
        });
        const res = await app.fetch(req);
        const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        return { status: res.status, json };
    }

    it('detects PNG, JPEG, WebP, GIF magic bytes and rejects SVG/HTML/text', () => {
        expect(detectImageFormat(TINY_PNG)).toEqual({ ext: 'png', mime: 'image/png' });
        expect(detectImageFormat(TINY_JPEG)).toEqual({ ext: 'jpg', mime: 'image/jpeg' });
        expect(detectImageFormat(TINY_WEBP)).toEqual({ ext: 'webp', mime: 'image/webp' });
        expect(detectImageFormat(TINY_GIF)).toEqual({ ext: 'gif', mime: 'image/gif' });
        expect(detectImageFormat(new TextEncoder().encode('<svg onload=alert(1)></svg>'))).toBeNull();
        expect(detectImageFormat(new TextEncoder().encode('<html><body>hi</body></html>'))).toBeNull();
        expect(detectImageFormat(new Uint8Array([1, 2, 3]))).toBeNull();
    });

    it('requires authentication and uploads + deduplicates + serves valid images with user isolation', async () => {
        const { app } = createTestContext({ mediaDir });

        // Unauthenticated upload rejected
        const unauth = await uploadFile(app, TINY_PNG);
        expect(unauth.status).toBe(401);

        const tokenA = await signupUser(app, 'media_user_a');
        const tokenB = await signupUser(app, 'media_user_b');

        // First upload succeeds
        const first = await uploadFile(app, TINY_PNG, { token: tokenA });
        expect(first.status).toBe(200);
        expect(first.json?.ok).toBe(true);
        expect(first.json?.deduplicated).toBe(false);
        expect(first.json?.mime).toBe('image/png');
        const urlA = first.json?.url as string;
        expect(urlA).toMatch(/^\/media\/u\/[0-9a-f]{16}\/[0-9a-f]{32}\.png$/);

        // Second identical upload by same user deduplicates cleanly
        const second = await uploadFile(app, TINY_PNG, { token: tokenA });
        expect(second.status).toBe(200);
        expect(second.json?.url).toBe(urlA);
        expect(second.json?.deduplicated).toBe(true);

        // Same image by User B goes into an isolated bucket
        const userBUpload = await uploadFile(app, TINY_PNG, { token: tokenB });
        expect(userBUpload.status).toBe(200);
        expect(userBUpload.json?.url).not.toBe(urlA);
        expect(userBUpload.json?.deduplicated).toBe(false);

        // JPEG, WebP, and GIF also succeed
        const jpgRes = await uploadFile(app, TINY_JPEG, { token: tokenA, filename: 'x.jpg', mime: 'image/jpeg' });
        expect(jpgRes.status).toBe(200);
        expect(jpgRes.json?.url).toMatch(/\.jpg$/);

        const webpRes = await uploadFile(app, TINY_WEBP, { token: tokenA, filename: 'x.webp', mime: 'image/webp' });
        expect(webpRes.status).toBe(200);
        expect(webpRes.json?.url).toMatch(/\.webp$/);

        const gifRes = await uploadFile(app, TINY_GIF, { token: tokenA, filename: 'x.gif', mime: 'image/gif' });
        expect(gifRes.status).toBe(200);
        expect(gifRes.json?.url).toMatch(/\.gif$/);

        // Fallback static GET route returns exact bytes with immutable cache header
        const getRes = await app.fetch(new Request(`https://quiz.devy.cc.cd${urlA}`));
        expect(getRes.status).toBe(200);
        expect(getRes.headers.get('Content-Type')).toBe('image/png');
        expect(getRes.headers.get('Cache-Control')).toContain('immutable');
        expect(new Uint8Array(await getRes.arrayBuffer())).toEqual(TINY_PNG);
    });

    it('rejects spoofed SVG, oversized files (>5MB), and traversal paths', async () => {
        const { app } = createTestContext({ mediaDir });
        const token = await signupUser(app, 'media_sec_user');

        // SVG spoofed as image/png
        const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
        const svgRes = await uploadFile(app, svgBytes, { token, filename: 'evil.png', mime: 'image/png' });
        expect(svgRes.status).toBe(400);

        // Oversized > 5MB
        const huge = new Uint8Array(5 * 1024 * 1024 + 32);
        huge.set(TINY_PNG, 0);
        const hugeRes = await uploadFile(app, huge, { token });
        expect(hugeRes.status).toBe(413);

        // Traversal attempt on static fallback route
        const travRes = await app.fetch(new Request('https://quiz.devy.cc.cd/media/u/../../etc/passwd'));
        expect(travRes.status).toBe(404);
        const badExtRes = await app.fetch(
            new Request('https://quiz.devy.cc.cd/media/u/0123456789abcdef/0123456789abcdef0123456789abcdef.svg')
        );
        expect(badExtRes.status).toBe(404);

        // Fail-closed: truncated JPEG (missing SOF) and truncated WebP are rejected 400
        const truncJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01]);
        expect((await uploadFile(app, truncJpeg, { token, filename: 't.jpg', mime: 'image/jpeg' })).status).toBe(400);

        const truncWebp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);
        expect((await uploadFile(app, truncWebp, { token, filename: 't.webp', mime: 'image/webp' })).status).toBe(400);

        // JPEG with 0xFF fill bytes before SOF0 claiming 30000x30000 bomb dimensions is caught and rejected 400
        const fillByteBombJpeg = new Uint8Array([
            0xff, 0xd8,
            0xff, 0xff, 0xff, 0xc0, 0x00, 0x0b,
            0x08,
            0x75, 0x30, // height = 30000
            0x75, 0x30, // width = 30000
            0x01, 0x01, 0x11, 0x00,
            0xff, 0xd9,
        ]);
        expect((await uploadFile(app, fillByteBombJpeg, { token, filename: 'bomb.jpg', mime: 'image/jpeg' })).status).toBe(400);
    });
});
