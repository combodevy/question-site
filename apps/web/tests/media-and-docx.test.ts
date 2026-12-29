import { describe, expect, it, vi } from 'vitest';
import type { MediaItem, Question } from '@qs/shared';
import {
  SAFE_IMG_URL_RE,
  allocateNextMediaKey,
  parseMediaSegments,
  stripMediaPlaceholder,
} from '../src/lib/text';
import {
  AI_IMPORT_PROMPT,
  BANK_TEMPLATE_JSON,
  bindExtractedImagesToQuestions,
  buildAiFormatPrompt,
  dataUrlToBlob,
  extractDocxHtmlToStructuredText,
  openPrintableSheet,
  parseLooseJson,
  parsePlainTextQuestions,
  sanitizeImportedBank,
  type ExtractedDocxImage,
} from '../src/lib/parsers';
import { uploadMediaBatch } from '../src/lib/mediaUpload';
import { mediaApi } from '../src/lib/api';

const SAMPLE_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';

describe('Question media upload, stem/explanation rendering, and Word (.docx) image extraction', () => {
  it('SAFE_IMG_URL_RE allows same-origin /media/ raster images and blocks traversal, SVG, and script URLs', () => {
    expect(SAFE_IMG_URL_RE.test('/media/u/0123456789abcdef/0123456789abcdef0123456789abcdef.webp')).toBe(true);
    expect(SAFE_IMG_URL_RE.test('/media/u/0123456789abcdef/0123456789abcdef0123456789abcdef.png')).toBe(true);
    expect(SAFE_IMG_URL_RE.test('/media/diagram-1.jpg')).toBe(true);
    expect(SAFE_IMG_URL_RE.test('https://quiz.devy.cc.cd/media/a.png')).toBe(true);
    expect(SAFE_IMG_URL_RE.test(SAMPLE_PNG_DATA_URL)).toBe(true);

    // Blocked unsafe URLs
    expect(SAFE_IMG_URL_RE.test('/media/../admin.html')).toBe(false);
    expect(SAFE_IMG_URL_RE.test('/media/u/0123456789abcdef/evil.svg')).toBe(false);
    expect(SAFE_IMG_URL_RE.test('/media/u/0123456789abcdef/a.png?x=1')).toBe(false);
    expect(SAFE_IMG_URL_RE.test('//evil.com/x.png')).toBe(false);
    expect(SAFE_IMG_URL_RE.test('http://insecure.example/x.png')).toBe(false);
    expect(SAFE_IMG_URL_RE.test('javascript:alert(1)')).toBe(false);
    expect(SAFE_IMG_URL_RE.test('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);
  });

  it('allocateNextMediaKey and stripMediaPlaceholder manage keys cleanly without collisions', () => {
    const media: MediaItem[] = [
      { type: 'img', key: '图1', src: '/media/u/0123456789abcdef/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.webp' },
      { type: 'img', key: '图3', src: '/media/u/0123456789abcdef/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.webp' },
    ];
    expect(allocateNextMediaKey(media, '图')).toBe('图4');
    expect(allocateNextMediaKey([], '图')).toBe('图1');

    expect(stripMediaPlaceholder('如图所示\n[图1]\n请问电压是？', '图1')).toBe('如图所示\n\n请问电压是？');
    expect(stripMediaPlaceholder('参考 [fig 3] 和 [图1]', '图3')).toBe('参考和 [图1]');
  });

  it('parseMediaSegments renders stem image [图1] and explanation image [图2] independently', () => {
    const media: MediaItem[] = [
      { type: 'img', key: '图1', src: '/media/u/0123456789abcdef/11111111111111111111111111111111.webp', alt: '题干图' },
      { type: 'img', key: '图2', src: '/media/u/0123456789abcdef/22222222222222222222222222222222.png', alt: '解析图' },
    ];
    const stemSegs = parseMediaSegments('观察下图：\n[图1]\n求电流大小。', media);
    expect(stemSegs.filter((s) => s.kind === 'img').map((s) => s.kind === 'img' && s.key)).toEqual(['图1']);

    const expSegs = parseMediaSegments('等效电路见 [图2]，由欧姆定律得 2A。', media);
    expect(expSegs.filter((s) => s.kind === 'img').map((s) => s.kind === 'img' && s.key)).toEqual(['图2']);
  });

  it('extracts Word .docx HTML with inline/block stem & explanation images and auto-numbered lists, then binds per-question [图1]/[图2]', () => {
    const docxHtml = `
      <ol>
        <li>
          <p>如图所示电路，求电流 I：<img src="__QS_DOCX_IMG_0__" /></p>
          <ol>
            <li>1A</li>
            <li>2A</li>
            <li>3A</li>
            <li>4A</li>
          </ol>
          <p>答案：B</p>
          <p>解析：</p>
          <p><img src="__QS_DOCX_IMG_1__" /></p>
          <p>根据欧姆定律 I = U / R = 2A。</p>
        </li>
        <li>
          <p>第二题复用了首图 <img src="__QS_DOCX_IMG_0__" />，对吗？</p>
          <p>答案：对</p>
        </li>
      </ol>
    `;

    const structured = extractDocxHtmlToStructuredText(docxHtml);
    const parsed = parsePlainTextQuestions(structured, '电工基础', '第一章');
    expect(parsed.questions).toHaveLength(2);
    expect(parsed.questions[0].type).toBe('mcq');
    expect(parsed.questions[0].o).toEqual(['1A', '2A', '3A', '4A']);
    expect(parsed.questions[0].a).toBe('B');
    expect(parsed.questions[0].d).toContain('__QS_DOCX_IMG_1__');
    expect(parsed.questions[0].d).toContain('根据欧姆定律');
    expect(parsed.questions[1].type).toBe('tf');
    expect(parsed.questions[1].a).toBe('T');

    const img0: ExtractedDocxImage = {
      token: '__QS_DOCX_IMG_0__',
      blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
      mime: 'image/png',
      previewDataUrl: SAMPLE_PNG_DATA_URL,
    };
    const img1: ExtractedDocxImage = {
      token: '__QS_DOCX_IMG_1__',
      blob: new Blob([new Uint8Array([4, 5, 6])], { type: 'image/png' }),
      mime: 'image/png',
      previewDataUrl: `${SAMPLE_PNG_DATA_URL} `, // distinct key for test
    };
    // Keep previewDataUrl valid base64 distinct strings
    img1.previewDataUrl =
      'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';

    const bound = bindExtractedImagesToQuestions(parsed.questions, [img0, img1]);
    expect(bound.boundImageCount).toBe(3); // Q1 has 图1+图2, Q2 has 图1
    expect(bound.pendingBlobBySrc.size).toBe(2); // Only 2 distinct previewDataUrls!

    const q1 = bound.questions[0];
    expect(q1.q).toContain('[图1]');
    expect(q1.d).toContain('[图2]');
    expect(q1.media?.map((m) => m.key)).toEqual(['图1', '图2']);

    const q2 = bound.questions[1];
    expect(q2.q).toContain('[图1]');
    expect(q2.media?.map((m) => m.key)).toEqual(['图1']);
  });

  it('uploadMediaBatch deduplicates identical blobs client-side and reports progress', async () => {
    const sameBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const otherBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 8, 7, 6]);
    const uploadSpy = vi
      .spyOn(mediaApi, 'upload')
      .mockImplementationOnce(async () => ({
        ok: true,
        url: '/media/u/0123456789abcdef/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png',
        mime: 'image/png',
        size: 8,
        deduplicated: false,
      }))
      .mockImplementationOnce(async () => ({
        ok: true,
        url: '/media/u/0123456789abcdef/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png',
        mime: 'image/png',
        size: 8,
        deduplicated: false,
      }));

    const progressEvents: Array<[number, number]> = [];
    const urls = await uploadMediaBatch(
      [
        { id: 'slot-1', blob: new Blob([sameBytes], { type: 'image/png' }) },
        { id: 'slot-2', blob: new Blob([sameBytes], { type: 'image/png' }) },
        { id: 'slot-3', blob: new Blob([otherBytes], { type: 'image/png' }) },
      ],
      {
        concurrency: 2,
        onProgress: (done, total) => progressEvents.push([done, total]),
      },
    );

    expect(uploadSpy).toHaveBeenCalledTimes(2);
    expect(urls.get('slot-1')).toBe('/media/u/0123456789abcdef/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png');
    expect(urls.get('slot-2')).toBe('/media/u/0123456789abcdef/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png');
    expect(urls.get('slot-3')).toBe('/media/u/0123456789abcdef/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png');
    expect(progressEvents[0]).toEqual([0, 2]);
    expect(progressEvents[progressEvents.length - 1]).toEqual([2, 2]);
    uploadSpy.mockRestore();
  });

  it('openPrintableSheet renders stem image in exam mode without leaking explanation image, and renders both when explanations are shown', () => {
    const writtenHtml: string[] = [];
    const fakeWin = {
      document: {
        open: vi.fn(),
        write: (html: string) => writtenHtml.push(html),
        close: vi.fn(),
      },
    };
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(fakeWin as unknown as Window);

    const q: Question = {
      id: 'q-print-1',
      type: 'mcq',
      q: '看图选答案：[图1]',
      o: ['选项 A', '选项 B'],
      a: 'A',
      sub: '物理',
      chap: '力学',
      d: '受力分析如图 [图2] 所示。',
      media: [
        { type: 'img', key: '图1', src: '/media/u/0123456789abcdef/11111111111111111111111111111111.webp' },
        { type: 'img', key: '图2', src: '/media/u/0123456789abcdef/22222222222222222222222222222222.webp' },
      ],
    };

    // Exam sheet (no answers/explanations) -> MUST show 图1, MUST NOT leak 图2!
    openPrintableSheet([q], { showAnswers: false, showExplanations: false });
    expect(writtenHtml[0]).toContain('11111111111111111111111111111111.webp');
    expect(writtenHtml[0]).not.toContain('22222222222222222222222222222222.webp');

    // Answer key sheet -> MUST show both 图1 (in stem) and 图2 (in explanation)
    openPrintableSheet([q], { showAnswers: true, showExplanations: true });
    expect(writtenHtml[1]).toContain('11111111111111111111111111111111.webp');
    expect(writtenHtml[1]).toContain('22222222222222222222222222222222.webp');

    openSpy.mockRestore();
  });

  it('BANK_TEMPLATE_JSON parses cleanly with media table and AI_IMPORT_PROMPT covers stem/explanation images and anti-hallucination rule', () => {
    const loose = parseLooseJson(BANK_TEMPLATE_JSON);
    expect(loose.data).not.toBeNull();
    const san = sanitizeImportedBank(loose.data);
    expect(san.stats.ignored).toBe(0);
    expect(san.questions.length).toBeGreaterThanOrEqual(5);
    const qaWithTable = san.questions.find((q) => q.id === 'net-105');
    expect(qaWithTable?.media?.[0]?.type).toBe('table');

    expect(AI_IMPORT_PROMPT).toContain('不要自行杜撰新题');
    expect(AI_IMPORT_PROMPT).toContain('[图1]');
    expect(AI_IMPORT_PROMPT).toContain('[图2]');
    expect(AI_IMPORT_PROMPT).toContain('/media/u/');
    expect(AI_IMPORT_PROMPT).toContain('https://');
    expect(AI_IMPORT_PROMPT).toContain('严禁编造假 URL');

    const withImgs = buildAiFormatPrompt([
      { name: 'fig1.png', url: '/media/u/0123456789abcdef/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.webp' },
    ]);
    expect(withImgs).toContain('1. fig1.png -> /media/u/0123456789abcdef/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.webp');
  });

  it('sanitizeImportedBank auto-binds uploaded local filenames to /media/u/... while preserving https:// and rejecting unknown names', () => {
    const raw = {
      物理: {
        第一章: [
          {
            id: 'q-bind-1',
            type: 'mcq',
            q: '如图 [图1]，外链 [图2]，未知 [图3]',
            o: ['A', 'B'],
            a: 'A',
            d: '解析 [图4]',
            media: [
              { type: 'img', key: '图1', src: 'fig1.png' },
              { type: 'img', key: '图2', src: 'https://cdn.example.com/ok.png' },
              { type: 'img', key: '图3', src: 'not-uploaded.png' },
              { type: 'img', key: '图4', src: './images/EXP_2.JPG' },
            ],
          },
        ],
      },
    };
    const san = sanitizeImportedBank(raw, '默认', '默认', {
      uploadedMediaByName: {
        'fig1.png': '/media/u/0123456789abcdef/11111111111111111111111111111111.webp',
        'exp_2.jpg': '/media/u/0123456789abcdef/22222222222222222222222222222222.webp',
      },
    });
    expect(san.questions).toHaveLength(1);
    expect(san.questions[0].media).toEqual([
      { type: 'img', key: '图1', src: '/media/u/0123456789abcdef/11111111111111111111111111111111.webp' },
      { type: 'img', key: '图2', src: 'https://cdn.example.com/ok.png' },
      { type: 'img', key: '图4', src: '/media/u/0123456789abcdef/22222222222222222222222222222222.webp' },
    ]);

    expect(dataUrlToBlob(SAMPLE_PNG_DATA_URL)?.type).toBe('image/png');
    expect(dataUrlToBlob('data:image/svg+xml;base64,PHN2Zz4=')).toBeNull();
  });
});
