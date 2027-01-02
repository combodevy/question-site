import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { adminApi, type SyncLogEntry } from '@/lib/api';
import { readSelectMemory, writeSelectMemory } from '@/lib/selectMemory';
import { useUiStore } from '@/store/useUiStore';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { CustomSelect } from '@/components/ui/CustomSelect';

export const AdminLogsView: React.FC = () => {
  const pushToast = useUiStore((s) => s.pushToast);
  const [logs, setLogs] = useState<Array<SyncLogEntry & { username: string }>>([]);
  const [filter, setFilter] = useState(() =>
    readSelectMemory('admin_logs_status', 'all', ['all', 'success', 'conflict', 'client-error']),
  );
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

  const filtered = filter === 'all' ? logs : logs.filter((l) => l.status === filter);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-ink">系统同步与异常审计日志</h1>
          <p className="text-xs text-ink-muted mt-0.5">最近 100 条用户同步流与客户端异常上报</p>
        </div>
        <div className="flex items-center gap-2">
          <CustomSelect
            size="sm"
            align="right"
            ariaLabel="过滤日志状态"
            value={filter}
            onChange={(v) => {
              setFilter(v);
              writeSelectMemory('admin_logs_status', v);
            }}
            triggerClassName="bg-surface"
            options={[
              { value: 'all', label: `全部状态 (${logs.length})` },
              { value: 'success', label: 'success' },
              { value: 'conflict', label: 'conflict' },
              { value: 'client-error', label: 'client-error' },
            ]}
          />
          <Button size="sm" variant="outline" loading={loading} onClick={() => void load()}>
            <RefreshCw className="w-3.5 h-3.5" />
            刷新
          </Button>
        </div>
      </div>

      {loadError && (
        <div className="p-3 rounded-xl border border-red-500/40 bg-red-500/10 text-xs text-red-700 dark:text-red-300">
          日志加载失败：{loadError}
        </div>
      )}

      <Card padding="none" className="overflow-hidden">
        <div className="divide-y divide-line">
          {filtered.map((l) => (
            <div key={l.id} className="p-3.5 text-xs space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Badge
                    tone={
                      l.status === 'success'
                        ? 'success'
                        : l.status === 'conflict'
                          ? 'warning'
                          : 'danger'
                    }
                  >
                    {l.status}
                  </Badge>
                  <span className="font-semibold text-ink">{l.username}</span>
                </div>
                <span className="font-mono text-ink-muted">{l.created_at}</span>
              </div>
              {l.error && <div className="text-red-600 dark:text-red-400">{l.error}</div>}
              {l.delta && (
                <pre className="mt-1 p-2 rounded-lg bg-canvas/70 border border-line/60 text-[11px] font-mono text-ink-muted whitespace-pre-wrap break-all max-h-40 overflow-y-auto custom-scroll">
                  {JSON.stringify(l.delta)}
                </pre>
              )}
            </div>
          ))}
          {!loading && filtered.length === 0 && (
            <div className="p-8 text-center text-xs text-ink-muted">
              {logs.length === 0 ? '暂无审计日志记录' : `当前筛选状态 (${filter}) 下无匹配日志`}
            </div>
          )}
        </div>
      </Card>
    </div>
  );
};
