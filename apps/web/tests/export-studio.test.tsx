import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import type { Question } from '@qs/shared';
import {
  buildClipboardExportText,
  executeBankExport,
  readImageDimensions,
  shuffleQuestionOptions,
  summarizeQuestionsMedia,
} from '@/lib/exportBank';
import { extractTextFromFile, sanitizeImportedBank, parseLooseJson } from '@/lib/parsers';
import { QuizFontSettingsBlock, ThemePaletteSettingRow } from '@/components/ui/AppearanceControls';
import { PrintExportModal } from '@/features/library/PrintExportModal';
import { useUiStore } from '@/store/useUiStore';

beforeAll(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

// Valid 1x1 red PNG bytes (67 bytes)
const SAMPLE_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const SAMPLE_PNG_DATA_URL = `data:image/png;base64,${SAMPLE_PNG_B64}`;

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function readBlobAsArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

async function readBlobAsText(blob: Blob): Promise<string> {
  if (typeof blob.text === 'function') return blob.text();
  const buf = await readBlobAsArrayBuffer(blob);
  return new TextDecoder('utf-8').decode(buf);
}

const SAMPLE_QUESTIONS: Question[] = [
  {
    id: 'q-img-1',
    type: 'mcq',
    sub: '生物化学',
    chap: '第一章 酶动力学',
    q: '如图所示 [图1]，竞争性抑制剂对米氏曲线的影响是？',
    o: ['Km增大，Vmax不变', 'Km不变，Vmax减小', 'Km减小，Vmax不变', 'Km与Vmax均减小'],
    a: 'A',
    d: '竞争性抑制剂与底物竞争活性中心，解析图示见 [图2]。',
    media: [
      { type: 'img', key: '图1', src: '/media/u/u1/enzyme_curve.png', alt: '米氏曲线' },
      { type: 'img', key: '图2', src: SAMPLE_PNG_DATA_URL, alt: '双倒数图' },
    ],
  },
  {
    id: 'q-table-2',
    type: 'multi',
    sub: '生物化学',
    chap: '第一章 酶动力学',
    psg: '结合以下实验数据 [表1] 回答问题。',
    q: '下列关于该实验数据的分析正确的有？（复用配图 [图1]）',
    o: ['组别A速率最高', '组别B处于抑制状态', '曲线完全相同', '温度升高必失活'],
    a: 'AB',
    d: 'A 和 B 符合实验趋势。',
    media: [
      { type: 'img', key: '图1', src: '/media/u/u1/enzyme_curve.png', alt: '复用曲线' },
      {
        type: 'table',
        key: '表1',
        caption: '酶活性数据',
        html: '<table><tr><th>组别</th><th>速率</th></tr><tr><td>A</td><td>12.5</td></tr></table>',
      },
    ],
  },
  {
    id: 'q-qa-3',
    type: 'qa',
    sub: '计算机网络',
    chap: '第二章 传输层',
    q: '简述 TCP 三次握手的作用。',
    o: [],
    a: '同步双方初始序列号并确认双方收发能力正常，避免历史失效连接请求造成资源浪费。',
    d: '重点答出双向确认与防失效连接。',
  },
];

describe('Multi-format & media-preserving bank export engine', () => {
  beforeEach(() => {
    const pngBytes = b64ToBytes(SAMPLE_PNG_B64);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/media/u/u1/enzyme_curve.png')) {
          return new Response(new Blob([pngBytes as BlobPart], { type: 'image/png' }), {
            status: 200,
            headers: { 'Content-Type': 'image/png' },
          });
        }
        return new Response('not found', { status: 404 });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('summarizes media counts accurately and parses PNG binary dimensions', () => {
    const summary = summarizeQuestionsMedia(SAMPLE_QUESTIONS);
    expect(summary.questionsWithImages).toBe(2);
    expect(summary.totalImageRefs).toBe(3);
    expect(summary.uniqueImageCount).toBe(2); // deduplicated shared /media/u/u1/enzyme_curve.png
    expect(summary.tableCount).toBe(1);

    const dims = readImageDimensions(b64ToBytes(SAMPLE_PNG_B64));
    expect(dims).toEqual({ width: 1, height: 1 });
  });

  it('exports a lossless ZIP bundle with images/ that round-trips cleanly back through our importer', async () => {
    const res = await executeBankExport(
      SAMPLE_QUESTIONS,
      {
        format: 'zip_bundle',
        title: '生化与计网导出',
        answerMode: 'inline',
        includeExplanations: true,
        includePassages: true,
        imageMode: 'include',
        groupBySubjectChapter: true,
        includeExamHeader: false,
        includeStudyMeta: false,
        shuffleQuestions: false,
        shuffleOptions: false,
      },
      { skipDownload: true },
    );

    expect(res.filename.endsWith('.zip')).toBe(true);
    expect(res.questionCount).toBe(3);
    expect(res.imageCount).toBe(2);
    expect(res.failedImageCount).toBe(0);
    expect(res.blob).toBeTruthy();

    const zipBuf = await readBlobAsArrayBuffer(res.blob!);
    const zip = await JSZip.loadAsync(zipBuf);
    const names = Object.keys(zip.files);
    expect(names).toContain('questions.json');
    expect(names).toContain('questions.md');
    expect(names).toContain('README.txt');
    const imageFiles = names.filter((n) => n.startsWith('images/') && n.endsWith('.png'));
    expect(imageFiles).toHaveLength(2);

    // Prove 100% lossless round-trip back through extractTextFromFile + sanitizeImportedBank
    const zipFile = new File([zipBuf], res.filename, { type: 'application/zip' });
    const extracted = await extractTextFromFile(zipFile);
    expect(extracted.kind).toBe('json');
    const parsed = parseLooseJson(extracted.text);
    const sanitized = sanitizeImportedBank(parsed.data, '默认', '默认', {
      uploadedMediaByName: extracted.zipMediaByName,
    });
    expect(sanitized.questions).toHaveLength(3);
    const q1 = sanitized.questions.find((q) => q.id === 'q-img-1');
    expect(q1?.media).toHaveLength(2);
    expect(q1?.media?.[0].type === 'img' && q1.media[0].src.startsWith('data:image/png;base64,')).toBe(true);
    expect(sanitized.stats.missingMediaNames || []).toHaveLength(0);
  });

  it('exports valid Word (.docx) with embedded word/media images, tables, and answerMode=end/none', async () => {
    const endRes = await executeBankExport(
      SAMPLE_QUESTIONS,
      {
        format: 'docx',
        title: '期中模拟卷',
        answerMode: 'end',
        includeExplanations: true,
        includePassages: true,
        imageMode: 'include',
        groupBySubjectChapter: true,
        includeExamHeader: true,
        includeStudyMeta: false,
        shuffleQuestions: false,
        shuffleOptions: false,
        accentHex: '#0F766E',
      },
      { skipDownload: true },
    );
    expect(endRes.filename.endsWith('.docx')).toBe(true);
    expect(endRes.imageCount).toBe(2);

    const docxZip = await JSZip.loadAsync(await readBlobAsArrayBuffer(endRes.blob!));
    expect(docxZip.file('[Content_Types].xml')).toBeTruthy();
    expect(docxZip.file('word/document.xml')).toBeTruthy();
    expect(docxZip.file('word/_rels/document.xml.rels')).toBeTruthy();
    const docXml = await docxZip.file('word/document.xml')!.async('string');
    expect(docXml).toContain('<w:drawing>');
    expect(docXml).toContain('<w:tbl>');
    expect(docXml).toContain('<w:pageBreakBefore/>');
    expect(docXml).toContain('参考答案与解析');
    expect(docXml).toContain('姓名：');
    const embeddedImgs = Object.keys(docxZip.files).filter(
      (f) => !docxZip.files[f].dir && f.startsWith('word/media/'),
    );
    expect(embeddedImgs).toHaveLength(2);

    // Blank exam mode (answerMode = 'none') must NOT leak answers or explanations
    const blankRes = await executeBankExport(
      SAMPLE_QUESTIONS,
      {
        format: 'docx',
        title: '空白试卷',
        answerMode: 'none',
        includeExplanations: false,
        includePassages: true,
        imageMode: 'include',
        groupBySubjectChapter: true,
        includeExamHeader: true,
        includeStudyMeta: false,
        shuffleQuestions: false,
        shuffleOptions: false,
      },
      { skipDownload: true },
    );
    const blankZip = await JSZip.loadAsync(await readBlobAsArrayBuffer(blankRes.blob!));
    const blankXml = await blankZip.file('word/document.xml')!.async('string');
    expect(blankXml).not.toContain('参考答案与解析');
    expect(blankXml).not.toContain('同步双方初始序列号');
    expect(blankXml).not.toContain('竞争性抑制剂与底物竞争');
  });

  it('embeds Base64 images in single-file JSON and honors answer/image toggles across JSON, HTML, MD, CSV, and Anki', async () => {
    // JSON with embedded Base64 images & omitted answers
    const jsonRes = await executeBankExport(
      SAMPLE_QUESTIONS,
      {
        format: 'json',
        answerMode: 'none',
        includeExplanations: false,
        includePassages: true,
        imageMode: 'include',
        groupBySubjectChapter: true,
        includeExamHeader: false,
        includeStudyMeta: false,
        shuffleQuestions: false,
        shuffleOptions: false,
      },
      { skipDownload: true },
    );
    const jsonObj = JSON.parse(await readBlobAsText(jsonRes.blob!));
    const exportedQ1 = jsonObj['生物化学']['第一章 酶动力学'][0];
    expect(exportedQ1.a).toBe('');
    expect(exportedQ1.d).toBe('');
    expect(exportedQ1.media[0].src.startsWith('data:image/png;base64,')).toBe(true);

    // Standalone HTML with embedded images + interactive answer toggle
    const htmlRes = await executeBankExport(
      SAMPLE_QUESTIONS,
      {
        format: 'html',
        answerMode: 'inline',
        includeExplanations: true,
        includePassages: true,
        imageMode: 'include',
        groupBySubjectChapter: true,
        includeExamHeader: false,
        includeStudyMeta: false,
        shuffleQuestions: false,
        shuffleOptions: false,
        accentHex: '#BE185D',
      },
      { skipDownload: true },
    );
    const htmlText = await readBlobAsText(htmlRes.blob!);
    expect(htmlText).toContain('data:image/png;base64,');
    expect(htmlText).toContain('toggleAnsBtn');
    expect(htmlText).toContain('#BE185D');

    // CSV with UTF-8 BOM and no answer columns when answerMode='none'
    const csvRes = await executeBankExport(
      SAMPLE_QUESTIONS,
      {
        format: 'csv',
        answerMode: 'none',
        includeExplanations: false,
        includePassages: true,
        imageMode: 'include',
        groupBySubjectChapter: true,
        includeExamHeader: false,
        includeStudyMeta: false,
        shuffleQuestions: false,
        shuffleOptions: false,
      },
      { skipDownload: true },
    );
    const csvBytes = new Uint8Array(await readBlobAsArrayBuffer(csvRes.blob!));
    expect(Array.from(csvBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const csvText = await readBlobAsText(csvRes.blob!);
    expect(csvText.split('\r\n')[0]).not.toContain('答案');

    // Anki ZIP with collection.media/
    const ankiRes = await executeBankExport(
      SAMPLE_QUESTIONS,
      {
        format: 'anki',
        answerMode: 'inline',
        includeExplanations: true,
        includePassages: true,
        imageMode: 'include',
        groupBySubjectChapter: true,
        includeExamHeader: false,
        includeStudyMeta: false,
        shuffleQuestions: false,
        shuffleOptions: false,
      },
      { skipDownload: true },
    );
    expect(ankiRes.filename.endsWith('.zip')).toBe(true);
    const ankiZip = await JSZip.loadAsync(await readBlobAsArrayBuffer(ankiRes.blob!));
    expect(ankiZip.file('anki_deck.tsv')).toBeTruthy();
    const ankiMedia = Object.keys(ankiZip.files).filter(
      (f) => !ankiZip.files[f].dir && f.startsWith('collection.media/'),
    );
    expect(ankiMedia).toHaveLength(2);

    // Clipboard text respects answerMode='none'
    const clipBlank = buildClipboardExportText(SAMPLE_QUESTIONS, {
      format: 'markdown',
      answerMode: 'none',
      includeExplanations: false,
      includePassages: true,
      imageMode: 'none',
      groupBySubjectChapter: true,
      includeExamHeader: false,
      includeStudyMeta: false,
      shuffleQuestions: false,
      shuffleOptions: false,
    });
    expect(clipBlank).toContain('竞争性抑制剂对米氏曲线的影响');
    expect(clipBlank).not.toContain('同步双方初始序列号');
  });

  it('shuffles options while accurately remapping MCQ and Multi-choice answer letters', () => {
    const origMulti = SAMPLE_QUESTIONS[1];
    const origCorrectTexts = new Set(
      origMulti.a.split('').map((ch) => origMulti.o[ch.charCodeAt(0) - 65]),
    );
    for (let i = 0; i < 15; i++) {
      const shuffled = shuffleQuestionOptions(origMulti);
      expect(shuffled.o).toHaveLength(origMulti.o.length);
      const nextCorrectTexts = new Set(
        shuffled.a.split('').map((ch) => shuffled.o[ch.charCodeAt(0) - 65]),
      );
      expect(nextCorrectTexts).toEqual(origCorrectTexts);
    }
  });
});

describe('Collapsible Settings rows & Export Studio UI', () => {
  const roots: Array<{ unmount: () => void }> = [];

  function mount(node: React.ReactElement) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(node);
    });
    const handle = {
      container,
      unmount: () => {
        act(() => {
          root.unmount();
        });
        container.remove();
      },
    };
    roots.push(handle);
    return handle;
  }

  beforeEach(() => {
    localStorage.clear();
    useUiStore.setState({ theme: 'light', palette: 'default', quizFontSize: 'base' });
    const pngBytes = b64ToBytes(SAMPLE_PNG_B64);
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(new Blob([pngBytes as BlobPart], { type: 'image/png' }), {
            status: 200,
            headers: { 'Content-Type': 'image/png' },
          }),
      ),
    );
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:mock-export'),
      revokeObjectURL: vi.fn(),
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  });

  afterEach(() => {
    while (roots.length) roots.pop()?.unmount();
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('starts collapsed by default in Settings and smoothly expands Theme Palette & Quiz Font on click', () => {
    const view = mount(
      <div>
        <ThemePaletteSettingRow collapsible />
        <QuizFontSettingsBlock collapsible />
      </div>,
    );

    const paletteToggle = view.container.querySelector(
      '[data-testid="settings-palette-toggle"]',
    ) as HTMLButtonElement;
    const fontToggle = view.container.querySelector(
      '[data-testid="settings-quiz-font-toggle"]',
    ) as HTMLButtonElement;

    expect(paletteToggle.getAttribute('aria-expanded')).toBe('false');
    expect(fontToggle.getAttribute('aria-expanded')).toBe('false');

    act(() => {
      paletteToggle.click();
      fontToggle.click();
    });

    expect(paletteToggle.getAttribute('aria-expanded')).toBe('true');
    expect(fontToggle.getAttribute('aria-expanded')).toBe('true');

    const roseBtn = view.container.querySelector(
      '[data-testid="palette-option-rose"]',
    ) as HTMLButtonElement;
    const lgBtn = view.container.querySelector(
      '[data-testid="settings-font-lg"]',
    ) as HTMLButtonElement;
    act(() => {
      roseBtn.click();
      lgBtn.click();
    });
    expect(useUiStore.getState().palette).toBe('rose');
    expect(useUiStore.getState().quizFontSize).toBe('lg');
  });

  it('opens Export Studio pre-scoped to multi-selected questions and completes theme-adaptive morph animation', async () => {
    vi.useFakeTimers();
    try {
      mount(
        <PrintExportModal
          open
          questions={SAMPLE_QUESTIONS}
          subjects={['生物化学', '计算机网络']}
          selectedQuestions={[SAMPLE_QUESTIONS[0], SAMPLE_QUESTIONS[1]]}
          initialPreset={{
            kind: 'selected',
            questions: [SAMPLE_QUESTIONS[0], SAMPLE_QUESTIONS[1]],
          }}
          onClose={() => undefined}
        />,
      );

      const summary = document.body.querySelector('[data-testid="export-scope-summary"]');
      expect(summary?.textContent).toContain('2');
      expect(summary?.textContent).toContain('2 张原图');

      // Switch to Word DOCX + No answers
      const docxBtn = document.body.querySelector(
        '[data-testid="export-format-docx"]',
      ) as HTMLButtonElement;
      const noAnsBtn = document.body.querySelector(
        '[data-testid="export-answer-none"]',
      ) as HTMLButtonElement;
      act(() => {
        docxBtn.click();
        noAnsBtn.click();
      });

      const capsule = document.body.querySelector('[data-testid="export-morph-capsule"]');
      expect(capsule?.getAttribute('data-phase')).toBe('idle');

      const submitBtn = document.body.querySelector(
        '[data-testid="export-submit-btn"]',
      ) as HTMLButtonElement;
      act(() => {
        submitBtn.click();
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(750);
      });

      expect(capsule?.getAttribute('data-phase')).toBe('done');
      expect(capsule?.textContent).toContain('导出完成');
      expect(capsule?.textContent).toContain('2 题');
      expect(capsule?.textContent).toContain('2 张图');
    } finally {
      vi.useRealTimers();
    }
  });
});
