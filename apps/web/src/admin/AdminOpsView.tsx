import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Archive,
  ArrowUpRight,
  BookOpen,
  Check,
  Copy,
  Cpu,
  Database,
  FileText,
  HardDrive,
  RefreshCw,
  RotateCw,
  Search,
  Server,
  Sparkles,
  Terminal,
  Users,
  WrapText,
} from 'lucide-react';
import { ApiError, adminApi, type ServerOpsMetrics } from '@/lib/api';
import { useUiStore } from '@/store/useUiStore';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import type { AdminTab } from './AdminApp';

function parsePercentNum(raw: string | number | undefined): number {
  if (typeof raw === 'number') return Math.max(0, Math.min(100, raw));
  const m = String(raw || '').match(/(\d+(?:\.\d+)?)/);
  return m ? Math.max(0, Math.min(100, Number(m[1]))) : 0;
}

function classifyBackupKind(name: string): { label: string; tone: 'accent' | 'neutral' | 'warning' } {
  const low = name.toLowerCase();
  if (low.endsWith('.db') || low.includes('sqlite')) return { label: 'SQLite', tone: 'accent' };
  if (low.endsWith('.tar.gz') || low.endsWith('.zip')) return { label: '归档', tone: 'neutral' };
  if (low.endsWith('.conf')) return { label: '配置', tone: 'warning' };
  return { label: '快照', tone: 'neutral' };
}

export const AdminOpsView: React.FC<{ onNavigate?: (tab: AdminTab) => void }> = ({
  onNavigate,
}) => {
  const { confirm, pushToast } = useUiStore();
  const [stats, setStats] = useState<{
    users: number;
    sets: number;
    questions: number;
    logs: number;
    activeToday: number;
  } | null>(null);
  const [metrics, setMetrics] = useState<ServerOpsMetrics | null>(null);
  const [logTab, setLogTab] = useState<'journal' | 'nginx'>('journal');
  const [logQuery, setLogQuery] = useState('');
  const [logWrap, setLogWrap] = useState(true);
  const [copiedLog, setCopiedLog] = useState(false);
  const [backupQuery, setBackupQuery] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState<string>('');
  const [pollError, setPollError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const loadingRef = useRef(false);
  const busyActionRef = useRef(false);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    };
  }, []);

  const loadAll = useCallback(
    async (silent = false) => {
      if (loadingRef.current) return;
      loadingRef.current = true;
      try {
        const [sRes, mRes] = await Promise.all([adminApi.overviewStats(), adminApi.opsMetrics()]);
        if (!mountedRef.current) return;
        setStats(sRes.stats);
        setMetrics(mRes.metrics);
        setPollError(null);
        setLastUpdated(new Date().toTimeString().slice(0, 8));
      } catch (e) {
        if (!mountedRef.current) return;
        const msg = e instanceof Error ? e.message : String(e);
        if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
          setAutoRefresh(false);
          setPollError(`鉴权失败 (${e.status})：${msg}，已暂停自动刷新`);
          pushToast(`运维监控鉴权失败 (${e.status})，已暂停自动刷新`, 'error');
        } else {
          setPollError(`数据刷新失败：${msg}`);
          if (!silent) pushToast(msg, 'error');
        }
      } finally {
        loadingRef.current = false;
        if (mountedRef.current) setLoading(false);
      }
    },
    [pushToast],
  );

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  useEffect(() => {
    if (!autoRefresh) return;
    const t = setInterval(() => void loadAll(true), 5000);
    return () => clearInterval(t);
  }, [autoRefresh, loadAll]);

  const handleAction = async (action: 'backup' | 'restart-api') => {
    if (busyActionRef.current || busyAction) return;
    const ok = await confirm({
      title: action === 'backup' ? '执行热备份' : '重启 API 服务',
      message:
        action === 'backup'
          ? '立即将 SQLite 数据库热备份到 /opt/question-site/backups/？'
          : '确认重启 question-site-api 服务？通常 1–2 秒内恢复响应。',
      danger: action === 'restart-api',
    });
    if (!ok || !mountedRef.current || busyActionRef.current) return;
    busyActionRef.current = true;
    setBusyAction(action);
    try {
      const res = await adminApi.opsAction(action);
      if (!mountedRef.current) return;
      pushToast(res.message || '操作完成', 'success');
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      retryTimerRef.current = setTimeout(() => {
        retryTimerRef.current = null;
        void loadAll(true);
      }, action === 'restart-api' ? 1800 : 300);
    } catch (e) {
      if (mountedRef.current) {
        pushToast(e instanceof Error ? e.message : String(e), 'error');
      }
    } finally {
      busyActionRef.current = false;
      if (mountedRef.current) setBusyAction(null);
    }
  };

  const allServicesHealthy =
    metrics?.services.api === 'active' && metrics?.services.nginx === 'active';

  const filteredBackups = useMemo(() => {
    const list = metrics?.backups || [];
    const q = backupQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter((b) => b.name.toLowerCase().includes(q));
  }, [metrics?.backups, backupQuery]);

  const rawLogText = metrics ? (logTab === 'journal' ? metrics.logs.journal : metrics.logs.nginx) : '';

  const filteredLogLines = useMemo(() => {
    const lines = rawLogText.split(/\r?\n/).filter((l) => l.length > 0);
    const q = logQuery.trim().toLowerCase();
    if (!q) return lines;
    return lines.filter((l) => l.toLowerCase().includes(q));
  }, [rawLogText, logQuery]);

  const handleCopyLogs = async () => {
    try {
      await navigator.clipboard.writeText(filteredLogLines.join('\n'));
      setCopiedLog(true);
      pushToast(`已复制 ${filteredLogLines.length} 行日志`, 'success');
      setTimeout(() => setCopiedLog(false), 1800);
    } catch {
      pushToast('复制日志失败', 'warning');
    }
  };

  const memPct = metrics?.memory.percent ?? 0;
  const diskPct = parsePercentNum(metrics?.disk.percent);
  const cpuLoad1 = Number(metrics?.cpu.loadavg?.[0] ?? 0);
  const cpuCores = Math.max(1, metrics?.cpu.cores ?? 1);
  const cpuPct = Math.min(100, Math.round((cpuLoad1 / cpuCores) * 100));

  const bankAdoption =
    stats && stats.users > 0 ? `${Math.round((stats.sets / stats.users) * 100)}% 建库率` : '暂无数据';
  const avgQuestions =
    stats && stats.sets > 0 ? `人均 ${Math.round(stats.questions / stats.sets)} 题` : '暂无题库';

  return (
    <div className="space-y-6">
      {/* Header & Live Telemetry Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-ink">
              系统概览与运维监控
            </h1>
            {metrics && (
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                  allServicesHealthy
                    ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-300'
                    : 'bg-red-500/10 border-red-500/30 text-red-700 dark:text-red-300'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    allServicesHealthy ? 'bg-emerald-500 animate-pulse' : 'bg-red-500'
                  }`}
                />
                {allServicesHealthy ? '全部服务运行正常' : '存在异常服务'}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-muted">
            {metrics && (
              <span className="font-mono">
                {metrics.os.hostname} / {metrics.os.nodeVersion}
              </span>
            )}
            {lastUpdated && (
              <span className="tabular-nums">上次更新 {lastUpdated}</span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setAutoRefresh((v) => !v)}
            className={`h-8 px-3 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-all cursor-pointer ${
              autoRefresh
                ? 'border-accent/40 bg-accent-soft/70 text-accent'
                : 'border-line bg-surface text-ink-muted hover:text-ink'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                autoRefresh ? 'bg-accent animate-pulse' : 'bg-ink-muted/50'
              }`}
            />
            <span>5s 实时刷新</span>
          </button>

          <Button size="sm" variant="outline" onClick={() => void loadAll()} loading={loading}>
            <RefreshCw className="w-3.5 h-3.5" />
            刷新
          </Button>
          <Button
            size="sm"
            variant="outline"
            loading={busyAction === 'backup'}
            disabled={Boolean(busyAction)}
            onClick={() => void handleAction('backup')}
          >
            <Archive className="w-3.5 h-3.5" />
            热备份 DB
          </Button>
          <Button
            size="sm"
            variant="danger"
            loading={busyAction === 'restart-api'}
            disabled={Boolean(busyAction)}
            onClick={() => void handleAction('restart-api')}
          >
            <RotateCw className="w-3.5 h-3.5" />
            重启 API
          </Button>
        </div>
      </div>

      {pollError && (
        <div className="p-3.5 rounded-xl border border-red-500/40 bg-red-500/10 text-xs text-red-700 dark:text-red-300 flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 break-words">{pollError}</span>
          <Button size="sm" variant="outline" onClick={() => void loadAll(false)} className="whitespace-nowrap">
            立即重试
          </Button>
        </div>
      )}

      {/* Platform KPIs */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3.5">
        {[
          {
            label: '注册用户',
            val: stats?.users ?? '—',
            sub: bankAdoption,
            icon: Users,
            jump: 'users' as AdminTab,
          },
          {
            label: '已建题库用户',
            val: stats?.sets ?? '—',
            sub: avgQuestions,
            icon: Database,
            jump: 'users' as AdminTab,
          },
          {
            label: '全站有效题数',
            val: stats?.questions ?? '—',
            sub: '在线编辑与质检',
            icon: BookOpen,
            jump: 'bank' as AdminTab,
          },
          {
            label: '同步 / 异常日志',
            val: stats?.logs ?? '—',
            sub: '点击查看审计流',
            icon: FileText,
            jump: 'logs' as AdminTab,
          },
          {
            label: '24h 活跃用户',
            val: stats?.activeToday ?? '—',
            sub: stats && stats.users > 0 ? `日活 ${Math.round((stats.activeToday / stats.users) * 100)}%` : '最近 24 小时',
            icon: Sparkles,
            jump: undefined,
          },
        ].map((k, idx) => {
          const Icon = k.icon;
          const clickable = Boolean(k.jump && onNavigate);
          return (
            <Card
              key={k.label}
              padding="sm"
              onClick={clickable ? () => onNavigate?.(k.jump!) : undefined}
              className={`group anim-stagger card-hover relative overflow-hidden ${
                idx === 4 ? 'col-span-2 sm:col-span-1' : ''
              } ${clickable ? 'cursor-pointer' : ''}`}
              style={{ '--stagger-i': idx } as React.CSSProperties}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink-muted">{k.label}</span>
                <span className="w-7 h-7 rounded-lg bg-accent-soft/80 text-accent inline-flex items-center justify-center flex-shrink-0">
                  <Icon className="w-3.5 h-3.5" />
                </span>
              </div>
              <div className="text-2xl font-semibold tracking-tight text-ink tabular-nums mt-2">
                {k.val}
              </div>
              <div className="mt-1.5 flex items-center justify-between text-[11px] text-ink-muted">
                <span className="truncate">{k.sub}</span>
                {clickable && (
                  <ArrowUpRight className="w-3.5 h-3.5 opacity-0 group-hover:opacity-100 text-accent transition-opacity flex-shrink-0" />
                )}
              </div>
            </Card>
          );
        })}
      </div>

      {/* Hardware Telemetry */}
      {metrics && (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
          <Card padding="sm" className="space-y-3">
            <div className="flex items-center justify-between text-xs text-ink-muted">
              <span className="font-medium text-ink">CPU 与负载</span>
              <Cpu className="w-4 h-4 text-accent" />
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-xl font-semibold text-ink tabular-nums">{cpuCores} 核心</span>
              <span className="text-xs font-mono text-ink-muted tabular-nums">
                {metrics.cpu.loadavg.join(' / ')}
              </span>
            </div>
            <div className="h-2 w-full rounded-full bg-surface-muted overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-500 ${
                  cpuPct > 85 ? 'bg-red-500' : cpuPct > 65 ? 'bg-amber-500' : 'bg-accent'
                }`}
                style={{ width: `${Math.max(4, cpuPct)}%` }}
              />
            </div>
            <div className="text-[11px] text-ink-muted flex items-center justify-between">
              <span>1m / 5m / 15m 负载</span>
              <span className="tabular-nums font-medium">{cpuPct}%</span>
            </div>
          </Card>

          <Card padding="sm" className="space-y-3">
            <div className="flex items-center justify-between text-xs text-ink-muted">
              <span className="font-medium text-ink">内存占用</span>
              <Activity className="w-4 h-4 text-accent" />
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-xl font-semibold text-ink tabular-nums">{memPct}%</span>
              <span className="text-xs font-mono text-ink-muted tabular-nums">
                {metrics.memory.usedMB} / {metrics.memory.totalMB} MB
              </span>
            </div>
            <div className="h-2 w-full rounded-full bg-surface-muted overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-500 ${
                  memPct > 85 ? 'bg-red-500' : memPct > 70 ? 'bg-amber-500' : 'bg-accent'
                }`}
                style={{ width: `${Math.max(4, memPct)}%` }}
              />
            </div>
            <div className="text-[11px] text-ink-muted flex items-center justify-between">
              <span>空闲可用</span>
              <span className="tabular-nums font-mono">
                {Math.max(0, metrics.memory.totalMB - metrics.memory.usedMB)} MB
              </span>
            </div>
          </Card>

          <Card padding="sm" className="space-y-3">
            <div className="flex items-center justify-between text-xs text-ink-muted">
              <span className="font-medium text-ink">磁盘与数据库</span>
              <HardDrive className="w-4 h-4 text-accent" />
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-xl font-semibold text-ink tabular-nums">{metrics.disk.percent}</span>
              <span className="text-xs font-mono text-ink-muted tabular-nums">
                {metrics.disk.used} / {metrics.disk.total}
              </span>
            </div>
            <div className="h-2 w-full rounded-full bg-surface-muted overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-500 ${
                  diskPct > 85 ? 'bg-red-500' : diskPct > 70 ? 'bg-amber-500' : 'bg-accent'
                }`}
                style={{ width: `${Math.max(4, diskPct)}%` }}
              />
            </div>
            <div className="text-[11px] text-ink-muted tabular-nums flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1">
                <Database className="w-3 h-3" />
                app.db {metrics.disk.d1DbSize}
              </span>
              <span>备份 {metrics.disk.backupSize}</span>
            </div>
          </Card>

          <Card padding="sm" className="space-y-3">
            <div className="flex items-center justify-between text-xs text-ink-muted">
              <span className="font-medium text-ink">进程与端口</span>
              <Server className="w-4 h-4 text-accent" />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={metrics.services.api === 'active' ? 'success' : 'danger'}>
                API: {metrics.services.api}
              </Badge>
              <Badge tone={metrics.services.nginx === 'active' ? 'success' : 'danger'}>
                Nginx: {metrics.services.nginx}
              </Badge>
            </div>
            <div className="flex flex-wrap gap-1 pt-0.5">
              {metrics.services.openPorts.slice(0, 4).map((p) => (
                <span
                  key={p}
                  className="px-1.5 py-0.5 rounded-md bg-canvas border border-line font-mono text-[10px] text-ink-muted"
                >
                  {p}
                </span>
              ))}
              {metrics.services.openPorts.length > 4 && (
                <span className="px-1.5 py-0.5 rounded-md bg-canvas border border-line font-mono text-[10px] text-ink-muted">
                  +{metrics.services.openPorts.length - 4}
                </span>
              )}
            </div>
          </Card>
        </div>
      )}

      {/* Server Backups & Pro Log Console */}
      {metrics && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
          {/* Backups Directory */}
          <Card className="xl:col-span-4 min-w-0 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Archive className="w-4 h-4 text-accent" />
                <h3 className="text-sm font-semibold text-ink">冷 / 热备份目录</h3>
              </div>
              <Badge tone="neutral">{metrics.backups.length} 项</Badge>
            </div>

            {metrics.backups.length > 5 && (
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-ink-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  value={backupQuery}
                  onChange={(e) => setBackupQuery(e.target.value)}
                  placeholder="过滤备份文件名…"
                  className="w-full h-8 pl-8 pr-3 rounded-xl bg-canvas border border-line text-xs text-ink outline-none focus:border-accent"
                />
              </div>
            )}

            {filteredBackups.length === 0 ? (
              <div className="text-xs text-ink-muted py-10 text-center rounded-xl border border-dashed border-line">
                {metrics.backups.length === 0 ? '暂无备份快照' : '无匹配备份文件'}
              </div>
            ) : (
              <div className="space-y-1.5 max-h-[340px] overflow-y-auto custom-scroll pr-1">
                {filteredBackups.map((b) => {
                  const kind = classifyBackupKind(b.name);
                  return (
                    <div
                      key={b.name}
                      className="p-2.5 rounded-xl border border-line/85 bg-canvas/60 hover:border-accent/40 transition-colors flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0 flex items-center gap-2">
                        <Badge tone={kind.tone} className="text-[10px] flex-shrink-0">
                          {kind.label}
                        </Badge>
                        <span className="font-mono font-medium text-ink truncate" title={b.name}>
                          {b.name}
                        </span>
                      </div>
                      <span className="font-mono text-[11px] text-ink-muted flex-shrink-0 tabular-nums">
                        {b.size}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          {/* Terminal Log Console */}
          <Card className="xl:col-span-8 min-w-0 flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-ink">
                <Terminal className="w-4 h-4 text-accent" />
                <span>实时服务日志</span>
                <span className="text-[11px] font-normal text-ink-muted tabular-nums">
                  ({filteredLogLines.length} 行)
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-ink-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    value={logQuery}
                    onChange={(e) => setLogQuery(e.target.value)}
                    placeholder="过滤日志…"
                    className="w-36 sm:w-44 h-8 pl-8 pr-2.5 rounded-lg bg-canvas border border-line text-xs text-ink outline-none focus:border-accent"
                  />
                </div>

                <div className="inline-flex p-0.5 rounded-lg bg-surface-muted border border-line text-xs">
                  <button
                    type="button"
                    onClick={() => setLogTab('journal')}
                    className={`px-2.5 py-1 rounded-md whitespace-nowrap cursor-pointer transition-colors ${
                      logTab === 'journal' ? 'bg-surface text-ink font-medium shadow-sm' : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    API Journal
                  </button>
                  <button
                    type="button"
                    onClick={() => setLogTab('nginx')}
                    className={`px-2.5 py-1 rounded-md whitespace-nowrap cursor-pointer transition-colors ${
                      logTab === 'nginx' ? 'bg-surface text-ink font-medium shadow-sm' : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    Nginx Access
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setLogWrap((w) => !w)}
                  title={logWrap ? '取消自动换行' : '开启自动换行'}
                  className={`w-8 h-8 rounded-lg border inline-flex items-center justify-center transition-colors cursor-pointer ${
                    logWrap
                      ? 'border-accent/40 bg-accent-soft/60 text-accent'
                      : 'border-line bg-surface text-ink-muted hover:text-ink'
                  }`}
                >
                  <WrapText className="w-3.5 h-3.5" />
                </button>

                <button
                  type="button"
                  onClick={() => void handleCopyLogs()}
                  title="复制当前日志"
                  className="h-8 px-2.5 rounded-lg border border-line bg-surface hover:bg-surface-muted text-xs text-ink-muted hover:text-ink inline-flex items-center gap-1 transition-colors cursor-pointer"
                >
                  {copiedLog ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                  <span className="hidden sm:inline">{copiedLog ? '已复制' : '复制'}</span>
                </button>
              </div>
            </div>

            <div className="rounded-xl bg-[#0c1017] text-[#d6deeb] border border-white/10 font-mono text-[11px] leading-relaxed max-h-[340px] overflow-auto custom-scroll p-3">
              {filteredLogLines.length === 0 ? (
                <div className="py-10 text-center text-slate-500">暂无匹配日志内容</div>
              ) : (
                <div className="space-y-0.5">
                  {filteredLogLines.map((line, idx) => {
                    const isErr = /\b(error|failed|exception|500|502|503|fatal)\b/i.test(line);
                    const isWarn = !isErr && /\b(warn|401|403|404|409|429)\b/i.test(line);
                    return (
                      <div
                        key={idx}
                        className={`flex gap-2.5 px-1.5 py-0.5 rounded hover:bg-white/[0.04] ${
                          isErr
                            ? 'text-rose-300 bg-rose-500/10'
                            : isWarn
                              ? 'text-amber-300'
                              : 'text-slate-200/90'
                        }`}
                      >
                        <span className="select-none text-slate-600 tabular-nums w-6 text-right flex-shrink-0">
                          {idx + 1}
                        </span>
                        <span className={logWrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre'}>
                          {line}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </Card>
        </div>
      )}
    </div>
  );
};
