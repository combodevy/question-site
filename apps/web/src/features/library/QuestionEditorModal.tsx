import React, { useEffect, useRef, useState } from 'react';
import { ImagePlus, Loader2, Plus, Trash2, X } from 'lucide-react';
import {
  countStemBlanks,
  isSafeKey,
  parseFillBlanks,
  serializeFillBlanks,
  type MediaItem,
  type Question,
  type QuestionType,
} from '@qs/shared';
import type { LocalQuestion } from '@/db';
import { getSyncEngine } from '@/sync/engine';
import { readSelectMemory, writeSelectMemory } from '@/lib/selectMemory';
import { allocateNextMediaKey, isSafeImgUrl, stripMediaPlaceholder } from '@/lib/text';
import { uploadMediaImage } from '@/lib/mediaUpload';
import { useAuthStore } from '@/store/useAuthStore';
import { useUiStore } from '@/store/useUiStore';
import { useBi } from '@/i18n/useBi';
import { Modal } from '@/components/ui/Modal';
import { CustomSelect } from '@/components/ui/CustomSelect';
import { ComboSelect } from '@/components/ui/ComboSelect';
import { Button } from '@/components/ui/Button';
import { MediaContent } from '@/components/ui/MediaContent';
import { TrueFalseMark } from '@/components/ui/TrueFalseMark';

interface QuestionEditorModalProps {
  open: boolean;
  question: LocalQuestion | null;
  defaultSub?: string;
  defaultChap?: string;
  existingSubjects: string[];
  chaptersBySubject: Map<string, string[]>;
  onClose: () => void;
}

export const QuestionEditorModal: React.FC<QuestionEditorModalProps> = ({
  open,
  question,
  defaultSub = '',
  defaultChap = '',
  existingSubjects,
  chaptersBySubject,
  onClose,
}) => {
  const { bi } = useBi();
  const user = useAuthStore((s) => s.user);
  const { pushToast, confirm } = useUiStore();
  const subMemKey = `question_editor_new_sub_${user?.id || 'anon'}`;
  const chapMemKey = `question_editor_new_chap_${user?.id || 'anon'}`;

  const [sub, setSub] = useState('');
  const [chap, setChap] = useState('');
  const [type, setType] = useState<QuestionType>(
    () =>
      readSelectMemory('question_editor_new_type', 'mcq', [
        'mcq',
        'multi',
        'tf',
        'fill',
        'qa',
      ]) as QuestionType,
  );
  const [stem, setStem] = useState('');
  const [options, setOptions] = useState<string[]>(['', '', '', '']);
  const [ansSet, setAnsSet] = useState<Set<string>>(new Set());
  const [tfAns, setTfAns] = useState<'T' | 'F' | ''>('');
  const [fillBlanks, setFillBlanks] = useState<string[]>(['']);
  const [qaAns, setQaAns] = useState('');
  const [explanation, setExplanation] = useState('');
  const [psg, setPsg] = useState('');
  const [media, setMedia] = useState<MediaItem[]>([]);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [showMediaPreview, setShowMediaPreview] = useState(false);
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);

  const stemRef = useRef<HTMLTextAreaElement | null>(null);
  const expRef = useRef<HTMLTextAreaElement | null>(null);
  const qaRef = useRef<HTMLTextAreaElement | null>(null);
  const imgInputRef = useRef<HTMLInputElement | null>(null);
  const uploadTargetRef = useRef<'stem' | 'explanation' | 'qa'>('stem');
  const mediaRef = useRef<MediaItem[]>([]);
  const editorSessionRef = useRef(0);

  useEffect(() => {
    mediaRef.current = media;
  }, [media]);

  const loadFromQuestion = (q: LocalQuestion | null) => {
    editorSessionRef.current += 1;
    setUploadingCount(0);
    setShowMediaPreview(false);
    setErr('');
    if (!q) {
      const rememberedSub = readSelectMemory(subMemKey, '');
      const initialSub =
        defaultSub ||
        (rememberedSub && existingSubjects.includes(rememberedSub) ? rememberedSub : '') ||
        existingSubjects[0] ||
        '';
      setSub(initialSub);
      const chaps = initialSub ? chaptersBySubject.get(initialSub) || [] : [];
      const rememberedChap = readSelectMemory(chapMemKey, '');
      const initialChap =
        defaultChap ||
        (rememberedChap && chaps.includes(rememberedChap) ? rememberedChap : '') ||
        chaps[0] ||
        '';
      setChap(initialChap);
      const rememberedType = readSelectMemory('question_editor_new_type', 'mcq', [
        'mcq',
        'multi',
        'tf',
        'fill',
        'qa',
      ]) as QuestionType;
      setType(rememberedType);
      setStem('');
      setOptions(['', '', '', '']);
      setAnsSet(new Set());
      setTfAns('');
      setFillBlanks(['']);
      setQaAns('');
      setExplanation('');
      setPsg('');
      setMedia([]);
      mediaRef.current = [];
      return;
    }
    setSub(q.sub);
    setChap(q.chap);
    setType(q.type);
    setStem(q.q);
    setOptions(q.o.length ? [...q.o] : ['', '', '', '']);
    setAnsSet(new Set(q.type === 'mcq' || q.type === 'multi' ? q.a.toUpperCase().split('') : []));
    setTfAns(q.type === 'tf' ? (q.a.toUpperCase() === 'F' ? 'F' : 'T') : '');
    if (q.type === 'fill') {
      const parsed = parseFillBlanks(q.a);
      setFillBlanks(parsed.length ? parsed.map((b) => b.join('|')) : ['']);
    } else {
      setFillBlanks(['']);
    }
    setQaAns(q.type === 'qa' ? q.a : '');
    setExplanation(q.d || '');
    setPsg(q.psg || '');
    const initialMedia = Array.isArray(q.media) ? [...q.media] : [];
    setMedia(initialMedia);
    mediaRef.current = initialMedia;
  };

  useEffect(() => {
    if (open) {
      loadFromQuestion(question);
    } else {
      editorSessionRef.current += 1;
      setUploadingCount(0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, question?.id]);

  const insertPlaceholderAtCursor = (
    target: 'stem' | 'explanation' | 'qa',
    key: string,
  ) => {
    const token = `[${key}]`;
    const ref =
      target === 'stem' ? stemRef : target === 'explanation' ? expRef : qaRef;
    const setter =
      target === 'stem' ? setStem : target === 'explanation' ? setExplanation : setQaAns;
    const el = ref.current;
    setter((prev) => {
      if (el && typeof el.selectionStart === 'number' && typeof el.selectionEnd === 'number') {
        const start = el.selectionStart;
        const end = el.selectionEnd;
        const before = prev.slice(0, start);
        const after = prev.slice(end);
        const needPreSpace = before.length > 0 && !/[\s\n]$/.test(before);
        const needPostSpace = after.length > 0 && !/^[\s\n]/.test(after);
        const inserted = `${needPreSpace ? '\n' : ''}${token}${needPostSpace ? '\n' : ''}`;
        const nextCursor = start + inserted.length;
        requestAnimationFrame(() => {
          el.focus();
          el.setSelectionRange(nextCursor, nextCursor);
        });
        return before + inserted + after;
      }
      return prev.trim() ? `${prev.trimEnd()}\n${token}` : token;
    });
  };

  const uploadImagesForTarget = async (
    blobs: Array<{ blob: Blob; name?: string }>,
    target: 'stem' | 'explanation' | 'qa',
  ) => {
    if (!blobs.length) return;
    const session = editorSessionRef.current;
    const expectedUserId = getSyncEngine()?.userId;
    setUploadingCount((c) => c + blobs.length);
    try {
      for (const entry of blobs) {
        try {
          const uploaded = await uploadMediaImage(entry.blob, {
            filename: entry.name,
            expectedUserId,
          });
          if (session !== editorSessionRef.current) return;
          const nextKey = allocateNextMediaKey(mediaRef.current, '图');
          const newItem: MediaItem = {
            type: 'img',
            key: nextKey,
            src: uploaded.url,
            alt: nextKey,
          };
          const updated = [...mediaRef.current, newItem];
          mediaRef.current = updated;
          setMedia(updated);
          insertPlaceholderAtCursor(target, nextKey);
          pushToast(
            bi(`已上传并插入 [${nextKey}]`, `Uploaded and inserted [${nextKey}]`),
            'success',
          );
        } catch (e) {
          if (session !== editorSessionRef.current) return;
          const msg = e instanceof Error ? e.message : String(e);
          pushToast(bi(`图片上传失败：${msg}`, `Image upload failed: ${msg}`), 'error');
        } finally {
          if (session === editorSessionRef.current) {
            setUploadingCount((c) => Math.max(0, c - 1));
          }
        }
      }
    } catch {
      // handled per-image above
    }
  };

  const triggerImagePicker = (target: 'stem' | 'explanation' | 'qa') => {
    uploadTargetRef.current = target;
    imgInputRef.current?.click();
  };

  const handleTextareaPaste = (
    e: React.ClipboardEvent<HTMLTextAreaElement>,
    target: 'stem' | 'explanation' | 'qa',
  ) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const ALLOWED_PASTE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
    const images: Array<{ blob: Blob; name?: string }> = [];
    for (let i = 0; i < items.length; i += 1) {
      const it = items[i];
      if (it.kind === 'file' && ALLOWED_PASTE_MIMES.has(it.type.toLowerCase())) {
        const file = it.getAsFile();
        if (file && file.size > 0) {
          images.push({ blob: file, name: file.name || 'paste.png' });
        }
      }
    }
    if (images.length > 0) {
      e.preventDefault();
      void uploadImagesForTarget(images, target);
    }
  };

  const handleRemoveMedia = (key: string) => {
    const next = mediaRef.current.filter((m) => m.key !== key);
    mediaRef.current = next;
    setMedia(next);
    setStem((prev) => stripMediaPlaceholder(prev, key));
    setExplanation((prev) => stripMediaPlaceholder(prev, key));
    setQaAns((prev) => stripMediaPlaceholder(prev, key));
    setOptions((prev) => prev.map((o) => stripMediaPlaceholder(o, key)));
    setPsg((prev) => stripMediaPlaceholder(prev, key));
  };

  const getMediaUsageLabels = (key: string): string[] => {
    const m = key.trim().match(/^(图|表|fig|figure|image|img|table)\s*(\d+)$/i);
    let rx: RegExp;
    if (m) {
      const prefix = m[1].toLowerCase();
      const aliases =
        prefix === '表' || prefix === 'table'
          ? '(?:表|table)'
          : '(?:图|fig|figure|image|img)';
      rx = new RegExp(`[\\[【]${aliases}\\s*${m[2]}[\\]】]`, 'i');
    } else {
      const escaped = key.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (!escaped) return [];
      rx = new RegExp(`[\\[【]${escaped}[\\]】]`, 'i');
    }
    const tags: string[] = [];
    if (rx.test(stem)) tags.push(bi('题干', 'Stem'));
    if (rx.test(explanation)) tags.push(bi('解析', 'Exp'));
    if (type === 'qa' && rx.test(qaAns)) tags.push(bi('答案', 'Ans'));
    if ((type === 'mcq' || type === 'multi') && options.some((o) => rx.test(o))) {
      tags.push(bi('选项', 'Opt'));
    }
    return tags;
  };

  const handleTypeSwitch = (nextType: QuestionType) => {
    setType(nextType);
    writeSelectMemory('question_editor_new_type', nextType);
    if (nextType === 'mcq' && ansSet.size > 1) {
      const first = Array.from(ansSet)[0];
      setAnsSet(first ? new Set([first]) : new Set());
    }
    if ((nextType === 'mcq' || nextType === 'multi') && options.length < 2) {
      setOptions(['', '', '', '']);
    }
  };

  const toggleLetter = (letter: string) => {
    if (type === 'mcq') {
      setAnsSet(new Set([letter]));
    } else {
      const next = new Set(ansSet);
      if (next.has(letter)) next.delete(letter);
      else next.add(letter);
      setAnsSet(next);
    }
  };

  const removeOptionAt = (idx: number) => {
    setOptions((prev) => prev.filter((_, i) => i !== idx));
    setAnsSet((prev) => {
      const next = new Set<string>();
      for (const letter of prev) {
        const code = letter.charCodeAt(0) - 65;
        if (code < idx) next.add(letter);
        else if (code > idx) next.add(String.fromCharCode(65 + code - 1));
      }
      return next;
    });
  };

  const handleSave = async (keepOpenForNext: boolean) => {
    setErr('');
    const cleanSub = sub.trim();
    const cleanChap = chap.trim();
    const cleanStem = stem.trim();
    if (!cleanSub || !cleanChap || !cleanStem) {
      setErr(bi('科目、章节与题干不能为空。', 'Subject, chapter, and stem are required.'));
      return;
    }
    if (!isSafeKey(cleanSub)) {
      setErr(bi('科目名称不合法，请更换其他名称。', 'Invalid subject name.'));
      return;
    }
    if (!isSafeKey(cleanChap)) {
      setErr(bi('章节名称不合法，请更换其他名称。', 'Invalid chapter name.'));
      return;
    }
    if (cleanSub.length > 200) {
      setErr(bi('科目名称不能超过 200 个字符。', 'Subject name cannot exceed 200 characters.'));
      return;
    }
    if (cleanChap.length > 200) {
      setErr(bi('章节名称不能超过 200 个字符。', 'Chapter name cannot exceed 200 characters.'));
      return;
    }
    if (cleanStem.length > 20000) {
      setErr(bi('题干长度不能超过 20000 个字符。', 'Question stem cannot exceed 20000 characters.'));
      return;
    }

    let finalOpts: string[] = [];
    let finalAns = '';

    if (type === 'tf') {
      if (!tfAns) {
        setErr(bi('请选择判断题的标准答案。', 'Select True or False answer.'));
        return;
      }
      finalAns = tfAns;
    } else if (type === 'fill') {
      const cleanedBlanks = fillBlanks.map((b) => b.trim()).filter(Boolean);
      const serialized = serializeFillBlanks(cleanedBlanks);
      if (!serialized) {
        setErr(bi('请至少填写一个空位的标准答案（同义词用 | 分隔）。', 'At least one fill-in answer is required.'));
        return;
      }
      if (serialized.length > 2000) {
        setErr(bi('填空题答案总长度不能超过 2000 字符。', 'Answer exceeds 2000 chars.'));
        return;
      }
      finalAns = serialized;
    } else if (type === 'qa') {
      const cleanQa = qaAns.trim();
      if (!cleanQa) {
        setErr(bi('请填写问答题的参考答案。', 'Reference answer is required.'));
        return;
      }
      if (cleanQa.length > 20000) {
        setErr(bi('参考答案不能超过 20000 字符。', 'Answer exceeds 20000 chars.'));
        return;
      }
      finalAns = cleanQa;
    } else {
      let optionErr = '';
      const packed: Array<{ text: string; checked: boolean }> = [];
      options.forEach((raw, idx) => {
        const letter = String.fromCharCode(65 + idx);
        const text = raw.trim();
        if (text) packed.push({ text, checked: ansSet.has(letter) });
        else if (ansSet.has(letter) && !optionErr) {
          optionErr = bi(`选项 ${letter} 为空但被勾选为正确答案。`, `Option ${letter} is empty.`);
        }
      });
      if (optionErr) {
        setErr(optionErr);
        return;
      }
      if (packed.length < 2) {
        setErr(bi('选择题至少需要 2 个非空选项。', 'At least 2 non-empty options required.'));
        return;
      }
      finalOpts = packed.map((x) => x.text);
      const selectedLetters = packed
        .map((x, idx) => (x.checked ? String.fromCharCode(65 + idx) : ''))
        .filter(Boolean);
      if (!selectedLetters.length) {
        setErr(bi('请至少勾选一个正确选项。', 'Select at least one correct option.'));
        return;
      }
      if (type === 'mcq' && selectedLetters.length > 1) {
        setErr(bi('单选题只能有一个正确答案。', 'Single choice allows only one answer.'));
        return;
      }
      finalAns = selectedLetters.sort().join('');
    }

    const engine = getSyncEngine();
    if (!engine || (user?.id && engine.userId !== user.id)) return;
    if (uploadingCount > 0) {
      setErr(bi('图片仍在上传中，请稍候片刻再保存。', 'Wait for image upload to finish before saving.'));
      return;
    }

    const nextQ: Question = {
      id: question?.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `q-${Date.now()}`),
      type,
      q: cleanStem,
      o: finalOpts,
      a: finalAns,
      sub: cleanSub,
      chap: cleanChap,
      d: explanation.trim(),
      ...(media.length > 0 ? { media } : {}),
      ...(psg.trim() ? { psg: psg.trim() } : {}),
      ...(typeof question?.selfCheck === 'boolean' ? { selfCheck: question.selfCheck } : {}),
      _editedAt: Date.now(),
    };

    setSaving(true);
    try {
      await engine.upsertQuestions([nextQ], Boolean(question));
      if (!question) {
        writeSelectMemory(subMemKey, cleanSub);
        writeSelectMemory(chapMemKey, cleanChap);
      }
      pushToast(question ? bi('题目已更新', 'Question updated') : bi('题目已添加', 'Question added'), 'success');
      if (keepOpenForNext && !question) {
        editorSessionRef.current += 1;
        setStem('');
        setOptions(['', '', '', '']);
        setAnsSet(new Set());
        setTfAns('');
        setFillBlanks(['']);
        setQaAns('');
        setExplanation('');
        setPsg('');
        setMedia([]);
        mediaRef.current = [];
        setShowMediaPreview(false);
      } else {
        onClose();
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setErr(bi(`保存失败：${msg}`, `Save failed: ${msg}`));
      pushToast(bi(`保存失败：${msg}`, `Save failed: ${msg}`), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSoftDelete = async () => {
    if (!question) return;
    const ok = await confirm({
      title: bi('移入回收站', 'Move to Trash'),
      message: bi('确定将这道题移入回收站吗？日后可在回收站恢复。', 'Move this question to Trash?'),
      danger: true,
    });
    if (!ok) return;
    const engine = getSyncEngine();
    if (!engine || (user?.id && engine.userId !== user.id)) return;
    try {
      await engine.softDeleteQuestions([question.id]);
      pushToast(bi('已移入回收站', 'Moved to Trash'), 'info');
      onClose();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      pushToast(bi(`操作失败：${msg}`, `Action failed: ${msg}`), 'error');
    }
  };

  const availableChaps = chaptersBySubject.get(sub.trim()) || [];

  return (
    <Modal
      open={open}
      onClose={onClose}
      closeOnBackdrop={false}
      closeOnEsc={false}
      title={question ? bi('编辑题目', 'Edit Question') : bi('新增题目', 'New Question')}
      size="lg"
      footer={
        <div className="w-full flex flex-wrap items-center justify-between gap-2">
          <div>
            {question && (
              <Button variant="ghost" size="sm" onClick={handleSoftDelete} className="text-red-600 hover:bg-red-500/10">
                <Trash2 className="w-3.5 h-3.5" />
                {bi('删除此题', 'Trash')}
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={onClose}>
              {bi('取消', 'Cancel')}
            </Button>
            {!question && (
              <Button
                variant="outline"
                size="sm"
                loading={saving}
                disabled={uploadingCount > 0}
                onClick={() => void handleSave(true)}
              >
                {bi('保存并继续新增', 'Save & Add Another')}
              </Button>
            )}
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              disabled={uploadingCount > 0}
              onClick={() => void handleSave(false)}
            >
              {uploadingCount > 0 ? bi('图片上传中…', 'Uploading…') : bi('保存题目', 'Save')}
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        <input
          ref={imgInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          multiple
          className="hidden"
          onChange={(e) => {
            const files = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = '';
            if (files.length > 0) {
              void uploadImagesForTarget(
                files.map((f) => ({ blob: f, name: f.name })),
                uploadTargetRef.current,
              );
            }
          }}
        />
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-medium text-ink-muted mb-1">{bi('科目', 'Subject')}</label>
            <ComboSelect
              ariaLabel={bi('科目', 'Subject')}
              testId="qe-sub-combobox"
              dropdownTestId="qe-sub-dropdown"
              value={sub}
              onChange={(nextSub) => setSub(nextSub)}
              onSelectOption={(pickedSub) => {
                const nextChaps = chaptersBySubject.get(pickedSub) || [];
                const curChap = chap.trim();
                if (!curChap || (nextChaps.length > 0 && !nextChaps.includes(curChap))) {
                  setChap(nextChaps[0] || '');
                }
                if (!question) {
                  writeSelectMemory(subMemKey, pickedSub);
                  if (nextChaps[0]) writeSelectMemory(chapMemKey, nextChaps[0]);
                }
              }}
              options={existingSubjects}
              placeholder={bi('选择或输入新科目', 'Subject name')}
              createLabelPrefix={bi('使用新科目', 'Create subject')}
              emptyLabel={bi('暂无可选科目，直接输入即可新建', 'Type a new subject name')}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-ink-muted mb-1">{bi('章节', 'Chapter')}</label>
            <ComboSelect
              ariaLabel={bi('章节', 'Chapter')}
              testId="qe-chap-combobox"
              dropdownTestId="qe-chap-dropdown"
              value={chap}
              onChange={(nextChap) => setChap(nextChap)}
              onSelectOption={(pickedChap) => {
                if (!question) writeSelectMemory(chapMemKey, pickedChap);
              }}
              options={availableChaps}
              placeholder={bi('选择或输入新章节', 'Chapter name')}
              createLabelPrefix={bi('使用新章节', 'Create chapter')}
              emptyLabel={bi('当前科目暂无章节，直接输入即可新建', 'Type a new chapter name')}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-ink-muted mb-1">{bi('题型', 'Type')}</label>
            <CustomSelect
              fullWidth
              ariaLabel={bi('题型', 'Type')}
              value={type}
              onChange={(v) => handleTypeSwitch(v as QuestionType)}
              options={[
                { value: 'mcq', label: bi('单选题 (mcq)', 'Single Choice') },
                { value: 'multi', label: bi('多选题 (multi)', 'Multiple Choice') },
                { value: 'tf', label: bi('判断题 (tf)', 'True / False') },
                { value: 'fill', label: bi('填空题 (fill)', 'Fill in Blank') },
                { value: 'qa', label: bi('问答题 (qa)', 'Q&A / Subjective') },
              ]}
            />
          </div>
        </div>

        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
            <label className="text-xs font-medium text-ink-muted">
              {bi('题干（支持 Ctrl+V 直接粘贴截图）', 'Question Stem (Ctrl+V to paste image)')}
            </label>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={saving}
              data-testid="qe-upload-stem-img"
              onClick={() => triggerImagePicker('stem')}
            >
              <ImagePlus className="w-3.5 h-3.5 text-accent" />
              {bi('插入图片', 'Insert Image')}
            </Button>
          </div>
          <textarea
            ref={stemRef}
            rows={3}
            value={stem}
            onChange={(e) => setStem(e.target.value)}
            onPaste={(e) => handleTextareaPaste(e, 'stem')}
            placeholder={bi('输入题干文本，可直接粘贴截图或点击右上角插入图片…', 'Enter stem or paste a screenshot directly…')}
            className="w-full p-3 rounded-xl bg-canvas border border-line text-base sm:text-sm text-ink outline-none focus:border-accent resize-y"
          />
        </div>

        {(type === 'mcq' || type === 'multi') && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-ink-muted">
                {bi('选项与标准答案', 'Options & Answer')}
              </label>
              {options.length < 16 && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setOptions((prev) => [...prev, ''])}
                >
                  <Plus className="w-3.5 h-3.5" />
                  {bi('增加选项', 'Add Option')}
                </Button>
              )}
            </div>
            <div className="space-y-2">
              {options.map((opt, idx) => {
                const letter = String.fromCharCode(65 + idx);
                const checked = ansSet.has(letter);
                return (
                  <div key={idx} className="flex items-center gap-1.5 sm:gap-2">
                    <span className="w-5 sm:w-6 text-xs font-mono font-semibold text-ink-muted text-center flex-shrink-0">
                      {letter}.
                    </span>
                    <input
                      value={opt}
                      onChange={(e) => {
                        const copy = [...options];
                        copy[idx] = e.target.value;
                        setOptions(copy);
                      }}
                      placeholder={`${bi('选项内容', 'Option')} ${letter}`}
                      className="flex-1 min-w-0 h-10 sm:h-9 px-2.5 sm:px-3 rounded-xl bg-canvas border border-line text-base sm:text-sm text-ink outline-none focus:border-accent"
                    />
                    <label className="flex items-center gap-1.5 px-2 sm:px-2.5 h-9 rounded-xl border border-line bg-surface-muted/40 text-xs cursor-pointer select-none whitespace-nowrap flex-shrink-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleLetter(letter)}
                        className="accent-[var(--accent)]"
                      />
                      <span>{bi('正确', 'Correct')}</span>
                    </label>
                    {options.length > 2 && (
                      <button
                        type="button"
                        onClick={() => removeOptionAt(idx)}
                        className="p-1.5 text-ink-muted hover:text-red-500 flex-shrink-0"
                        aria-label="Remove option"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {type === 'tf' && (
          <div>
            <label className="block text-xs font-medium text-ink-muted mb-1.5">{bi('标准答案', 'Correct Answer')}</label>
            <div className="grid grid-cols-2 gap-3">
              {(['T', 'F'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setTfAns(v)}
                  className={`h-10 rounded-xl border text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors ${
                    tfAns === v
                      ? 'border-accent bg-accent-soft text-accent'
                      : 'border-line bg-canvas text-ink-muted hover:text-ink'
                  }`}
                >
                  <TrueFalseMark ok={v === 'T'} className="w-4 h-4" />
                  <span>{v === 'T' ? bi('正确 (True)', 'True (T)') : bi('错误 (False)', 'False (F)')}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {type === 'fill' && (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-medium text-ink-muted">
                {bi('填空标准答案（每空可填多个同义词，用 | 分隔）', 'Blank Answers (separate synonyms with |)')}
              </label>
              <div className="flex items-center gap-1.5">
                {countStemBlanks(stem) > fillBlanks.length && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      const need = Math.min(12, countStemBlanks(stem));
                      setFillBlanks((prev) => {
                        const next = [...prev];
                        while (next.length < need) next.push('');
                        return next;
                      });
                    }}
                  >
                    {bi(`按题干扩展至 ${Math.min(12, countStemBlanks(stem))} 空`, `Match ${Math.min(12, countStemBlanks(stem))} blanks`)}
                  </Button>
                )}
                {fillBlanks.length < 12 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="add-fill-blank-btn"
                    onClick={() => setFillBlanks((prev) => [...prev, ''])}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {bi('添加空位', 'Add Blank')}
                  </Button>
                )}
              </div>
            </div>

            <div className="space-y-2">
              {fillBlanks.map((blankVal, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <span className="px-2 h-9 rounded-lg bg-surface-muted border border-line text-xs font-mono font-semibold text-ink-muted inline-flex items-center flex-shrink-0">
                    {bi(`第 ${idx + 1} 空`, `#${idx + 1}`)}
                  </span>
                  <input
                    value={blankVal}
                    onChange={(e) => {
                      const copy = [...fillBlanks];
                      copy[idx] = e.target.value;
                      setFillBlanks(copy);
                    }}
                    data-testid={`fill-editor-blank-${idx}`}
                    placeholder={idx === 0 ? 'TCP|传输控制协议' : bi(`第 ${idx + 1} 空标准答案…`, `Blank #${idx + 1} answer…`)}
                    className="flex-1 min-w-0 h-10 sm:h-9 px-3 rounded-xl bg-canvas border border-line text-base sm:text-sm text-ink outline-none focus:border-accent"
                  />
                  {fillBlanks.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setFillBlanks((prev) => prev.filter((_, i) => i !== idx))}
                      className="p-1.5 text-ink-muted hover:text-red-500 flex-shrink-0"
                      aria-label="Remove blank"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {type === 'qa' && (
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
              <label className="text-xs font-medium text-ink-muted">
                {bi('参考答案（支持多行文本与 Ctrl+V 贴图）', 'Reference Answer (multiline & paste image)')}
              </label>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={saving}
                data-testid="qe-upload-qa-img"
                onClick={() => triggerImagePicker('qa')}
              >
                <ImagePlus className="w-3.5 h-3.5 text-accent" />
                {bi('插入图片', 'Insert Image')}
              </Button>
            </div>
            <textarea
              ref={qaRef}
              rows={5}
              value={qaAns}
              onChange={(e) => setQaAns(e.target.value)}
              onPaste={(e) => handleTextareaPaste(e, 'qa')}
              data-testid="qa-answer-input"
              placeholder={bi('输入问答题的完整参考答案或得分要点，方便直接在题库背诵查看…', 'Enter full model answer or key grading points…')}
              className="w-full p-3 rounded-xl bg-canvas border border-line text-base sm:text-sm text-ink outline-none focus:border-accent resize-y leading-relaxed"
            />
          </div>
        )}

        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
            <label className="text-xs font-medium text-ink-muted">
              {bi('解析（可选，支持 Ctrl+V 贴图）', 'Explanation (optional, Ctrl+V to paste image)')}
            </label>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={saving}
              data-testid="qe-upload-exp-img"
              onClick={() => triggerImagePicker('explanation')}
            >
              <ImagePlus className="w-3.5 h-3.5 text-accent" />
              {bi('插入图片', 'Insert Image')}
            </Button>
          </div>
          <textarea
            ref={expRef}
            rows={3}
            value={explanation}
            onChange={(e) => setExplanation(e.target.value)}
            onPaste={(e) => handleTextareaPaste(e, 'explanation')}
            placeholder={bi('解题思路、推导过程或记忆要点，可直接粘贴解析配图…', 'Explanation, derivation, or paste diagram…')}
            className="w-full p-3 rounded-xl bg-canvas border border-line text-sm text-ink outline-none focus:border-accent resize-y"
          />
        </div>

        {(media.length > 0 || uploadingCount > 0) && (
          <div className="p-3 rounded-xl border border-line bg-canvas/70 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-medium text-ink">
                <span>{bi(`题目配图与媒体 (${media.length})`, `Attached Media (${media.length})`)}</span>
                {uploadingCount > 0 && (
                  <span className="inline-flex items-center gap-1 text-accent">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    {bi(`正在上传 ${uploadingCount} 张…`, `Uploading ${uploadingCount}…`)}
                  </span>
                )}
              </div>
              {media.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowMediaPreview((v) => !v)}
                  className="text-[11px] text-accent hover:underline"
                >
                  {showMediaPreview ? bi('收起图文预览', 'Hide Preview') : bi('预览图文效果', 'Preview Rendered')}
                </button>
              )}
            </div>

            {media.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {media.map((item) => {
                  const usages = getMediaUsageLabels(item.key);
                  return (
                    <div
                      key={item.key}
                      className="flex items-center gap-2.5 p-2 rounded-xl border border-line bg-surface"
                    >
                      {item.type === 'table' ? (
                        <div className="w-12 h-12 rounded-lg border border-line bg-surface-muted flex items-center justify-center text-[11px] font-mono text-ink-muted flex-shrink-0">
                          [{item.key}]
                        </div>
                      ) : isSafeImgUrl(item.src) ? (
                        <img
                          src={item.src}
                          alt={item.alt || item.key}
                          referrerPolicy="no-referrer"
                          className="w-12 h-12 rounded-lg border border-line bg-white object-contain flex-shrink-0"
                        />
                      ) : (
                        <div className="w-12 h-12 rounded-lg border border-line bg-surface-muted flex items-center justify-center text-[10px] font-mono text-ink-muted flex-shrink-0">
                          [{item.key}]
                        </div>
                      )}
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-mono font-semibold text-ink">[{item.key}]</span>
                          {usages.length > 0 ? (
                            usages.map((u) => (
                              <span
                                key={u}
                                className="px-1.5 py-0.5 rounded bg-accent-soft text-accent text-[10px] font-medium"
                              >
                                {u}
                              </span>
                            ))
                          ) : (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px]">
                              {bi('未插入文本', 'Unplaced')}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
                          <button
                            type="button"
                            onClick={() => insertPlaceholderAtCursor('stem', item.key)}
                            className="text-ink-muted hover:text-accent"
                          >
                            {bi('插到题干', '+Stem')}
                          </button>
                          <span className="text-line">/</span>
                          <button
                            type="button"
                            onClick={() => insertPlaceholderAtCursor('explanation', item.key)}
                            className="text-ink-muted hover:text-accent"
                          >
                            {bi('插到解析', '+Exp')}
                          </button>
                          {type === 'qa' && (
                            <>
                              <span className="text-line">/</span>
                              <button
                                type="button"
                                onClick={() => insertPlaceholderAtCursor('qa', item.key)}
                                className="text-ink-muted hover:text-accent"
                              >
                                {bi('插到答案', '+Ans')}
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRemoveMedia(item.key)}
                        className="p-1 text-ink-muted hover:text-red-500 flex-shrink-0"
                        title={bi('移除此配图及占位符', 'Remove media & placeholder')}
                        aria-label={`Remove ${item.key}`}
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {showMediaPreview && media.length > 0 && (
              <div className="p-3 rounded-xl border border-line bg-surface space-y-2.5 text-xs">
                <div>
                  <div className="text-[11px] font-semibold text-ink-muted mb-1">{bi('题干预览', 'Stem Preview')}</div>
                  <div className="text-sm text-ink">
                    <MediaContent text={stem} media={media} compact />
                  </div>
                </div>
                {explanation.trim() && (
                  <div className="pt-2 border-t border-line/70">
                    <div className="text-[11px] font-semibold text-ink-muted mb-1">{bi('解析预览', 'Explanation Preview')}</div>
                    <div className="text-xs text-ink">
                      <MediaContent text={explanation} media={media} compact />
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        <details className="text-xs">
          <summary className="cursor-pointer text-ink-muted hover:text-ink select-none font-medium">
            {bi('附加阅读材料 Passage（可选）', 'Attach Reading Passage (optional)')}
          </summary>
          <textarea
            rows={3}
            value={psg}
            onChange={(e) => setPsg(e.target.value)}
            placeholder={bi('若有配套短文，作答时会自动开启左右分栏对照…', 'Shown in split pane alongside the question…')}
            className="mt-2 w-full p-3 rounded-xl bg-canvas border border-line text-sm text-ink outline-none focus:border-accent resize-y"
          />
        </details>

        {err && (
          <div className="px-3 py-2 rounded-xl bg-red-500/10 border border-red-500/20 text-xs text-red-600 dark:text-red-400">
            {err}
          </div>
        )}
      </div>
    </Modal>
  );
};
