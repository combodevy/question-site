import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Copy, FileSpreadsheet, RefreshCw, Search } from 'lucide-react';
import { adminApi, type SyncLogEntry } from '@/lib/api';
import { readSelectMemory, writeSelectMemory } from '@/lib/selectMemory';
import { useUiStore } from '@/store/useUiStore';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';

type LogFilter = 'all' | 'success' | 'conflict' | 'client-error' | 'security';

function isSecurityAuditStatus(status: string): boolean {
  return (
    status === 'security-alert' ||
    status.startsWith('admin:') ||
    status.startsWith('auth-')
  );
}

export const AdminLogsView: React.FC = () => {
  const pushToast = useUiStore((s) => s.pushToast);
  const [logs, setLogs] = useState<Array<SyncLogEntry & { username: string }>>([]);
  const [filter, setFilter] = useState<LogFilter>(
    () =>
      readSelectMemory('admin_logs_status', 'all', [
        'all',
        'success',
        'conflict',
        'client-error',
        'security',
      ]) as LogFilter,
  );
  const [query, setQuery] = useState('');
  const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set());
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await adminApi.systemLogs();
      if (!mountedRef.current || seq !== reqSeqRef.current) return;
      setLogs(res.logs);
    } catch (e) {
      if (!mountedRef.current || seq !== reqSeqRef.current) return;
      const msg = e instanceof Error ? e.message : String(e);
      setLoadError(msg);
      pushToast(msg, 'error');
    } finally {
      if (mountedRef.current && seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, [pushToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const counts = useMemo(() => {
    const c = { all: logs.length, success: 0, conflict: 0, 'client-error': 0, security: 0 };
    for (const l of logs) {
      if (l.status === 'success') c.success += 1;
      else if (l.status === 'conflict') c.conflict += 1;
      else if (l.status === 'client-error') c['client-error'] += 1;
      if (isSecurityAuditStatus(l.status)) c.security += 1;
    }
    return c;
  }, [logs]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return logs.filter((l) => {
      if (filter === 'security') {
        if (!isSecurityAuditStatus(l.status)) return false;
      } else if (filter !== 'all' && l.status !== filter) {
        return false;
      }
      if (q) {
        const hay = `${l.username} ${l.status} ${l.error || ''} ${l.delta ? JSON.stringify(l.delta) : ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [logs, filter, query]);

  const toggleExpand = (id: number) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const copyPayload = async (l: SyncLogEntry & { username: string }) => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(l, null, 2));
      setCopiedId(l.id);
      setTimeout(() => setCopiedId((cur) => (cur === l.id ? null : cur)), 1500);
    } catch {
      pushToast('复制失败', 'warning');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-ink">
            系统同步与异常审计日志
          </h1>
          <p className="text-xs text-ink-muted mt-0.5">
            最近 100 条用户同步流、冲突追踪与客户端异常上报
          </p>
        </div>
        <Button size="sm" variant="outline" loading={loading} onClick={() => void load()}>
          <RefreshCw className="w-3.5 h-3.5" />
          刷新日志
        </Button>
      </div>

      {/* Status Filter Pills + Search */}
      <Card padding="sm" className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { k: 'all', label: '全部', count: counts.all },
              { k: 'security', label: '安全与管理', count: counts.security },
              { k: 'success', label: '同步成功', count: counts.success },
              { k: 'conflict', label: '版本冲突', count: counts.conflict },
              { k: 'client-error', label: '客户端异常', count: counts['client-error'] },
            ] as Array<{ k: LogFilter; label: string; count: number }>
          ).map((pill) => {
            const active = filter === pill.k;
            return (
              <button
                key={pill.k}
                type="button"
                onClick={() => {
                  setFilter(pill.k);
                  writeSelectMemory('admin_logs_status', pill.k);
                }}
                className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-all cursor-pointer ${
                  active
                    ? 'border-accent bg-accent text-accent-fg shadow-sm'
                    : 'border-line bg-canvas/70 text-ink-muted hover:text-ink'
                }`}
              >
                <span>{pill.label}</span>
                <span className={`ml-1 tabular-nums ${active ? 'opacity-90' : 'opacity-70'}`}>
                  {pill.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="relative w-full md:w-64">
          <Search className="w-3.5 h-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索用户名、报错或详情…"
            className="w-full h-9 pl-8 pr-3 rounded-xl bg-canvas border border-line text-xs text-ink outline-none focus:border-accent"
          />
        </div>
      </Card>

      {loadError && (
        <div className="p-3 rounded-xl border border-red-500/40 bg-red-500/10 text-xs text-red-700 dark:text-red-300">
          日志加载失败：{loadError}
        </div>
      )}

      <Card padding="none" className="overflow-hidden">
        <div className="divide-y divide-line">
          {filtered.map((l) => {
            const hasPayload = Boolean(l.delta);
            const isOpen = expandedIds.has(l.id);
            const tone =
              l.status === 'success'
                ? 'success'
                : l.status === 'conflict'
                  ? 'warning'
                  : l.status.startsWith('admin:') || l.status.startsWith('auth-')
                    ? 'accent'
                    : 'danger';
            return (
              <div key={l.id} className="p-3.5 sm:p-4 text-xs hover:bg-surface-muted/35 transition-colors space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Badge tone={tone}>{l.status}</Badge>
                    <span className="w-6 h-6 rounded-lg bg-accent-soft text-accent font-semibold text-[11px] inline-flex items-center justify-center flex-shrink-0">
                      {(l.username?.[0] || '?').toUpperCase()}
                    </span>
                    <span className="font-semibold text-ink truncate">{l.username}</span>
                    <span className="font-mono text-[11px] text-ink-muted">#{l.id}</span>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] text-ink-muted tabular-nums">
                      {l.created_at}
                    </span>
                    <button
                      type="button"
                      onClick={() => void copyPayload(l)}
                      title="复制日志 JSON"
                      className="p-1 rounded-md text-ink-muted hover:text-ink hover:bg-surface-muted transition-colors cursor-pointer"
                    >
                      {copiedId === l.id ? (
                        <Check className="w-3.5 h-3.5 text-emerald-500" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                    {hasPayload && (
                      <button
                        type="button"
                        onClick={() => toggleExpand(l.id)}
                        className="px-2 py-1 rounded-md border border-line bg-canvas text-[11px] text-ink-muted hover:text-ink inline-flex items-center gap-1 cursor-pointer"
                      >
                        <span>详情</span>
                        <ChevronDown
                          className={`w-3 h-3 transition-transform ${isOpen ? 'rotate-180' : ''}`}
                        />
                      </button>
                    )}
                  </div>
                </div>

                {l.error && (
                  <div className="px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/20 text-red-700 dark:text-red-300 break-words">
                    {l.error}
                  </div>
                )}

                {hasPayload && isOpen && (
                  <pre className="p-3 rounded-xl bg-[#0c1017] text-slate-200 border border-white/10 text-[11px] font-mono whitespace-pre-wrap break-all max-h-56 overflow-y-auto custom-scroll">
                    {JSON.stringify(l.delta, null, 2)}
                  </pre>
                )}
              </div>
            );
          })}

          {!loading && filtered.length === 0 && (
            <div className="p-12 text-center space-y-2">
              <FileSpreadsheet className="w-7 h-7 text-ink-muted/50 mx-auto" />
              <div className="text-xs text-ink-muted">
                {logs.length === 0 ? '暂无审计日志记录' : '当前筛选条件下无匹配日志'}
              </div>
            </div>
          )}
        </div>
      </Card>
    </div>
  );
};
