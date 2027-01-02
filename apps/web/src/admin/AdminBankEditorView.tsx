import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Image as ImageIcon,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { type Question, type QuestionType } from '@qs/shared';
import { ApiError, adminApi, type AdminUserRow } from '@/lib/api';
import { readSelectMemory, writeSelectMemory } from '@/lib/selectMemory';
import { naturalCompare } from '@/lib/text';
import { useUiStore } from '@/store/useUiStore';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { CustomSelect } from '@/components/ui/CustomSelect';
import { MediaContent } from '@/components/ui/MediaContent';
import {
  computePendingAdminDeletes,
  isAdminSaveSnapshotCurrent,
  parseRawQuestionsJson,
  reconcileAdminSaveResponse,
  stripLegacyQuestionsAliases,
  validateQuestionListStrict,
  type AdminSaveSnapshot,
  type LoadedBankContext,
} from './bankEditorHelpers';

interface AdminBankEditorViewProps {
  initialUserId?: string;
}

const PAGE_SIZE = 30;

const TYPE_LABELS: Record<QuestionType, string> = {
  mcq: '单选',
  multi: '多选',
  tf: '判断',
  fill: '填空',
  qa: '问答',
};

export const AdminBankEditorView: React.FC<AdminBankEditorViewProps> = ({ initialUserId }) => {
  const { confirm, pushToast } = useUiStore();

  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [pinnedTargetUser, setPinnedTargetUser] = useState<AdminUserRow | null>(null);
  const [selectedUid, setSelectedUid] = useState(
    () => initialUserId || readSelectMemory('admin_bank_uid', ''),
  );
  const [loadedCtx, setLoadedCtx] = useState<LoadedBankContext | null>(null);
  const [bankName, setBankName] = useState('');
  const [questions, setQuestions] = useState<Question[]>([]);
  const [explicitDeletedIds, setExplicitDeletedIds] = useState<string[]>([]);
  const [mode, setMode] = useState<'visual' | 'json'>('visual');
  const [rawJson, setRawJson] = useState('[]');
  const [jsonDirty, setJsonDirty] = useState(false);
  const [visualDirty, setVisualDirty] = useState(false);
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [subFilter, setSubFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState<'all' | QuestionType>(
    () =>
      readSelectMemory('admin_bank_type', 'all', [
        'all',
        'mcq',
        'multi',
        'tf',
        'fill',
        'qa',
      ]) as 'all' | QuestionType,
  );
  const [page, setPage] = useState(1);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [loadingBank, setLoadingBank] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [conflictInfo, setConflictInfo] = useState<{
    message: string;
    serverVersion?: number;
  } | null>(null);
  const [saving, setSaving] = useState(false);

  const loadSeqRef = useRef(0);
  const draftRevRef = useRef(0);
  const savingRef = useRef(false);
  const mountedRef = useRef(true);
  const selectedUidRef = useRef(selectedUid);
  selectedUidRef.current = selectedUid;
  const loadedCtxRef = useRef<LoadedBankContext | null>(loadedCtx);
  loadedCtxRef.current = loadedCtx;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (initialUserId) setSelectedUid(initialUserId);
  }, [initialUserId]);

  useEffect(() => {
    let cancelled = false;
    void adminApi
      .usersList(1, 100, '')
      .then((r) => {
        if (cancelled) return;
        setUsers(r.users);
        if (initialUserId) {
          setSelectedUid(initialUserId);
          return;
        }
        const savedUid = readSelectMemory('admin_bank_uid', '');
        const existsInPage = savedUid && r.users.some((u) => u.id === savedUid);
        const allUsersFetched =
          typeof r.meta?.total === 'number' && r.meta.total <= r.users.length;
        if (savedUid && (existsInPage || !allUsersFetched)) {
          setSelectedUid(savedUid);
        } else if (r.users.length) {
          const preferred = r.users.find((u) => u.question_count > 0) || r.users[0];
          setSelectedUid(preferred.id);
          writeSelectMemory('admin_bank_uid', preferred.id);
        } else {
          setSelectedUid('');
          writeSelectMemory('admin_bank_uid', '');
        }
      })
      .catch((e) => {
        if (cancelled) return;
        pushToast(`加载用户列表失败：${e instanceof Error ? e.message : String(e)}`, 'error');
      });
    return () => {
      cancelled = true;
    };
  }, [initialUserId, pushToast]);

  useEffect(() => {
    if (!selectedUid) {
      setPinnedTargetUser(null);
      return;
    }
    if (users.some((u) => u.id === selectedUid)) {
      setPinnedTargetUser(null);
      return;
    }
    let cancelled = false;
    void adminApi
      .userDossier(selectedUid)
      .then((res) => {
        if (cancelled) return;
        setPinnedTargetUser({
          id: res.user.id,
          user_id: res.user.id,
          email: res.user.email,
          username: res.user.username,
          is_admin: res.user.is_admin,
          bank_count: res.sets.length,
          question_count: res.studyStats.totalQuestions,
          sync_count: 0,
          conflict_count: 0,
          error_count: 0,
          last_active_at: '',
          last_ip: '-',
          last_device: '-',
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setPinnedTargetUser(null);
        if (
          err instanceof ApiError &&
          err.status === 404 &&
          selectedUid !== initialUserId &&
          users.length > 0
        ) {
          setSelectedUid(users[0].id);
          writeSelectMemory('admin_bank_uid', users[0].id);
          pushToast('此前记住的目标用户已不存在，已自动切换至第一位用户', 'info');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedUid, users, initialUserId, pushToast]);

  const loadTargetBank = useCallback(
    async (uid: string) => {
      if (savingRef.current) return;
      const seq = ++loadSeqRef.current;
      draftRevRef.current += 1;
      setLoadingBank(true);
      setLoadError(null);
      setConflictInfo(null);
      setJsonError(null);
      setLoadedCtx(null);
      setBankName('');
      setQuestions([]);
      setRawJson('[]');
      setExplicitDeletedIds([]);
      setVisualDirty(false);
      setJsonDirty(false);
      setSubFilter('all');
      setPage(1);
      setExpandedId(null);

      if (!uid) {
        setLoadingBank(false);
        return;
      }

      try {
        const setsRes = await adminApi.usersSets(uid);
        if (seq !== loadSeqRef.current) return;
        const first = setsRes.sets[0];
        if (!first) {
          setLoadedCtx(null);
          setLoadingBank(false);
          return;
        }
        const detail = await adminApi.setDetails(first.id);
        if (seq !== loadSeqRef.current) return;
        if (detail.user_id && detail.user_id !== uid) {
          setLoadError('返回题库归属与目标用户不一致，已禁止编辑');
          setLoadingBank(false);
          return;
        }
        const nextQs = stripLegacyQuestionsAliases(detail.questions || []);
        const nextCtx: LoadedBankContext = {
          userId: uid,
          setId: detail.bank_info.id,
          version: detail.bank_info.version,
          bankName: detail.bank_info.name,
          serverQuestionIds: nextQs.map((q) => q.id),
        };
        setLoadedCtx(nextCtx);
        loadedCtxRef.current = nextCtx;
        setBankName(detail.bank_info.name);
        setQuestions(nextQs);
        setRawJson(JSON.stringify(nextQs, null, 2));
      } catch (e) {
        if (seq !== loadSeqRef.current) return;
        const msg = e instanceof Error ? e.message : String(e);
        setLoadError(msg);
        pushToast(msg, 'error');
      } finally {
        if (seq === loadSeqRef.current) {
          setLoadingBank(false);
        }
      }
    },
    [pushToast],
  );

  useEffect(() => {
    void loadTargetBank(selectedUid);
  }, [selectedUid, loadTargetBank]);

  const userOptions = useMemo(() => {
    const list =
      pinnedTargetUser && !users.some((u) => u.id === pinnedTargetUser.id)
        ? [pinnedTargetUser, ...users]
        : users;
    const opts = list.map((u) => ({
      value: u.id,
      label: `${u.username} (${u.question_count} 题)`,
    }));
    if (selectedUid && !opts.some((o) => o.value === selectedUid)) {
      opts.unshift({ value: selectedUid, label: `目标用户 (${selectedUid.slice(0, 8)}…)` });
    }
    return opts;
  }, [users, pinnedTargetUser, selectedUid]);

  const subjects = useMemo(() => {
    const s = new Set<string>();
    for (const q of questions) s.add(q.sub);
    return Array.from(s).sort(naturalCompare);
  }, [questions]);

  const filtered = useMemo(() => {
    const qLower = search.trim().toLowerCase();
    return questions
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => {
        if (subFilter !== 'all' && item.sub !== subFilter) return false;
        if (typeFilter !== 'all' && item.type !== typeFilter) return false;
        if (
          qLower &&
          !`${item.q} ${item.sub} ${item.chap} ${item.a} ${item.d} ${item.id}`
            .toLowerCase()
            .includes(qLower)
        ) {
          return false;
        }
        return true;
      });
  }, [questions, search, subFilter, typeFilter]);

  useEffect(() => {
    setPage(1);
  }, [search, subFilter, typeFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const curPage = Math.min(page, totalPages);
  const pageItems = useMemo(
    () => filtered.slice((curPage - 1) * PAGE_SIZE, curPage * PAGE_SIZE),
    [filtered, curPage],
  );

  const auditIssues = useMemo(() => {
    const issues: Array<{ id: string; text: string }> = [];
    const seenStem = new Map<string, number>();
    questions.forEach((q, idx) => {
      if (!q.q?.trim()) issues.push({ id: q.id, text: `#${idx + 1} (${q.id}): 题干为空` });
      if (q.type === 'mcq' || q.type === 'multi') {
        if (!Array.isArray(q.o) || q.o.length < 2) {
          issues.push({ id: q.id, text: `#${idx + 1} (${q.id}): 选择题选项不足 2 个` });
        }
      } else if (q.type === 'tf') {
        const up = String(q.a || '').trim().toUpperCase();
        if (up !== 'T' && up !== 'F') {
          issues.push({ id: q.id, text: `#${idx + 1} (${q.id}): 判断题答案 "${q.a}" 不是 T 或 F` });
        }
      } else if (q.type === 'fill' || q.type === 'qa') {
        if (!String(q.a || '').trim()) {
          issues.push({
            id: q.id,
            text: `#${idx + 1} (${q.id}): ${q.type === 'qa' ? '问答题' : '填空题'}缺少答案`,
          });
        }
      }
      const key = `${q.sub}::${q.q.trim()}`;
      if (seenStem.has(key)) {
        issues.push({
          id: q.id,
          text: `#${idx + 1} 与 #${seenStem.get(key)! + 1} 同科题干疑似重复`,
        });
      } else {
        seenStem.set(key, idx);
      }
    });
    return issues;
  }, [questions]);

  const updateQuestionAt = (idx: number, patch: Partial<Question>) => {
    draftRevRef.current += 1;
    setVisualDirty(true);
    setQuestions((prev) => {
      const next = [...prev];
      next[idx] = { ...next[idx], ...patch, _editedAt: Date.now() };
      return next;
    });
  };

  const handleDeleteVisualAt = (idx: number) => {
    const target = questions[idx];
    if (!target) return;
    draftRevRef.current += 1;
    setVisualDirty(true);
    setExplicitDeletedIds((prev) => (prev.includes(target.id) ? prev : [...prev, target.id]));
    setQuestions((prev) => prev.filter((_, i) => i !== idx));
    if (expandedId === target.id) setExpandedId(null);
  };

  const switchMode = (nextMode: 'visual' | 'json') => {
    if (savingRef.current || nextMode === mode) return;
    if (nextMode === 'visual') {
      if (jsonDirty) {
        const parsed = parseRawQuestionsJson(rawJson);
        if (!parsed.ok) {
          setJsonError(parsed.error);
          pushToast(parsed.error, 'error');
          return;
        }
        setJsonError(null);
        draftRevRef.current += 1;
        const nextIds = new Set(parsed.questions.map((q) => q.id));
        const serverIds = loadedCtx?.serverQuestionIds ?? questions.map((q) => q.id);
        setExplicitDeletedIds(serverIds.filter((id) => !nextIds.has(id)));
        setQuestions(parsed.questions);
        setJsonDirty(false);
        setVisualDirty(true);
      }
      setMode('visual');
      return;
    }
    setRawJson(JSON.stringify(questions, null, 2));
    setJsonError(null);
    setJsonDirty(false);
    setMode('json');
  };

  const handleSelectUser = async (nextUid: string) => {
    if (savingRef.current) {
      pushToast('正在保存当前用户题库，请等待保存完成后再切换用户', 'warning');
      return;
    }
    if (nextUid === selectedUid) return;
    if (visualDirty || jsonDirty) {
      const ok = await confirm({
        title: '存在未保存的修改',
        message: '当前用户题库有未保存的草稿修改，切换用户将放弃未保存内容。确定继续吗？',
        danger: true,
      });
      if (!ok || !mountedRef.current) return;
    }
    setSelectedUid(nextUid);
    writeSelectMemory('admin_bank_uid', nextUid);
  };

  const handleSave = useCallback(async () => {
    if (savingRef.current) return;
    if (loadingBank) {
      pushToast('正在加载目标题库，请稍候', 'warning');
      return;
    }
    if (!loadedCtx || loadedCtx.userId !== selectedUid) {
      pushToast('当前目标题库尚未就绪或用户不匹配，请先刷新', 'warning');
      return;
    }

    let payloadQs: Question[] = [];
    if (mode === 'json') {
      const parsed = parseRawQuestionsJson(rawJson);
      if (!parsed.ok) {
        setJsonError(parsed.error);
        pushToast(parsed.error, 'error');
        return;
      }
      setJsonError(null);
      payloadQs = parsed.questions;
    } else {
      const validated = validateQuestionListStrict(questions);
      if (!validated.ok) {
        setJsonError(validated.error);
        pushToast(validated.error, 'error');
        return;
      }
      setJsonError(null);
      payloadQs = validated.questions;
    }

    const deletesToSend = computePendingAdminDeletes({
      mode,
      serverQuestionIds: loadedCtx.serverQuestionIds,
      nextQuestions: payloadQs,
      explicitDeletedIds,
    });

    const saveSnapshot: AdminSaveSnapshot = {
      userId: loadedCtx.userId,
      setId: loadedCtx.setId,
      loadSeq: loadSeqRef.current,
      draftRev: draftRevRef.current,
      sentQuestions: payloadQs,
      sentDeleteIds: deletesToSend,
    };
    const saveExpectedVersion = loadedCtx.version;
    const saveBankName = bankName || loadedCtx.bankName || '默认题库';

    if (deletesToSend.length > 0) {
      const targetLabel =
        userOptions.find((u) => u.value === loadedCtx.userId)?.label || loadedCtx.userId;
      const okDelete = await confirm({
        title: payloadQs.length === 0 ? '确认清空目标用户题库' : '确认从云端题库永久移除题目',
        message: `目标用户：${targetLabel}\n题库名称：${saveBankName}\n本次保存将永久移除 ${deletesToSend.length} 道已有题目（原共 ${loadedCtx.serverQuestionIds.length} 道，保存后保留 ${payloadQs.length} 道，对应题目的星标也会同步清除）。确认继续吗？`,
        danger: true,
      });
      if (!okDelete || !mountedRef.current) return;
      if (
        savingRef.current ||
        !isAdminSaveSnapshotCurrent({
          snapshot: saveSnapshot,
          currentLoadSeq: loadSeqRef.current,
          currentSelectedUid: selectedUidRef.current,
          currentLoadedCtx: loadedCtxRef.current,
          currentDraftRev: draftRevRef.current,
        })
      ) {
        pushToast('确认期间题库或草稿已发生变化，已取消本次保存，请核对后重试', 'warning');
        return;
      }
    }

    savingRef.current = true;
    setSaving(true);
    setConflictInfo(null);
    try {
      const res = await adminApi.updateUserBank(
        saveSnapshot.userId,
        saveSnapshot.setId,
        saveBankName,
        payloadQs,
        saveExpectedVersion,
        deletesToSend,
      );
      if (!mountedRef.current) return;
      const nextVersion = typeof res.version === 'number' ? res.version : saveExpectedVersion + 1;
      const reconciled = reconcileAdminSaveResponse({
        snapshot: saveSnapshot,
        currentLoadSeq: loadSeqRef.current,
        currentSelectedUid: selectedUidRef.current,
        currentLoadedCtx: loadedCtxRef.current,
        currentDraftRev: draftRevRef.current,
        serverVersion: nextVersion,
      });

      if (reconciled.kind === 'ignore_stale_context') return;

      const nextCtx: LoadedBankContext = {
        ...loadedCtxRef.current!,
        version: reconciled.nextVersion,
        bankName: bankName || loadedCtxRef.current!.bankName,
        serverQuestionIds: reconciled.nextServerQuestionIds,
      };
      loadedCtxRef.current = nextCtx;
      setLoadedCtx(nextCtx);

      if (reconciled.kind === 'apply_baseline_preserve_draft') {
        setExplicitDeletedIds((prev) => prev.filter((id) => !reconciled.committedDeleteSet.has(id)));
        pushToast(
          `上一次保存已生效（v${reconciled.nextVersion}），保存期间新增的本地草稿已保留`,
          'info',
        );
      } else {
        setQuestions(reconciled.savedQuestions);
        setExplicitDeletedIds([]);
        setVisualDirty(false);
        setJsonDirty(false);
        setRawJson(JSON.stringify(reconciled.savedQuestions, null, 2));
        pushToast(
          `已保存 ${reconciled.savedQuestions.length} 道题目（v${reconciled.nextVersion}）并递增同步序列`,
          'success',
        );
      }
    } catch (e) {
      if (
        loadSeqRef.current === saveSnapshot.loadSeq &&
        selectedUidRef.current === saveSnapshot.userId
      ) {
        if (e instanceof ApiError && e.status === 409) {
          setConflictInfo({ message: e.message });
          pushToast('保存被拦截：云端题库版本已更新，草稿已保留', 'warning');
        } else {
          pushToast(e instanceof Error ? e.message : String(e), 'error');
        }
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [
    loadingBank,
    loadedCtx,
    selectedUid,
    mode,
    rawJson,
    questions,
    explicitDeletedIds,
    bankName,
    userOptions,
    confirm,
    pushToast,
  ]);

  const isDirty = visualDirty || jsonDirty;
  const canEdit = Boolean(loadedCtx && loadedCtx.userId === selectedUid && !loadingBank && !loadError);

  // Ctrl+S / Cmd+S quick save
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        if (!canEdit || !isDirty) return;
        e.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canEdit, isDirty, handleSave]);

  const focusIssueQuestion = (qid: string) => {
    setMode('visual');
    setSubFilter('all');
    setTypeFilter('all');
    setSearch(qid);
    setExpandedId(qid);
  };

  return (
    <div className="space-y-5">
      {/* Header & Mode Switch */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-ink">
              用户题库在线编辑与质检
            </h1>
            {loadedCtx && (
              <Badge tone="neutral">v{loadedCtx.version}</Badge>
            )}
            {isDirty && (
              <Badge tone="warning">未保存修改 (Ctrl+S)</Badge>
            )}
          </div>
          <p className="text-xs text-ink-muted mt-0.5">
            支持完整可视化编辑（题干 / 选项 / 答案 / 解析 / 短文 / 配图预览）与 Raw JSON，带乐观版本锁防覆盖
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex p-0.5 rounded-xl bg-surface-muted border border-line text-xs">
            <button
              type="button"
              disabled={saving}
              onClick={() => switchMode('visual')}
              className={`px-3 py-1.5 rounded-lg whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                mode === 'visual' ? 'bg-surface text-ink font-semibold shadow-sm' : 'text-ink-muted hover:text-ink'
              }`}
            >
              可视化编辑
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => switchMode('json')}
              className={`px-3 py-1.5 rounded-lg whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                mode === 'json' ? 'bg-surface text-ink font-semibold shadow-sm' : 'text-ink-muted hover:text-ink'
              }`}
            >
              Raw JSON
            </button>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={loadingBank || saving || !selectedUid}
            onClick={() => void loadTargetBank(selectedUid)}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingBank ? 'animate-spin' : ''}`} />
            刷新
          </Button>
          <Button
            size="sm"
            variant="primary"
            loading={saving}
            disabled={!canEdit || saving}
            onClick={() => void handleSave()}
          >
            <Save className="w-3.5 h-3.5" />
            保存推送
          </Button>
        </div>
      </div>

      {/* Filters Row */}
      <Card padding="sm" className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
        <div className="sm:col-span-3">
          <CustomSelect
            fullWidth
            disabled={saving}
            ariaLabel="选择用户"
            value={selectedUid}
            onChange={(v) => void handleSelectUser(v)}
            options={userOptions}
          />
        </div>

        <div className="sm:col-span-3">
          <CustomSelect
            fullWidth
            ariaLabel="筛选科目"
            value={subFilter}
            onChange={setSubFilter}
            options={[
              { value: 'all', label: `全部科目 (${subjects.length})` },
              ...subjects.map((s) => ({ value: s, label: s })),
            ]}
          />
        </div>

        <div className="sm:col-span-4 relative">
          <Search className="w-4 h-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索题干 / 章节 / 解析 / ID…"
            className="w-full h-9 pl-9 pr-8 rounded-xl bg-canvas border border-line text-xs text-ink outline-none focus:border-accent"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-muted hover:text-ink cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="sm:col-span-2">
          <CustomSelect
            fullWidth
            ariaLabel="筛选题型"
            value={typeFilter}
            onChange={(v) => {
              const next = v as 'all' | QuestionType;
              setTypeFilter(next);
              writeSelectMemory('admin_bank_type', next);
            }}
            options={[
              { value: 'all', label: `全部题型 (${questions.length})` },
              { value: 'mcq', label: '单选 (mcq)' },
              { value: 'multi', label: '多选 (multi)' },
              { value: 'tf', label: '判断 (tf)' },
              { value: 'fill', label: '填空 (fill)' },
              { value: 'qa', label: '问答 (qa)' },
            ]}
          />
        </div>
      </Card>

      {conflictInfo && (
        <div className="p-3.5 rounded-xl border border-red-500/40 bg-red-500/10 text-xs text-red-700 dark:text-red-300 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
            <span>{conflictInfo.message}</span>
          </div>
          <Button size="sm" variant="outline" onClick={() => void loadTargetBank(selectedUid)}>
            <RefreshCw className="w-3.5 h-3.5" />
            加载最新题库（放弃本地草稿）
          </Button>
        </div>
      )}

      {jsonError && (
        <div className="p-3 rounded-xl border border-red-500/40 bg-red-500/10 text-xs text-red-700 dark:text-red-300">
          {jsonError}
        </div>
      )}

      {loadError ? (
        <Card className="p-6 text-center space-y-3">
          <div className="text-sm font-medium text-red-600 dark:text-red-400">
            目标题库加载失败：{loadError}
          </div>
          <div className="text-xs text-ink-muted">
            为防止误改其他用户数据，编辑器已锁定。请重试加载或返回用户列表重新选择。
          </div>
          <Button size="sm" variant="outline" onClick={() => void loadTargetBank(selectedUid)}>
            重新加载
          </Button>
        </Card>
      ) : loadingBank ? (
        <Card className="p-10 text-center text-xs text-ink-muted">正在加载目标用户题库…</Card>
      ) : !loadedCtx ? (
        <Card className="p-10 text-center text-xs text-ink-muted">该用户尚未建立云端题库。</Card>
      ) : (
        <>
          {auditIssues.length > 0 ? (
            <details className="p-3 rounded-xl border border-amber-500/30 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-200">
              <summary className="cursor-pointer font-semibold inline-flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4" />
                发现 {auditIssues.length} 处质量隐患（点击条目可定位编辑）
              </summary>
              <ul className="mt-2 space-y-1 max-h-40 overflow-y-auto custom-scroll">
                {auditIssues.map((iss, i) => (
                  <li key={i}>
                    <button
                      type="button"
                      onClick={() => focusIssueQuestion(iss.id)}
                      className="text-left hover:underline cursor-pointer"
                    >
                      {iss.text}
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          ) : (
            questions.length > 0 && (
              <div className="px-3 py-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-700 dark:text-emerald-300 inline-flex items-center gap-1.5">
                <Check className="w-4 h-4" />
                质量巡检通过（共 {questions.length} 题，0 异常）
              </div>
            )
          )}

          {mode === 'json' ? (
            <textarea
              rows={22}
              value={rawJson}
              onChange={(e) => {
                draftRevRef.current += 1;
                setRawJson(e.target.value);
                setJsonDirty(true);
                setJsonError(null);
              }}
              className="w-full p-4 rounded-2xl bg-[#0c1017] text-slate-100 border border-line font-mono text-xs leading-relaxed outline-none focus:border-accent"
            />
          ) : (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
                <span className="tabular-nums">
                  命中 {filtered.length} / {questions.length} 题（点击卡片展开编辑完整选项、解析与短文）
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    draftRevRef.current += 1;
                    setVisualDirty(true);
                    const newId =
                      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
                        ? crypto.randomUUID()
                        : `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
                    const defaultSub = subFilter !== 'all' ? subFilter : subjects[0] || '默认科目';
                    setQuestions((prev) => [
                      {
                        id: newId,
                        type: 'mcq',
                        sub: defaultSub,
                        chap: '默认章节',
                        q: '新题目题干',
                        o: ['选项 A', '选项 B', '选项 C', '选项 D'],
                        a: 'A',
                        d: '',
                      },
                      ...prev,
                    ]);
                    setPage(1);
                    setExpandedId(newId);
                  }}
                >
                  <Plus className="w-3.5 h-3.5" />
                  新增一道题
                </Button>
              </div>

              {pageItems.map(({ item, index }) => {
                const isOpen = expandedId === item.id;
                const isChoice = item.type === 'mcq' || item.type === 'multi';
                return (
                  <Card key={item.id} padding="none" className="overflow-hidden">
                    {/* Summary Row */}
                    <div
                      onClick={() => setExpandedId(isOpen ? null : item.id)}
                      className="px-3.5 py-3 flex items-center justify-between gap-3 cursor-pointer hover:bg-surface-muted/40 transition-colors"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span className="font-mono text-ink-muted">#{index + 1}</span>
                          <Badge tone="accent">{TYPE_LABELS[item.type] || item.type}</Badge>
                          <span className="text-ink-muted truncate max-w-[260px]">
                            {item.sub} / {item.chap}
                          </span>
                          <Badge tone="neutral" className="font-mono">
                            答: {item.a.slice(0, 18)}{item.a.length > 18 ? '…' : ''}
                          </Badge>
                          {item.media && item.media.length > 0 && (
                            <Badge tone="neutral">
                              <span className="inline-flex items-center gap-1">
                                <ImageIcon className="w-3 h-3 text-accent" />
                                {item.media.length}
                              </span>
                            </Badge>
                          )}
                        </div>
                        <div className="text-xs font-medium text-ink line-clamp-2">{item.q}</div>
                      </div>

                      <div className="flex items-center gap-1 flex-shrink-0" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => handleDeleteVisualAt(index)}
                          title="移除此题"
                          className="p-1.5 rounded-lg text-ink-muted hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setExpandedId(isOpen ? null : item.id)}
                          aria-label={isOpen ? '收起' : '展开编辑'}
                          className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-surface-muted transition-colors cursor-pointer"
                        >
                          <ChevronDown
                            className={`w-4 h-4 transition-transform ${isOpen ? 'rotate-180 text-accent' : ''}`}
                          />
                        </button>
                      </div>
                    </div>

                    {/* Full Expanded Inline Editor */}
                    {isOpen && (
                      <div className="px-3.5 pb-4 pt-3 border-t border-line bg-canvas/45 space-y-3 text-xs">
                        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                          <div className="sm:col-span-3">
                            <label className="block text-[11px] text-ink-muted mb-1">题型</label>
                            <CustomSelect
                              fullWidth
                              size="sm"
                              ariaLabel="题型"
                              value={item.type}
                              onChange={(v) => {
                                const nextType = v as QuestionType;
                                updateQuestionAt(index, {
                                  type: nextType,
                                  o:
                                    nextType === 'mcq' || nextType === 'multi'
                                      ? item.o.length >= 2
                                        ? item.o
                                        : ['选项 A', '选项 B', '选项 C', '选项 D']
                                      : [],
                                });
                              }}
                              options={[
                                { value: 'mcq', label: '单选 (mcq)' },
                                { value: 'multi', label: '多选 (multi)' },
                                { value: 'tf', label: '判断 (tf)' },
                                { value: 'fill', label: '填空 (fill)' },
                                { value: 'qa', label: '问答 (qa)' },
                              ]}
                            />
                          </div>
                          <div className="sm:col-span-4">
                            <label className="block text-[11px] text-ink-muted mb-1">科目</label>
                            <input
                              value={item.sub}
                              onChange={(e) => updateQuestionAt(index, { sub: e.target.value })}
                              className="w-full h-8 px-2.5 rounded-lg bg-surface border border-line text-xs text-ink outline-none focus:border-accent"
                            />
                          </div>
                          <div className="sm:col-span-5">
                            <label className="block text-[11px] text-ink-muted mb-1">章节</label>
                            <input
                              value={item.chap}
                              onChange={(e) => updateQuestionAt(index, { chap: e.target.value })}
                              className="w-full h-8 px-2.5 rounded-lg bg-surface border border-line text-xs text-ink outline-none focus:border-accent"
                            />
                          </div>
                        </div>

                        <div>
                          <label className="block text-[11px] text-ink-muted mb-1">题干</label>
                          <textarea
                            rows={2}
                            value={item.q}
                            onChange={(e) => updateQuestionAt(index, { q: e.target.value })}
                            className="w-full p-2.5 rounded-xl bg-surface border border-line text-xs text-ink outline-none focus:border-accent"
                          />
                        </div>

                        {item.media && item.media.length > 0 && (
                          <div className="p-2.5 rounded-xl bg-surface border border-line/80">
                            <div className="text-[11px] text-ink-muted mb-1.5">媒体预览 ({item.media.length})</div>
                            <MediaContent text={item.q} media={item.media} compact className="text-xs text-ink" />
                          </div>
                        )}

                        {isChoice && (
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between">
                              <label className="text-[11px] text-ink-muted">选项列表</label>
                              <button
                                type="button"
                                onClick={() =>
                                  updateQuestionAt(index, {
                                    o: [...item.o, `选项 ${String.fromCharCode(65 + item.o.length)}`],
                                  })
                                }
                                className="text-[11px] text-accent hover:underline cursor-pointer"
                              >
                                + 添加选项
                              </button>
                            </div>
                            <div className="space-y-1.5">
                              {item.o.map((opt, oi) => {
                                const letter = String.fromCharCode(65 + oi);
                                const isAns = item.a.toUpperCase().includes(letter);
                                return (
                                  <div key={oi} className="flex items-center gap-1.5">
                                    <span
                                      className={`w-6 h-7 rounded-md font-mono text-[11px] font-semibold inline-flex items-center justify-center flex-shrink-0 ${
                                        isAns
                                          ? 'bg-accent text-accent-fg'
                                          : 'bg-surface-muted text-ink-muted'
                                      }`}
                                    >
                                      {letter}
                                    </span>
                                    <input
                                      value={opt}
                                      onChange={(e) => {
                                        const nextOpts = [...item.o];
                                        nextOpts[oi] = e.target.value;
                                        updateQuestionAt(index, { o: nextOpts });
                                      }}
                                      className="flex-1 h-7 px-2.5 rounded-lg bg-surface border border-line text-xs text-ink outline-none focus:border-accent"
                                    />
                                    {item.o.length > 2 && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const nextOpts = item.o.filter((_, k) => k !== oi);
                                          updateQuestionAt(index, { o: nextOpts });
                                        }}
                                        className="p-1 text-ink-muted hover:text-red-500 cursor-pointer"
                                      >
                                        <X className="w-3.5 h-3.5" />
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                          <div className="sm:col-span-5">
                            <label className="block text-[11px] text-ink-muted mb-1">标准答案</label>
                            {item.type === 'qa' ? (
                              <textarea
                                rows={2}
                                value={item.a}
                                onChange={(e) => updateQuestionAt(index, { a: e.target.value })}
                                className="w-full p-2 rounded-lg bg-surface border border-line text-xs text-ink outline-none focus:border-accent"
                              />
                            ) : (
                              <input
                                value={item.a}
                                onChange={(e) => updateQuestionAt(index, { a: e.target.value })}
                                className="w-full h-8 px-2.5 rounded-lg bg-surface border border-line font-mono text-xs text-ink outline-none focus:border-accent"
                              />
                            )}
                          </div>
                          <div className="sm:col-span-7">
                            <label className="block text-[11px] text-ink-muted mb-1">题目解析</label>
                            <textarea
                              rows={2}
                              value={item.d}
                              onChange={(e) => updateQuestionAt(index, { d: e.target.value })}
                              placeholder="可选解析说明…"
                              className="w-full p-2 rounded-lg bg-surface border border-line text-xs text-ink outline-none focus:border-accent"
                            />
                          </div>
                        </div>

                        {(item.psg !== undefined && item.psg !== '') && (
                          <div>
                            <label className="block text-[11px] text-ink-muted mb-1">短文 / 材料</label>
                            <textarea
                              rows={2}
                              value={item.psg}
                              onChange={(e) => updateQuestionAt(index, { psg: e.target.value })}
                              className="w-full p-2 rounded-lg bg-surface border border-line text-xs text-ink outline-none focus:border-accent"
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </Card>
                );
              })}

              {totalPages > 1 && (
                <div className="flex items-center justify-between pt-2 text-xs text-ink-muted">
                  <span className="tabular-nums">
                    第 {curPage} / {totalPages} 页（共 {filtered.length} 题）
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={curPage <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                    >
                      上一页
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={curPage >= totalPages}
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    >
                      下一页
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
};
