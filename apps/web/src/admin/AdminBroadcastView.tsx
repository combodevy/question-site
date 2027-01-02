import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileUp, Search, Send, Users } from 'lucide-react';
import type { Question } from '@qs/shared';
import { adminApi, type AdminUserRow } from '@/lib/api';
import { readSelectMemory, writeSelectMemory } from '@/lib/selectMemory';
import {
  bindExtractedImagesToQuestions,
  dataUrlToBlob,
  extractTextFromFile,
  parseLooseJson,
  parsePlainTextQuestions,
  prepareImportedSvgs,
  sanitizeImportedBank,
  type ExtractedDocxImage,
  type ExtractedHtmlTable,
} from '@/lib/parsers';
import { uploadMediaBatch } from '@/lib/mediaUpload';
import { useUiStore } from '@/store/useUiStore';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { CustomSelect } from '@/components/ui/CustomSelect';
import { Badge } from '@/components/ui/Badge';

export const AdminBroadcastView: React.FC = () => {
  const { confirm, pushToast } = useUiStore();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  const pendingBlobsRef = useRef<Map<string, Blob>>(new Map());
  const extractedImagesRef = useRef<ExtractedDocxImage[]>([]);
  const extractedTablesRef = useRef<ExtractedHtmlTable[]>([]);
  const zipMediaByNameRef = useRef<Record<string, string>>({});
  const zipPendingBlobsRef = useRef<Map<string, Blob>>(new Map());

  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [usersTotal, setUsersTotal] = useState(0);
  const [userSearch, setUserSearch] = useState('');
  const [usersError, setUsersError] = useState<string | null>(null);
  const [target, setTarget] = useState<'all' | 'user' | 'multi'>('all');
  const [singleUid, setSingleUid] = useState(() => readSelectMemory('admin_broadcast_uid', ''));
  const [multiUids, setMultiUids] = useState<Set<string>>(new Set());
  const [bankName, setBankName] = useState('官方推荐题库');
  const [rawInput, setRawInput] = useState('');
  const [dragActive, setDragActive] = useState(false);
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

  const parsedBreakdown = useMemo(() => {
    const subs = new Set<string>();
    const types: Record<string, number> = {};
    for (const q of parsedQs) {
      subs.add(q.sub);
      types[q.type] = (types[q.type] || 0) + 1;
    }
    return { subCount: subs.size, types };
  }, [parsedQs]);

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

  const parseContent = async (
    text: string,
    kind: 'json' | 'text' = 'json',
    uploadedMediaByName: Record<string, string> = zipMediaByNameRef.current,
    extractedImages: ExtractedDocxImage[] = extractedImagesRef.current,
    extractedTables: ExtractedHtmlTable[] = extractedTablesRef.current,
    zipBlobs: Map<string, Blob> = zipPendingBlobsRef.current,
  ): Promise<number> => {
    setRawInput(text);
    setSummary(null);
    const hasMediaMap = Object.keys(uploadedMediaByName).length > 0;
    const opts = {
      ...(hasMediaMap ? { uploadedMediaByName } : {}),
      allowSvgDataUrl: true,
    };

    let san: ReturnType<typeof sanitizeImportedBank>;
    if (kind === 'text') {
      san = parsePlainTextQuestions(text, bankName || '公共题库', '导入章节', opts);
    } else {
      const loose = parseLooseJson(text);
      if (loose.data) {
        san = sanitizeImportedBank(loose.data, bankName || '公共题库', '导入章节', opts);
      } else {
        san = parsePlainTextQuestions(text, bankName || '公共题库', '导入章节', opts);
      }
    }

    const combinedBlobs = new Map<string, Blob>();
    let candidateQs = san.questions;
    if (extractedImages.length > 0 || extractedTables.length > 0) {
      const bound = bindExtractedImagesToQuestions(candidateQs, extractedImages, extractedTables);
      candidateQs = bound.questions;
      for (const [k, v] of bound.pendingBlobBySrc) combinedBlobs.set(k, v);
    }
    const svgRes = await prepareImportedSvgs(candidateQs);
    if (!mountedRef.current) return 0;
    candidateQs = svgRes.questions;
    for (const [k, v] of svgRes.pendingBlobBySrc) combinedBlobs.set(k, v);
    for (const [k, v] of zipBlobs) {
      if (!combinedBlobs.has(k)) combinedBlobs.set(k, v);
    }
    pendingBlobsRef.current = combinedBlobs;

    applyParseResult({ ...san, questions: candidateQs });
    return candidateQs.length;
  };

  const handleFile = async (f: File) => {
    if (busy) return;
    setBusy(true);
    try {
      const ext = await extractTextFromFile(f);
      if (!mountedRef.current) return;
      extractedImagesRef.current = ext.images || [];
      extractedTablesRef.current = ext.tables || [];
      zipMediaByNameRef.current = ext.zipMediaByName || {};
      zipPendingBlobsRef.current = ext.zipPendingBlobs || new Map();
      const count = await parseContent(
        ext.text,
        ext.kind,
        zipMediaByNameRef.current,
        extractedImagesRef.current,
        extractedTablesRef.current,
        zipPendingBlobsRef.current,
      );
      if (!mountedRef.current) return;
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
      let broadcastQs = parsedQs;
      const pendingMap = pendingBlobsRef.current;
      const uploadItems: Array<{ id: string; blob: Blob }> = [];
      const queuedSrcs = new Set<string>();
      for (const q of broadcastQs) {
        if (!Array.isArray(q.media)) continue;
        for (const m of q.media) {
          if (m.type === 'table' || queuedSrcs.has(m.src)) continue;
          if (pendingMap.has(m.src)) {
            queuedSrcs.add(m.src);
            uploadItems.push({ id: m.src, blob: pendingMap.get(m.src)! });
          } else if (m.src.startsWith('data:image/')) {
            const blob = dataUrlToBlob(m.src);
            if (!blob) {
              throw new Error(`题目 "${q.id}" 中包含无效的 Base64 图片数据，无法下发`);
            }
            queuedSrcs.add(m.src);
            uploadItems.push({ id: m.src, blob });
          }
        }
      }
      if (uploadItems.length > 0) {
        const uploadedUrlByPreview = await uploadMediaBatch(uploadItems, { concurrency: 4 });
        if (!mountedRef.current) return;
        broadcastQs = broadcastQs.map((q) => {
          if (!Array.isArray(q.media)) return q;
          return {
            ...q,
            media: q.media.map((m) =>
              m.type !== 'table' && uploadedUrlByPreview.has(m.src)
                ? { ...m, src: uploadedUrlByPreview.get(m.src)! }
                : m,
            ),
          };
        });
        for (const q of broadcastQs) {
          if (q.media?.some((m) => m.type !== 'table' && m.src.startsWith('data:'))) {
            throw new Error('部分配图未能成功上传到服务器，已中止广播下发');
          }
        }
        setParsedQs(broadcastQs);
        pendingBlobsRef.current = new Map();
      }

      const res = await adminApi.pushBroadcast({
        target,
        userId: target === 'user' ? singleUid : undefined,
        userIds: target === 'multi' ? Array.from(multiUids) : undefined,
        bankName: bankName.trim() || 'Global Broadcast Bank',
        questions: broadcastQs,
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
        <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-ink">题库广播下发</h1>
        <p className="text-xs text-ink-muted mt-0.5">
          支持拖拽 .zip / .json / .docx / .md / .txt / .html / .pdf 解析预览后自动去重下发
        </p>
      </div>

      {usersError && (
        <div className="p-3 rounded-xl border border-red-500/40 bg-red-500/10 text-xs text-red-700 dark:text-red-300">
          用户列表加载失败：{usersError}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left Target Configuration */}
        <Card className="lg:col-span-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-ink">
            <Users className="w-4 h-4 text-accent" />
            <span>下发配置</span>
          </div>

          <div>
            <label className="block text-xs font-medium text-ink-muted mb-1.5">默认归属题库 / 科目名称</label>
            <input
              value={bankName}
              onChange={(e) => {
                setBankName(e.target.value);
                invalidatePreview();
              }}
              className="w-full h-9 px-3 rounded-xl bg-canvas border border-line text-sm text-ink outline-none focus:border-accent"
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
                  className={`py-2 rounded-xl border font-medium transition-all cursor-pointer ${
                    target === m.k
                      ? 'border-accent bg-accent-soft text-accent font-semibold shadow-sm'
                      : 'border-line bg-canvas text-ink-muted hover:text-ink'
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
                  当前展示前 {users.length} 名用户（共 {usersTotal} 人），输入关键词可精确检索。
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
              <div className="flex items-center justify-between text-[11px] text-ink-muted">
                <span>已勾选 {multiUids.size} 名用户</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setMultiUids(new Set(users.map((u) => u.id)))}
                    className="text-accent hover:underline cursor-pointer"
                  >
                    全选当前
                  </button>
                  {multiUids.size > 0 && (
                    <button
                      type="button"
                      onClick={() => setMultiUids(new Set())}
                      className="text-ink-muted hover:text-ink cursor-pointer"
                    >
                      清空
                    </button>
                  )}
                </div>
              </div>
              <div className="max-h-48 overflow-y-auto custom-scroll border border-line rounded-xl p-2 space-y-1 bg-canvas/50">
                {users.map((u) => (
                  <label
                    key={u.id}
                    className="flex items-center justify-between gap-2 text-xs px-2 py-1.5 rounded-lg hover:bg-surface-muted/60 cursor-pointer"
                  >
                    <span className="flex items-center gap-2 min-w-0">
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
                      <span className="text-ink truncate">{u.username}</span>
                    </span>
                    <span className="text-[11px] text-ink-muted tabular-nums">{u.question_count} 题</span>
                  </label>
                ))}
                {users.length === 0 && (
                  <div className="py-4 text-center text-xs text-ink-muted">未找到匹配用户</div>
                )}
              </div>
            </div>
          )}

          <div className="pt-3 border-t border-line flex items-center justify-between gap-2">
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
              <div className="font-semibold inline-flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {summary.failed > 0 ? '下发部分完成' : '下发完成'}
              </div>
              <div>
                目标 {summary.total} 人 | 成功 {summary.success} | 失败 {summary.failed} | 去重跳过{' '}
                {summary.skippedDuplicate} 题
              </div>
            </div>
          )}
        </Card>

        {/* Right Dropzone & Preview */}
        <Card className="lg:col-span-7 space-y-3.5">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragActive(false);
              const f = e.dataTransfer.files?.[0];
              if (f) void handleFile(f);
            }}
            onClick={() => fileRef.current?.click()}
            className={`p-4 rounded-xl border-2 border-dashed text-center cursor-pointer transition-all ${
              dragActive
                ? 'border-accent bg-accent-soft/60'
                : 'border-line bg-canvas/55 hover:border-accent/50 hover:bg-surface-muted/40'
            }`}
          >
            <input
              ref={fileRef}
              type="file"
              accept=".zip,.json,.txt,.md,.docx,.html,.htm,.pdf"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleFile(f);
                e.target.value = '';
              }}
            />
            <div className="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-accent-soft text-accent mb-1.5">
              <FileUp className="w-4 h-4" />
            </div>
            <div className="text-xs font-semibold text-ink">
              点击选择或拖拽题库文件到此处
            </div>
            <div className="text-[11px] text-ink-muted mt-0.5">
              支持 .zip / .json / .docx / .md / .txt / .html / .pdf
            </div>
          </div>

          <textarea
            rows={8}
            value={rawInput}
            onChange={(e) => {
              setRawInput(e.target.value);
              invalidatePreview();
            }}
            placeholder='也可直接粘贴 JSON 题库或带 "答案：" 行的纯文本试卷…'
            className="w-full p-3 rounded-xl bg-canvas border border-line font-mono text-xs text-ink outline-none focus:border-accent"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              {parsedQs.length > 0 && (
                <>
                  <Badge tone="accent">{parsedBreakdown.subCount} 科目</Badge>
                  {Object.entries(parsedBreakdown.types).map(([tp, cnt]) => (
                    <Badge key={tp} tone="neutral">
                      {tp}: {cnt}
                    </Badge>
                  ))}
                </>
              )}
            </div>
            <Button size="sm" variant="secondary" onClick={() => void parseContent(rawInput)}>
              解析并预览 ({rawInput.length} 字符)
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
            <div className="max-h-52 overflow-y-auto custom-scroll border border-line rounded-xl divide-y divide-line">
              {parsedQs.slice(0, 30).map((q, i) => (
                <div key={q.id} className="p-2.5 text-xs flex items-start gap-2">
                  <Badge tone="neutral" className="text-[10px] flex-shrink-0">
                    #{i + 1} {q.type}
                  </Badge>
                  <div className="min-w-0 flex-1">
                    <div className="text-ink line-clamp-2">{q.q}</div>
                    <div className="text-[11px] text-ink-muted mt-0.5 truncate">
                      {q.sub} / {q.chap}
                    </div>
                  </div>
                </div>
              ))}
              {parsedQs.length > 30 && (
                <div className="py-2 text-center text-[11px] text-ink-muted">
                  已预览前 30 题，共 {parsedQs.length} 题
                </div>
              )}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
};
