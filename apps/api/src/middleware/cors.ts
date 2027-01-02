import type { MiddlewareHandler } from 'hono';
import type { AppConfig } from '../config.js';
import type { AppEnv } from '../types.js';

const ALLOWED_ORIGIN_SUFFIXES = [
    '.question-site-front.pages.dev',
    '.question-site-mirror.pages.dev',
    '.question-site-mirror2.pages.dev',
];

export function isOriginAllowed(origin: string, config: AppConfig): boolean {
    if (!origin) return false;
    if (config.allowedOrigins.includes(origin)) return true;
    try {
        const u = new URL(origin);
        if (u.protocol !== 'https:') return false;
        const host = u.hostname.toLowerCase();
        for (const suffix of ALLOWED_ORIGIN_SUFFIXES) {
            if (host.endsWith(suffix)) {
                const sub = host.slice(0, host.length - suffix.length);
                if (sub && /^[a-z0-9-]+$/i.test(sub)) return true;
            }
        }
    } catch {
        return false;
    }
    return false;
}

const STATE_CHANGING_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

function isSensitiveApiPath(pathname: string): boolean {
    return (
        pathname.startsWith('/api/auth/') ||
        pathname.startsWith('/api/admin/') ||
        pathname.startsWith('/api/sync/') ||
        pathname.startsWith('/api/lab/') ||
        pathname === '/api/user-backups' ||
        pathname === '/api/sync-logs'
    );
}

export function securityAndCorsMiddleware(): MiddlewareHandler<AppEnv> {
    return async (c, next) => {
        const config = c.get('config');
        const requestOrigin = (c.req.header('origin') || '').trim();
        const originAllowed = isOriginAllowed(requestOrigin, config);

        c.header('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
        c.header(
            'Access-Control-Allow-Headers',
            'Content-Type, Content-Encoding, Authorization, If-None-Match'
        );
        c.header('Access-Control-Expose-Headers', 'ETag');
        c.header('Access-Control-Max-Age', '86400');
        c.header('Vary', 'Origin');
        c.header('X-Content-Type-Options', 'nosniff');
        c.header('Referrer-Policy', 'no-referrer');
        c.header('X-Frame-Options', 'DENY');
        c.header('X-Permitted-Cross-Domain-Policies', 'none');
        c.header('Cross-Origin-Opener-Policy', 'same-origin');
        c.header(
            'Permissions-Policy',
            'camera=(), microphone=(), geolocation=(), payment=(), usb=()'
        );

        if (isSensitiveApiPath(c.req.path)) {
            c.header('Cache-Control', 'no-store, private');
            c.header('Pragma', 'no-cache');
        }

        if (originAllowed) {
            c.header('Access-Control-Allow-Origin', requestOrigin);
            c.header('Access-Control-Allow-Credentials', 'true');
        } else if (!requestOrigin) {
            c.header('Access-Control-Allow-Origin', '*');
        }

        if (c.req.method === 'OPTIONS') {
            return c.body(null, 204);
        }

        // Active Cross-Origin / Cross-Site CSRF Defense for all state-changing endpoints:
        // Blocks untrusted Origin headers (including compromised sibling subdomains) and
        // unwhitelisted cross-site browser fetches before hitting auth/sync/admin handlers.
        if (STATE_CHANGING_METHODS.has(c.req.method)) {
            if (requestOrigin && !originAllowed) {
                return c.json({ error: 'Forbidden: Untrusted Origin' }, 403);
            }
            const fetchSite = (c.req.header('sec-fetch-site') || '').trim().toLowerCase();
            if (fetchSite === 'cross-site' && !originAllowed) {
                return c.json({ error: 'Forbidden: Cross-site request blocked' }, 403);
            }
        }

        await next();
    };
}
