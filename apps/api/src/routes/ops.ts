import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { Hono, type Context } from 'hono';
import { readJsonBody, redactSecretsFromText } from '../lib/crypto.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import { checkRateLimit, clientIp } from '../middleware/rate-limit.js';
import type { AppEnv } from '../types.js';

const execFileAsync = promisify(execFile);
const METRICS_TTL_MS = 3000;
const MAX_ACTION_BODY_BYTES = 64 * 1024;

async function safeExecFile(
    cmd: string,
    args: string[],
    fallback = '',
    timeout = 5000
): Promise<string> {
    try {
        const { stdout } = await execFileAsync(cmd, args, { encoding: 'utf8', timeout });
        return String(stdout ?? '').trim();
    } catch {
        return fallback;
    }
}

async function collectSystemMetrics(dbPath: string, secretsToRedact: string[]) {
    const cpus = os.cpus();
    const loadavg = os.loadavg();
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = totalMem - freeMem;

    const dataDir = path.dirname(dbPath);
    const backupDir = '/opt/question-site/backups';
    const hasBackupDir = fs.existsSync(backupDir);
    const hasNginxLog = fs.existsSync('/var/log/nginx/quiz.access.log');

    const [dfOut, dataSizeRaw, backupSizeRaw, apiStatus, nginxStatus, ssOut, journalLogs, nginxLogs] =
        await Promise.all([
            safeExecFile('df', ['-h', '/']),
            safeExecFile('du', ['-sh', dataDir], '0M'),
            hasBackupDir ? safeExecFile('du', ['-sh', backupDir], '0M') : Promise.resolve('0M'),
            safeExecFile('systemctl', ['is-active', 'question-site-api'], 'unknown'),
            safeExecFile('systemctl', ['is-active', 'nginx'], 'inactive'),
            safeExecFile('ss', ['-tln']),
            safeExecFile('journalctl', ['-u', 'question-site-api', '-n', '40', '--no-pager'], '暂无日志'),
            hasNginxLog
                ? safeExecFile('tail', ['-n', '30', '/var/log/nginx/quiz.access.log'], '暂无日志')
                : Promise.resolve('暂无日志'),
        ]);

    let disk = { total: '0G', used: '0G', avail: '0G', percent: '0%' };
    const dfLines = dfOut.split('\n');
    const lastLine = dfLines[dfLines.length - 1] || '';
    const parts = lastLine.trim().split(/\s+/);
    if (parts.length >= 5) {
        disk = { total: parts[1], used: parts[2], avail: parts[3], percent: parts[4] };
    }

    const dataSize = dataSizeRaw.split(/\s+/)[0] || '0M';
    const backupSize = backupSizeRaw.split(/\s+/)[0] || '0M';

    let d1DbSize = '0.0M';
    try {
        if (fs.existsSync(dbPath)) {
            d1DbSize = (fs.statSync(dbPath).size / (1024 * 1024)).toFixed(1) + 'M';
        }
    } catch {
        // ignore stat failure
    }

    const openPorts = ssOut
        .split('\n')
        .map((line) => line.trim().split(/\s+/)[3] || '')
        .filter((addr) => /:(80|443|8080|8787)$/.test(addr));

    let backups: Array<{ name: string; mtime: Date; size: string }> = [];
    try {
        if (hasBackupDir) {
            const dirs = fs
                .readdirSync(backupDir)
                .filter((d) => !d.startsWith('.'))
                .sort()
                .reverse()
                .slice(0, 10);
            backups = await Promise.all(
                dirs.map(async (d, idx) => {
                    const p = path.join(backupDir, d);
                    const stat = fs.statSync(p);
                    const size =
                        idx < 6
                            ? (await safeExecFile('du', ['-sh', p], '约 8K')).split(/\s+/)[0] ||
                              '约 8K'
                            : '已归档';
                    return { name: d, mtime: stat.mtime, size };
                })
            );
        }
    } catch {
        // ignore
    }

    return {
        timestamp: new Date().toISOString(),
        os: {
            platform: os.platform(),
            release: os.release(),
            hostname: os.hostname(),
            arch: os.arch(),
            nodeVersion: process.version,
            uptimeSeconds: Math.floor(os.uptime()),
        },
        cpu: {
            cores: cpus.length,
            model: cpus[0]?.model || 'Generic CPU',
            loadavg: [
                Number(loadavg[0].toFixed(2)),
                Number(loadavg[1].toFixed(2)),
                Number(loadavg[2].toFixed(2)),
            ],
        },
        memory: {
            totalMB: Math.round(totalMem / (1024 * 1024)),
            usedMB: Math.round(usedMem / (1024 * 1024)),
            freeMB: Math.round(freeMem / (1024 * 1024)),
            percent: Math.round((usedMem / totalMem) * 100),
        },
        disk: {
            ...disk,
            dataSize,
            backupSize,
            d1DbSize,
        },
        services: {
            api: apiStatus,
            nginx: nginxStatus,
            openPorts,
        },
        backups,
        logs: {
            journal: redactSecretsFromText(journalLogs, secretsToRedact),
            nginx: redactSecretsFromText(nginxLogs, secretsToRedact),
        },
    };
}

export function createOpsRouter(): Hono<AppEnv> {
    const router = new Hono<AppEnv>();
    router.use('*', requireAuth, requireAdmin);

    let cachedMetrics: Record<string, unknown> | null = null;
    let lastMetricsTime = 0;
    let metricsGeneration = 0;
    let inflightMetrics: Promise<Record<string, unknown>> | null = null;
    let backupInFlight = false;
    let restartScheduled = false;

    const handleMetrics = async (c: Context<AppEnv>) => {
        const config = c.get('config');
        const authUser = c.get('authUser');
        if (!checkRateLimit(`ops-metrics:${authUser.id}`, 60, 60_000).ok) {
            return c.json({ error: '监控刷新过于频繁，请稍后再试' }, 429);
        }
        const now = Date.now();
        if (cachedMetrics && now - lastMetricsTime < METRICS_TTL_MS) {
            return c.json({ ok: true, metrics: cachedMetrics, cached: true }, 200);
        }
        const genAtStart = metricsGeneration;
        if (!inflightMetrics) {
            inflightMetrics = collectSystemMetrics(config.dbPath, [config.jwtSecret]).finally(() => {
                inflightMetrics = null;
            });
        }
        const metrics = await inflightMetrics;
        if (genAtStart === metricsGeneration) {
            cachedMetrics = metrics;
            lastMetricsTime = Date.now();
        }
        return c.json({ ok: true, metrics }, 200);
    };

    router.get('/', handleMetrics);
    router.get('/metrics', handleMetrics);

    router.post('/action', async (c) => {
        const config = c.get('config');
        const rawDb = c.get('rawDb');
        const authUser = c.get('authUser');

        if (!checkRateLimit(`ops-action:${authUser.id}`, 6, 5 * 60_000).ok) {
            return c.json({ error: '运维操作过于频繁，请 5 分钟后再试' }, 429);
        }

        const body = await readJsonBody<{ action?: unknown }>(c.req.raw, MAX_ACTION_BODY_BYTES);
        if (!body) {
            return c.json({ error: '无效的 JSON 请求体或体积超限' }, 400);
        }

        const action = typeof body.action === 'string' ? body.action : '';
        if (action !== 'backup' && action !== 'restart-api') {
            return c.json({ error: '不支持的运维操作' }, 400);
        }

        metricsGeneration += 1;
        cachedMetrics = null;
        lastMetricsTime = 0;

        const ip = clientIp(c.req.raw, {
            trustCfProxy: config.trustCfProxy,
            socketIp: c.get('socketIp'),
        });
        const ua = (c.req.header('user-agent') || 'unknown').slice(0, 200);

        if (action === 'backup') {
            if (backupInFlight) {
                return c.json({ error: '已有备份任务正在执行，请等待完成后重试' }, 409);
            }
            backupInFlight = true;
            try {
                const { stdout } = await execFileAsync('/opt/question-site/manage.sh', ['backup'], {
                    encoding: 'utf8',
                    timeout: 15000,
                });
                try {
                    rawDb
                        .prepare('INSERT INTO sync_logs (user_id, delta, status, error) VALUES (?, ?, ?, NULL)')
                        .run(
                            authUser.id,
                            JSON.stringify({ adminAction: 'ops-backup', actor: authUser.username, ip, ua }),
                            'admin:ops-backup'
                        );
                } catch (auditErr) {
                    console.error('[Ops] audit log error:', auditErr);
                }
                return c.json(
                    {
                        ok: true,
                        message: '备份执行成功',
                        output: redactSecretsFromText(String(stdout ?? '').trim(), [config.jwtSecret]),
                    },
                    200
                );
            } catch (err) {
                console.error('[Ops] backup failed:', err);
                try {
                    rawDb
                        .prepare('INSERT INTO sync_logs (user_id, delta, status, error) VALUES (?, ?, ?, ?)')
                        .run(
                            authUser.id,
                            JSON.stringify({ adminAction: 'ops-backup', actor: authUser.username, ip, ua }),
                            'admin:ops-backup-failed',
                            'Backup command failed'
                        );
                } catch (auditErr) {
                    console.error('[Ops] audit log error:', auditErr);
                }
                return c.json({ error: '备份执行失败，请查看服务端日志' }, 500);
            } finally {
                backupInFlight = false;
            }
        }

        if (restartScheduled) {
            return c.json({ error: 'API 重启指令已触发，请稍候片刻再刷新' }, 409);
        }
        restartScheduled = true;
        try {
            rawDb
                .prepare('INSERT INTO sync_logs (user_id, delta, status, error) VALUES (?, ?, ?, NULL)')
                .run(
                    authUser.id,
                    JSON.stringify({ adminAction: 'ops-restart-api', actor: authUser.username, ip, ua }),
                    'admin:ops-restart-api'
                );
        } catch (auditErr) {
            console.error('[Ops] audit log error:', auditErr);
        }
        // 先返回 200 让 Nginx/前端收到确认，再延迟 200ms 脱离当前进程发起重启
        setTimeout(() => {
            try {
                const child = spawn('/opt/question-site/manage.sh', ['restart'], {
                    detached: true,
                    stdio: 'ignore',
                });
                child.on('error', (err) => {
                    restartScheduled = false;
                    console.error('[Ops] restart-api spawn failed:', err);
                });
                child.unref();
            } catch (err) {
                restartScheduled = false;
                console.error('[Ops] restart-api failed:', err);
            }
        }, 200);
        return c.json({ ok: true, message: 'API 服务已触发重启' }, 200);
    });

    return router;
}
