import React, { useEffect, useMemo, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { LocalQuestion } from '@/db';
import { useAuthStore } from '@/store/useAuthStore';
import { useQuizStore } from '@/store/useQuizStore';
import { useLiveStudyData, useStudyStats } from '@/sync/hooks';
import { getStoredToken, syncApi } from '@/lib/api';
import { naturalCompare } from '@/lib/text';
import { ShellLayout, type NavTab } from '@/components/layout/ShellLayout';
import { ToastHost } from '@/components/ui/ToastHost';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { AuthGate } from '@/features/auth/AuthGate';
import { DashboardView } from '@/features/dashboard/DashboardView';
import { PracticeSetupView } from '@/features/setup/PracticeSetupView';
import { QuizView } from '@/features/quiz/QuizView';
import { LibraryView } from '@/features/library/LibraryView';
import { QuestionEditorModal } from '@/features/library/QuestionEditorModal';
import { QuestionInsightDrawer } from '@/features/library/QuestionInsightDrawer';
import { ImportCenterModal } from '@/features/library/ImportCenterModal';
import { BankManagerModal } from '@/features/library/BankManagerModal';
import { PrintExportModal, type ExportScopePreset } from '@/features/library/PrintExportModal';
import type { QuestionStudyMeta } from '@/lib/exportBank';
import { AnalyticsView } from '@/features/analytics/AnalyticsView';
import { EnglishView } from '@/features/english/EnglishView';
import { ProfileView } from '@/features/profile/ProfileView';

const queryClient = new QueryClient();

const VALID_TABS: NavTab[] = ['dashboard', 'setup', 'library', 'analytics', 'english', 'profile'];

function readInitialTab(): NavTab {
  const hash = window.location.hash.replace(/^#\/?/, '') as NavTab;
  return VALID_TABS.includes(hash) ? hash : 'dashboard';
}

const AuthenticatedApp: React.FC = () => {
  const user = useAuthStore((s) => s.user);
  const data = useLiveStudyData();
  const stats = useStudyStats(data);
  const quizActive = useQuizStore((s) => s.active);
  const setQuizUserId = useQuizStore((s) => s.setUserId);

  useEffect(() => {
    setQuizUserId(user?.id || '');
  }, [user?.id, setQuizUserId]);

  const [activeTab, setActiveTab] = useState<NavTab>(readInitialTab);
  const [libJump, setLibJump] = useState<{ sub: string; chap: string; nonce: number } | null>(null);
  const [englishExamActive, setEnglishExamActive] = useState(false);

  // Shared modals & drawer state
  const [editorState, setEditorState] = useState<{
    open: boolean;
    question: LocalQuestion | null;
    presetSub?: string;
    presetChap?: string;
  }>({ open: false, question: null });
  const [inspectQ, setInspectQ] = useState<LocalQuestion | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [bankMgrOpen, setBankMgrOpen] = useState(false);
  const [exportState, setExportState] = useState<{
    open: boolean;
    preset: ExportScopePreset | null;
    selected?: LocalQuestion[];
    filtered?: LocalQuestion[];
  }>({ open: false, preset: null });

  const openExportStudio = (
    preset?: ExportScopePreset,
    ctx?: { selected?: LocalQuestion[]; filtered?: LocalQuestion[] },
  ) => {
    setExportState({
      open: true,
      preset: preset || null,
      selected: ctx?.selected,
      filtered: ctx?.filtered,
    });
  };

  const selectTab = (tab: NavTab) => {
    setInspectQ(null);
    setActiveTab(tab);
    window.history.replaceState(null, '', `#${tab}`);
  };

  useEffect(() => {
    const onHash = () => {
      setInspectQ(null);
      setActiveTab(readInitialTab());
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const chaptersBySubject = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const s of stats.subjectTree) {
      m.set(
        s.sub,
        s.chapters.map((c) => c.chap).sort(naturalCompare),
      );
    }
    return m;
  }, [stats.subjectTree]);

  const studyMetaMap = useMemo(() => {
    const m = new Map<string, QuestionStudyMeta>();
    for (const h of data.history) {
      const cur = m.get(h.id) || { wrongCount: 0, correctCount: 0, starred: false };
      if (h.r) cur.correctCount = (cur.correctCount || 0) + 1;
      else cur.wrongCount = (cur.wrongCount || 0) + 1;
      m.set(h.id, cur);
    }
    for (const qid of stats.starredIds) {
      const cur = m.get(qid) || { wrongCount: 0, correctCount: 0, starred: false };
      cur.starred = true;
      m.set(qid, cur);
    }
    return m;
  }, [data.history, stats.starredIds]);

  const anyModalOpen =
    editorState.open || Boolean(inspectQ) || importOpen || bankMgrOpen || exportState.open;

  return (
    <ShellLayout
      activeTab={activeTab}
      onSelectTab={selectTab}
      focusMode={quizActive}
      wideMode={!quizActive && activeTab === 'english' && englishExamActive}
      totalQuestions={stats.totalQuestions}
      dueCount={stats.dueCount}
      todayAttempts={stats.todayAttempts}
      todayEnglishAttempts={stats.todayEnglishAttempts}
      pendingWrongCount={stats.visibleMistakeIds.size}
    >
      {quizActive ? (
        <div className="anim-page-in">
          <QuizView
            data={data}
            anyModalOpen={anyModalOpen}
            onEditQuestion={(q) => setEditorState({ open: true, question: q })}
            onInspectQuestion={(q) => setInspectQ(q)}
          />
        </div>
      ) : (
        <div
          key={activeTab}
          className={`anim-page-in ${
            activeTab === 'english' && englishExamActive ? 'flex-1 min-h-0 flex flex-col' : ''
          }`}
        >
          {activeTab === 'dashboard' && (
            <DashboardView
              data={data}
              stats={stats}
              onNavigate={selectTab}
              onOpenImport={() => setImportOpen(true)}
            />
          )}
          {activeTab === 'setup' && (
            <PracticeSetupView
              data={data}
              stats={stats}
              onOpenImport={() => setImportOpen(true)}
            />
          )}
          {activeTab === 'library' && (
            <LibraryView
              data={data}
              stats={stats}
              jumpFilter={libJump}
              onConsumeJumpFilter={() => setLibJump(null)}
              onEditQuestion={(q, presetSub, presetChap) =>
                setEditorState({ open: true, question: q, presetSub, presetChap })
              }
              onInspectQuestion={(q) => setInspectQ(q)}
              onOpenImport={() => setImportOpen(true)}
              onOpenBankManager={() => setBankMgrOpen(true)}
              onOpenPrintExport={(preset, ctx) => openExportStudio(preset, ctx)}
            />
          )}
          {activeTab === 'analytics' && (
            <AnalyticsView
              data={data}
              stats={stats}
              onInspectQuestion={(q) => setInspectQ(q)}
            />
          )}
          {activeTab === 'english' && (
            <EnglishView data={data} onExamModeChange={setEnglishExamActive} />
          )}
          {activeTab === 'profile' && (
            <ProfileView
              data={data}
              stats={stats}
              onNavigate={selectTab}
              onOpenExport={(preset) => openExportStudio(preset)}
            />
          )}
        </div>
      )}

      <QuestionEditorModal
        open={editorState.open}
        question={editorState.question}
        defaultSub={editorState.presetSub}
        defaultChap={editorState.presetChap}
        existingSubjects={stats.subjectTree.map((s) => s.sub)}
        chaptersBySubject={chaptersBySubject}
        onClose={() => setEditorState({ open: false, question: null })}
      />

      <QuestionInsightDrawer
        question={inspectQ}
        history={data.history}
        onClose={() => setInspectQ(null)}
      />

      <ImportCenterModal
        open={importOpen}
        existingQuestions={data.questions}
        onClose={() => setImportOpen(false)}
      />

      <BankManagerModal
        open={bankMgrOpen}
        data={data}
        stats={stats}
        onJumpFilter={(sub, chap) => {
          setLibJump({ sub, chap: chap || 'all', nonce: Date.now() });
          selectTab('library');
        }}
        onCreateQuestionIn={(sub, chap) => {
          setEditorState({ open: true, question: null, presetSub: sub, presetChap: chap });
        }}
        onOpenExport={(preset) => {
          setBankMgrOpen(false);
          openExportStudio(preset);
        }}
        onClose={() => setBankMgrOpen(false)}
      />

      <PrintExportModal
        open={exportState.open}
        questions={data.questions}
        subjects={stats.subjectTree.map((s) => s.sub)}
        chaptersBySubject={chaptersBySubject}
        selectedQuestions={exportState.selected}
        filteredQuestions={exportState.filtered}
        mistakeIds={stats.visibleMistakeIds}
        starredIds={stats.starredIds}
        studyMetaMap={studyMetaMap}
        initialPreset={exportState.preset}
        onClose={() => setExportState((prev) => ({ ...prev, open: false }))}
      />
    </ShellLayout>
  );
};

class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: React.ErrorInfo) {
    if (!getStoredToken()) return;
    const scrub = (s: string) =>
      s
        .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
        .replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[JWT_REDACTED]');
    void syncApi.reportClientError(
      scrub(error.message || 'Render error'),
      scrub(`${error.stack || ''}\n${info.componentStack || ''}`),
      window.location.hash || '/',
    );
  }
  render() {
    if (this.state.error) {
      return (
        <div className="min-h-screen bg-canvas flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-surface border border-line rounded-2xl p-6 space-y-3 text-center">
            <h2 className="text-base font-semibold text-ink">页面渲染异常</h2>
            <p className="text-xs text-ink-muted">{this.state.error.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-xl bg-accent text-accent-fg text-xs font-medium"
            >
              刷新页面
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export const App: React.FC = () => {
  const { status, user, bootstrap } = useAuthStore();

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        {status === 'booting' ? (
          <div className="min-h-screen bg-canvas flex items-center justify-center text-xs text-ink-muted">
            正在载入在线刷题平台…
          </div>
        ) : status === 'authenticated' ? (
          <AuthenticatedApp key={user?.id || 'auth'} />
        ) : (
          <AuthGate />
        )}
        <ToastHost />
        <ConfirmDialog />
      </QueryClientProvider>
    </ErrorBoundary>
  );
};
