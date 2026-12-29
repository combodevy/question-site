import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCopy,
  Download,
  FileUp,
  Image as ImageIcon,
  ImagePlus,
  Play,
  Sparkles,
  X,
} from 'lucide-react';
import type { MediaItem, Question } from '@qs/shared';
import type { LocalQuestion } from '@/db';
import {
  BANK_TEMPLATE_JSON,
  areQuestionsContentEqual,
  bindExtractedImagesToQuestions,
  buildAiFormatPrompt,
  dataUrlToBlob,
  extractTextFromFile,
  findSimilarPairs,
  parseLooseJson,
  parsePlainTextQuestions,
  sanitizeImportedBank,
  type ExtractedDocxImage,
  type JsonSyntaxDiag,
  type SanitizeStats,
} from '@/lib/parsers';
import { uploadMediaBatch, uploadMediaImage } from '@/lib/mediaUpload';
import {
  allocateNextMediaKey,
  getUnreferencedMedia,
  isChapterListOutOfOrder,
  naturalCompare,
} from '@/lib/text';
import { readSelectMemory, writeSelectMemory } from '@/lib/selectMemory';
import { getSyncEngine } from '@/sync/engine';
import { useQuizStore } from '@/store/useQuizStore';
import { useUiStore } from '@/store/useUiStore';
import { useBi } from '@/i18n/useBi';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { CustomSelect } from '@/components/ui/CustomSelect';
import { MediaContent } from '@/components/ui/MediaContent';

interface ImportCenterModalProps {
  open: boolean;
  existingQuestions: LocalQuestion[];
  onClose: () => void;
}

export const ImportCenterModal: React.FC<ImportCenterModalProps> = ({
  open,
  existingQuestions,
  onClose,
}) => {
  const { bi } = useBi();
  const { pushToast } = useUiStore();
  const startSession = useQuizStore((s) => s.startSession);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const imgUploadRef = useRef<HTMLInputElement | null>(null);
  const quickAttachRef = useRef<HTMLInputElement | null>(null);
  const quickAttachTargetRef = useRef<{ qId: string; field: 'q' | 'd' } | null>(null);

  const [sourceLabel, setSourceLabel] = useState('');
  const [pasteMode, setPasteMode] = useState(false);
  const [rawText, setRawText] = useState('');
  const [defaultSub, setDefaultSub] = useState('导入题目');
  const [defaultChap, setDefaultChap] = useState('未分类');
  const [parseKind, setParseKind] = useState<'json' | 'text'>(
    () => readSelectMemory('import_parse_kind', 'json', ['json', 'text']) as 'json' | 'text',
  );

  const [previewQs, setPreviewQs] = useState<Question[] | null>(null);
  const [stats, setStats] = useState<SanitizeStats | null>(null);
  const [syntaxDiag, setSyntaxDiag] = useState<JsonSyntaxDiag | null>(null);
  const [autoRepairedSyntax, setAutoRepairedSyntax] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [importedIds, setImportedIds] = useState<string[] | null>(null);
  const [inputRevision, setInputRevision] = useState(0);
  const [previewRevision, setPreviewRevision] = useState(-1);
  const [docxImages, setDocxImages] = useState<ExtractedDocxImage[]>([]);
  const [skippedDocxImages, setSkippedDocxImages] = useState(0);
  const [previewImageCount, setPreviewImageCount] = useState(0);
  const [sessionUploadedImages, setSessionUploadedImages] = useState<
    Array<{ name: string; url: string }>
  >([]);
  const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number } | null>(null);
  const pendingBlobsRef = useRef<Map<string, Blob>>(new Map());
  const parseSeqRef = useRef(0);

  const isPreviewStale = Boolean(previewQs) && previewRevision !== inputRevision;

  const buildUploadedMap = (list: Array<{ name: string; url: string }>): Record<string, string> => {
    const map: Record<string, string> = {};
    for (const item of list) {
      map[item.name] = item.url;
      map[item.name.toLowerCase()] = item.url;
    }
    return map;
  };

  const markInputDirty = () => {
    setInputRevision((r) => r + 1);
    setImportedIds(null);
  };

  const resetState = () => {
    parseSeqRef.current += 1;
    setSourceLabel('');
    setPasteMode(false);
    setRawText('');
    setPreviewQs(null);
    setStats(null);
    setSyntaxDiag(null);
    setAutoRepairedSyntax(false);
    setImportedIds(null);
    setInputRevision(0);
    setPreviewRevision(-1);
    setDocxImages([]);
    setSkippedDocxImages(0);
    setPreviewImageCount(0);
    setSessionUploadedImages([]);
    setUploadProgress(null);
    pendingBlobsRef.current = new Map();
    quickAttachTargetRef.current = null;
  };

  const handleClose = () => {
    resetState();
    onClose();
  };

  const processInput = (
    text: string,
    kind: 'json' | 'text',
    label: string,
    revisionForPreview: number,
    extractedImages: ExtractedDocxImage[] = docxImages,
    uploadedList: Array<{ name: string; url: string }> = sessionUploadedImages,
  ) => {
    setRawText(text);
    setSourceLabel(label);
    setImportedIds(null);
    setSyntaxDiag(null);
    setAutoRepairedSyntax(false);
    setUploadProgress(null);

    if (kind === 'text') {
      const res = parsePlainTextQuestions(
        text,
        defaultSub.trim() || '导入题目',
        defaultChap.trim() || '文本解析',
        uploadedList.length > 0 ? { uploadedMediaByName: buildUploadedMap(uploadedList) } : undefined,
      );
      if (extractedImages.length > 0) {
        const bound = bindExtractedImagesToQuestions(res.questions, extractedImages);
        pendingBlobsRef.current = bound.pendingBlobBySrc;
        const totalImgs = bound.questions.reduce(
          (acc, q) => acc + (Array.isArray(q.media) ? q.media.filter((m) => m.type !== 'table').length : 0),
          0,
        );
        setPreviewImageCount(totalImgs);
        setPreviewQs(bound.questions);
      } else {
        pendingBlobsRef.current = new Map();
        const totalImgs = res.questions.reduce(
          (acc, q) => acc + (Array.isArray(q.media) ? q.media.filter((m) => m.type !== 'table').length : 0),
          0,
        );
        setPreviewImageCount(totalImgs);
        setPreviewQs(res.questions);
      }
      setStats(res.stats);
      setPreviewRevision(revisionForPreview);
      if (!res.questions.length) {
        pushToast(
          bi('未能从文本中识别出标准题目，请检查编号与 "答案：" 行格式。', 'No questions recognized in text.'),
          'warning',
        );
      }
      return;
    }

    pendingBlobsRef.current = new Map();

    const loose = parseLooseJson(text);
    if (loose.data === null) {
      setPreviewQs(null);
      setStats(null);
      setPreviewImageCount(0);
      setPreviewRevision(-1);
      setSyntaxDiag(loose.diag || null);
      return;
    }

    setAutoRepairedSyntax(loose.autoRepaired);
    const san = sanitizeImportedBank(
      loose.data,
      defaultSub.trim() || '导入题目',
      defaultChap.trim() || '未分类',
      uploadedList.length > 0 ? { uploadedMediaByName: buildUploadedMap(uploadedList) } : undefined,
    );
    const imgCount = san.questions.reduce(
      (acc, q) => acc + (Array.isArray(q.media) ? q.media.filter((m) => m.type !== 'table').length : 0),
      0,
    );
    setPreviewImageCount(imgCount);
    setPreviewQs(san.questions);
    setStats(san.stats);
    setPreviewRevision(revisionForPreview);
  };

  const isImageFile = (f: File) =>
    f.type.startsWith('image/') || /\.(?:png|jpe?g|webp|gif)$/i.test(f.name);

  const uploadImagesToServer = async (imageFiles: File[]): Promise<Array<{ name: string; url: string }>> => {
    if (!imageFiles.length) return sessionUploadedImages;
    const engine = getSyncEngine();
    const seq = parseSeqRef.current;
    setBusy(true);
    try {
      const items = imageFiles.map((f, idx) => ({
        id: `${idx}:${f.name}`,
        blob: f,
        filename: f.name,
      }));
      const urlMap = await uploadMediaBatch(items, {
        concurrency: 4,
        expectedUserId: engine?.userId,
        onProgress: (done, total) => setUploadProgress({ done, total }),
      });
      if (seq !== parseSeqRef.current) return sessionUploadedImages;
      const merged = [...sessionUploadedImages];
      for (let i = 0; i < imageFiles.length; i += 1) {
        const f = imageFiles[i];
        const url = urlMap.get(`${i}:${f.name}`);
        if (!url) continue;
        const idx = merged.findIndex((x) => x.name.toLowerCase() === f.name.toLowerCase());
        if (idx >= 0) merged[idx] = { name: f.name, url };
        else merged.push({ name: f.name, url });
      }
      setSessionUploadedImages(merged);
      pushToast(
        bi(
          `已上传 ${imageFiles.length} 张图片到本服务器，可直接复制 AI 整理提示词或自动绑定同名 JSON`,
          `Uploaded ${imageFiles.length} image(s) to server`,
        ),
        'success',
      );
      return merged;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pushToast(bi(`图片上传失败：${msg}`, `Image upload failed: ${msg}`), 'error');
      return sessionUploadedImages;
    } finally {
      setUploadProgress(null);
      setBusy(false);
    }
  };

  const handleFiles = async (fileList: File[]) => {
    if (!fileList.length) return;
    const imgFiles = fileList.filter(isImageFile);
    const docFiles = fileList.filter((f) => !isImageFile(f));

    let latestUploaded = sessionUploadedImages;
    if (imgFiles.length > 0) {
      latestUploaded = await uploadImagesToServer(imgFiles);
      // If a JSON/TXT/Markdown bank is already loaded with no new doc file, re-parse to auto-bind newly uploaded filenames
      if (docFiles.length === 0 && rawText.trim()) {
        processInput(
          rawText,
          parseKind,
          sourceLabel || bi('粘贴内容', 'Pasted input'),
          inputRevision,
          docxImages,
          latestUploaded,
        );
      }
    }

    if (docFiles.length > 0) {
      await handleFile(docFiles[0], latestUploaded);
    }
  };

  const handleQuickAttachImage = async (file: File) => {
    const target = quickAttachTargetRef.current;
    quickAttachTargetRef.current = null;
    if (!target || !previewQs) return;
    const engine = getSyncEngine();
    setBusy(true);
    try {
      const uploaded = await uploadMediaImage(file, {
        filename: file.name,
        expectedUserId: engine?.userId,
      });
      setPreviewQs((prev) => {
        if (!prev) return prev;
        return prev.map((q) => {
          if (q.id !== target.qId) return q;
          const nextMedia: MediaItem[] = Array.isArray(q.media) ? [...q.media] : [];
          const key = allocateNextMediaKey(nextMedia, '图');
          nextMedia.push({ type: 'img', key, src: uploaded.url, alt: key });
          const placeholder = `[${key}]`;
          const inject = (txt: string) => {
            if (/\[待补图[^\]]*\]/.test(txt)) {
              return txt.replace(/\[待补图[^\]]*\]/, placeholder);
            }
            return txt.trim() ? `${txt.trimEnd()}\n${placeholder}` : placeholder;
          };
          return {
            ...q,
            ...(target.field === 'q' ? { q: inject(q.q) } : { d: inject(q.d || '') }),
            media: nextMedia,
          };
        });
      });
      setPreviewImageCount((c) => c + 1);
      pushToast(
        bi(
          `图片已上传到服务器并自动绑定到${target.field === 'q' ? '题干' : '解析'}`,
          `Image uploaded and attached to ${target.field === 'q' ? 'stem' : 'explanation'}`,
        ),
        'success',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pushToast(bi(`补图上传失败：${msg}`, `Upload failed: ${msg}`), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleFile = async (
    file: File,
    uploadedList: Array<{ name: string; url: string }> = sessionUploadedImages,
  ) => {
    const isDocx = file.name.toLowerCase().endsWith('.docx');
    const maxBytes = isDocx ? 20 * 1024 * 1024 : 10 * 1024 * 1024;
    if (file.size > maxBytes) {
      pushToast(
        bi(
          `文件超过 ${isDocx ? '20MB' : '10MB'} 上限`,
          `File exceeds ${isDocx ? '20MB' : '10MB'} limit`,
        ),
        'error',
      );
      return;
    }
    const seq = ++parseSeqRef.current;
    const nextRev = inputRevision + 1;
    setInputRevision(nextRev);
    setImportedIds(null);
    setBusy(true);
    try {
      const extracted = await extractTextFromFile(file);
      if (seq !== parseSeqRef.current) return;
      const imgs = extracted.images || [];
      setDocxImages(imgs);
      setSkippedDocxImages(extracted.skippedImages || 0);
      setParseKind(extracted.kind);
      processInput(extracted.text, extracted.kind, file.name, nextRev, imgs, uploadedList);
    } catch (err) {
      if (seq !== parseSeqRef.current) return;
      pushToast(
        bi('文件解析失败：', 'Failed to read file: ') + (err instanceof Error ? err.message : String(err)),
        'error',
      );
    } finally {
      if (seq === parseSeqRef.current) setBusy(false);
    }
  };

  const diffSummary = useMemo(() => {
    if (!previewQs) return null;
    const existingMap = new Map(existingQuestions.map((q) => [q.id, q]));
    let add = 0;
    let update = 0;
    let unchanged = 0;
    const subjects = new Set<string>();
    const chapters = new Map<string, Set<string>>();

    for (const q of previewQs) {
      subjects.add(q.sub);
      const set = chapters.get(q.sub) || new Set<string>();
      set.add(q.chap);
      chapters.set(q.sub, set);

      const ex = existingMap.get(q.id);
      if (!ex) add++;
      else if (areQuestionsContentEqual(ex, q)) {
        unchanged++;
      } else {
        update++;
      }
    }

    const outOfOrderSubs: string[] = [];
    for (const [s, cSet] of chapters) {
      if (isChapterListOutOfOrder(Array.from(cSet))) outOfOrderSubs.push(s);
    }

    const similar = findSimilarPairs(existingQuestions, previewQs);

    return { add, update, unchanged, subjectCount: subjects.size, outOfOrderSubs, similar };
  }, [previewQs, existingQuestions]);

  const handleAutoSortChapters = () => {
    if (!previewQs) return;
    const sorted = [...previewQs].sort(
      (a, b) => naturalCompare(a.sub, b.sub) || naturalCompare(a.chap, b.chap),
    );
    setPreviewQs(sorted);
    pushToast(bi('已按自然章节序号排好预览顺序', 'Sorted preview by chapter numbering'), 'success');
  };

  const handleImportCommit = async () => {
    if (!previewQs?.length) return;
    if (isPreviewStale) {
      pushToast(bi('输入内容已修改，请先重新解析预览后再导入', 'Input changed, please re-parse preview first'), 'warning');
      return;
    }
    const engine = getSyncEngine();
    if (!engine) return;

    const existingMap = new Map(existingQuestions.map((q) => [q.id, q]));
    const changedQs = previewQs.filter((q) => {
      const ex = existingMap.get(q.id);
      if (!ex) return true;
      return !areQuestionsContentEqual(ex, q);
    });
    const skippedCount = previewQs.length - changedQs.length;

    if (changedQs.length === 0) {
      pushToast(
        bi(`所有 ${previewQs.length} 道题目均已存在且内容完全一致，已跳过`, `All ${previewQs.length} questions are unchanged and skipped`),
        'info',
      );
      return;
    }

    setBusy(true);
    try {
      let finalChangedQs = changedQs;
      const pendingMap = pendingBlobsRef.current;

      // Upload extracted .docx images AND any inline Base64 data:image URLs to /api/media/upload
      const uploadItems: Array<{ id: string; blob: Blob }> = [];
      const queuedSrcs = new Set<string>();
      for (const q of changedQs) {
        if (!Array.isArray(q.media)) continue;
        for (const m of q.media) {
          if (m.type === 'table' || queuedSrcs.has(m.src)) continue;
          if (pendingMap.has(m.src)) {
            queuedSrcs.add(m.src);
            uploadItems.push({ id: m.src, blob: pendingMap.get(m.src)! });
          } else if (m.src.startsWith('data:image/')) {
            const blob = dataUrlToBlob(m.src);
            if (blob) {
              queuedSrcs.add(m.src);
              uploadItems.push({ id: m.src, blob });
            }
          }
        }
      }
      if (uploadItems.length > 0) {
        const uploadedUrlByPreview = await uploadMediaBatch(uploadItems, {
          concurrency: 4,
          expectedUserId: engine.userId,
          onProgress: (done, total) => setUploadProgress({ done, total }),
        });
        const rewriteQuestionMedia = (q: Question): Question => {
          if (!Array.isArray(q.media)) return q;
          return {
            ...q,
            media: q.media.map((m) =>
              m.type !== 'table' && uploadedUrlByPreview.has(m.src)
                ? { ...m, src: uploadedUrlByPreview.get(m.src)! }
                : m,
            ),
          };
        };
        finalChangedQs = changedQs.map(rewriteQuestionMedia);
        setPreviewQs((prev) => (prev ? prev.map(rewriteQuestionMedia) : prev));
      }

      await engine.upsertQuestions(finalChangedQs, false);
      pendingBlobsRef.current = new Map();
      setImportedIds(finalChangedQs.map((q) => q.id));
      pushToast(
        skippedCount > 0
          ? bi(
              `成功导入 ${finalChangedQs.length} 道题目（跳过 ${skippedCount} 道相同题）`,
              `Imported ${finalChangedQs.length} questions (${skippedCount} unchanged skipped)`,
            )
          : bi(`成功导入 ${finalChangedQs.length} 道题目`, `Imported ${finalChangedQs.length} questions`),
        'success',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pushToast(bi(`导入失败：${msg}`, `Import failed: ${msg}`), 'error');
    } finally {
      setUploadProgress(null);
      setBusy(false);
    }
  };

  const copyPrompt = async () => {
    try {
      const promptText = buildAiFormatPrompt(sessionUploadedImages);
      await navigator.clipboard.writeText(promptText);
      pushToast(
        sessionUploadedImages.length > 0
          ? bi(
              `AI 整理提示词（已附带 ${sessionUploadedImages.length} 张服务器图片路径）已复制，直接发给你的 AI 即可`,
              `AI format prompt with ${sessionUploadedImages.length} server image URL(s) copied`,
            )
          : bi(
              'AI 整理提示词已复制到剪贴板，发给你的 AI 把题目整理成 JSON 即可',
              'AI format prompt copied; send it to your AI to convert questions to JSON',
            ),
        'success',
      );
    } catch {
      pushToast(bi('复制失败，请检查剪贴板权限', 'Clipboard unavailable'), 'warning');
    }
  };

  const downloadTemplate = () => {
    const blob = new Blob([BANK_TEMPLATE_JSON], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'QuestionBank_Template.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <Modal
      open={open}
      onClose={handleClose}
      closeOnBackdrop={false}
      closeOnEsc={false}
      title={bi('题库导入中心', 'Import Center')}
      subtitle={bi('支持 JSON、纯文本/Markdown、Word (.docx 自动抽图) 与 PDF 解析导入，配图直接保存在本服务器并同步到刷题页', 'JSON, TXT/Markdown, Word (.docx with auto image extraction) and PDF parsing')}
      size="lg"
      footer={
        <div className="w-full flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" onClick={copyPrompt}>
              <ClipboardCopy className="w-3.5 h-3.5" />
              {sessionUploadedImages.length > 0
                ? bi(
                    `复制 AI 整理提示词（含 ${sessionUploadedImages.length} 图）`,
                    `Copy AI Format Prompt (${sessionUploadedImages.length} imgs)`,
                  )
                : bi('复制 AI 整理提示词', 'Copy AI Format Prompt')}
            </Button>
            <Button size="sm" variant="ghost" onClick={downloadTemplate}>
              <Download className="w-3.5 h-3.5" />
              {bi('下载标准模板', 'Template')}
            </Button>
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" onClick={handleClose}>
              {bi('关闭', 'Close')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              loading={busy}
              disabled={!previewQs?.length || Boolean(importedIds) || isPreviewStale}
              onClick={() => void handleImportCommit()}
            >
              {importedIds
                ? bi('已完成导入', 'Imported')
                : uploadProgress
                  ? bi(
                      `上传图片 ${uploadProgress.done}/${uploadProgress.total}…`,
                      `Uploading ${uploadProgress.done}/${uploadProgress.total}…`,
                    )
                  : isPreviewStale
                    ? bi('请先重新解析预览', 'Re-parse Required')
                    : bi(`导入 ${previewQs?.length || 0} 道题`, `Import ${previewQs?.length || 0} Qs`)}
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Post-import confirmation banner at top for immediate visibility */}
        {importedIds && (
          <div className="p-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-300 font-medium">
              <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
              <span>
                {bi(
                  `已将 ${importedIds.length} 道题写入本机并发起云端同步。`,
                  `Imported ${importedIds.length} questions and queued sync.`,
                )}
              </span>
            </div>
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                if (!previewQs) return;
                const mapped = previewQs.map((q) => ({
                  ...q,
                  version: 1,
                  deletedAt: null,
                  updatedAt: Date.now(),
                }));
                handleClose();
                startSession({ mode: 'filtered', questions: mapped, title: sourceLabel || bi('新导入练习', 'Imported Set') });
              }}
            >
              <Play className="w-3.5 h-3.5" />
              {bi('立即刷这批题', 'Practice Now')}
            </Button>
          </div>
        )}

        {/* Dropzone & Controls */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            const files = e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
            if (files.length > 0) void handleFiles(files);
          }}
          onPaste={(e) => {
            const targetEl = e.target as HTMLElement | null;
            if (targetEl && (targetEl.tagName === 'TEXTAREA' || targetEl.tagName === 'INPUT')) {
              return;
            }
            const items = e.clipboardData?.items;
            if (!items) return;
            const pastedImgs: File[] = [];
            for (let i = 0; i < items.length; i += 1) {
              if (items[i].kind === 'file' && items[i].type.startsWith('image/')) {
                const f = items[i].getAsFile();
                if (f && f.size > 0) pastedImgs.push(f);
              }
            }
            if (pastedImgs.length > 0) {
              e.preventDefault();
              void handleFiles(pastedImgs);
            }
          }}
          className={`p-5 rounded-2xl border-2 border-dashed text-center transition-colors ${
            dragging ? 'border-accent bg-accent-soft/50' : 'border-line bg-canvas/50'
          }`}
        >
          <input
            ref={fileRef}
            type="file"
            accept=".json,.txt,.md,.docx,.pdf,image/png,image/jpeg,image/webp,image/gif"
            multiple
            className="hidden"
            onChange={(e) => {
              const files = e.target.files ? Array.from(e.target.files) : [];
              e.target.value = '';
              if (files.length > 0) void handleFiles(files);
            }}
          />
          <input
            ref={imgUploadRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            className="hidden"
            onChange={(e) => {
              const files = e.target.files ? Array.from(e.target.files) : [];
              e.target.value = '';
              if (files.length > 0) void handleFiles(files);
            }}
          />
          <input
            ref={quickAttachRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void handleQuickAttachImage(f);
            }}
          />
          <div className="flex flex-col items-center gap-2">
            <FileUp className="w-7 h-7 text-accent" />
            <div className="text-sm font-medium text-ink">
              {sourceLabel
                ? bi(`已加载：${sourceLabel}`, `Loaded: ${sourceLabel}`)
                : bi(
                    '拖拽 .json / .txt / .md / .docx / .pdf 或题目图片到这里（支持与题库文件一起拖入）',
                    'Drop .json / .txt / .md / .docx / .pdf or question images here',
                  )}
            </div>
            <div className="text-[11px] text-ink-muted">
              {bi(
                '含图题目可先上传图片到本服务器，再点左下角复制 AI 整理提示词交给你的 AI 整理成 JSON；也可直接导入含图 Word',
                'Upload images to this server first, copy the AI format prompt for your own AI, or drop a .docx directly',
              )}
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <Button size="sm" variant="outline" loading={busy} onClick={() => fileRef.current?.click()}>
                {bi('选择题目文件', 'Choose File')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                loading={busy && Boolean(uploadProgress)}
                data-testid="import-upload-images-btn"
                onClick={() => imgUploadRef.current?.click()}
              >
                <ImagePlus className="w-3.5 h-3.5 text-accent" />
                {bi('上传题目图片到服务器', 'Upload Images')}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setPasteMode((v) => !v)}>
                {pasteMode ? bi('收起文本框', 'Hide Paste Box') : bi('粘贴 JSON / 文本', 'Paste Text / JSON')}
              </Button>
            </div>
          </div>
        </div>

        {/* Compact Session Uploaded Images Strip (auto-binds to JSON & AI format prompt) */}
        {sessionUploadedImages.length > 0 && (
          <div className="p-3 rounded-xl border border-accent/30 bg-accent-soft/20 space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-ink">
                {bi(
                  `本次已上传 ${sessionUploadedImages.length} 张图片到服务器（点复制提示词自动附带路径，同名 JSON 自动绑定）`,
                  `${sessionUploadedImages.length} image(s) uploaded to server (included in AI prompt & auto-bound to JSON)`,
                )}
              </span>
              <button
                type="button"
                onClick={() => setSessionUploadedImages([])}
                className="text-[11px] text-ink-muted hover:text-red-500"
              >
                {bi('清空本次图片', 'Clear')}
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {sessionUploadedImages.map((img) => (
                <div
                  key={img.name}
                  className="inline-flex items-center gap-1.5 pl-1 pr-2 py-1 rounded-lg bg-surface border border-line text-[11px]"
                >
                  <img
                    src={img.url}
                    alt={img.name}
                    className="w-5 h-5 rounded object-cover bg-white border border-line/60 flex-shrink-0"
                  />
                  <button
                    type="button"
                    className="text-ink hover:text-accent max-w-[140px] truncate"
                    title={bi(`点击复制站内路径：${img.url}`, `Copy server path: ${img.url}`)}
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(img.url);
                        pushToast(bi(`已复制路径：${img.url}`, `Copied: ${img.url}`), 'success');
                      } catch {
                        // ignore
                      }
                    }}
                  >
                    {img.name}
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${img.name}`}
                    onClick={() =>
                      setSessionUploadedImages((prev) => prev.filter((x) => x.name !== img.name))
                    }
                    className="text-ink-muted hover:text-red-500"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Paste box */}
        {pasteMode && (
          <div className="p-4 rounded-xl border border-line bg-canvas/60 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <CustomSelect
                fullWidth
                ariaLabel={bi('解析格式', 'Parse Format')}
                value={parseKind}
                onChange={(v) => {
                  const next = v as 'json' | 'text';
                  setParseKind(next);
                  writeSelectMemory('import_parse_kind', next);
                  markInputDirty();
                }}
                triggerClassName="bg-surface rounded-lg"
                options={[
                  { value: 'json', label: bi('JSON 题库（宽松容错）', 'JSON Format (Loose)') },
                  { value: 'text', label: bi('纯文本试卷（编号 + 答案：）', 'Plain Text Exam') },
                ]}
              />
              <input
                value={defaultSub}
                onChange={(e) => {
                  setDefaultSub(e.target.value);
                  markInputDirty();
                }}
                placeholder={bi('默认科目', 'Default Subject')}
                className="h-9 px-2.5 rounded-lg bg-surface border border-line text-xs text-ink outline-none"
              />
              <input
                value={defaultChap}
                onChange={(e) => {
                  setDefaultChap(e.target.value);
                  markInputDirty();
                }}
                placeholder={bi('默认章节', 'Default Chapter')}
                className="h-9 px-2.5 rounded-lg bg-surface border border-line text-xs text-ink outline-none"
              />
            </div>

            <textarea
              rows={6}
              value={rawText}
              onChange={(e) => {
                setRawText(e.target.value);
                markInputDirty();
              }}
              placeholder={
                parseKind === 'json'
                  ? '{\n  "科目": { "章节": [ { "type": "mcq", "q": "...", "o": ["..."], "a": "A" } ] }\n}'
                  : '1. 下列协议属于传输层的是？\nA. TCP\nB. HTTP\n答案：A\n解析：TCP 属于传输层。'
              }
              className="w-full p-3 rounded-xl bg-surface border border-line font-mono text-xs text-ink outline-none focus:border-accent"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              {isPreviewStale ? (
                <span className="text-xs text-amber-600 dark:text-amber-400">
                  {bi('输入或解析配置已修改，请重新解析预览后再导入。', 'Input changed; re-parse preview before importing.')}
                </span>
              ) : (
                <span />
              )}
              <Button
                size="sm"
                variant="primary"
                onClick={() =>
                  processInput(rawText, parseKind, bi('粘贴内容', 'Pasted input'), inputRevision)
                }
              >
                {bi('解析并预览', 'Parse & Preview')}
              </Button>
            </div>
          </div>
        )}

        {/* JSON Syntax Error Diagnostics */}
        {syntaxDiag && (
          <div className="p-4 rounded-xl border border-red-500/30 bg-red-500/5 space-y-2 text-xs">
            <div className="font-semibold text-red-600 dark:text-red-400">
              {bi('JSON 语法解析失败', 'JSON Syntax Error')}
              {syntaxDiag.line > 0 && ` (${bi(`第 ${syntaxDiag.line} 行 第 ${syntaxDiag.col} 列`, `Line ${syntaxDiag.line}, Col ${syntaxDiag.col}`)})`}
            </div>
            <div className="text-ink">{syntaxDiag.hint}</div>
            {syntaxDiag.snippetLines.length > 0 && (
              <div className="rounded-lg bg-surface border border-line p-2 font-mono text-[11px] overflow-x-auto">
                {syntaxDiag.snippetLines.map((l) => (
                  <div
                    key={l.num}
                    className={l.isError ? 'bg-red-500/15 text-red-600 dark:text-red-300 font-semibold px-1' : 'text-ink-muted px-1'}
                  >
                    {String(l.num).padStart(4, ' ')} | {l.text}
                  </div>
                ))}
              </div>
            )}
            <Button size="sm" variant="outline" onClick={() => setPasteMode(true)}>
              {bi('在文本框中修正', 'Edit in Paste Box')}
            </Button>
          </div>
        )}

        {/* Preview Summary & Diff */}
        {previewQs && diffSummary && !importedIds && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="accent">
                {bi(`有效题数 ${previewQs.length}`, `${previewQs.length} valid`)}
              </Badge>
              <Badge tone="success">+{diffSummary.add} {bi('新增', 'new')}</Badge>
              <Badge tone="warning">~{diffSummary.update} {bi('覆盖更新', 'update')}</Badge>
              <Badge tone="neutral">={diffSummary.unchanged} {bi('相同跳过', 'identical')}</Badge>
              {autoRepairedSyntax && (
                <Badge tone="warning">{bi('已自动修复尾随逗号/代码围栏', 'Repaired syntax')}</Badge>
              )}
              {(stats?.autoFixed || 0) > 0 && (
                <Badge tone="neutral">{bi(`规范化 ${stats?.autoFixed} 处字段`, `${stats?.autoFixed} normalized`)}</Badge>
              )}
              {(stats?.ignored || 0) > 0 && (
                <Badge tone="danger">{bi(`跳过 ${stats?.ignored} 条异常项`, `${stats?.ignored} invalid skipped`)}</Badge>
              )}
              {previewImageCount > 0 && (
                <Badge tone="accent">
                  <ImageIcon className="w-3 h-3 inline mr-1" />
                  {docxImages.length > 0
                    ? bi(`自动提取 ${previewImageCount} 张配图（导入时上传）`, `${previewImageCount} extracted image(s)`)
                    : bi(`已关联 ${previewImageCount} 张配图`, `${previewImageCount} bound image(s)`)}
                </Badge>
              )}
            </div>

            {stats?.missingMediaNames && stats.missingMediaNames.length > 0 && (
              <div
                data-testid="import-missing-media-banner"
                className="p-3 rounded-xl border border-amber-500/40 bg-amber-500/10 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-800 dark:text-amber-200"
              >
                <div className="space-y-0.5 min-w-0 flex-1">
                  <div className="font-semibold">
                    {bi(
                      `检测到 ${stats.missingMediaNames.length} 张待上传到本地服务器的配图文件`,
                      `${stats.missingMediaNames.length} local image file(s) need to be uploaded to server`,
                    )}
                  </div>
                  <div className="text-[11px] opacity-90 break-all">
                    {stats.missingMediaNames.slice(0, 8).join('、')}
                    {stats.missingMediaNames.length > 8 ? ` 等共 ${stats.missingMediaNames.length} 张` : ''}
                    {bi('，上传后将自动存入本服务器并绑定到对应题目', ', upload to save on server and auto-bind')}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  loading={busy && Boolean(uploadProgress)}
                  onClick={() => imgUploadRef.current?.click()}
                >
                  <ImagePlus className="w-3.5 h-3.5 text-accent" />
                  {bi('立即上传这些图片', 'Upload Missing Images')}
                </Button>
              </div>
            )}

            {skippedDocxImages > 0 && (
              <div className="p-3 rounded-xl border border-amber-500/30 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-200">
                {bi(
                  `提示：Word 中有 ${skippedDocxImages} 张 WMF/EMF 矢量公式图浏览器暂不支持自动提取，导入后可在题库编辑器直接截图粘贴补充。`,
                  `${skippedDocxImages} legacy WMF/EMF image(s) in Word were skipped; paste screenshots in the question editor after import if needed.`,
                )}
              </div>
            )}

            {diffSummary.outOfOrderSubs.length > 0 && (
              <div className="p-3 rounded-xl border border-amber-500/30 bg-amber-500/10 flex items-center justify-between gap-2 text-xs text-amber-700 dark:text-amber-300">
                <span className="inline-flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                  {bi('检测到部分章节未按编号顺序列出', 'Chapters appear out of numerical order')}
                </span>
                <Button size="sm" variant="outline" onClick={handleAutoSortChapters}>
                  <Sparkles className="w-3.5 h-3.5" />
                  {bi('自然顺序排好', 'Sort Naturally')}
                </Button>
              </div>
            )}

            {diffSummary.similar.length > 0 && (
              <div className="p-3 rounded-xl border border-amber-500/30 bg-amber-500/5 text-xs text-amber-800 dark:text-amber-200">
                {bi(
                  `提示：检测到 ${diffSummary.similar.length} 道新题与现有同科题干相似度 ≥ 85%，导入后可在题库排查处理。`,
                  `${diffSummary.similar.length} incoming item(s) look ≥85% similar to existing questions.`,
                )}
              </div>
            )}

            {stats && stats.invalidItems.length > 0 && (
              <details className="text-xs rounded-xl border border-line bg-canvas p-3">
                <summary className="cursor-pointer font-medium text-ink">
                  {bi(`查看被跳过的 ${stats.invalidItems.length} 条异常记录`, `Inspect ${stats.invalidItems.length} skipped items`)}
                </summary>
                <div className="mt-2 space-y-1.5 max-h-36 overflow-y-auto custom-scroll">
                  {stats.invalidItems.map((it, i) => (
                    <div key={i} className="text-[11px] border-b border-line pb-1 last:border-b-0">
                      <span className="font-mono text-ink-muted">[{it.loc}]</span>{' '}
                      <span className="text-red-600 dark:text-red-400 font-medium">{it.reason}</span>
                      <div className="text-ink-muted truncate">{it.q}</div>
                    </div>
                  ))}
                </div>
              </details>
            )}

            <div className="rounded-xl border border-line bg-canvas/50 max-h-64 overflow-y-auto custom-scroll divide-y divide-line">
              {previewQs.slice(0, 40).map((q, idx) => (
                <div key={q.id} className="p-3 text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2 text-ink-muted">
                    <span className="font-mono">
                      #{idx + 1} / {q.type}
                      {(() => {
                        const imgCnt = q.media
                          ? q.media.filter((m) => m.type !== 'table').length
                          : 0;
                        return imgCnt > 0 ? ` (${bi(`${imgCnt} 图`, `${imgCnt} img`)})` : '';
                      })()}
                    </span>
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="truncate">{q.sub} / {q.chap}</span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          quickAttachTargetRef.current = { qId: q.id, field: 'q' };
                          quickAttachRef.current?.click();
                        }}
                        className="flex-shrink-0 px-1.5 py-0.5 rounded border border-line bg-surface text-[10px] text-ink-muted hover:text-accent hover:border-accent"
                        title={bi('上传图片到服务器并绑定到本题题干', 'Upload image & bind to stem')}
                      >
                        {bi('+题干图', '+Stem Img')}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          quickAttachTargetRef.current = { qId: q.id, field: 'd' };
                          quickAttachRef.current?.click();
                        }}
                        className="flex-shrink-0 px-1.5 py-0.5 rounded border border-line bg-surface text-[10px] text-ink-muted hover:text-accent hover:border-accent"
                        title={bi('上传图片到服务器并绑定到本题解析', 'Upload image & bind to explanation')}
                      >
                        {bi('+解析图', '+Exp Img')}
                      </button>
                    </div>
                  </div>
                  <div className="text-ink font-bold">
                    <MediaContent
                      text={q.q}
                      media={q.media}
                      extraMedia={getUnreferencedMedia(q)}
                      compact
                    />
                  </div>
                  {q.d && q.media && q.media.length > 0 && /[\[【](图|表|fig|figure|image|img|table)\s*\d+[\]】]/i.test(q.d) && (
                    <div className="text-[11px] text-ink-muted pt-1 border-t border-line/50">
                      <span className="font-medium">{bi('解析配图：', 'Explanation: ')}</span>
                      <MediaContent text={q.d} media={q.media} compact />
                    </div>
                  )}
                </div>
              ))}
              {previewQs.length > 40 && (
                <div className="p-2.5 text-center text-[11px] text-ink-muted">
                  {bi(`仅展示前 40 题，共 ${previewQs.length} 题将全部导入`, `Showing 40 of ${previewQs.length}`)}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
};
