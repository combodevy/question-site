import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Brain,
  Database,
  Download,
  Palette,
  RefreshCw,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { LabSettings, ThemeMode } from '@qs/shared';
import type { LiveLabSnapshot, LabStats } from '@/lab/hooks';
import { getLabSyncEngine, type LabQuarantinedOutboxOp } from '@/lab/syncEngine';
import { useLabSyncStore } from '@/lab/useLabSyncStore';
import { useUiStore } from '@/store/useUiStore';
import { useBi } from '@/i18n/useBi';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { QuizFontSettingsBlock, ThemePaletteSettingRow } from '@/components/ui/AppearanceControls';
import type { ExportScopePreset } from '@/features/library/PrintExportModal';

interface LabSettingsViewProps {
  data: LiveLabSnapshot;
  stats: LabStats;
  onOpenExport?: (preset?: ExportScopePreset) => void;
}

export const LabSettingsView: React.FC<LabSettingsViewProps> = ({
  data,
  stats,
  onOpenExport,
}) => {
  const { bi } = useBi();
  const sync = useLabSyncStore();
  const { theme, setTheme, confirm, pushToast } = useUiStore();
  const [settings, setSettings] = useState<LabSettings>(data.settings);
  const [syncingNow, setSyncingNow] = useState(false);
  const [quarantinedOps, setQuarantinedOps] = useState<LabQuarantinedOutboxOp[]>([]);
  const [quarantineHidden, setQuarantineHidden] = useState(false);
  const [quarantineBusyId, setQuarantineBusyId] = useState<string | null>(null);
  const pendingWritesRef = useRef(0);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDraftRef = useRef<LabSettings | null>(null);

  useEffect(() => {
    if (pendingWritesRef.current === 0 && !debounceTimerRef.current) {
      setSettings(data.settings);
    }
  }, [data.settings]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
        if (pendingDraftRef.current) {
          void getLabSyncEngine()?.updateSettings(pendingDraftRef.current);
          pendingDraftRef.current = null;
        }
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const engine = getLabSyncEngine();
    if (!engine) {
      setQuarantinedOps([]);
      return;
    }
    void engine.readQuarantinedOpsStrict().then((res) => {
      if (cancelled || !res.ok) return;
      setQuarantinedOps(res.ops);
    });
    return () => {
      cancelled = true;
    };
  }, [sync.dataRevision]);

  const handleExportLabQuarantined = () => {
    if (!quarantinedOps.length) return;
    const blob = new Blob([JSON.stringify(quarantinedOps, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `lab_quarantined_sync_ops_${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const flushPendingSettings = (target?: LabSettings) => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const next = target ?? pendingDraftRef.current;
    pendingDraftRef.current = null;
    if (!next) return;
    pendingWritesRef.current += 1;
    void getLabSyncEngine()
      ?.updateSettings(next)
      .catch(() => undefined)
      .finally(() => {
        pendingWritesRef.current = Math.max(0, pendingWritesRef.current - 1);
      });
  };

  const commitSettings = (next: LabSettings, immediate = false) => {
    setSettings(next);
    if (immediate) {
      flushPendingSettings(next);
      return;
    }
    pendingDraftRef.current = next;
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      flushPendingSettings();
    }, 180);
  };

  const handleManualSync = async () => {
    setSyncingNow(true);
    try {
      const ok = await getLabSyncEngine()?.syncNow();
      pushToast(
        ok ? bi('同步完成', 'Synced') : bi('同步失败，请稍后重试', 'Sync failed'),
        ok ? 'success' : 'error',
      );
    } finally {
      setSyncingNow(false);
    }
  };

  const handleClearLabHistory = async () => {
    const ok = await confirm({
      title: bi('清空练习记录', 'Clear Practice History'),
      message: bi(
        '仅清空精练模式下的做题记录、复习进度与重点错题；共享题库题目与经典版所有统计均保留不受影响。确认继续吗？',
        'Clears ONLY this mode’s practice history and mistakes. Classic stats and the shared question bank remain untouched.',
      ),
      danger: true,
      confirmText: bi('确认清空', 'Clear Now'),
    });
    if (!ok) return;
    await getLabSyncEngine()?.clearHistory();
    await getLabSyncEngine()?.syncNow({ quiet: true });
    pushToast(bi('练习记录已清空（经典版记录完好）', 'Practice history cleared'), 'success');
  };

  const retentionPct = Math.round(settings.desiredRetention * 100);

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="flex items-center gap-2.5 anim-fade-in">
        <span className="w-9 h-9 rounded-xl bg-accent-soft text-accent inline-flex items-center justify-center transition-transform duration-200 hover:scale-105">
          <Settings2 className="w-4 h-4" />
        </span>
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-ink">
            {bi('设置与数据', 'Settings & Data')}
          </h1>
          <p className="text-xs text-ink-muted">
            {bi('调整复习记忆目标与管理本模式数据', 'Adjust review target and manage isolated practice data')}
          </p>
        </div>
      </div>

      {/* Appearance & Reading Preferences */}
      <Card className="anim-stagger card-hover" style={{ '--stagger-i': 0 } as React.CSSProperties}>
        <div className="flex items-center gap-2 pb-3 border-b border-line">
          <Palette className="w-4 h-4 text-accent" />
          <h2 className="text-sm font-semibold text-ink">{bi('偏好', 'Preferences')}</h2>
        </div>

        <div className="divide-y divide-line">
          <div className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-sm font-medium text-ink">{bi('明暗模式', 'Color Mode')}</div>
            <div className="grid grid-cols-3 sm:inline-flex p-1 rounded-xl bg-surface-muted border border-line">
              {(
                [
                  { k: 'light', label: bi('浅色', 'Light') },
                  { k: 'dark', label: bi('深色', 'Dark') },
                  { k: 'system', label: bi('跟随系统', 'System') },
                ] as Array<{ k: ThemeMode; label: string }>
              ).map((m) => (
                <button
                  key={m.k}
                  type="button"
                  onClick={() => setTheme(m.k)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                    theme === m.k
                      ? 'bg-surface text-ink font-semibold shadow-sm'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <div className="py-3.5">
            <ThemePaletteSettingRow isLabContext collapsible />
          </div>

          <div className="pt-3.5">
            <QuizFontSettingsBlock collapsible />
          </div>
        </div>
      </Card>

      {/* Retention Target */}
      <Card className="space-y-4 anim-stagger card-hover" style={{ '--stagger-i': 1 } as React.CSSProperties}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Brain className="w-4 h-4 text-accent" />
            <h2 className="text-sm font-semibold text-ink">{bi('目标记忆保持率', 'Target Memory Retention')}</h2>
          </div>
          <Badge tone="accent">{retentionPct}%</Badge>
        </div>

        <input
          type="range"
          min={80}
          max={95}
          step={1}
          value={retentionPct}
          data-testid="lab-retention-slider"
          onChange={(e) => {
            const val = Math.max(0.8, Math.min(0.95, Number(e.target.value) / 100));
            commitSettings({ ...settings, desiredRetention: val });
          }}
          onPointerUp={() => flushPendingSettings()}
          onKeyUp={() => flushPendingSettings()}
          className="w-full accent-[var(--accent)]"
        />

        <div className="flex items-center justify-between text-[11px] text-ink-muted">
          <span>80% ({bi('题量较少', 'Lighter load')})</span>
          <span>90% ({bi('推荐默认值', 'Recommended 90%')})</span>
          <span>95% ({bi('复习更密集', 'Intensive')})</span>
        </div>

        {retentionPct >= 94 && (
          <div className="px-3 py-2 rounded-xl bg-amber-500/15 border border-amber-500/30 text-xs text-amber-800 dark:text-amber-200 anim-slide-down">
            {bi(
              '提示：设为 94% 以上会显著增加每日待复习题量，通常保持在 90% 左右更合适。',
              'Note: setting retention >= 94% sharply increases daily reviews; 90% is usually optimal.',
            )}
          </div>
        )}
      </Card>

      {/* Isolation Status & Sync */}
      <Card className="space-y-4 anim-stagger card-hover" style={{ '--stagger-i': 1 } as React.CSSProperties}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-accent" />
            <h2 className="text-sm font-semibold text-ink">{bi('同步与数据状态', 'Sync & Storage Status')}</h2>
          </div>
          <div className="flex items-center gap-2">
            {onOpenExport && (
              <Button
                variant="outline"
                size="sm"
                data-testid="lab-settings-export-btn"
                onClick={() => onOpenExport({ kind: 'all' })}
              >
                <Download className="w-3.5 h-3.5" />
                {bi('导出题库', 'Export Bank')}
              </Button>
            )}
            <Button variant="outline" size="sm" loading={syncingNow} onClick={handleManualSync}>
              <RefreshCw className="w-3.5 h-3.5" />
              {bi('立即同步', 'Sync Now')}
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
          <div className="p-3 rounded-xl bg-canvas border border-line space-y-1 card-hover">
            <div className="text-ink-muted">{bi('共享题库', 'Shared Bank')}</div>
            <div className="font-semibold text-ink">{bi(`账号与 ${stats.totalQuestions} 道题目`, `Account + ${stats.totalQuestions} Qs`)}</div>
          </div>
          <div className="p-3 rounded-xl bg-canvas border border-line space-y-1 card-hover">
            <div className="text-ink-muted">{bi('独立记录', 'Practice History')}</div>
            <div className="font-semibold text-ink tabular-nums">
              {bi(`${stats.totalAttempts} 条作答 | ${stats.cardMap.size} 题`, `${stats.totalAttempts} attempts | ${stats.cardMap.size} tracked`)}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-canvas border border-line space-y-1 card-hover">
            <div className="text-ink-muted">{bi('待同步变更', 'Pending Sync')}</div>
            <div className="font-semibold text-ink tabular-nums">
              {sync.pendingCount} ({sync.status})
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 text-xs text-ink-muted">
          <ShieldCheck className="w-4 h-4 text-emerald-500 flex-shrink-0" />
          <span>
            {bi(
              '本模式的练习记录独立保存，绝不会影响经典版的历史数据与正确率。',
              'Practice history is stored separately and never alters Classic Mode stats.',
            )}
          </span>
        </div>
      </Card>

      {/* Lab Quarantined Ops Recovery Card (Round-6 P1 & P2) */}
      {quarantinedOps.length > 0 && (
        <Card className="border-amber-500/35 bg-amber-500/[0.04] space-y-3 anim-stagger">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-amber-800 dark:text-amber-200">
              <AlertTriangle className="w-4 h-4" />
              <span>
                {bi(
                  `已隔离 ${quarantinedOps.length} 批未入库精练记录（其余同步正常）`,
                  `${quarantinedOps.length} quarantined Lab sync batch(es)`,
                )}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <Button size="sm" variant="outline" onClick={handleExportLabQuarantined}>
                <Download className="w-3.5 h-3.5" />
                {bi('导出全部 JSON', 'Export All JSON')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setQuarantineHidden((v) => !v)}>
                {quarantineHidden ? bi('展开明细', 'Show Details') : bi('暂时折叠提醒', 'Hide Notice')}
              </Button>
            </div>
          </div>
          {!quarantineHidden && (
            <div className="space-y-2">
              {quarantinedOps.map((item) => {
                const isMultiAppend =
                  item.op === 'lab_append_history' &&
                  Boolean(
                    item.mutation &&
                      typeof item.mutation === 'object' &&
                      Array.isArray((item.mutation as { entries?: unknown[] }).entries) &&
                      ((item.mutation as { entries: unknown[] }).entries.length > 1),
                  );
                return (
                  <div
                    key={item.opId}
                    className="p-3 rounded-xl bg-surface border border-line flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="font-medium text-ink">
                        {item.op} ({item.opId.slice(0, 8)})
                      </div>
                      <div className="text-ink-muted">{item.reason}</div>
                    </div>
                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      <Button
                        size="sm"
                        variant="outline"
                        loading={quarantineBusyId === item.opId}
                        disabled={Boolean(quarantineBusyId)}
                        onClick={async () => {
                          setQuarantineBusyId(item.opId);
                          try {
                            const engine = getLabSyncEngine();
                            const res = await engine?.splitAndRetryQuarantinedOp(item.opId);
                            const nextOpsRes = await engine?.readQuarantinedOpsStrict();
                            if (nextOpsRes?.ok) {
                              setQuarantinedOps(nextOpsRes.ops);
                            }
                            const remainingUpdateCount = nextOpsRes?.ok
                              ? nextOpsRes.ops.filter((op) => op.op === 'lab_update_history').length
                              : 0;
                            if (res?.status === 'synced') {
                              if (item.op === 'lab_append_history' && remainingUpdateCount > 0) {
                                pushToast(
                                  bi(
                                    `作答已上传（${res.confirmedCount} 项），另有 ${remainingUpdateCount} 项改判待处理`,
                                    `Answers uploaded (${res.confirmedCount}); ${remainingUpdateCount} update(s) remain in quarantine`,
                                  ),
                                  'info',
                                );
                              } else if ((res.dependentConfirmedCount ?? 0) > 0) {
                                pushToast(
                                  bi(
                                    `作答已上传（${res.confirmedCount} 项），关联改判已同步（${res.dependentConfirmedCount} 项）`,
                                    `Answers (${res.confirmedCount}) and dependent updates (${res.dependentConfirmedCount}) synced`,
                                  ),
                                  'success',
                                );
                              } else {
                                pushToast(
                                  bi(
                                    `已拆分重传并全部同步成功（${res.confirmedCount} 项）`,
                                    `Retried and synced (${res.confirmedCount})`,
                                  ),
                                  'success',
                                );
                              }
                            } else if (res?.status === 'partial') {
                              const depPendingOrQuarantined =
                                (res.dependentQuarantinedCount ?? 0) +
                                (res.dependentPendingCount ?? 0);
                              if (depPendingOrQuarantined > 0) {
                                pushToast(
                                  bi(
                                    `作答已上传（${res.confirmedCount} 项），另有 ${depPendingOrQuarantined} 项改判待处理`,
                                    `Answers uploaded (${res.confirmedCount}); ${depPendingOrQuarantined} update(s) still need attention`,
                                  ),
                                  'warning',
                                );
                              } else {
                                pushToast(
                                  bi(
                                    `已成功入库 ${res.confirmedCount} 项，仍有 ${res.quarantinedCount} 项异常留在隔离区`,
                                    `${res.confirmedCount} synced; ${res.quarantinedCount} remain quarantined`,
                                  ),
                                  'warning',
                                );
                              }
                            } else if (res?.status === 'pending') {
                              pushToast(
                                bi(
                                  `已加入待同步队列（${res.pendingCount} 项等待上传）`,
                                  `Queued for upload (${res.pendingCount} pending)`,
                                ),
                                'info',
                              );
                            } else if (res?.status === 'unconfirmed') {
                              pushToast(
                                bi(
                                  '同步状态未确认（读取本地隔离区异常），请刷新后核对隔离区记录',
                                  'Sync status unconfirmed (failed to read local quarantine); refresh to verify',
                                ),
                                'warning',
                              );
                            } else {
                              pushToast(
                                bi(
                                  `重传未成功（${res?.quarantinedCount ?? 0} 项留在隔离区），请导出或检查冲突`,
                                  'Retry failed; items remain quarantined',
                                ),
                                'warning',
                              );
                            }
                          } finally {
                            setQuarantineBusyId(null);
                          }
                        }}
                      >
                        {isMultiAppend ? bi('拆分重传', 'Split & Retry') : bi('重试上传', 'Retry')}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-red-500 hover:bg-red-500/10"
                        disabled={Boolean(quarantineBusyId)}
                        onClick={async () => {
                          const okDiscard = await confirm({
                            title: bi('永久放弃该精练隔离项', 'Permanently Discard Lab Item'),
                            message: bi(
                              `操作 ${item.op}（${item.opId.slice(0, 8)}）尚未上传到云端。若永久放弃将不可恢复，建议先导出 JSON 留档。确定放弃吗？`,
                              `Operation ${item.op} (${item.opId.slice(0, 8)}) is not uploaded. Export JSON first if needed. Discard permanently?`,
                            ),
                            danger: true,
                          });
                          if (!okDiscard) return;
                          const res = await getLabSyncEngine()?.discardQuarantinedOp(item.opId);
                          if (res && !res.ok) {
                            pushToast(bi('删除失败，隔离数据未受影响', 'Discard failed; data preserved'), 'error');
                            return;
                          }
                          setQuarantinedOps((await getLabSyncEngine()?.getQuarantinedOps()) ?? []);
                        }}
                      >
                        {bi('永久放弃', 'Discard')}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      )}

      {/* Danger Zone */}
      <Card className="border-red-500/30 space-y-3 anim-stagger" style={{ '--stagger-i': 2 } as React.CSSProperties}>
        <h2 className="text-sm font-semibold text-red-600 dark:text-red-400">
          {bi('重置精练记录（不影响经典版与共享题库）', 'Reset Practice Data')}
        </h2>
        <div className="flex flex-wrap items-center gap-2.5">
          {stats.hiddenMistakeIds.size > 0 && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                void getLabSyncEngine()?.restoreHiddenMistakes();
                pushToast(bi('已恢复全部已移出错题', 'Restored hidden mistakes'), 'info');
              }}
            >
              <RotateCcw className="w-3.5 h-3.5" />
              {bi('恢复已移出错题', 'Restore Hidden')}
            </Button>
          )}
          <Button
            variant="danger"
            size="sm"
            data-testid="lab-clear-history-btn"
            onClick={() => void handleClearLabHistory()}
          >
            <Trash2 className="w-3.5 h-3.5" />
            {bi('清空精练做题记录', 'Clear Practice History')}
          </Button>
        </div>
      </Card>
    </div>
  );
};
