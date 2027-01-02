import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { readStreamWithLimit } from '../lib/crypto.js';
import { requireAuth } from '../middleware/auth.js';
import { checkRateLimit, clientIp, rateLimitIpKey } from '../middleware/rate-limit.js';
import type { AppEnv } from '../types.js';

export const MAX_MEDIA_BYTES = 5 * 1024 * 1024; // 5 MB per image
const MAX_MULTIPART_CONTENT_LENGTH = MAX_MEDIA_BYTES + 512 * 1024;
const MAX_FILES_PER_USER = 2000;
const MAX_BYTES_PER_USER = 200 * 1024 * 1024; // 200 MB per user bucket
const UPLOAD_RATE_LIMIT_MAX = 120;
const UPLOAD_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

export interface DetectedImageFormat {
    ext: 'png' | 'jpg' | 'webp' | 'gif';
    mime: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
}

/**
 * Strictly identifies image format from binary magic bytes only.
 * Explicitly rejects SVG, HTML, PDF, BMP, WMF/EMF, and arbitrary files.
 */
export function detectImageFormat(bytes: Uint8Array): DetectedImageFormat | null {
    if (bytes.byteLength < 12) return null;

    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        bytes[4] === 0x0d &&
        bytes[5] === 0x0a &&
        bytes[6] === 0x1a &&
        bytes[7] === 0x0a
    ) {
        return { ext: 'png', mime: 'image/png' };
    }

    // JPEG: FF D8 FF
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
        return { ext: 'jpg', mime: 'image/jpeg' };
    }

    // GIF: GIF87a or GIF89a
    if (
        bytes[0] === 0x47 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x38 &&
        (bytes[4] === 0x37 || bytes[4] === 0x39) &&
        bytes[5] === 0x61
    ) {
        return { ext: 'gif', mime: 'image/gif' };
    }

    // WebP: RIFF <size> WEBP
    if (
        bytes[0] === 0x52 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x46 &&
        bytes[8] === 0x57 &&
        bytes[9] === 0x45 &&
        bytes[10] === 0x42 &&
        bytes[11] === 0x50
    ) {
        return { ext: 'webp', mime: 'image/webp' };
    }

    return null;
}

const MAX_IMAGE_DIM_PX = 16384;
const MAX_IMAGE_TOTAL_PIXELS = 40_000_000;
const MAX_CONCURRENT_UPLOADS_PER_USER = 4;
const MAX_CONCURRENT_UPLOADS_GLOBAL = 20;

let globalUploadsInFlight = 0;
const userUploadsInFlight = new Map<string, number>();

/**
 * Strictly inspects binary image headers (PNG IHDR, GIF LSD, JPEG SOF with ITU-T T.81 0xFF fill-byte
 * skipping, and WebP VP8/VP8L/VP8X with sync-code validation) to block pixel-flood / decompression-bomb
 * images and truncated/polyglot files. Fails CLOSED if valid dimensions cannot be determined.
 */
export function validateImageDimensions(
    bytes: Uint8Array,
    fmt: DetectedImageFormat
): string | null {
    let width: number | null = null;
    let height: number | null = null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    if (fmt.ext === 'png' && bytes.byteLength >= 24) {
        if (
            bytes[12] === 0x49 &&
            bytes[13] === 0x48 &&
            bytes[14] === 0x44 &&
            bytes[15] === 0x52
        ) {
            width = view.getUint32(16, false);
            height = view.getUint32(20, false);
        }
    } else if (fmt.ext === 'gif' && bytes.byteLength >= 10) {
        width = view.getUint16(6, true);
        height = view.getUint16(8, true);
    } else if (fmt.ext === 'jpg' && bytes.byteLength >= 12) {
        let offset = 2;
        while (offset + 1 < bytes.byteLength) {
            // Find next 0xFF marker prefix
            if (bytes[offset] !== 0xff) {
                offset += 1;
                continue;
            }
            // Skip any number of ITU-T T.81 0xFF fill bytes before the marker byte
            while (offset < bytes.byteLength && bytes[offset] === 0xff) {
                offset += 1;
            }
            if (offset >= bytes.byteLength) break;
            const marker = bytes[offset];
            offset += 1;

            // Byte stuffing (0x00), TEM (0x01), SOI/EOI/RSTn have no length field
            if (
                marker === 0x00 ||
                marker === 0x01 ||
                marker === 0xd8 ||
                marker === 0xd9 ||
                (marker >= 0xd0 && marker <= 0xd7)
            ) {
                continue;
            }
            // SOS reached before any SOF -> malformed JPEG
            if (marker === 0xda) break;

            if (offset + 2 > bytes.byteLength) break;
            const segLen = (bytes[offset] << 8) | bytes[offset + 1];
            if (segLen < 2 || offset + segLen > bytes.byteLength) break;

            if (
                (marker >= 0xc0 && marker <= 0xc3) ||
                (marker >= 0xc5 && marker <= 0xc7) ||
                (marker >= 0xc9 && marker <= 0xcb) ||
                (marker >= 0xcd && marker <= 0xcf)
            ) {
                if (offset + 7 <= bytes.byteLength) {
                    height = (bytes[offset + 3] << 8) | bytes[offset + 4];
                    width = (bytes[offset + 5] << 8) | bytes[offset + 6];
                }
                break;
            }
            offset += segLen;
        }
    } else if (fmt.ext === 'webp' && bytes.byteLength >= 25) {
        const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
        if (chunk === 'VP8X' && bytes.byteLength >= 30) {
            width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
            height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
        } else if (chunk === 'VP8 ' && bytes.byteLength >= 30) {
            // Require keyframe bit (bit 0 == 0) and VP8 start code 0x9D 0x01 0x2A
            if (
                (bytes[20] & 1) === 0 &&
                bytes[23] === 0x9d &&
                bytes[24] === 0x01 &&
                bytes[25] === 0x2a
            ) {
                width = view.getUint16(26, true) & 0x3fff;
                height = view.getUint16(28, true) & 0x3fff;
            }
        } else if (chunk === 'VP8L' && bytes.byteLength >= 25 && bytes[20] === 0x2f) {
            const bits = view.getUint32(21, true);
            width = (bits & 0x3fff) + 1;
            height = ((bits >> 14) & 0x3fff) + 1;
        }
    }

    if (width === null || height === null) {
        return '图片头部不完整或格式损坏，无法解析有效尺寸';
    }
    if (
        width <= 0 ||
        height <= 0 ||
        width > MAX_IMAGE_DIM_PX ||
        height > MAX_IMAGE_DIM_PX ||
        width * height > MAX_IMAGE_TOTAL_PIXELS
    ) {
        return `图片分辨率超出安全限制（${width}x${height}，最大 ${MAX_IMAGE_DIM_PX}px 且总像素不超过 4000 万）`;
    }
    return null;
}

const EXT_TO_MIME: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
};

const SAFE_BUCKET_RE = /^[0-9a-f]{16}$/;
const SAFE_FILENAME_RE = /^[0-9a-f]{32}\.(?:png|jpg|webp|gif)$/;

export function computeUserMediaBucket(userId: string): string {
    return crypto.createHash('sha256').update(`qs-media-bucket:${userId}`).digest('hex').slice(0, 16);
}

export function removeUserMediaBucket(mediaDir: string, userId: string): void {
    try {
        const userRoot = path.resolve(mediaDir, 'u');
        const bucketDir = path.resolve(userRoot, computeUserMediaBucket(userId));
        if (!bucketDir.startsWith(userRoot + path.sep)) return;
        fs.rmSync(bucketDir, { recursive: true, force: true });
    } catch (err) {
        console.error('[Media Bucket Cleanup Error]', err);
    }
}

function inspectBucketUsage(bucketDir: string): { count: number; totalBytes: number } {
    if (!fs.existsSync(bucketDir)) return { count: 0, totalBytes: 0 };
    let count = 0;
    let totalBytes = 0;
    for (const entry of fs.readdirSync(bucketDir, { withFileTypes: true })) {
        if (!entry.isFile() || entry.name.startsWith('.')) continue;
        try {
            const st = fs.statSync(path.join(bucketDir, entry.name));
            count += 1;
            totalBytes += st.size;
        } catch {
            // ignore concurrent delete/rename
        }
    }
    return { count, totalBytes };
}

export function createMediaRouter(): Hono<AppEnv> {
    const router = new Hono<AppEnv>();

    router.post('/upload', requireAuth, async (c) => {
        const authUser = c.get('authUser')!;
        const config = c.get('config');

        const rl = checkRateLimit(
            `media_upload:${authUser.id}`,
            UPLOAD_RATE_LIMIT_MAX,
            UPLOAD_RATE_LIMIT_WINDOW_MS
        );
        if (!rl.ok) {
            return c.json(
                { error: `上传过于频繁，请 ${rl.retryAfter} 秒后再试` },
                429
            );
        }

        const curUserInFlight = userUploadsInFlight.get(authUser.id) || 0;
        if (
            curUserInFlight >= MAX_CONCURRENT_UPLOADS_PER_USER ||
            globalUploadsInFlight >= MAX_CONCURRENT_UPLOADS_GLOBAL
        ) {
            return c.json({ error: '当前图片上传并发较高，请稍后重试' }, 429);
        }
        globalUploadsInFlight += 1;
        userUploadsInFlight.set(authUser.id, curUserInFlight + 1);

        try {
        const clHeader = c.req.header('content-length');
        if (clHeader) {
            const cl = Number(clHeader);
            if (Number.isFinite(cl) && cl > MAX_MULTIPART_CONTENT_LENGTH) {
                return c.json({ error: '图片体积超过 5MB 上限' }, 413);
            }
        }

        // Stream-bound raw body even when Transfer-Encoding: chunked omits Content-Length
        let form: FormData;
        try {
            let limitedBytes: Uint8Array | null = null;
            if (c.req.raw.body && typeof c.req.raw.body.getReader === 'function') {
                limitedBytes = await readStreamWithLimit(c.req.raw.body, MAX_MULTIPART_CONTENT_LENGTH);
            } else {
                const ab = await c.req.raw.arrayBuffer();
                if (ab.byteLength <= MAX_MULTIPART_CONTENT_LENGTH) {
                    limitedBytes = new Uint8Array(ab);
                }
            }
            if (!limitedBytes) {
                return c.json({ error: '图片体积超过 5MB 上限' }, 413);
            }
            const boundedResp = new Response(
                Buffer.from(
                    limitedBytes.buffer,
                    limitedBytes.byteOffset,
                    limitedBytes.byteLength
                ) as unknown as BodyInit,
                {
                    headers: {
                        'content-type': c.req.header('content-type') || '',
                    },
                }
            );
            form = await boundedResp.formData();
        } catch {
            return c.json({ error: '请使用 multipart/form-data 上传图片文件' }, 400);
        }

        const fileEntry = form.get('file');
        if (!fileEntry || typeof fileEntry === 'string') {
            return c.json({ error: '缺少图片文件字段 (file)' }, 400);
        }

        if (fileEntry.size <= 0) {
            return c.json({ error: '图片文件为空' }, 400);
        }
        if (fileEntry.size > MAX_MEDIA_BYTES) {
            return c.json({ error: '图片体积超过 5MB 上限' }, 413);
        }

        const bytes = new Uint8Array(await fileEntry.arrayBuffer());
        if (bytes.byteLength <= 0) {
            return c.json({ error: '图片文件为空' }, 400);
        }
        if (bytes.byteLength > MAX_MEDIA_BYTES) {
            return c.json({ error: '图片体积超过 5MB 上限' }, 413);
        }

        const fmt = detectImageFormat(bytes);
        if (!fmt) {
            return c.json(
                { error: '仅支持 PNG、JPEG、WebP 或 GIF 格式图片（不支持 SVG 等格式）' },
                400
            );
        }

        const dimErr = validateImageDimensions(bytes, fmt);
        if (dimErr) {
            return c.json({ error: dimErr }, 400);
        }

        const bucket = computeUserMediaBucket(authUser.id);
        const contentHash = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 32);
        const filename = `${contentHash}.${fmt.ext}`;
        const url = `/media/u/${bucket}/${filename}`;

        const mediaRoot = path.resolve(config.mediaDir);
        const userRoot = path.join(mediaRoot, 'u');
        const bucketDir = path.join(userRoot, bucket);
        const targetPath = path.join(bucketDir, filename);

        // Ensure resolved target stays strictly inside mediaRoot/u
        if (!targetPath.startsWith(userRoot + path.sep)) {
            return c.json({ error: '非法的存储路径' }, 400);
        }

        let tmpPath: string | null = null;
        try {
            if (fs.existsSync(targetPath)) {
                const st = fs.statSync(targetPath);
                if (st.isFile() && st.size > 0) {
                    return c.json({
                        ok: true,
                        url,
                        mime: fmt.mime,
                        size: st.size,
                        deduplicated: true,
                    });
                }
            }

            fs.mkdirSync(bucketDir, { recursive: true, mode: 0o755 });
            try {
                fs.chmodSync(mediaRoot, 0o755);
                fs.chmodSync(userRoot, 0o755);
                fs.chmodSync(bucketDir, 0o755);
            } catch {
                // chmod may be a no-op on Windows
            }

            const usage = inspectBucketUsage(bucketDir);
            if (usage.count >= MAX_FILES_PER_USER) {
                return c.json({ error: `单个账号最多上传 ${MAX_FILES_PER_USER} 张图片` }, 413);
            }
            if (usage.totalBytes + bytes.byteLength > MAX_BYTES_PER_USER) {
                return c.json({ error: '单账号图片存储空间已达 200MB 上限' }, 413);
            }

            tmpPath = path.join(
                bucketDir,
                `.tmp-${contentHash}-${crypto.randomBytes(6).toString('hex')}`
            );
            fs.writeFileSync(tmpPath, bytes, { mode: 0o644 });
            try {
                fs.chmodSync(tmpPath, 0o644);
            } catch {
                // ignore on Windows
            }
            fs.renameSync(tmpPath, targetPath);
            tmpPath = null;

            return c.json({
                ok: true,
                url,
                mime: fmt.mime,
                size: bytes.byteLength,
                deduplicated: false,
            });
        } catch (err) {
            if (tmpPath) {
                try {
                    fs.rmSync(tmpPath, { force: true });
                } catch {
                    // ignore cleanup failure
                }
            }
            console.error('[Media Upload Error]', err);
            return c.json({ error: '图片保存失败，请稍后重试' }, 500);
        }
        } finally {
            globalUploadsInFlight = Math.max(0, globalUploadsInFlight - 1);
            const left = (userUploadsInFlight.get(authUser.id) || 1) - 1;
            if (left <= 0) userUploadsInFlight.delete(authUser.id);
            else userUploadsInFlight.set(authUser.id, left);
        }
    });

    return router;
}

/**
 * Fallback static route for `/media/u/:bucket/:filename` used in local dev and smoke tests.
 * In production (Option A), Nginx intercepts `location ^~ /media/u/` directly from disk.
 */
export function createMediaStaticFallbackRouter(): Hono<AppEnv> {
    const router = new Hono<AppEnv>();

    router.get('/u/:bucket/:filename', (c) => {
        const config = c.get('config');
        const ip = clientIp(c.req.raw, {
            trustCfProxy: config.trustCfProxy,
            socketIp: c.get('socketIp'),
        });
        if (!checkRateLimit('media-get:' + rateLimitIpKey(ip), 600, 60 * 1000).ok) {
            return c.json({ error: 'Too Many Requests' }, 429);
        }

        const bucket = c.req.param('bucket');
        const filename = c.req.param('filename');
        if (!SAFE_BUCKET_RE.test(bucket) || !SAFE_FILENAME_RE.test(filename)) {
            return c.json({ error: 'Not Found' }, 404);
        }

        const userRoot = path.resolve(config.mediaDir, 'u');
        const targetPath = path.resolve(userRoot, bucket, filename);
        if (!targetPath.startsWith(userRoot + path.sep)) {
            return c.json({ error: 'Not Found' }, 404);
        }

        try {
            const lst = fs.lstatSync(targetPath);
            if (!lst.isFile() || lst.isSymbolicLink()) return c.json({ error: 'Not Found' }, 404);
            const realRoot = fs.realpathSync(userRoot);
            const realTarget = fs.realpathSync(targetPath);
            if (!realTarget.startsWith(realRoot + path.sep)) {
                return c.json({ error: 'Not Found' }, 404);
            }
            const data = fs.readFileSync(realTarget);
            const ext = path.extname(filename).toLowerCase();
            return new Response(data, {
                status: 200,
                headers: {
                    'Content-Type': EXT_TO_MIME[ext] || 'application/octet-stream',
                    'Cache-Control': 'public, max-age=31536000, immutable',
                    'Content-Disposition': 'inline',
                    'Content-Security-Policy': "default-src 'none'; sandbox",
                    'Cross-Origin-Resource-Policy': 'same-origin',
                    'X-Content-Type-Options': 'nosniff',
                },
            });
        } catch {
            return c.json({ error: 'Not Found' }, 404);
        }
    });

    return router;
}
