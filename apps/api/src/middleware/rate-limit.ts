export const MAX_RATE_BUCKETS = 50000;
const EVICT_CLEANUP_THRESHOLD = 10000;
const CLEANUP_INTERVAL_MS = 5000;
const EVICT_BATCH_TARGET = 45000;

interface RateBucket {
    count: number;
    resetAt: number;
}

const buckets = new Map<string, RateBucket>();
let lastCleanupAt = 0;

function evictRateBuckets(now: number): void {
    for (const [k, v] of buckets) {
        if (now > v.resetAt) buckets.delete(k);
    }
    lastCleanupAt = now;
    if (buckets.size >= MAX_RATE_BUCKETS) {
        let need = buckets.size - EVICT_BATCH_TARGET;
        // First evict oldest single-hit buckets so IP-spray bursts don't drop active lockouts.
        for (const [k, v] of buckets) {
            if (need <= 0) break;
            if (v.count <= 1) {
                buckets.delete(k);
                need -= 1;
            }
        }
        if (need > 0) {
            for (const k of buckets.keys()) {
                if (need <= 0) break;
                buckets.delete(k);
                need -= 1;
            }
        }
    }
}

export function checkRateLimit(
    key: string,
    max: number,
    windowMs: number
): { ok: boolean; retryAfter: number } {
    const now = Date.now();
    if (
        buckets.size >= MAX_RATE_BUCKETS ||
        (buckets.size > EVICT_CLEANUP_THRESHOLD && now - lastCleanupAt >= CLEANUP_INTERVAL_MS)
    ) {
        evictRateBuckets(now);
    }
    const rec = buckets.get(key);
    if (!rec || now > rec.resetAt) {
        buckets.set(key, { count: 1, resetAt: now + windowMs });
        return { ok: true, retryAfter: 0 };
    }
    rec.count += 1;
    if (rec.count > max) {
        return { ok: false, retryAfter: Math.max(1, Math.ceil((rec.resetAt - now) / 1000)) };
    }
    return { ok: true, retryAfter: 0 };
}

export function isRateBucketLocked(key: string, max: number): boolean {
    const rec = buckets.get(key);
    return Boolean(rec && rec.count >= max && Date.now() < rec.resetAt);
}

export function deleteRateBucket(key: string): void {
    buckets.delete(key);
}

export function clearAllRateBuckets(): void {
    buckets.clear();
    lastCleanupAt = 0;
}

export function getRateBucketCount(): number {
    return buckets.size;
}

export interface ClientIpOptions {
    trustCfProxy?: boolean;
    socketIp?: string;
}

export function clientIp(request: Request, options?: ClientIpOptions): string {
    const isLoopback = (ip: string | null | undefined) =>
        !ip || ip === '127.0.0.1' || ip === '::1' || ip === 'localhost';

    const trustCf = options?.trustCfProxy ?? process.env.TRUST_CF_PROXY === '1';
    if (trustCf) {
        const cf = request.headers.get('cf-connecting-ip')?.trim();
        if (cf && !isLoopback(cf)) return cf;
    }

    const realIp = request.headers.get('x-real-ip')?.trim();
    if (realIp && !isLoopback(realIp)) return realIp;

    const xff = request.headers.get('x-forwarded-for');
    if (xff) {
        const parts = xff
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
        for (let i = 0; i < parts.length; i += 1) {
            if (!isLoopback(parts[i])) return parts[i];
        }
    }

    const socketIp = options?.socketIp?.trim();
    if (socketIp) return socketIp;
    return realIp || (xff ? xff.split(',')[0].trim() : '127.0.0.1');
}
