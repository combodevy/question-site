import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Bookmark,
  CalendarDays,
  Flame,
  FolderPlus,
  History,
  Layers,
  Play,
  RotateCcw,
  Sparkles,
  Target,
  Upload,
} from 'lucide-react';
import type { LiveStudySnapshot, StudyStats } from '@/sync/hooks';
import {
  clearUnfinishedQuizSnapshot,
  readUnfinishedQuizSnapshot,
  useQuizStore,
  type UnfinishedQuizSnapshot,
} from '@/store/useQuizStore';
import { useAuthStore } from '@/store/useAuthStore';
import { useUiStore } from '@/store/useUiStore';
import { useBi } from '@/i18n/useBi';
import { localDayKey } from '@/lib/text';
import { readSelectMemory, writeSelectMemory } from '@/lib/selectMemory';
import { samplePracticeQuestions } from '@/lib/sampler';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { CustomSelect } from '@/components/ui/CustomSelect';
import { RollingNumber } from '@/components/ui/RollingNumber';
import { Modal } from '@/components/ui/Modal';
import type { NavTab } from '@/components/layout/ShellLayout';

interface DashboardViewProps {
  data: LiveStudySnapshot;
  stats: StudyStats;
  onNavigate: (tab: NavTab) => void;
  onOpenImport: () => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  data,
  stats,
  onNavigate,
  onOpenImport,
}) => {
  const { bi } = useBi();
  const user = useAuthStore((s) => s.user);
  const { dailyGoal, defaultLimit, pushToast } = useUiStore();
  const { startSession, resumeFromSnapshot } = useQuizStore();

  const [unfinishedSnap, setUnfinishedSnap] = useState<UnfinishedQuizSnapshot | null>(null);
  const [resumeDismissed, setResumeDismissed] = useState(false);

  const subMemKey = `dashboard_practice_subject_${user?.id || 'anon'}`;
  const subjectNames = useMemo(() => stats.subjectTree.map((s) => s.sub), [stats.subjectTree]);
  const [selectedSub, setSelectedSub] = useState<string>(() => readSelectMemory(subMemKey, 'all'));

  useEffect(() => {
    setSelectedSub(readSelectMemory(subMemKey, 'all'));
  }, [subMemKey]);

  // If the remembered subject no longer exists in the current account/bank, reset cleanly to 'all'
  const effectiveSub =
    selectedSub === 'all' || subjectNames.includes(selectedSub) ? selectedSub : 'all';

  useEffect(() => {
    if (selectedSub !== 'all' && subjectNames.length > 0 && !subjectNames.includes(selectedSub)) {
      setSelectedSub('all');
    }
  }, [selectedSub, subjectNames]);

  const scopedQuestions = useMemo(
    () =>
      effectiveSub === 'all'
        ? data.questions
        : data.questions.filter((q) => q.sub === effectiveSub),
    [data.questions, effectiveSub],
  );

  const scopedDueQuestions = useMemo(() => {
    const byId = new Map(scopedQuestions.map((q) => [q.id, q]));
    const ordered: typeof data.questions = [];
    for (const qid of stats.dueQuestionIds) {
      const q = byId.get(qid);
      if (q) ordered.push(q);
    }
    return ordered;
  }, [scopedQuestions, stats.dueQuestionIds]);

  const scopedMistakeQuestions = useMemo(
    () => scopedQuestions.filter((q) => stats.visibleMistakeIds.has(q.id)),
    [scopedQuestions, stats.visibleMistakeIds],
  );

  const targetPracticeCount = useMemo(() => {
    if (!scopedQuestions.length) return 0;
    const rawLimit = defaultLimit === 'all' ? scopedQuestions.length : Math.max(1, Number(defaultLimit) || 20);
    return Math.min(scopedQuestions.length, rawLimit);
  }, [scopedQuestions.length, defaultLimit]);

  useEffect(() => {
    setUnfinishedSnap(null);
    setResumeDismissed(false);
  }, [user?.id]);

  useEffect(() => {
    if (resumeDismissed || data.loading || data.questions.length === 0) return;
    const snap = readUnfinishedQuizSnapshot(user?.id);
    if (!snap) return;
    const activeIds = new Set(data.questions.map((q) => q.id));
    const validCount = snap.questionIds.filter((id) => activeIds.has(id)).length;
    if (validCount === 0) {
      clearUnfinishedQuizSnapshot(user?.id);
      return;
    }
    setUnfinishedSnap(snap);
  }, [user?.id, data.loading, data.questions, resumeDismissed]);

  const handleDismissUnfinished = () => {
    clearUnfinishedQuizSnapshot(user?.id);
    setUnfinishedSnap(null);
    setResumeDismissed(true);
  };

  const handleResumeUnfinished = () => {
    if (!unfinishedSnap) return;
    const ok = resumeFromSnapshot(unfinishedSnap, data.questions);
    setUnfinishedSnap(null);
    setResumeDismissed(true);
    if (!ok) {
      pushToast(bi('原题库题目已变动，无法恢复该场练习', 'Original questions no longer available'), 'warning');
    }
  };

  const last7Days = useMemo(() => {
    const activeIds = new Set(data.questions.map((q) => q.id));
    const map = new Map<string, { total: number; correct: number }>();
    for (const h of data.history) {
      if (!activeIds.has(h.id)) continue;
      const k = localDayKey(h.t);
      const b = map.get(k) || { total: 0, correct: 0 };
      b.total++;
      if (h.r) b.correct++;
      map.set(k, b);
    }
    const out: Array<{ label: string; total: number; correct: number }> = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const key = localDayKey(d);
      const val = map.get(key) || { total: 0, correct: 0 };
      out.push({
        label: `${d.getMonth() + 1}/${d.getDate()}`,
        total: val.total,
        correct: val.correct,
      });
    }
    return out;
  }, [data.history, data.questions]);

  const maxDayTotal = Math.max(1, ...last7Days.map((d) => d.total));

  const launchDueReview = () => {
    if (!scopedDueQuestions.length) return;
    startSession({
      mode: 'review',
      questions: scopedDueQuestions,
      title:
        effectiveSub === 'all'
          ? bi('到期复习', 'Due Review')
          : `${effectiveSub} - ${bi('复习', 'Review')}`,
    });
  };

  const launchRandom = (sub?: string) => {
    const targetSub = sub ?? (effectiveSub === 'all' ? undefined : effectiveSub);
    const pool = targetSub ? data.questions.filter((q) => q.sub === targetSub) : data.questions;
    if (!pool.length) return;
    const maxCount =
      defaultLimit === 'all' ? pool.length : Math.max(1, Number(defaultLimit) || 20);
    const picked = samplePracticeQuestions(pool, data.history, maxCount);
    if (!picked.length) return;
    startSession({
      mode: 'random',
      questions: picked,
      title: targetSub ? targetSub : bi('综合练习', 'Practice'),
    });
  };

  const launchMistakes = () => {
    if (!scopedMistakeQuestions.length) return;
    startSession({
      mode: 'mistakes',
      questions: scopedMistakeQuestions,
      title:
        effectiveSub === 'all'
          ? bi('错题练习', 'Mistakes Practice')
          : `${effectiveSub} - ${bi('错题', 'Mistakes')}`,
    });
  };

  const launchStarred = () => {
    const pool = data.questions.filter((q) => stats.starredIds.has(q.id));
    if (!pool.length) return;
    startSession({ mode: 'starred', questions: pool, title: bi('收藏练习', 'Starred Practice') });
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-ink">
            {bi('学习概览', 'Study Overview')}
          </h1>
          {data.bankName && (
            <p className="text-xs sm:text-sm text-ink-muted mt-0.5">
              {bi(`当前题库：${data.bankName}`, `Active bank: ${data.bankName}`)}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={onOpenImport}>
            <Upload className="w-3.5 h-3.5" />
            {bi('导入题库', 'Import')}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => onNavigate('setup')}>
            <Play className="w-3.5 h-3.5" />
            {bi('自选组卷', 'Custom Session')}
          </Button>
        </div>
      </div>

      {/* Focus Hero */}
      {stats.totalQuestions === 0 ? (
        <Card padding="lg" className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <h2 className="text-lg font-semibold text-ink">
            {bi('导入题库开始练习', 'Import a question bank to get started')}
          </h2>
          <div className="flex flex-wrap items-center gap-2.5 flex-shrink-0">
            <Button variant="primary" size="lg" onClick={onOpenImport}>
              <FolderPlus className="w-4 h-4" />
              {bi('导入题库', 'Import Bank')}
            </Button>
            <Button variant="outline" size="lg" onClick={() => onNavigate('english')}>
              {bi('英语真题', 'English Papers')}
            </Button>
          </div>
        </Card>
      ) : (
        <Card padding="lg" className="border-accent/25">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1.5 min-w-0">
              {stats.streakDays > 0 && (
                <div className="flex items-center gap-2">
                  <Badge tone="warning">
                    <Flame className="w-3 h-3" />
                    {bi(`连续 ${stats.streakDays} 天`, `${stats.streakDays}d streak`)}
                  </Badge>
                </div>
              )}

              {scopedDueQuestions.length > 0 ? (
                <h2 className="text-xl sm:text-2xl font-semibold text-ink tabular-nums">
                  {bi(`今日待复习 ${scopedDueQuestions.length} 题`, `${scopedDueQuestions.length} due for review`)}
                </h2>
              ) : (
                <h2 className="text-xl sm:text-2xl font-semibold text-ink">
                  {bi('今日到期复习已完成', 'Scheduled reviews completed')}
                </h2>
              )}
              <p className="text-xs sm:text-sm text-ink-muted tabular-nums">
                {bi(`当前范围共 ${scopedQuestions.length} 题`, `${scopedQuestions.length} questions available`)}
              </p>
            </div>

            <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5 flex-shrink-0">
              {subjectNames.length > 0 && (
                <div className="w-full sm:w-60">
                  <CustomSelect
                    fullWidth
                    ariaLabel={bi('选择练习科目', 'Select Practice Subject')}
                    testId="dashboard-subject-select"
                    value={effectiveSub}
                    onChange={(val) => {
                      setSelectedSub(val);
                      writeSelectMemory(subMemKey, val);
                    }}
                    triggerClassName="h-11 rounded-xl bg-canvas"
                    options={[
                      { value: 'all', label: bi('全部科目', 'All Subjects') },
                      ...stats.subjectTree.map((s) => ({
                        value: s.sub,
                        label: s.sub,
                      })),
                    ]}
                  />
                </div>
              )}

              {scopedDueQuestions.length > 0 ? (
                <>
                  <Button variant="primary" size="lg" onClick={launchDueReview}>
                    <Sparkles className="w-4 h-4" />
                    {bi(`开始复习 (${scopedDueQuestions.length})`, `Review (${scopedDueQuestions.length})`)}
                  </Button>
                  <Button
                    variant="outline"
                    size="lg"
                    disabled={targetPracticeCount === 0}
                    onClick={() => launchRandom()}
                  >
                    <Play className="w-4 h-4" />
                    {bi(`开始练习 (${targetPracticeCount} 题)`, `Practice (${targetPracticeCount})`)}
                  </Button>
                </>
              ) : (
                <Button
                  variant="primary"
                  size="lg"
                  disabled={targetPracticeCount === 0}
                  onClick={() => launchRandom()}
                >
                  <Play className="w-4 h-4" />
                  {bi(`开始练习 (${targetPracticeCount} 题)`, `Practice (${targetPracticeCount})`)}
                </Button>
              )}

              {scopedMistakeQuestions.length > 0 && (
                <Button variant="outline" size="lg" onClick={launchMistakes}>
                  {bi(`错题练习 (${scopedMistakeQuestions.length})`, `Mistakes (${scopedMistakeQuestions.length})`)}
                </Button>
              )}
            </div>
          </div>
        </Card>
      )}

      {/* 4 Crisp Metrics */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <Card
          padding="sm"
          role="button"
          tabIndex={0}
          data-testid="dashboard-total-bank-card"
          onClick={() => onNavigate('library')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onNavigate('library');
            }
          }}
          className="anim-stagger card-hover cursor-pointer hover:border-accent/50 group focus:outline-none focus:ring-2 focus:ring-accent/40"
          style={{ '--stagger-i': 0 } as React.CSSProperties}
        >
          <div className="flex items-center justify-between text-xs text-ink-muted">
            <span>{bi('总题量', 'Total Bank')}</span>
            <Layers className="w-3.5 h-3.5 group-hover:text-accent transition-colors" />
          </div>
          <div className="text-2xl font-semibold text-ink tabular-nums mt-2">
            <RollingNumber value={stats.totalQuestions} />
          </div>
          <div className="flex items-center justify-between text-[11px] text-ink-muted mt-1">
            <span>{bi(`${stats.subjectTree.length} 个科目`, `${stats.subjectTree.length} subjects`)}</span>
            <span className="inline-flex items-center gap-0.5 text-accent font-medium opacity-80 group-hover:opacity-100">
              {bi('题库', 'Library')}
              <ArrowRight className="w-3 h-3 transition-transform group-hover:translate-x-0.5" />
            </span>
          </div>
        </Card>

        <Card padding="sm" className="anim-stagger card-hover" style={{ '--stagger-i': 1 } as React.CSSProperties}>
          <div className="flex items-center justify-between text-xs text-ink-muted">
            <span>{bi('今日已刷', 'Today Answered')}</span>
            <Target className="w-3.5 h-3.5 text-accent" />
          </div>
          {(() => {
            const todayTotal = stats.todayAttempts + stats.todayEnglishAttempts;
            const hasGoal = dailyGoal > 0;
            return (
              <>
                <div className="flex items-baseline justify-between gap-2 mt-2">
                  <div className="text-2xl font-semibold text-ink tabular-nums inline-flex items-baseline">
                    <RollingNumber value={todayTotal} />
                    {hasGoal && (
                      <span className="text-xs font-normal text-ink-muted ml-1">
                        / <RollingNumber value={dailyGoal} />
                      </span>
                    )}
                  </div>
                  {hasGoal && todayTotal >= dailyGoal && (
                    <Badge tone="success">{bi('已达标', 'Goal Met')}</Badge>
                  )}
                </div>
                {hasGoal && (
                  <div className="mt-2 h-1.5 w-full rounded-full bg-surface-muted overflow-hidden">
                    <div
                      className="h-full rounded-full bg-accent transition-all duration-500 ease-out"
                      style={{ width: `${Math.min(100, Math.round((todayTotal / dailyGoal) * 100))}%` }}
                    />
                  </div>
                )}
                <div className="text-[11px] text-ink-muted mt-1 tabular-nums">
                  {stats.todayEnglishAttempts > 0
                    ? bi(
                        `题库 ${stats.todayAttempts} 题，真题 ${stats.todayEnglishAttempts} 题`,
                        `Bank ${stats.todayAttempts}, English ${stats.todayEnglishAttempts}`,
                      )
                    : stats.todayAttempts > 0
                      ? bi(
                          `正确 ${Math.round((stats.todayCorrect / stats.todayAttempts) * 100)}%（含真题交卷）`,
                          `${Math.round((stats.todayCorrect / stats.todayAttempts) * 100)}% accurate`,
                        )
                      : bi('含题库与真题交卷', 'Includes Bank & English exams')}
                </div>
              </>
            );
          })()}
        </Card>

        <Card padding="sm" className="anim-stagger card-hover" style={{ '--stagger-i': 2 } as React.CSSProperties}>
          <div className="flex items-center justify-between text-xs text-ink-muted">
            <span>{bi('累计正确率', 'Overall Accuracy')}</span>
            <Sparkles className="w-3.5 h-3.5 text-emerald-500" />
          </div>
          <div className="text-2xl font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums mt-2">
            <RollingNumber value={stats.accuracyPercent} suffix="%" />
          </div>
          <div className="text-[11px] text-ink-muted mt-1 tabular-nums">
            {bi(`总作答 ${stats.totalAttempts} 次`, `${stats.totalAttempts} total attempts`)}
          </div>
        </Card>

        <Card padding="sm" className="flex flex-col justify-between anim-stagger card-hover" style={{ '--stagger-i': 3 } as React.CSSProperties}>
          <div className="flex items-center justify-between text-xs text-ink-muted">
            <span>{bi('错题与收藏', 'Mistakes & Stars')}</span>
            <Bookmark className="w-3.5 h-3.5 text-amber-500" />
          </div>
          <div className="flex items-baseline gap-3 mt-2 tabular-nums">
            <span className="text-2xl font-semibold text-red-600 dark:text-red-400">
              <RollingNumber value={stats.visibleMistakeIds.size} />
            </span>
            <span className="text-sm text-ink-muted">/</span>
            <span className="text-lg font-semibold text-amber-600 dark:text-amber-400">
              <RollingNumber value={stats.starredIds.size} />
            </span>
          </div>
          <div className="flex items-center gap-2 mt-1">
            {stats.starredIds.size > 0 && (
              <button
                type="button"
                onClick={launchStarred}
                className="text-[11px] text-accent hover:underline font-medium"
              >
                {bi('练收藏 →', 'Practice stars →')}
              </button>
            )}
          </div>
        </Card>
      </div>

      {/* Bottom 2-column: 7-day trend & Subjects */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <Card className="lg:col-span-5">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2.5">
              <span className="w-7 h-7 rounded-lg bg-accent-soft text-accent inline-flex items-center justify-center">
                <CalendarDays className="w-3.5 h-3.5" />
              </span>
              <h3 className="text-sm font-semibold text-ink">{bi('近 7 日练习节律', 'Last 7 Days')}</h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('analytics')}
              className="text-xs font-medium text-accent hover:underline inline-flex items-center gap-0.5"
            >
              {bi('深度分析', 'Details')}
              <ArrowRight className="w-3 h-3" />
            </button>
          </div>

          <div className="grid grid-cols-7 gap-2 items-end h-36 pt-2">
            {last7Days.map((day) => {
              const totalH = Math.round((day.total / maxDayTotal) * 100);
              const okH = day.total > 0 ? Math.round((day.correct / day.total) * totalH) : 0;
              return (
                <div key={day.label} className="flex flex-col items-center gap-1.5 h-full justify-end">
                  <span className="text-[10px] text-ink-muted tabular-nums">
                    {day.total > 0 ? day.total : ''}
                  </span>
                  <div className="w-full max-w-[28px] h-24 rounded-md bg-surface-muted flex items-end overflow-hidden relative">
                    <div
                      className="w-full bg-accent/25 rounded-t-sm transition-all duration-500 relative anim-bar-grow"
                      style={{ height: `${totalH}%` }}
                    >
                      <div
                        className="absolute bottom-0 inset-x-0 bg-accent rounded-t-sm transition-all duration-500"
                        style={{ height: totalH > 0 ? `${Math.round((okH / totalH) * 100)}%` : '0%' }}
                      />
                    </div>
                  </div>
                  <span className="text-[10px] text-ink-muted tabular-nums">{day.label}</span>
                </div>
              );
            })}
          </div>
        </Card>

        <Card className="lg:col-span-7">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2.5">
              <span className="w-7 h-7 rounded-lg bg-accent-soft text-accent inline-flex items-center justify-center">
                <BookOpen className="w-3.5 h-3.5" />
              </span>
              <h3 className="text-sm font-semibold text-ink">{bi('科目掌握度', 'Subjects')}</h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('library')}
              className="text-xs font-medium text-accent hover:underline inline-flex items-center gap-0.5"
            >
              {bi('管理题库', 'Library')}
              <ArrowRight className="w-3 h-3" />
            </button>
          </div>

          {stats.subjectTree.length === 0 ? (
            <div className="text-xs text-ink-muted py-8 text-center">
              {bi('暂无科目数据', 'No subjects yet')}
            </div>
          ) : (
            <div className="space-y-2.5 max-h-64 overflow-y-auto custom-scroll pr-1">
              {stats.subjectTree.map((s) => {
                const mastery = s.answered > 0 ? Math.round((s.correct / s.total) * 100) : 0;
                return (
                  <div
                    key={s.sub}
                    className="p-3 rounded-xl border border-line bg-canvas/60 card-hover flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-ink truncate">{s.sub}</span>
                        {s.due > 0 && (
                          <Badge tone="warning">
                            {bi(`${s.due} 到期`, `${s.due} due`)}
                          </Badge>
                        )}
                      </div>
                      <div className="flex items-center gap-3 mt-1.5">
                        <div className="flex-1 h-1.5 rounded-full bg-surface-muted overflow-hidden">
                          <div
                            className="h-full bg-accent rounded-full transition-all duration-500 ease-out"
                            style={{ width: `${mastery}%` }}
                          />
                        </div>
                        <span className="text-[11px] text-ink-muted tabular-nums flex-shrink-0">
                          {s.correct}/{s.total} {bi('题已掌握', 'mastered')}
                        </span>
                      </div>
                    </div>
                    <Button size="sm" variant="outline" onClick={() => launchRandom(s.sub)}>
                      {bi('练习', 'Practice')}
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      </div>

      {/* Unfinished Quiz Recovery Modal */}
      {(() => {
        if (!unfinishedSnap) return null;
        const activeIds = new Set(data.questions.map((q) => q.id));
        const validIds = unfinishedSnap.questionIds.filter((id) => activeIds.has(id));
        const answeredValid = validIds.filter((id) => unfinishedSnap.answers?.[id]?.answered).length;
        const pct = validIds.length > 0 ? Math.round((answeredValid / validIds.length) * 100) : 0;
        const whenStr = new Date(unfinishedSnap.savedAt || Date.now()).toLocaleString();

        return (
          <Modal
            open={true}
            onClose={handleDismissUnfinished}
            title={bi('发现未完成的练习进度', 'Resume Unfinished Session')}
            subtitle={bi(`保存于 ${whenStr}`, `Saved at ${whenStr}`)}
            size="sm"
            footer={
              <div className="flex items-center justify-end gap-2 w-full">
                <Button variant="ghost" size="sm" onClick={handleDismissUnfinished} data-testid="dismiss-unfinished-quiz">
                  {bi('放弃并关闭', 'Discard')}
                </Button>
                <Button variant="primary" size="sm" onClick={handleResumeUnfinished} data-testid="resume-unfinished-quiz">
                  <RotateCcw className="w-3.5 h-3.5" />
                  {bi('继续上次刷题', 'Resume Now')}
                </Button>
              </div>
            }
          >
            <div className="space-y-3" data-testid="unfinished-quiz-modal">
              <div className="p-3.5 rounded-xl bg-canvas border border-line space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-7 h-7 rounded-lg bg-accent-soft text-accent inline-flex items-center justify-center flex-shrink-0">
                      <History className="w-3.5 h-3.5" />
                    </span>
                    <span className="text-sm font-semibold text-ink truncate">
                      {unfinishedSnap.title || bi('自由练习', 'Practice Session')}
                    </span>
                  </div>
                  <Badge tone="accent">{pct}%</Badge>
                </div>

                <div className="h-2 w-full rounded-full bg-surface-muted overflow-hidden">
                  <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${pct}%` }} />
                </div>

                <div className="flex items-center justify-between text-xs text-ink-muted tabular-nums">
                  <span>{bi(`已作答 ${answeredValid} / ${validIds.length} 题`, `${answeredValid} / ${validIds.length} answered`)}</span>
                  <span>{bi(`剩余 ${Math.max(0, validIds.length - answeredValid)} 题`, `${Math.max(0, validIds.length - answeredValid)} left`)}</span>
                </div>
              </div>
            </div>
          </Modal>
        );
      })()}
    </div>
  );
};
