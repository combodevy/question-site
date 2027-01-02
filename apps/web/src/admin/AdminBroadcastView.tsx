import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, FileUp, Search, Send } from 'lucide-react';
import type { Question } from '@qs/shared';
import { adminApi, type AdminUserRow } from '@/lib/api';
import { readSelectMemory, writeSelectMemory } from '@/lib/selectMemory';
import {
  extractTextFromFile,
  parseLooseJson,
  parsePlainTextQuestions,
  sanitizeImportedBank,
} from '@/lib/parsers';
import { useUiStore } from '@/store/useUiStore';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { CustomSelect } from '@/components/ui/CustomSelect';
import { Badge } from '@/components/ui/Badge';

export const AdminBroadcastView: React.FC = () => {
  const { confirm, pushToast } = useUiStore();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);

  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [usersTotal, setUsersTotal] = useState(0);
  const [userSearch, setUserSearch] = useState('');
  const [usersError, setUsersError] = useState<string | null>(null);
  const [target, setTarget] = useState<'all' | 'user' | 'multi'>('all');
  const [singleUid, setSingleUid] = useState(() => readSelectMemory('admin_broadcast_uid', ''));
  const [multiUids, setMultiUids] = useState<Set<string>>(new Set());
  const [bankName, setBankName] = useState('官方推荐题库');
  const [rawInput, setRawInput] = useState('');
  const [parsedQs, setParsedQs] = useState<Question[]>([]);
  const [previewStale, setPreviewStale] = useState(false);
  const [parseWarning, setParseWarning] = useState<{
    ignored: number;
    sampleReasons: string[];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<{
    total: number;
    success: number;
    failed: number;
    skippedDuplicate: number;
  } | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      void adminApi
        .usersList(1, 100, userSearch.trim())
        .then((r) => {
          if (cancelled) return;
          setUsersError(null);
          setUsers(r.users);
          setUsersTotal(r.meta.total);
          if (!userSearch.trim()) {
            const saved = readSelectMemory('admin_broadcast_uid', '');
            if (saved && r.users.some((u) => u.id === saved)) {
              setSingleUid(saved);
            } else if (r.users.length) {
              setSingleUid(r.users[0].id);
              writeSelectMemory('admin_broadcast_uid', r.users[0].id);
            } else {
              setSingleUid('');
            }
          } else if (r.users.length && !r.users.some((u) => u.id === singleUid)) {
            setSingleUid(r.users[0].id);
          }
        })
        .catch((e) => {
          if (cancelled) return;
          const msg = e instanceof Error ? e.message : String(e);
          setUsersError(msg);
          pushToast(`加载用户列表失败：${msg}`, 'error');
        });
    }, userSearch ? 220 : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userSearch, pushToast]);

  const invalidatePreview = () => {
    setSummary(null);
    setParseWarning(null);
    if (parsedQs.length > 0) {
      setParsedQs([]);
      setPreviewStale(true);
    }
  };

  const applyParseResult = (res: ReturnType<typeof sanitizeImportedBank>) => {
    setParsedQs(res.questions);
    setPreviewStale(false);
    const ignored = res.stats.ignored || 0;
    if (ignored > 0) {
      const sampleReasons = res.stats.invalidItems
        .slice(0, 5)
        .map((it) => `${it.loc}: ${it.reason}`);
      setParseWarning({ ignored, sampleReasons });
      pushToast(`解析完成，已跳过 ${ignored} 道无效题目，请核对预览后再下发`, 'warning');
    } else {
      setParseWarning(null);
    }
  };

  const parseContent = (text: string, kind: 'json' | 'text' = 'json'): number => {
    setRawInput(text);
    setSummary(null);
    if (kind === 'text') {
      const res = parsePlainTextQuestions(text, bankName || '公共题库', '导入章节');
      applyParseResult(res);
      return res.questions.length;
    }
    const loose = parseLooseJson(text);
    if (loose.data) {
      const san = sanitizeImportedBank(loose.data, bankName || '公共题库', '导入章节');
      applyParseResult(san);
      return san.questions.length;
    }
    // Fall back to plain text heuristic if not JSON
    const res = parsePlainTextQuestions(text, bankName || '公共题库', '导入章节');
    applyParseResult(res);
    return res.questions.length;
  };

  const handleFile = async (f: File) => {
    if (busy) return;
    setBusy(true);
    try {
      const ext = await extractTextFromFile(f);
      if (!mountedRef.current) return;
      const count = parseContent(ext.text, ext.kind);
      if (count > 0) {
        pushToast(`已从 ${f.name} 解析出 ${count} 道有效题目`, 'success');
      } else {
        pushToast(`未能从 ${f.name} 解析出有效题目，请检查文件内容或格式`, 'warning');
      }
    } catch (e) {
      if (mountedRef.current) pushToast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handlePush = async () => {
    if (busy) return;
    if (previewStale) {
      pushToast('题源或题库名称已修改，请重新点击"解析并预览"后再下发', 'warning');
      return;
    }
    if (!parsedQs.length) {
      pushToast('请先解析出至少 1 道有效题目', 'warning');
      return;
    }
    if (target === 'user' && !singleUid) {
      pushToast('请选择一个接收用户', 'warning');
      return;
    }
    if (target === 'multi' && multiUids.size === 0) {
      pushToast('请至少选择一个目标用户', 'warning');
      return;
    }
    const modeLabel = target === 'all' ? '全站广播' : target === 'user' ? '定向下发' : '多选下发';
    const targetDesc =
      target === 'all' ? '全部用户' : target === 'user' ? '指定用户' : `${multiUids.size} 名用户`;
    const ok = await confirm({
      title: `确认${modeLabel}`,
      message: `即将向 ${targetDesc} 下发 ${parsedQs.length} 道题（服务端自动内容去重）。确认推送吗？`,
      danger: target === 'all',
    });
    if (!ok || !mountedRef.current) return;

    setBusy(true);
    try {
      const res = await adminApi.pushBroadcast({
        target,
        userId: target === 'user' ? singleUid : undefined,
        userIds: target === 'multi' ? Array.from(multiUids) : undefined,
        bankName: bankName.trim() || 'Global Broadcast Bank',
        questions: parsedQs,
      });
      if (!mountedRef.current) return;
      setSummary(res.summary);
      if (res.summary.failed > 0) {
        pushToast(
          `${modeLabel}部分完成：成功 ${res.summary.success}，失败 ${res.summary.failed}`,
          'warning',
        );
      } else {
        pushToast(`${modeLabel}完成：成功 ${res.summary.success} 人`, 'success');
      }
    } catch (e) {
      if (mountedRef.current) pushToast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold text-ink">题库广播下发</h1>
        <p className="text-xs text-ink-muted mt-0.5">
          同时支持 JSON、TXT、Word (.docx) 与 PDF 解析预览后下发至指定用户或全员
        </p>
      </div>

      {usersError && (
        <div className="p-3 rounded-xl border border-red-500/40 bg-red-500/10 text-xs text-red-700 dark:text-red-300">
          用户列表加载失败：{usersError}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <Card className="lg:col-span-5 space-y-4">
          <div>
            <label className="block text-xs font-medium text-ink-muted mb-1">默认归属题库/科目名称</label>
            <input
              value={bankName}
              onChange={(e) => {
                setBankName(e.target.value);
                invalidatePreview();
              }}
              className="w-full h-9 px-3 rounded-xl bg-canvas border border-line text-sm text-ink outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-ink-muted mb-1.5">下发对象</label>
            <div className="grid grid-cols-3 gap-1.5 text-xs">
              {[
                { k: 'all', label: '全站用户' },
                { k: 'user', label: '指定单人' },
                { k: 'multi', label: '多选用户' },
              ].map((m) => (
                <button
                  key={m.k}
                  type="button"
                  onClick={() => setTarget(m.k as typeof target)}
                  className={`py-2 rounded-xl border font-medium ${
                    target === m.k
                      ? 'border-accent bg-accent-soft text-accent'
                      : 'border-line bg-canvas text-ink-muted'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {(target === 'user' || target === 'multi') && (
            <div className="space-y-1.5">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder={`搜索用户名（匹配 ${users.length}/${usersTotal} 人）…`}
                  className="w-full h-8 pl-8 pr-3 rounded-xl bg-canvas border border-line text-xs text-ink outline-none focus:border-accent"
                />
              </div>
              {usersTotal > users.length && !userSearch.trim() && (
                <div className="text-[11px] text-ink-muted">
                  当前仅展示前 {users.length} 名用户，共 {usersTotal} 人；可输入用户名关键词精确检索。
                </div>
              )}
            </div>
          )}

          {target === 'user' && (
            <CustomSelect
              fullWidth
              ariaLabel="选择接收用户"
              value={singleUid}
              onChange={(v) => {
                setSingleUid(v);
                writeSelectMemory('admin_broadcast_uid', v);
              }}
              options={users.map((u) => ({ value: u.id, label: u.username }))}
            />
          )}

          {target === 'multi' && (
            <div className="space-y-1.5">
              <div className="text-[11px] text-ink-muted">
                已勾选 {multiUids.size} 名用户
              </div>
              <div className="max-h-48 overflow-y-auto custom-scroll border border-line rounded-xl p-2 space-y-1">
                {users.map((u) => (
                  <label key={u.id} className="flex items-center gap-2 text-xs px-2 py-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={multiUids.has(u.id)}
                      onChange={(e) => {
                        const next = new Set(multiUids);
                        if (e.target.checked) next.add(u.id);
                        else next.delete(u.id);
                        setMultiUids(next);
                      }}
                      className="accent-[var(--accent)]"
                    />
                    <span className="text-ink">{u.username}</span>
                  </label>
                ))}
                {users.length === 0 && (
                  <div className="py-4 text-center text-xs text-ink-muted">未找到匹配用户</div>
                )}
              </div>
            </div>
          )}

          <div className="pt-2 border-t border-line flex items-center justify-between">
            <Badge tone={parsedQs.length && !previewStale ? 'success' : previewStale ? 'warning' : 'neutral'}>
              {previewStale ? '预览已过期，请重解析' : `已就绪 ${parsedQs.length} 题`}
            </Badge>
            <Button
              size="sm"
              variant="primary"
              loading={busy}
              disabled={busy || previewStale || !parsedQs.length}
              onClick={() => void handlePush()}
            >
              <Send className="w-3.5 h-3.5" />
              执行下发
            </Button>
          </div>

          {summary && (
            <div
              className={`p-3 rounded-xl border text-xs space-y-1 ${
                summary.failed > 0
                  ? 'bg-amber-500/10 border-amber-500/30 text-amber-800 dark:text-amber-200'
                  : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
              }`}
            >
              <div className="font-semibold">
                {summary.failed > 0 ? '下发部分完成汇总：' : '下发完成汇总：'}
              </div>
              <div>
                目标 {summary.total} 人 | 成功 {summary.success} | 失败 {summary.failed} | 去重跳过{' '}
                {summary.skippedDuplicate} 题
              </div>
            </div>
          )}
        </Card>

        <Card className="lg:col-span-7 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold text-ink whitespace-nowrap">上传或粘贴题源</span>
            <div>
              <input
                ref={fileRef}
                type="file"
                accept=".json,.txt,.docx,.pdf"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleFile(f);
                  e.target.value = '';
                }}
              />
              <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()} loading={busy}>
                <FileUp className="w-3.5 h-3.5" />
                导入 .json / .txt / .docx / .pdf
              </Button>
            </div>
          </div>

          <textarea
            rows={10}
            value={rawInput}
            onChange={(e) => {
              setRawInput(e.target.value);
              invalidatePreview();
            }}
            placeholder='在此粘贴 JSON 题库或带 "答案：" 行的纯文本试卷…'
            className="w-full p-3 rounded-xl bg-canvas border border-line font-mono text-xs text-ink outline-none focus:border-accent"
          />

          <div className="flex justify-end">
            <Button size="sm" variant="secondary" onClick={() => parseContent(rawInput)}>
              解析并预览 ({rawInput.length} chars)
            </Button>
          </div>

          {parseWarning && (
            <div className="p-3 rounded-xl border border-amber-500/30 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-200 space-y-1">
              <div className="font-semibold inline-flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4" />
                已跳过 {parseWarning.ignored} 道无效题目
              </div>
              {parseWarning.sampleReasons.length > 0 && (
                <ul className="list-disc pl-5 space-y-0.5">
                  {parseWarning.sampleReasons.map((reason, i) => (
                    <li key={i}>{reason}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {parsedQs.length > 0 && (
            <div className="max-h-44 overflow-y-auto custom-scroll border border-line rounded-xl divide-y divide-line">
              {parsedQs.slice(0, 20).map((q, i) => (
                <div key={q.id} className="p-2.5 text-xs">
                  <span className="font-mono text-ink-muted mr-2">
                    #{i + 1} [{q.type}]
                  </span>
                  <span className="text-ink">{q.q}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
};
