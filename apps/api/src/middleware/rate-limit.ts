import net from 'node:net';

export const MAX_RATE_BUCKETS = 50000;
const EVICT_CLEANUP_THRESHOLD = 10000;
const CLEANUP_INTERVAL_MS = 5000;
const EVICT_BATCH_TARGET = 45000;

interface RateBucket {
    count: number;
    max: number;
    resetAt: number;
}

const buckets = new Map<string, RateBucket>();
let lastCleanupAt = 0;

function isCriticalProtectedBucket(key: string, bucket: RateBucket): boolean {
    if (bucket.count >= bucket.max) return true;
    return (
        (key.startsWith('fail_acct:') && bucket.count >= 3) ||
        (key.startsWith('fail\0') && bucket.count >= 3) ||
        (key.startsWith('fail:') && bucket.count >= 3) ||
        key.startsWith('chgpw:') ||
        key.startsWith('delacct:') ||
        key.startsWith('ops-action:')
    );
}

function evictRateBuckets(now: number): void {
    for (const [k, v] of buckets) {
        if (now > v.resetAt) buckets.delete(k);
    }
    lastCleanupAt = now;
    if (buckets.size >= MAX_RATE_BUCKETS) {
        let need = buckets.size - EVICT_BATCH_TARGET;
        // Pass 1: evict oldest single-hit buckets first so IP-spray bursts don't drop active lockouts.
        for (const [k, v] of buckets) {
            if (need <= 0) break;
            if (v.count <= 1 && !isCriticalProtectedBucket(k, v)) {
                buckets.delete(k);
                need -= 1;
            }
        }
        // Pass 2: preserve all active lockouts & critical auth/ops buckets.
        if (need > 0) {
            for (const [k, v] of buckets) {
                if (need <= 0) break;
                if (isCriticalProtectedBucket(k, v)) continue;
                buckets.delete(k);
                need -= 1;
            }
        }
        // Pass 3: emergency eviction only if memory ceiling is hit entirely by protected entries.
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
        buckets.set(key, { count: 1, max, resetAt: now + windowMs });
        return { ok: true, retryAfter: 0 };
    }
    rec.count += 1;
    rec.max = Math.min(rec.max, max);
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

function normalizeValidIp(raw: string | null | undefined): string {
    if (!raw) return '';
    let s = raw.trim().slice(0, 64);
    if (s.startsWith('[') && s.endsWith(']')) {
        s = s.slice(1, -1);
    }
    if (s.toLowerCase().startsWith('::ffff:')) {
        const mapped = s.slice(7);
        if (net.isIPv4(mapped)) s = mapped;
    }
    return net.isIP(s) ? s : '';
}

function isLoopbackIp(ip: string): boolean {
    if (!ip) return true;
    if (ip === '::1' || ip === '0:0:0:0:0:0:0:1') return true;
    if (net.isIPv4(ip) && ip.startsWith('127.')) return true;
    return false;
}

/**
 * Normalizes an IP address for rate-limit bucketing: IPv4 stays exact,
 * while IPv6 addresses collapse to their /64 prefix to prevent /64 rotation bypasses.
 */
export function rateLimitIpKey(ip: string): string {
    const norm = normalizeValidIp(ip);
    if (!norm) return 'unknown';
    if (net.isIPv4(norm)) return norm;
    // Expand compressed IPv6 to take first 4 hextets (/64 network prefix)
    const [head = '', tail = ''] = norm.split('::');
    const headParts = head ? head.split(':').filter(Boolean) : [];
    const tailParts = tail ? tail.split(':').filter(Boolean) : [];
    let full: string[];
    if (norm.includes('::')) {
        const missing = Math.max(0, 8 - headParts.length - tailParts.length);
        full = [...headParts, ...Array(missing).fill('0'), ...tailParts];
    } else {
        full = headParts;
    }
    return full
        .slice(0, 4)
        .map((p) => p.padStart(4, '0').toLowerCase())
        .join(':') + '::/64';
}

export function clientIp(request: Request, options?: ClientIpOptions): string {
    const peerIp = normalizeValidIp(options?.socketIp);
    // Only trust reverse-proxy headers when the direct TCP peer is loopback (Nginx local proxy)
    // or absent (in-memory unit tests without a TCP socket).
    const trustProxyHeaders = !peerIp || isLoopbackIp(peerIp);

    if (trustProxyHeaders) {
        const trustCf = options?.trustCfProxy ?? process.env.TRUST_CF_PROXY === '1';
        if (trustCf) {
            const cf = normalizeValidIp(request.headers.get('cf-connecting-ip'));
            if (cf && !isLoopbackIp(cf)) return cf;
        }

        const realIp = normalizeValidIp(request.headers.get('x-real-ip'));
        if (realIp && !isLoopbackIp(realIp)) return realIp;

        const xff = request.headers.get('x-forwarded-for');
        if (xff) {
            const parts = xff
                .split(',')
                .map((s) => normalizeValidIp(s))
                .filter(Boolean);
            // Walk right-to-left so the trusted reverse proxy's appended remote addr takes precedence
            for (let i = parts.length - 1; i >= 0; i -= 1) {
                if (!isLoopbackIp(parts[i])) return parts[i];
            }
        }
    }

    return peerIp || '127.0.0.1';
}
