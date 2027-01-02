import { z } from 'zod';

const PROD_DEFAULT_ORIGINS = [
    'https://quiz.devy.cc.cd',
    'https://quiz.combodevy.cv',
    'https://question-site-front.pages.dev',
    'https://question-site-mirror.pages.dev',
    'https://question-site-mirror2.pages.dev',
];

const DEV_LOCAL_ORIGINS = [
    'http://localhost:8788',
    'http://127.0.0.1:8788',
];

const WEAK_SECRETS = new Set([
    'change-me',
    'changeme',
    'secret',
    'default',
    'password',
    'question-site-secret',
    'jwt-secret-placeholder',
]);

const EnvSchema = z.object({
    JWT_SECRET: z
        .string()
        .trim()
        .min(16, 'JWT_SECRET must be at least 16 characters'),
    DB_PATH: z.string().trim().min(1).default('/opt/question-site/data/app.db'),
    MEDIA_DIR: z.string().trim().min(1).default('/opt/question-site/shared/media'),
    PORT: z.coerce.number().int().min(1).max(65535).default(8787),
    HOST: z.string().trim().min(1).default('127.0.0.1'),
    ADMIN_USERNAMES: z.string().default('devy-admin,admin'),
    CORS_ORIGINS: z.string().optional(),
    CORS_ORIGIN: z.string().optional(),
    TRUST_CF_PROXY: z.string().optional(),
    NODE_ENV: z.string().default('production'),
});

export interface AppConfig {
    jwtSecret: string;
    dbPath: string;
    mediaDir: string;
    port: number;
    host: string;
    adminUsernames: string[];
    allowedOrigins: string[];
    isProduction: boolean;
    trustCfProxy?: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
    const parsed = EnvSchema.safeParse(env);
    if (!parsed.success) {
        const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
        throw new Error(`Invalid server configuration: ${msg}`);
    }
    const v = parsed.data;
    const envLower = v.NODE_ENV.trim().toLowerCase();
    const isProduction = envLower !== 'development' && envLower !== 'test';
    if (isProduction) {
        if (v.JWT_SECRET.length < 32) {
            throw new Error(
                'Invalid server configuration: JWT_SECRET must be at least 32 characters in production'
            );
        }
        if (WEAK_SECRETS.has(v.JWT_SECRET.toLowerCase())) {
            throw new Error(
                'Invalid server configuration: JWT_SECRET cannot be a default or placeholder value'
            );
        }
    }
    const adminUsernames = v.ADMIN_USERNAMES.split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);

    const extraOrigins = [v.CORS_ORIGINS, v.CORS_ORIGIN]
        .filter(Boolean)
        .join(',')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

    const baseOrigins = isProduction
        ? PROD_DEFAULT_ORIGINS
        : [...PROD_DEFAULT_ORIGINS, ...DEV_LOCAL_ORIGINS];

    return {
        jwtSecret: v.JWT_SECRET,
        dbPath: v.DB_PATH,
        mediaDir: v.MEDIA_DIR,
        port: v.PORT,
        host: v.HOST,
        adminUsernames: adminUsernames.length > 0 ? adminUsernames : ['admin'],
        allowedOrigins: [...new Set([...baseOrigins, ...extraOrigins])],
        isProduction,
        trustCfProxy: v.TRUST_CF_PROXY === '1' || v.TRUST_CF_PROXY?.toLowerCase() === 'true',
    };
}
