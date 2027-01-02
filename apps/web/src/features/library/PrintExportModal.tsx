import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ChevronDown,
  Copy,
  Check,
  Download,
  FileCode2,
  FileJson,
  FileText,
  Globe,
  Image as ImageIcon,
  Layers,
  Printer,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Table2,
  AlertCircle,
} from 'lucide-react';
import type { Question } from '@qs/shared';
import {
  buildClipboardExportText,
  executeBankExport,
  formatExportBytes,
  summarizeQuestionsMedia,
  type ExportAnswerMode,
  type ExportExecutionResult,
  type ExportFormat,
  type ExportImageMode,
  type ExportProgressInfo,
  type QuestionStudyMeta,
} from '@/lib/exportBank';
import { getPaletteSwatch } from '@/lib/themePalettes';
import { naturalCompare } from '@/lib/text';
import { useUiStore } from '@/store/useUiStore';
import { useBi } from '@/i18n/useBi';
import { Modal } from '@/components/ui/Modal';
import { CustomSelect } from '@/components/ui/CustomSelect';
import { Badge } from '@/components/ui/Badge';

export type ExportScopeKind = 'selected' | 'filtered' | 'all' | 'subject' | 'mistakes' | 'starred';

export interface ExportScopePreset {
  kind: ExportScopeKind;
  questions?: Question[];
  sub?: string;
  chap?: string;
  label?: string;
}

export interface PrintExportModalProps {
  open: boolean;
  questions: Question[];
  subjects: string[];
  chaptersBySubject?: Map<string, string[]>;
  selectedQuestions?: Question[];
  filteredQuestions?: Question[];
  mistakeIds?: Set<string>;
  starredIds?: Set<string>;
  studyMetaMap?: Map<string, QuestionStudyMeta>;
  initialPreset?: ExportScopePreset | null;
  isLabContext?: boolean;
  onClose: () => void;
}

const FORMAT_PREF_KEY = 'qs_export_preferred_format';

const VALID_FORMATS: ExportFormat[] = [
  'zip_bundle',
  'docx',
  'print_pdf',
  'html',
  'json',
  'markdown',
  'csv',
  'anki',
];

function readSavedFormat(): ExportFormat | null {
  try {
    const v = localStorage.getItem(FORMAT_PREF_KEY) as ExportFormat | null;
    return v && VALID_FORMATS.includes(v) ? v : null;
  } catch {
    return null;
  }
}

function savePreferredFormat(fmt: ExportFormat): void {
  try {
    localStorage.setItem(FORMAT_PREF_KEY, fmt);
  } catch {
    // ignore
  }
}

const FORMAT_SUPPORTS_END_ANSWER: Record<ExportFormat, boolean> = {
  zip_bundle: true,
  docx: true,
  print_pdf: true,
  html: true,
  json: false,
  markdown: true,
  csv: false,
  anki: false,
};

type MorphPhase = 'idle' | 'running' | 'done' | 'error';

export const PrintExportModal: React.FC<PrintExportModalProps> = ({
  open,
  questions,
  subjects,
  chaptersBySubject,
  selectedQuestions = [],
  filteredQuestions = [],
  mistakeIds,
  starredIds,
  studyMetaMap,
  initialPreset = null,
  isLabContext = false,
  onClose,
}) => {
  const { bi } = useBi();
  const { palette, pushToast } = useUiStore();

  const [scopeKind, setScopeKind] = useState<ExportScopeKind>('all');
  const [scopeSub, setScopeSub] = useState<string>('all');
  const [scopeChap, setScopeChap] = useState<string>('all');

  const [format, setFormat] = useState<ExportFormat>(() => readSavedFormat() || 'zip_bundle');
  const [answerMode, setAnswerMode] = useState<ExportAnswerMode>('inline');
  const [includeExplanations, setIncludeExplanations] = useState(true);
  const [imageMode, setImageMode] = useState<ExportImageMode>('include');

  // Collapsible advanced layout options
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [customTitle, setCustomTitle] = useState('');
  const [includePassages, setIncludePassages] = useState(true);
  const [groupBySubjectChapter, setGroupBySubjectChapter] = useState(true);
  const [includeExamHeader, setIncludeExamHeader] = useState(false);
  const [includeStudyMeta, setIncludeStudyMeta] = useState(false);
  const [shuffleQuestions, setShuffleQuestions] = useState(false);
  const [shuffleOptions, setShuffleOptions] = useState(false);

  // Morph animation & progress state
  const [morphPhase, setMorphPhase] = useState<MorphPhase>('idle');
  const [progress, setProgress] = useState<ExportProgressInfo>({
    phase: 'preparing',
    percent: 0,
    mediaDone: 0,
    mediaTotal: 0,
    label: '',
  });
  const [lastResult, setLastResult] = useState<ExportExecutionResult | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [copiedText, setCopiedText] = useState(false);
  const [fmtAnimSeq, setFmtAnimSeq] = useState(0);
  const [doneSeq, setDoneSeq] = useState(0);
  const exportRunIdRef = useRef(0);

  const effectiveSelected =
    initialPreset?.kind === 'selected' && initialPreset.questions?.length
      ? initialPreset.questions
      : selectedQuestions;

  const effectiveFiltered =
    initialPreset?.kind === 'filtered' && initialPreset.questions?.length
      ? initialPreset.questions
      : filteredQuestions;

  const mistakePool = useMemo(() => {
    if (!mistakeIds || mistakeIds.size === 0) return [];
    return questions.filter((q) => mistakeIds.has(q.id));
  }, [questions, mistakeIds]);

  const starredPool = useMemo(() => {
    if (!starredIds || starredIds.size === 0) return [];
    return questions.filter((q) => starredIds.has(q.id));
  }, [questions, starredIds]);

  // Synchronize initial scope whenever modal opens
  useEffect(() => {
    if (!open) return;
    exportRunIdRef.current += 1;
    setMorphPhase('idle');
    setLastResult(null);
    setErrorMsg('');
    setCopiedText(false);
    setCustomTitle('');

    let nextScope: ExportScopeKind = 'all';
    if (initialPreset) {
      nextScope = initialPreset.kind;
      if (initialPreset.kind === 'subject') {
        setScopeSub(initialPreset.sub || subjects[0] || 'all');
        setScopeChap(initialPreset.chap || 'all');
      }
    } else if (effectiveSelected.length > 0) {
      nextScope = 'selected';
    } else if (effectiveFiltered.length > 0 && effectiveFiltered.length < questions.length) {
      nextScope = 'filtered';
    }
    setScopeKind(nextScope);

    // If user never saved a format preference yet, pick the friendliest format automatically
    const saved = readSavedFormat();
    if (!saved) {
      const initialPool =
        nextScope === 'selected'
          ? effectiveSelected
          : nextScope === 'filtered'
            ? effectiveFiltered
            : questions;
      const summary = summarizeQuestionsMedia(initialPool);
      setFormat(summary.uniqueImageCount > 0 ? 'zip_bundle' : 'docx');
    }
  }, [open, initialPreset]);

  // Compute chapters available under selected subject
  const availableChapters = useMemo(() => {
    if (scopeSub === 'all') return [];
    if (chaptersBySubject?.has(scopeSub)) {
      return chaptersBySubject.get(scopeSub) || [];
    }
    const set = new Set<string>();
    for (const q of questions) {
      if (q.sub === scopeSub) set.add(q.chap);
    }
    return Array.from(set).sort(naturalCompare);
  }, [scopeSub, chaptersBySubject, questions]);

  // Reset morph state gracefully whenever user changes any export setting
  const resetMorphIfSettled = () => {
    if (morphPhase === 'done' || morphPhase === 'error') {
      setMorphPhase('idle');
      setErrorMsg('');
    }
  };

  const targetQuestions = useMemo(() => {
    if (scopeKind === 'selected') return effectiveSelected;
    if (scopeKind === 'filtered') return effectiveFiltered;
    if (scopeKind === 'mistakes') return mistakePool;
    if (scopeKind === 'starred') return starredPool;
    if (scopeKind === 'subject') {
      return questions.filter((q) => {
        if (scopeSub !== 'all' && q.sub !== scopeSub) return false;
        if (scopeChap !== 'all' && q.chap !== scopeChap) return false;
        return true;
      });
    }
    return questions;
  }, [
    scopeKind,
    scopeSub,
    scopeChap,
    effectiveSelected,
    effectiveFiltered,
    mistakePool,
    starredPool,
    questions,
  ]);

  const mediaSummary = useMemo(() => summarizeQuestionsMedia(targetQuestions), [targetQuestions]);

  const defaultDocTitle = useMemo(() => {
    if (scopeKind === 'selected') {
      const subs = Array.from(new Set(targetQuestions.map((q) => q.sub)));
      if (subs.length === 1) return `${subs[0]}_精选${targetQuestions.length}题`;
      return bi(`已选题目_${targetQuestions.length}题`, `Selected_${targetQuestions.length}`);
    }
    if (scopeKind === 'filtered') {
      return initialPreset?.label || bi(`筛选题库_${targetQuestions.length}题`, `Filtered_${targetQuestions.length}`);
    }
    if (scopeKind === 'mistakes') return bi('错题本专练卷', 'Mistakes_Bank');
    if (scopeKind === 'starred') return bi('收藏夹精选卷', 'Starred_Bank');
    if (scopeKind === 'subject') {
      if (scopeSub !== 'all' && scopeChap !== 'all') return `${scopeSub}_${scopeChap}`;
      if (scopeSub !== 'all') return scopeSub;
    }
    return bi('完整题库导出', 'QuestionBank_All');
  }, [scopeKind, scopeSub, scopeChap, targetQuestions, initialPreset?.label, bi]);

  const supportsEndAnswer = FORMAT_SUPPORTS_END_ANSWER[format];
  const effectiveAnswerMode: ExportAnswerMode =
    !supportsEndAnswer && answerMode === 'end' ? 'inline' : answerMode;

  const formatCards: Array<{
    id: ExportFormat;
    label: string;
    sub: string;
    icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
    recommended?: boolean;
  }> = [
    {
      id: 'zip_bundle',
      label: bi('图文包 ZIP', 'ZIP Bundle'),
      sub: bi('原图 + JSON + MD', 'Images + JSON + MD'),
      icon: Archive,
      recommended: mediaSummary.uniqueImageCount > 0,
    },
    {
      id: 'docx',
      label: bi('Word 文档', 'Word DOCX'),
      sub: bi('.docx 原生排版含图', 'Native DOCX + imgs'),
      icon: FileText,
    },
    {
      id: 'print_pdf',
      label: bi('打印 / PDF', 'Print / PDF'),
      sub: bi('A4 排版直印存 PDF', 'A4 printable sheet'),
      icon: Printer,
    },
    {
      id: 'html',
      label: bi('离线网页', 'Offline HTML'),
      sub: bi('单文件可切显答案', 'Interactive single file'),
      icon: Globe,
    },
    {
      id: 'json',
      label: bi('JSON 数据', 'Single JSON'),
      sub: bi('单文件内嵌图备份', 'Portable JSON backup'),
      icon: FileJson,
    },
    {
      id: 'markdown',
      label: 'Markdown',
      sub: bi('笔记软件 / AI 友好', 'Obsidian / Typora'),
      icon: FileCode2,
    },
    {
      id: 'csv',
      label: bi('Excel 表格', 'Excel CSV'),
      sub: bi('UTF-8 表格直接打开', 'Spreadsheet ready'),
      icon: Table2,
    },
    {
      id: 'anki',
      label: bi('Anki 卡片', 'Anki Deck'),
      sub: bi('制表符卡片 + 媒体', 'TSV + media folder'),
      icon: Layers,
    },
  ];

  const scopeTabs: Array<{ kind: ExportScopeKind; label: string; count: number; show: boolean }> = (
    [
      {
        kind: 'selected',
        label: bi('已选题目', 'Selected'),
        count: effectiveSelected.length,
        show: effectiveSelected.length > 0,
      },
      {
        kind: 'filtered',
        label: bi('当前筛选', 'Filtered'),
        count: effectiveFiltered.length,
        show: effectiveFiltered.length > 0 && effectiveFiltered.length !== questions.length,
      },
      {
        kind: 'all',
        label: bi('全部题库', 'All Bank'),
        count: questions.length,
        show: true,
      },
      {
        kind: 'subject',
        label: bi('按科目章节', 'By Subject'),
        count: subjects.length,
        show: subjects.length > 0,
      },
      {
        kind: 'mistakes',
        label: bi('错题本', 'Mistakes'),
        count: mistakePool.length,
        show: mistakePool.length > 0,
      },
      {
        kind: 'starred',
        label: bi('收藏夹', 'Starred'),
        count: starredPool.length,
        show: starredPool.length > 0,
      },
    ] as Array<{ kind: ExportScopeKind; label: string; count: number; show: boolean }>
  ).filter((t) => t.show);

  const buildCurrentOptions = () => {
    const sw = getPaletteSwatch(palette, false, isLabContext);
    const titleStr = customTitle.trim() || defaultDocTitle;
    return {
      format,
      title: titleStr,
      filenameBase: titleStr,
      answerMode: effectiveAnswerMode,
      includeExplanations: effectiveAnswerMode !== 'none' && includeExplanations,
      includePassages,
      imageMode,
      groupBySubjectChapter,
      includeExamHeader,
      includeStudyMeta,
      shuffleQuestions,
      shuffleOptions,
      accentHex: sw.accent,
      studyMetaMap,
    };
  };

  const handleSelectFormat = (nextFmt: ExportFormat) => {
    setFormat(nextFmt);
    savePreferredFormat(nextFmt);
    setFmtAnimSeq((s) => s + 1);
    resetMorphIfSettled();
  };

  const handleStartExport = async () => {
    if (morphPhase === 'running') return;
    if (!targetQuestions.length) {
      pushToast(bi('当前范围内没有可导出的题目', 'No questions in current scope'), 'warning');
      return;
    }

    const runId = ++exportRunIdRef.current;
    const startTs = Date.now();
    setMorphPhase('running');
    setErrorMsg('');
    setProgress({
      phase: 'preparing',
      percent: 14,
      mediaDone: 0,
      mediaTotal: mediaSummary.uniqueImageCount,
      label: bi('正在整理题目结构', 'Preparing questions'),
    });

    try {
      const opts = buildCurrentOptions();
      const result = await executeBankExport(targetQuestions, {
        ...opts,
        onProgress: (info) => {
          if (exportRunIdRef.current !== runId) return;
          setProgress(info);
        },
      });

      // Keep a minimum choreographed animation span so the capsule sweep feels deliberate & smooth
      const minChoreographyMs = 560;
      const elapsed = Date.now() - startTs;
      if (elapsed < minChoreographyMs) {
        await new Promise((r) => setTimeout(r, minChoreographyMs - elapsed));
      }
      if (exportRunIdRef.current !== runId) return;

      setProgress({
        phase: 'done',
        percent: 100,
        mediaDone: result.imageCount,
        mediaTotal: result.imageCount,
        label: bi('导出完成', 'Export complete'),
      });
      setLastResult(result);
      setDoneSeq((s) => s + 1);
      setMorphPhase('done');

      if (result.failedImageCount > 0) {
        pushToast(
          bi(
            `已导出 ${result.questionCount} 题，其中 ${result.failedImageCount} 张远程图片拉取失败已保留原链接`,
            `Exported ${result.questionCount} questions (${result.failedImageCount} remote images fell back to URL)`,
          ),
          'warning',
        );
      }
    } catch (err) {
      if (exportRunIdRef.current !== runId) return;
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg);
      setMorphPhase('error');
      pushToast(msg, 'error');
    }
  };

  const handleCopyText = async () => {
    if (!targetQuestions.length) {
      pushToast(bi('当前范围内没有可复制的题目', 'No questions to copy'), 'warning');
      return;
    }
    try {
      const text = buildClipboardExportText(targetQuestions, buildCurrentOptions());
      await navigator.clipboard.writeText(text);
      setCopiedText(true);
      pushToast(
        bi(`已复制 ${targetQuestions.length} 道题文本到剪贴板`, `Copied ${targetQuestions.length} questions`),
        'success',
      );
      setTimeout(() => setCopiedText(false), 2000);
    } catch {
      pushToast(bi('剪贴板写入失败，请检查浏览器权限', 'Clipboard permission denied'), 'warning');
    }
  };

  const imageModeHint = useMemo(() => {
    if (format === 'csv') {
      return bi('CSV 表格仅记录配图数量，如需导出原图推荐选 ZIP 图文包或 Word', 'CSV records image counts only; use ZIP or Word for actual images');
    }
    if (imageMode === 'none') {
      return bi('仅导出纯文字内容，跳过所有配图', 'Text-only export without images');
    }
    if (imageMode === 'link') {
      return bi('保持原始图片地址，文件体积最小（离线不可见）', 'Keeps original image URLs (smallest file, online only)');
    }
    if (format === 'zip_bundle') {
      return bi('原图将保存在 images/ 目录，支持直接拖回本站无损重新导入', 'Saves original images in images/ folder, 100% re-importable');
    }
    if (format === 'markdown' || format === 'anki') {
      return mediaSummary.uniqueImageCount > 0
        ? bi('含图时自动封装为 .zip 压缩包附带原图文件夹', 'Auto-packs images into a .zip folder when images exist')
        : bi('当前范围无图片，直接输出单文件', 'No images in scope; exports single file');
    }
    return bi('自动拉取全部原图并内嵌进文件，离线也能完整显示', 'Fetches and embeds all images for 100% offline viewing');
  }, [format, imageMode, mediaSummary.uniqueImageCount, bi]);

  const doneSummaryText = useMemo(() => {
    if (!lastResult) return bi('导出完成', 'Exported');
    const pieces = [`${lastResult.questionCount} ${bi('题', 'Q')}`];
    if (lastResult.imageCount > 0) {
      pieces.push(`${lastResult.imageCount} ${bi('张图', 'imgs')}`);
    }
    if (lastResult.format !== 'print_pdf' && lastResult.byteSize > 0) {
      pieces.push(formatExportBytes(lastResult.byteSize));
    }
    const prefix =
      lastResult.format === 'print_pdf'
        ? bi('打印页已就绪', 'Print Ready')
        : bi('导出完成', 'Exported');
    return `${prefix} / ${pieces.join(' / ')}`;
  }, [lastResult, bi]);

  const footerActionBar = (
    <div className="w-full flex items-center gap-2.5">
      {/* Secondary quick clipboard action */}
      <button
        type="button"
        data-testid="export-copy-text-btn"
        disabled={targetQuestions.length === 0 || morphPhase === 'running'}
        onClick={() => void handleCopyText()}
        className="h-12 px-3.5 sm:px-4 rounded-full border border-line bg-surface hover:bg-surface-muted text-ink text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer active:scale-95 disabled:opacity-45 disabled:pointer-events-none flex-shrink-0"
      >
        {copiedText ? (
          <>
            <Check className="w-3.5 h-3.5 text-accent" />
            <span className="text-accent font-semibold">{bi('已复制', 'Copied')}</span>
          </>
        ) : (
          <>
            <Copy className="w-3.5 h-3.5 text-ink-muted" />
            <span>
              {bi('复制', 'Copy')}
              <span className="hidden sm:inline">{bi('文本', ' Text')}</span>
            </span>
          </>
        )}
      </button>

      {/* Primary Morphing Export Capsule */}
      <div
        className="export-morph-shell flex-1 min-w-0"
        data-phase={morphPhase}
        data-testid="export-morph-capsule"
      >
        {morphPhase === 'running' ? (
          <div
            role="status"
            aria-live="polite"
            className="relative h-10 rounded-full overflow-hidden flex items-center justify-between px-3.5 bg-surface/65"
          >
            <div
              className="export-morph-track-fill absolute inset-y-0 left-0 rounded-full"
              style={{ width: `${Math.max(12, Math.min(100, progress.percent))}%` }}
            />
            <div className="relative z-10 flex items-center gap-2 min-w-0">
              <span className="w-6 h-6 rounded-full bg-surface/90 text-accent inline-flex items-center justify-center flex-shrink-0 shadow-sm export-icon-lead">
                <Download className="w-3.5 h-3.5" strokeWidth={2.3} />
              </span>
              <span className="text-xs font-semibold text-ink drop-shadow-[0_1px_1px_rgba(255,255,255,0.55)] dark:drop-shadow-[0_1px_2px_rgba(0,0,0,0.6)] truncate">
                {progress.label || bi('正在打包导出', 'Exporting')}
              </span>
            </div>
            <span className="relative z-10 text-[11px] font-bold tabular-nums px-2 py-0.5 rounded-full bg-surface/90 text-accent shadow-sm flex-shrink-0">
              {Math.round(progress.percent)}%
            </span>
          </div>
        ) : morphPhase === 'done' ? (
          <button
            key={`done-${doneSeq}`}
            type="button"
            data-testid="export-submit-btn"
            onClick={() => void handleStartExport()}
            className="export-morph-pill export-morph-detached w-full h-10 px-4 text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
          >
            <span aria-hidden="true" className="export-morph-halo" />
            <svg
              viewBox="0 0 20 20"
              fill="none"
              className="w-4 h-4 flex-shrink-0"
              aria-hidden="true"
            >
              <path
                d="M4.5 10.5L8.2 14.2L15.6 6.5"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="export-check-path"
              />
            </svg>
            <span className="truncate">{doneSummaryText}</span>
          </button>
        ) : morphPhase === 'error' ? (
          <button
            type="button"
            data-testid="export-submit-btn"
            onClick={() => void handleStartExport()}
            className="w-full h-10 px-4 rounded-full bg-red-500 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-transform active:scale-95"
          >
            <AlertCircle className="w-4 h-4 flex-shrink-0" />
            <span className="truncate">
              {errorMsg ? `${bi('重试导出', 'Retry')}: ${errorMsg}` : bi('导出失败，点击重试', 'Failed, tap to retry')}
            </span>
          </button>
        ) : (
          <button
            type="button"
            data-testid="export-submit-btn"
            disabled={targetQuestions.length === 0}
            onClick={() => void handleStartExport()}
            className="export-morph-pill w-full h-10 px-5 text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-45 disabled:pointer-events-none"
          >
            {format === 'print_pdf' ? (
              <Printer className="w-4 h-4 flex-shrink-0" strokeWidth={2.1} />
            ) : (
              <Download className="w-4 h-4 flex-shrink-0" strokeWidth={2.1} />
            )}
            <span className="truncate">
              {format === 'print_pdf'
                ? bi(`打开打印预览 (${targetQuestions.length} 题)`, `Open Print Sheet (${targetQuestions.length})`)
                : bi(`开始导出 (${targetQuestions.length} 题)`, `Export Now (${targetQuestions.length})`)}
            </span>
          </button>
        )}
      </div>
    </div>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        <span className="inline-flex items-center gap-2">
          <span className="w-7 h-7 rounded-lg bg-accent-soft text-accent inline-flex items-center justify-center flex-shrink-0">
            <Download className="w-4 h-4" />
          </span>
          <span>{bi('题库导出工坊', 'Export Studio')}</span>
        </span>
      }
      footer={footerActionBar}
      size="lg"
    >
      <div className="space-y-4" data-testid="export-studio-modal">
        {/* 1. Scope Selector & Live Summary */}
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-ink-muted">{bi('导出范围', 'Export Scope')}</span>
            <div
              data-testid="export-scope-summary"
              className="inline-flex flex-wrap items-center gap-1.5 text-[11px]"
            >
              <Badge tone="accent">
                {bi(`共 ${targetQuestions.length} 题`, `${targetQuestions.length} Qs`)}
              </Badge>
              {mediaSummary.uniqueImageCount > 0 && (
                <Badge tone="neutral">
                  <span className="inline-flex items-center gap-1">
                    <ImageIcon className="w-3 h-3 text-accent" />
                    {bi(
                      `含图 ${mediaSummary.questionsWithImages} 题 / ${mediaSummary.uniqueImageCount} 张原图`,
                      `${mediaSummary.questionsWithImages} Qs / ${mediaSummary.uniqueImageCount} imgs`,
                    )}
                  </span>
                </Badge>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {scopeTabs.map((t) => {
              const active = scopeKind === t.kind;
              return (
                <button
                  key={t.kind}
                  type="button"
                  data-testid={`export-scope-${t.kind}`}
                  onClick={() => {
                    setScopeKind(t.kind);
                    if (t.kind === 'subject' && scopeSub === 'all' && subjects.length > 0) {
                      setScopeSub(subjects[0]);
                      setScopeChap('all');
                    }
                    resetMorphIfSettled();
                  }}
                  className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-all cursor-pointer active:scale-95 ${
                    active
                      ? 'border-accent bg-accent text-accent-fg shadow-sm'
                      : 'border-line bg-surface-muted/60 text-ink-muted hover:text-ink hover:border-ink-muted/40'
                  }`}
                >
                  <span>{t.label}</span>
                  {t.kind !== 'subject' && (
                    <span className={`ml-1 tabular-nums ${active ? 'opacity-90' : 'opacity-70'}`}>
                      {t.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {scopeKind === 'subject' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
              <CustomSelect
                fullWidth
                ariaLabel={bi('选择科目', 'Select Subject')}
                value={scopeSub}
                onChange={(val) => {
                  setScopeSub(val);
                  setScopeChap('all');
                  resetMorphIfSettled();
                }}
                options={[
                  { value: 'all', label: bi(`全部科目 (${questions.length})`, `All Subjects (${questions.length})`) },
                  ...subjects.map((s) => ({ value: s, label: s })),
                ]}
              />
              <CustomSelect
                fullWidth
                ariaLabel={bi('选择章节', 'Select Chapter')}
                value={scopeChap}
                onChange={(val) => {
                  setScopeChap(val);
                  resetMorphIfSettled();
                }}
                disabled={scopeSub === 'all' || availableChapters.length === 0}
                options={[
                  { value: 'all', label: bi('全部章节', 'All Chapters') },
                  ...availableChapters.map((c) => ({ value: c, label: c })),
                ]}
              />
            </div>
          )}
        </div>

        {/* 2. Format Grid (4x2 Symmetrical) */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-ink-muted">{bi('导出格式', 'Export Format')}</span>
            {format === 'zip_bundle' && (
              <span className="text-[11px] text-accent font-medium inline-flex items-center gap-1">
                <Sparkles className="w-3 h-3" />
                {bi('支持拖回本站无损还原', '100% lossless re-import')}
              </span>
            )}
          </div>

          <div
            role="radiogroup"
            aria-label={bi('选择导出格式', 'Choose export format')}
            className="grid grid-cols-2 sm:grid-cols-4 gap-2"
          >
            {formatCards.map((card) => {
              const selected = format === card.id;
              const Icon = card.icon;
              return (
                <button
                  key={card.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-testid={`export-format-${card.id}`}
                  data-selected={selected ? 'true' : 'false'}
                  onClick={() => handleSelectFormat(card.id)}
                  className={`export-fmt-card relative text-left p-2.5 rounded-xl border cursor-pointer active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                    selected
                      ? 'border-accent bg-accent-soft/70 text-ink'
                      : 'border-line bg-canvas/55 text-ink hover:bg-surface-muted/75 hover:border-ink-muted/35'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span
                      key={selected ? `${card.id}-${fmtAnimSeq}` : card.id}
                      className={`w-7 h-7 rounded-lg inline-flex items-center justify-center flex-shrink-0 transition-colors ${
                        selected
                          ? 'bg-accent text-accent-fg export-fmt-icon-pop'
                          : 'bg-surface-muted text-ink-muted'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" strokeWidth={2} />
                    </span>
                    {card.recommended && (
                      <span className="px-1.5 py-0.5 rounded-md bg-accent-soft text-accent text-[10px] font-semibold leading-none">
                        {bi('推荐', 'Best')}
                      </span>
                    )}
                  </div>
                  <div className="mt-2 text-xs font-semibold text-ink truncate">{card.label}</div>
                  <div className="mt-0.5 text-[10px] text-ink-muted truncate">{card.sub}</div>
                </button>
              );
            })}
          </div>
        </div>

        {/* 3. Answer Mode & Image Mode */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          {/* Answer Layout */}
          <div className="p-3 rounded-xl bg-canvas/70 border border-line/80 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink">{bi('答案与解析', 'Answers & Notes')}</span>
              {effectiveAnswerMode !== 'none' && (
                <label className="inline-flex items-center gap-1.5 text-[11px] text-ink-muted cursor-pointer select-none">
                  <input
                    type="checkbox"
                    data-testid="export-toggle-explanations"
                    checked={includeExplanations}
                    onChange={(e) => {
                      setIncludeExplanations(e.target.checked);
                      resetMorphIfSettled();
                    }}
                    className="accent-[var(--accent)] rounded"
                  />
                  <span>{bi('附解析', 'Explanations')}</span>
                </label>
              )}
            </div>

            <div className="grid grid-cols-3 p-1 rounded-xl bg-surface-muted border border-line gap-0.5">
              {(
                [
                  { k: 'inline', label: bi('逐题附答案', 'Inline') },
                  { k: 'end', label: bi('答案附卷尾', 'At End'), disabled: !supportsEndAnswer },
                  { k: 'none', label: bi('不含答案', 'No Key') },
                ] as Array<{ k: ExportAnswerMode; label: string; disabled?: boolean }>
              ).map((opt) => {
                const active = effectiveAnswerMode === opt.k;
                return (
                  <button
                    key={opt.k}
                    type="button"
                    disabled={opt.disabled}
                    data-testid={`export-answer-${opt.k}`}
                    title={
                      opt.disabled
                        ? bi('当前数据格式不支持卷尾汇总，请选择逐题包含或不含答案', 'End key not applicable for tabular/JSON formats')
                        : undefined
                    }
                    onClick={() => {
                      setAnswerMode(opt.k);
                      if (opt.k === 'none' && (format === 'docx' || format === 'print_pdf' || format === 'html')) {
                        setIncludeExamHeader(true);
                      }
                      resetMorphIfSettled();
                    }}
                    className={`px-1.5 py-1.5 rounded-lg text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                      active
                        ? 'bg-surface text-ink font-semibold shadow-sm'
                        : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {effectiveAnswerMode === 'none' && (format === 'json' || format === 'zip_bundle') && (
              <p className="text-[11px] text-amber-600 dark:text-amber-400">
                {bi('不含答案模式适合分享自测，如需日后备份恢复建议包含答案。', 'Omitting answers is for sharing blanks; keep answers for backups.')}
              </p>
            )}
          </div>

          {/* Image Handling */}
          <div className="p-3 rounded-xl bg-canvas/70 border border-line/80 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink">{bi('图片导出策略', 'Image Handling')}</span>
              {mediaSummary.uniqueImageCount > 0 && (
                <span className="text-[11px] text-accent font-medium tabular-nums">
                  {mediaSummary.uniqueImageCount} {bi('张图', 'imgs')}
                </span>
              )}
            </div>

            <div className="grid grid-cols-3 p-1 rounded-xl bg-surface-muted border border-line gap-0.5">
              {(
                [
                  { k: 'include', label: bi('包含原图', 'Full Imgs') },
                  { k: 'link', label: bi('仅留链接', 'URLs Only') },
                  { k: 'none', label: bi('不含图片', 'No Imgs') },
                ] as Array<{ k: ExportImageMode; label: string }>
              ).map((opt) => {
                const active = imageMode === opt.k;
                return (
                  <button
                    key={opt.k}
                    type="button"
                    data-testid={`export-image-${opt.k}`}
                    onClick={() => {
                      setImageMode(opt.k);
                      resetMorphIfSettled();
                    }}
                    className={`px-1.5 py-1.5 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-surface text-ink font-semibold shadow-sm'
                        : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <p className="text-[11px] text-ink-muted leading-snug">{imageModeHint}</p>
          </div>
        </div>

        {/* 4. Collapsible Advanced Typography & Exam Options */}
        <div className="rounded-xl border border-line/85 bg-canvas/55 overflow-hidden">
          <button
            type="button"
            data-testid="export-advanced-toggle"
            aria-expanded={advancedOpen}
            onClick={() => setAdvancedOpen((v) => !v)}
            className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs font-medium text-ink hover:bg-surface-muted/50 transition-colors cursor-pointer"
          >
            <span className="inline-flex items-center gap-2">
              <SlidersHorizontal className="w-3.5 h-3.5 text-accent" />
              <span>{bi('高级排版与出卷选项', 'Advanced Layout & Exam Options')}</span>
              {(shuffleQuestions || shuffleOptions || includeExamHeader || includeStudyMeta || customTitle.trim()) && (
                <span className="w-1.5 h-1.5 rounded-full bg-accent" aria-hidden="true" />
              )}
            </span>
            <ChevronDown
              className={`w-4 h-4 text-ink-muted transition-transform duration-200 ${
                advancedOpen ? 'rotate-180 text-accent' : ''
              }`}
            />
          </button>

          <div
            className={`grid transition-[grid-template-rows,opacity] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] ${
              advancedOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
            }`}
          >
            <div className="overflow-hidden">
              <div className="px-3.5 pb-3.5 pt-2 border-t border-line/70 space-y-3">
                <div>
                  <label className="block text-[11px] text-ink-muted mb-1">
                    {bi('自定义文件 / 试卷标题', 'Custom Title / Filename')}
                  </label>
                  <input
                    type="text"
                    value={customTitle}
                    placeholder={defaultDocTitle}
                    data-testid="export-custom-title-input"
                    onChange={(e) => {
                      setCustomTitle(e.target.value);
                      resetMorphIfSettled();
                    }}
                    className="w-full h-9 px-3 rounded-xl border border-line bg-surface text-xs text-ink placeholder:text-ink-muted/60 outline-none focus:border-accent"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  <label className="flex items-center gap-2 px-2.5 py-2 rounded-lg bg-surface/70 border border-line/60 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={groupBySubjectChapter}
                      disabled={shuffleQuestions}
                      onChange={(e) => {
                        setGroupBySubjectChapter(e.target.checked);
                        resetMorphIfSettled();
                      }}
                      className="accent-[var(--accent)]"
                    />
                    <span className={shuffleQuestions ? 'text-ink-muted' : 'text-ink'}>
                      {bi('按科目与章节分组排版', 'Group by subject & chapter')}
                    </span>
                  </label>

                  <label className="flex items-center gap-2 px-2.5 py-2 rounded-lg bg-surface/70 border border-line/60 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={includePassages}
                      onChange={(e) => {
                        setIncludePassages(e.target.checked);
                        resetMorphIfSettled();
                      }}
                      className="accent-[var(--accent)]"
                    />
                    <span className="text-ink">{bi('包含短文 / 材料背景', 'Include reading passages')}</span>
                  </label>

                  <label className="flex items-center gap-2 px-2.5 py-2 rounded-lg bg-surface/70 border border-line/60 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={includeExamHeader}
                      onChange={(e) => {
                        setIncludeExamHeader(e.target.checked);
                        resetMorphIfSettled();
                      }}
                      className="accent-[var(--accent)]"
                    />
                    <span className="text-ink">{bi('卷头信息栏（姓名 / 学号 / 得分）', 'Exam header (Name / Score)')}</span>
                  </label>

                  <label className="flex items-center gap-2 px-2.5 py-2 rounded-lg bg-surface/70 border border-line/60 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={includeStudyMeta}
                      onChange={(e) => {
                        setIncludeStudyMeta(e.target.checked);
                        resetMorphIfSettled();
                      }}
                      className="accent-[var(--accent)]"
                    />
                    <span className="text-ink">{bi('附带错题次数与收藏标记', 'Include mistake & star tags')}</span>
                  </label>

                  <label className="flex items-center gap-2 px-2.5 py-2 rounded-lg bg-surface/70 border border-line/60 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      data-testid="export-shuffle-questions"
                      checked={shuffleQuestions}
                      onChange={(e) => {
                        setShuffleQuestions(e.target.checked);
                        resetMorphIfSettled();
                      }}
                      className="accent-[var(--accent)]"
                    />
                    <span className="inline-flex items-center gap-1 text-ink">
                      <Shuffle className="w-3 h-3 text-accent" />
                      {bi('随机打乱题目顺序', 'Shuffle question order')}
                    </span>
                  </label>

                  <label className="flex items-center gap-2 px-2.5 py-2 rounded-lg bg-surface/70 border border-line/60 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      data-testid="export-shuffle-options"
                      checked={shuffleOptions}
                      onChange={(e) => {
                        setShuffleOptions(e.target.checked);
                        resetMorphIfSettled();
                      }}
                      className="accent-[var(--accent)]"
                    />
                    <span className="text-ink">{bi('随机打乱选项（自动重排答案）', 'Shuffle options & remap keys')}</span>
                  </label>
                </div>
              </div>
            </div>
          </div>
        </div>

      </div>
    </Modal>
  );
};
