import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  Copy,
  Download,
  Eye,
  KeyRound,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Trash2,
  Users,
} from 'lucide-react';
import { adminApi, type AdminUserRow } from '@/lib/api';
import { useUiStore } from '@/store/useUiStore';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { CustomSelect } from '@/components/ui/CustomSelect';
import { AuthFloatingField } from '@/components/ui/AuthFormPrimitives';

type UserFilterMode = 'all' | 'with_bank' | 'has_issues' | 'admin';
type UserSortMode = 'default' | 'questions_desc' | 'sync_desc' | 'issues_desc';

export const AdminUsersView: React.FC<{ onInspectBank?: (userId: string) => void }> = ({
  onInspectBank,
}) => {
  const { confirm, prompt, pushToast } = useUiStore();

  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [meta, setMeta] = useState({ total: 0, page: 1, pageSize: 20, pages: 1 });
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<UserFilterMode>('all');
  const [sortMode, setSortMode] = useState<UserSortMode>('default');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [actionBusy, setActionBusy] = useState<'create' | 'reset' | 'delete' | 'export' | null>(
    null,
  );

  const [createOpen, setCreateOpen] = useState(false);
  const [newUser, setNewUser] = useState('');
  const [newPw, setNewPw] = useState('');
  const [showNewPw, setShowNewPw] = useState(false);

  const [dossier, setDossier] = useState<Awaited<ReturnType<typeof adminApi.userDossier>> | null>(
    null,
  );
  const [copiedUid, setCopiedUid] = useState(false);

  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const dossierSeqRef = useRef(0);
  const actionBusyRef = useRef(false);
  const queryStateRef = useRef({ page: 1, q: '' });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadUsers = useCallback(
    async (page = meta.page, q = search, opts?: { clearSelection?: boolean }) => {
      const seq = ++loadSeqRef.current;
      const changedScope =
        Boolean(opts?.clearSelection) ||
        page !== queryStateRef.current.page ||
        q !== queryStateRef.current.q;
      queryStateRef.current = { page, q };
      if (changedScope) {
        setSelectedIds(new Set());
      }
      setLoading(true);
      try {
        const res = await adminApi.usersList(page, 20, q);
        if (!mountedRef.current || seq !== loadSeqRef.current) return;
        setUsers(res.users);
        setMeta(res.meta);
        if (changedScope) {
          setSelectedIds(new Set());
        } else {
          const visible = new Set(res.users.filter((u) => !u.is_admin).map((u) => u.id));
          setSelectedIds((prev) => {
            if (prev.size === 0) return prev;
            const next = new Set<string>();
            for (const id of prev) {
              if (visible.has(id)) next.add(id);
            }
            return next.size === prev.size ? prev : next;
          });
        }
      } catch (e) {
        if (!mountedRef.current || seq !== loadSeqRef.current) return;
        pushToast(e instanceof Error ? e.message : String(e), 'error');
      } finally {
        if (mountedRef.current && seq === loadSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [meta.page, search, pushToast],
  );

  useEffect(() => {
    setSelectedIds(new Set());
    const t = setTimeout(() => void loadUsers(1, search, { clearSelection: true }), 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const displayedUsers = useMemo(() => {
    let list = users.filter((u) => {
      if (filterMode === 'with_bank') return u.question_count > 0;
      if (filterMode === 'has_issues') return u.conflict_count > 0 || u.error_count > 0;
      if (filterMode === 'admin') return u.is_admin;
      return true;
    });
    if (sortMode === 'questions_desc') {
      list = [...list].sort((a, b) => b.question_count - a.question_count);
    } else if (sortMode === 'sync_desc') {
      list = [...list].sort((a, b) => b.sync_count - a.sync_count);
    } else if (sortMode === 'issues_desc') {
      list = [...list].sort(
        (a, b) => b.conflict_count + b.error_count - (a.conflict_count + a.error_count),
      );
    }
    return list;
  }, [users, filterMode, sortMode]);

  const selectableDisplayed = useMemo(
    () => displayedUsers.filter((u) => !u.is_admin),
    [displayedUsers],
  );

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (actionBusyRef.current) return;
    if (!newUser.trim() || newPw.length < 6) {
      pushToast('请输入用户名与至少 6 位密码', 'warning');
      return;
    }
    actionBusyRef.current = true;
    setActionBusy('create');
    try {
      await adminApi.createUser(newUser.trim(), newPw);
      if (!mountedRef.current) return;
      pushToast('新用户已创建', 'success');
      setCreateOpen(false);
      setNewUser('');
      setNewPw('');
      setShowNewPw(false);
      await loadUsers(1, search, { clearSelection: true });
    } catch (err) {
      if (mountedRef.current) {
        pushToast(err instanceof Error ? err.message : String(err), 'error');
      }
    } finally {
      actionBusyRef.current = false;
      if (mountedRef.current) setActionBusy(null);
    }
  };

  const handleResetPw = async (u: Pick<AdminUserRow, 'id' | 'username'>) => {
    if (actionBusyRef.current) return;
    const pw = await prompt({
      title: `重置密码 - ${u.username}`,
      message: '请输入新密码（6-128 位，修改后该用户旧 Token 立即失效）：',
      inputType: 'password',
    });
    if (!pw || !mountedRef.current || actionBusyRef.current) return;
    actionBusyRef.current = true;
    setActionBusy('reset');
    try {
      await adminApi.resetUserPassword(u.id, pw);
      if (mountedRef.current) pushToast(`已重置 ${u.username} 的密码`, 'success');
    } catch (e) {
      if (mountedRef.current) pushToast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      actionBusyRef.current = false;
      if (mountedRef.current) setActionBusy(null);
    }
  };

  const handleExportUser = async (u: Pick<AdminUserRow, 'id' | 'username'>) => {
    if (actionBusyRef.current) return;
    actionBusyRef.current = true;
    setActionBusy('export');
    try {
      const res = await adminApi.userExport(u.id);
      const blob = new Blob([JSON.stringify(res.bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `user_bundle_${u.username}_${Date.now()}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      pushToast(`已导出 ${u.username} 的全量数据`, 'success');
    } catch (e) {
      if (mountedRef.current) pushToast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      actionBusyRef.current = false;
      if (mountedRef.current) setActionBusy(null);
    }
  };

  const handleDeleteSelected = async () => {
    if (actionBusyRef.current) return;
    const ids = Array.from(selectedIds);
    if (!ids.length) return;
    const visibleById = new Map(users.map((u) => [u.id, u.username]));
    const targetNames = ids.map((id) => visibleById.get(id) || id.slice(0, 8));
    const namesPreview =
      targetNames.length > 10
        ? `${targetNames.slice(0, 10).join(', ')} 等共 ${targetNames.length} 人`
        : targetNames.join(', ');
    const ok = await confirm({
      title: '批量删除用户',
      message: `确定永久删除选中的 ${ids.length} 个用户（${namesPreview}）及其所有题库、历史记录与备份吗？不可撤销！`,
      danger: true,
    });
    if (!ok || !mountedRef.current || actionBusyRef.current) return;
    actionBusyRef.current = true;
    setActionBusy('delete');
    try {
      const res = await adminApi.deleteUsers(ids);
      if (!mountedRef.current) return;
      pushToast(`已删除 ${res.deletedCount} 名用户`, 'info');
      setSelectedIds(new Set());
      await loadUsers(1, search, { clearSelection: true });
    } catch (e) {
      if (mountedRef.current) pushToast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      actionBusyRef.current = false;
      if (mountedRef.current) setActionBusy(null);
    }
  };

  const openDossier = async (uid: string) => {
    const seq = ++dossierSeqRef.current;
    setCopiedUid(false);
    try {
      const res = await adminApi.userDossier(uid);
      if (!mountedRef.current || seq !== dossierSeqRef.current) return;
      setDossier(res);
    } catch (e) {
      if (!mountedRef.current || seq !== dossierSeqRef.current) return;
      pushToast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const toggleSelect = (uid: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(uid);
      else next.delete(uid);
      return next;
    });
  };

  const anyBusy = actionBusy !== null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-ink">
            用户资产与 360° 档案
          </h1>
          <p className="text-xs text-ink-muted mt-0.5">
            共 {meta.total} 名注册用户 / 支持 360° 档案透视、全量导出、重置密码与批量清理
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {selectedIds.size > 0 && (
            <Button
              size="sm"
              variant="danger"
              loading={actionBusy === 'delete'}
              disabled={anyBusy}
              onClick={() => void handleDeleteSelected()}
            >
              <Trash2 className="w-3.5 h-3.5" />
              删除选中 ({selectedIds.size})
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={() => void loadUsers(meta.page, search)}
            loading={loading}
          >
            <RefreshCw className="w-3.5 h-3.5" />
            刷新
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={anyBusy}
            onClick={() => setCreateOpen(true)}
          >
            <Plus className="w-3.5 h-3.5" />
            新增用户
          </Button>
        </div>
      </div>

      {/* Filter & Sort Toolbar */}
      <Card padding="sm" className="space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setSelectedIds(new Set());
              }}
              placeholder="按用户名搜索…"
              className="w-full h-9 pl-9 pr-3 rounded-xl bg-canvas border border-line text-sm text-ink outline-none focus:border-accent"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { k: 'all', label: '全部' },
                  { k: 'with_bank', label: '已建题库' },
                  { k: 'has_issues', label: '有冲突/异常' },
                  { k: 'admin', label: '管理员' },
                ] as Array<{ k: UserFilterMode; label: string }>
              ).map((f) => (
                <button
                  key={f.k}
                  type="button"
                  onClick={() => setFilterMode(f.k)}
                  className={`px-2.5 py-1 rounded-full text-xs font-medium border transition-all cursor-pointer ${
                    filterMode === f.k
                      ? 'border-accent bg-accent text-accent-fg'
                      : 'border-line bg-canvas/70 text-ink-muted hover:text-ink'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <CustomSelect
              size="sm"
              align="right"
              ariaLabel="排序方式"
              value={sortMode}
              onChange={(v) => setSortMode(v as UserSortMode)}
              options={[
                { value: 'default', label: '默认顺序' },
                { value: 'questions_desc', label: '题量最多' },
                { value: 'sync_desc', label: '同步最活跃' },
                { value: 'issues_desc', label: '异常数优先' },
              ]}
            />
          </div>
        </div>
      </Card>

      {/* Desktop Data Table */}
      <Card padding="none" className="hidden md:block overflow-hidden">
        <div className="overflow-x-auto custom-scroll">
          <table className="w-full min-w-[740px] text-left text-xs">
            <thead className="bg-surface-muted/60 border-b border-line text-ink-muted">
              <tr>
                <th className="p-3.5 w-10">
                  <input
                    type="checkbox"
                    disabled={anyBusy}
                    checked={
                      selectableDisplayed.length > 0 &&
                      selectableDisplayed.every((u) => selectedIds.has(u.id))
                    }
                    onChange={(e) => {
                      if (e.target.checked) {
                        setSelectedIds(new Set(selectableDisplayed.map((u) => u.id)));
                      } else {
                        setSelectedIds(new Set());
                      }
                    }}
                    className="accent-[var(--accent)]"
                  />
                </th>
                <th className="p-3.5 whitespace-nowrap font-medium">用户</th>
                <th className="p-3.5 whitespace-nowrap font-medium">有效题量</th>
                <th className="p-3.5 whitespace-nowrap font-medium">同步次数</th>
                <th className="p-3.5 whitespace-nowrap font-medium">冲突 / 错误</th>
                <th className="p-3.5 whitespace-nowrap font-medium">最近 IP</th>
                <th className="p-3.5 whitespace-nowrap font-medium">最近活跃</th>
                <th className="p-3.5 text-right whitespace-nowrap font-medium">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {displayedUsers.map((u) => {
                const hasIssue = u.conflict_count > 0 || u.error_count > 0;
                return (
                  <tr key={u.id} className="hover:bg-surface-muted/35 transition-colors">
                    <td className="p-3.5">
                      {!u.is_admin && (
                        <input
                          type="checkbox"
                          disabled={anyBusy}
                          checked={selectedIds.has(u.id)}
                          onChange={(e) => toggleSelect(u.id, e.target.checked)}
                          className="accent-[var(--accent)]"
                        />
                      )}
                    </td>
                    <td className="p-3.5 whitespace-nowrap">
                      <div className="flex items-center gap-2.5">
                        <span
                          className={`w-7 h-7 rounded-lg font-semibold text-xs inline-flex items-center justify-center flex-shrink-0 ${
                            u.is_admin
                              ? 'bg-accent text-accent-fg'
                              : 'bg-accent-soft text-accent'
                          }`}
                        >
                          {(u.username?.[0] || '?').toUpperCase()}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-ink">{u.username}</span>
                          {u.is_admin && (
                            <Badge tone="accent" className="text-[10px]">
                              <span className="inline-flex items-center gap-0.5">
                                <Shield className="w-2.5 h-2.5" />
                                Admin
                              </span>
                            </Badge>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="p-3.5 tabular-nums whitespace-nowrap">
                      <span className={u.question_count > 0 ? 'font-semibold text-ink' : 'text-ink-muted'}>
                        {u.question_count}
                      </span>
                    </td>
                    <td className="p-3.5 tabular-nums whitespace-nowrap text-ink">{u.sync_count}</td>
                    <td className="p-3.5 tabular-nums whitespace-nowrap">
                      {hasIssue ? (
                        <Badge tone="warning">
                          {u.conflict_count} / {u.error_count}
                        </Badge>
                      ) : (
                        <span className="text-ink-muted">0 / 0</span>
                      )}
                    </td>
                    <td className="p-3.5 font-mono text-ink-muted whitespace-nowrap">{u.last_ip}</td>
                    <td className="p-3.5 text-ink-muted whitespace-nowrap tabular-nums">{u.last_active_at}</td>
                    <td className="p-3.5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <Button size="sm" variant="ghost" onClick={() => void openDossier(u.id)} title="360° 档案">
                          <Eye className="w-3.5 h-3.5" />
                        </Button>
                        {onInspectBank && (
                          <Button size="sm" variant="ghost" onClick={() => onInspectBank(u.id)} title="编辑题库">
                            <BookOpen className="w-3.5 h-3.5" />
                            <span>题库</span>
                          </Button>
                        )}
                        {!u.is_admin && (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={anyBusy}
                            onClick={() => void handleResetPw(u)}
                            title="重置密码"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={anyBusy}
                          onClick={() => void handleExportUser(u)}
                          title="导出数据"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {!loading && displayedUsers.length === 0 && (
                <tr>
                  <td colSpan={8} className="p-10 text-center text-xs text-ink-muted">
                    <Users className="w-7 h-7 mx-auto mb-2 opacity-40" />
                    未找到匹配用户
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Mobile Clean Card View */}
      <div className="md:hidden space-y-2.5">
        {displayedUsers.map((u) => (
          <Card key={u.id} padding="sm" className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                {!u.is_admin && (
                  <input
                    type="checkbox"
                    disabled={anyBusy}
                    checked={selectedIds.has(u.id)}
                    onChange={(e) => toggleSelect(u.id, e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                )}
                <span className="w-8 h-8 rounded-lg bg-accent-soft text-accent font-semibold text-xs inline-flex items-center justify-center flex-shrink-0">
                  {(u.username?.[0] || '?').toUpperCase()}
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-semibold text-ink truncate">{u.username}</span>
                    {u.is_admin && <Badge tone="accent">Admin</Badge>}
                  </div>
                  <div className="text-[11px] text-ink-muted font-mono truncate">
                    {u.last_ip} / {u.last_active_at}
                  </div>
                </div>
              </div>
              <Badge tone="neutral">{u.question_count} 题</Badge>
            </div>

            <div className="flex items-center justify-between gap-2 pt-2 border-t border-line text-xs">
              <span className="text-ink-muted tabular-nums">
                同步 {u.sync_count} 次 / 异常 {u.conflict_count + u.error_count}
              </span>
              <div className="flex items-center gap-1">
                <Button size="sm" variant="ghost" onClick={() => void openDossier(u.id)}>
                  <Eye className="w-3.5 h-3.5" />
                </Button>
                {onInspectBank && (
                  <Button size="sm" variant="ghost" onClick={() => onInspectBank(u.id)}>
                    <BookOpen className="w-3.5 h-3.5" />
                  </Button>
                )}
                {!u.is_admin && (
                  <Button size="sm" variant="ghost" disabled={anyBusy} onClick={() => void handleResetPw(u)}>
                    <KeyRound className="w-3.5 h-3.5" />
                  </Button>
                )}
                <Button size="sm" variant="ghost" disabled={anyBusy} onClick={() => void handleExportUser(u)}>
                  <Download className="w-3.5 h-3.5" />
                </Button>
              </div>
            </div>
          </Card>
        ))}
        {!loading && displayedUsers.length === 0 && (
          <Card className="p-8 text-center text-xs text-ink-muted">未找到匹配用户</Card>
        )}
      </div>

      {meta.pages > 1 && (
        <div className="flex items-center justify-between text-xs text-ink-muted">
          <span className="tabular-nums">
            第 {meta.page} / {meta.pages} 页（共 {meta.total} 人）
          </span>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={meta.page <= 1 || anyBusy}
              onClick={() => void loadUsers(meta.page - 1, search, { clearSelection: true })}
            >
              上一页
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={meta.page >= meta.pages || anyBusy}
              onClick={() => void loadUsers(meta.page + 1, search, { clearSelection: true })}
            >
              下一页
            </Button>
          </div>
        </div>
      )}

      {/* Create User Modal */}
      <Modal
        open={createOpen}
        onClose={() => {
          if (!anyBusy) setCreateOpen(false);
        }}
        title="创建新用户账号"
        size="sm"
      >
        <form onSubmit={handleCreateUser} className="space-y-3">
          <AuthFloatingField
            label="用户名（2-32 位）"
            value={newUser}
            onChange={setNewUser}
            autoComplete="off"
          />
          <AuthFloatingField
            label="初始密码（至少 6 位）"
            value={newPw}
            type="password"
            onChange={setNewPw}
            showPasswordToggle
            passwordVisible={showNewPw}
            onTogglePasswordVisible={() => setShowNewPw((v) => !v)}
            togglePasswordLabel="切换密码显示"
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={anyBusy}
              onClick={() => setCreateOpen(false)}
            >
              取消
            </Button>
            <Button type="submit" size="sm" variant="primary" loading={actionBusy === 'create'} disabled={anyBusy}>
              确认创建
            </Button>
          </div>
        </form>
      </Modal>

      {/* Rich 360 Dossier Modal */}
      <Modal
        open={Boolean(dossier)}
        onClose={() => {
          dossierSeqRef.current += 1;
          setDossier(null);
        }}
        title={dossier ? `360° 用户档案 - ${dossier.user.username}` : ''}
        subtitle={
          dossier && (
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(dossier.user.id);
                setCopiedUid(true);
                setTimeout(() => setCopiedUid(false), 1500);
              }}
              className="inline-flex items-center gap-1 font-mono text-[11px] text-ink-muted hover:text-ink cursor-pointer"
            >
              <span>ID: {dossier.user.id}</span>
              {copiedUid ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
            </button>
          )
        }
        size="lg"
      >
        {dossier && (
          <div className="space-y-4 text-xs">
            {/* Quick Action Strip */}
            <div className="flex flex-wrap items-center gap-2 pb-3 border-b border-line">
              {onInspectBank && (
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => {
                    const targetId = dossier.user.id;
                    setDossier(null);
                    onInspectBank(targetId);
                  }}
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  编辑该用户题库
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={anyBusy}
                onClick={() =>
                  void handleExportUser({ id: dossier.user.id, username: dossier.user.username })
                }
              >
                <Download className="w-3.5 h-3.5" />
                导出全量 JSON
              </Button>
              {!dossier.user.is_admin && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={anyBusy}
                  onClick={() =>
                    void handleResetPw({ id: dossier.user.id, username: dossier.user.username })
                  }
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  重置密码
                </Button>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="p-3 rounded-xl bg-canvas border border-line">
                <div className="text-ink-muted">总题 / 回收站</div>
                <div className="text-base font-semibold text-ink tabular-nums mt-1">
                  {dossier.studyStats.totalQuestions} / {dossier.studyStats.trashCount}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-canvas border border-line">
                <div className="text-ink-muted">作答 / 正确率</div>
                <div className="text-base font-semibold text-ink tabular-nums mt-1">
                  {dossier.studyStats.answeredCount} / {dossier.studyStats.accuracyPercent}%
                </div>
              </div>
              <div className="p-3 rounded-xl bg-canvas border border-line">
                <div className="text-ink-muted">待复习 / 收藏</div>
                <div className="text-base font-semibold text-ink tabular-nums mt-1">
                  {dossier.studyStats.sm2DueCount} / {dossier.studyStats.favoritesCount}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-canvas border border-line">
                <div className="text-ink-muted">活跃天数</div>
                <div className="text-base font-semibold text-ink tabular-nums mt-1">
                  {dossier.studyStats.uniqueDays} 天
                </div>
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-canvas border border-line space-y-2">
              <div className="font-semibold text-ink">网络与设备指纹</div>
              <div className="flex flex-wrap gap-1.5">
                {dossier.network.uniqueIps.map((ip) => (
                  <span key={ip} className="px-2 py-0.5 rounded-md bg-surface border border-line font-mono text-[11px] text-ink-muted">
                    {ip}
                  </span>
                ))}
              </div>
              <div className="text-ink-muted break-all text-[11px]">
                设备：{dossier.network.uniqueDevices.join(' | ') || '—'}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="font-semibold text-ink">最近同步记录 ({dossier.recentLogs.length})</div>
              <div className="max-h-48 overflow-y-auto custom-scroll border border-line rounded-xl divide-y divide-line">
                {dossier.recentLogs.map((l) => (
                  <div key={l.id} className="px-3 py-2 flex items-center justify-between">
                    <span className="font-mono text-ink-muted">{l.created_at}</span>
                    <Badge tone={l.status === 'success' ? 'success' : 'warning'}>{l.status}</Badge>
                  </div>
                ))}
                {dossier.recentLogs.length === 0 && (
                  <div className="py-6 text-center text-ink-muted">暂无同步记录</div>
                )}
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
