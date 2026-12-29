import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MediaItem, Question } from '@qs/shared';
import {
  SAFE_IMG_URL_RE,
  allocateNextMediaKey,
  getUnreferencedMedia,
  normalizeMediaKey,
  parseMediaSegments,
  stripMediaPlaceholder,
} from '../src/lib/text';
import { MediaContent } from '../src/components/ui/MediaContent';
import {
  AI_IMPORT_PROMPT,
  BANK_TEMPLATE_JSON,
  bindExtractedImagesToQuestions,
  buildAiFormatPrompt,
  dataUrlToBlob,
  extractDocxHtmlStructured,
  extractDocxHtmlToStructuredText,
  extractTextFromFile,
  openPrintableSheet,
  parseLooseJson,
  parsePlainTextQuestions,
  sanitizeImportedBank,
  type ExtractedDocxImage,
} from '../src/lib/parsers';
import {
  decodeSvgDataUrl,
  sanitizeSvgForRaster,
  uploadMediaBatch,
} from '../src/lib/mediaUpload';
import JSZip from 'jszip';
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
    expect(AI_IMPORT_PROMPT).toContain('.zip');
    expect(AI_IMPORT_PROMPT).toContain('.docx');
    expect(AI_IMPORT_PROMPT).toContain('images/');
    expect(AI_IMPORT_PROMPT).toContain('data:image/svg+xml');
    expect(AI_IMPORT_PROMPT).toContain('[图1]');
    expect(AI_IMPORT_PROMPT).toContain('[图2]');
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

  it('normalizes fig1/img1/Chinese brackets 【图1】 and renders unreferenced stem media without leaking explanation images', () => {
    const serverUrl1 = '/media/u/0123456789abcdef/11111111111111111111111111111111.webp';
    const serverUrl2 = '/media/u/0123456789abcdef/22222222222222222222222222222222.webp';
    const serverUrl3 = '/media/u/0123456789abcdef/33333333333333333333333333333333.webp';

    expect(normalizeMediaKey('fig 1')).toBe('图1');
    expect(normalizeMediaKey('IMG2')).toBe('图2');
    expect(normalizeMediaKey('Table 3')).toBe('表3');

    const media: MediaItem[] = [
      { type: 'img', key: 'fig1', src: serverUrl1, alt: '电路图' },
      { type: 'img', key: '图2', src: serverUrl2, alt: '解析图' },
      { type: 'img', key: 'circuit', src: serverUrl3, alt: '未写占位符的配图' },
    ];

    // Chinese brackets 【fig1】 matches key "fig1"
    const segs = parseMediaSegments('请观察【fig1】回答问题', media);
    expect(segs.some((s) => s.kind === 'img' && s.src === serverUrl1)).toBe(true);

    // Unreferenced media returns ONLY serverUrl3 (never leaks explanation-only serverUrl2)
    const unref = getUnreferencedMedia({
      q: '请观察【fig1】回答问题',
      o: ['A', 'B'],
      a: 'A',
      d: '详见【图2】推导',
      media,
    });
    expect(unref.map((m) => (m.type !== 'table' ? m.src : ''))).toEqual([serverUrl3]);

    // Rendered stem HTML in QuizView includes serverUrl1 + unreferenced serverUrl3, and NOT explanation-only serverUrl2
    const stemHtml = renderToStaticMarkup(
      React.createElement(MediaContent, {
        text: '请观察【fig1】回答问题',
        media,
        extraMedia: unref,
      }),
    );
    expect(stemHtml).toContain(serverUrl1);
    expect(stemHtml).toContain(serverUrl3);
    expect(stemHtml).not.toContain(serverUrl2);

    // Rendered explanation HTML includes serverUrl2
    const expHtml = renderToStaticMarkup(
      React.createElement(MediaContent, {
        text: '详见【图2】推导',
        media,
      }),
    );
    expect(expHtml).toContain(serverUrl2);
  });

  it('supports AI shorthand image/images fields, Markdown images in JSON & TXT/MD, and reports missingMediaNames', () => {
    const u1 = '/media/u/0123456789abcdef/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.webp';
    const u2 = '/media/u/0123456789abcdef/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.webp';
    const uploaded = { 'q1.png': u1, 'exp1.jpg': u2 };

    // 1. JSON with AI shorthand `image` + Markdown image in explanation + one missing local file
    const rawJson = {
      物理: {
        第一章: [
          {
            id: 'ai-shorthand-1',
            type: 'mcq',
            q: '看图选正确选项',
            image: 'q1.png',
            o: ['1A', '2A'],
            a: 'A',
            d: '分析如下：\n![等效图](exp1.jpg)\n![缺图](missing_fig.png)',
          },
        ],
      },
    };
    const sanJson = sanitizeImportedBank(rawJson, '默认', '默认', {
      uploadedMediaByName: uploaded,
    });
    expect(sanJson.questions).toHaveLength(1);
    expect(sanJson.questions[0].media).toEqual([
      { type: 'img', key: '图1', src: u1 },
      { type: 'img', key: '图2', src: u2, alt: '等效图' },
    ]);
    expect(sanJson.questions[0].d).toContain('[图2]');
    expect(sanJson.stats.missingMediaNames).toEqual(['missing_fig.png']);

    // 2. Plain text / Markdown import with ![alt](local.png) and ![alt](/media/u/...)
    const mdText = `1. 如图所示电路：\n![电路图](q1.png)\nA. 1A\nB. 2A\n答案：B\n解析：见 ![解析图](${u2})`;
    const sanMd = parsePlainTextQuestions(mdText, '电工', '第一章', {
      uploadedMediaByName: uploaded,
    });
    expect(sanMd.questions).toHaveLength(1);
    expect(sanMd.questions[0].q).toContain('[图1]');
    expect(sanMd.questions[0].d).toContain('[图2]');
    expect(sanMd.questions[0].media).toEqual([
      { type: 'img', key: '图1', src: u1, alt: '电路图' },
      { type: 'img', key: '图2', src: u2, alt: '解析图' },
    ]);
  });

  it('extracts one-stop AI .zip pack (questions.json + images/) with automatic relative path binding and pending upload blobs', async () => {
    const zip = new JSZip();
    const pngBytes = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
      0x52,
    ]);
    zip.file(
      'exam_pack/questions.json',
      JSON.stringify({
        物理: {
          第一章: [
            {
              id: 'zip-q1',
              type: 'mcq',
              q: '观察电路图 [图1]，求电流：',
              o: ['1A', '2A'],
              a: 'B',
              d: '等效电路见 [图2]',
              media: [
                { type: 'img', key: '图1', src: 'images/q1_stem.png', alt: '电路图' },
                { type: 'img', key: '图2', src: 'images/q1_exp.png', alt: '等效图' },
              ],
            },
          ],
        },
      }),
    );
    zip.file('exam_pack/images/q1_stem.png', pngBytes);
    zip.file('exam_pack/images/q1_exp.png', new Uint8Array([...pngBytes, 1, 2]));
    zip.file('__MACOSX/exam_pack/._questions.json', 'junk');

    const zipBytes = await zip.generateAsync({ type: 'arraybuffer' });
    const zipFile = new File([zipBytes], 'physics_pack.zip', { type: 'application/zip' });

    const extracted = await extractTextFromFile(zipFile);
    expect(extracted.kind).toBe('json');
    expect(extracted.zipMediaByName?.['images/q1_stem.png']).toMatch(/^data:image\/png;base64,/);
    expect(extracted.zipPendingBlobs?.size).toBe(2);

    const loose = parseLooseJson(extracted.text);
    const san = sanitizeImportedBank(loose.data, '默认', '默认', {
      uploadedMediaByName: extracted.zipMediaByName,
      allowSvgDataUrl: true,
    });
    expect(san.questions).toHaveLength(1);
    expect(san.questions[0].media).toHaveLength(2);
    expect(san.stats.missingMediaNames).toBeUndefined();
    for (const m of san.questions[0].media!) {
      if (m.type !== 'table') {
        expect(extracted.zipPendingBlobs?.has(m.src)).toBe(true);
      }
    }
  });

  it('parses multi-subject/chapter headings, explicit type tags, reading passages, tables, and image-only options from DOCX/HTML/Markdown', async () => {
    const html = `
      <h1>物理</h1>
      <h2>第一章 力学</h2>
      <p>1. [单选] 根据下表数据，哪项正确？</p>
      <table><tr><th>时间(s)</th><th>位移(m)</th></tr><tr><td>1</td><td>5</td></tr></table>
      <p>A.</p><p><img src="${SAMPLE_PNG_DATA_URL}" /></p>
      <p>B. 10m</p>
      <p>答案：A</p>
      <p>解析：从表可知首秒位移 5m。</p>
      <h2>第二章 电磁</h2>
      <p>2. [问答] 阅读材料后作答。</p>
      <p>材料：导体在磁场中做切割磁感线运动会产生感应电动势。</p>
      <p>答案：产生感应电流。</p>
    `;
    const htmlFile = new File([html], 'physics.html', { type: 'text/html' });
    const extracted = await extractTextFromFile(htmlFile);
    expect(extracted.kind).toBe('text');
    expect(extracted.images?.length).toBe(1);
    expect(extracted.tables?.length).toBe(1);

    const parsed = parsePlainTextQuestions(extracted.text, '默认', '默认');
    const bound = bindExtractedImagesToQuestions(
      parsed.questions,
      extracted.images || [],
      extracted.tables || [],
    );
    expect(bound.questions).toHaveLength(2);
    expect(bound.questions[0].sub).toBe('物理');
    expect(bound.questions[0].chap).toBe('第一章 力学');
    expect(bound.questions[0].type).toBe('mcq');
    expect(bound.questions[0].q).toContain('[表1]');
    expect(bound.questions[0].o[0]).toContain('[图1]');
    expect(bound.questions[0].media?.map((m) => m.type).sort()).toEqual(['img', 'table']);

    expect(bound.questions[1].sub).toBe('物理');
    expect(bound.questions[1].chap).toBe('第二章 电磁');
    expect(bound.questions[1].type).toBe('qa');
    expect(bound.questions[1].psg).toContain('切割磁感线');
  });

  it('sanitizeSvgForRaster strips scripts, event handlers, foreignObject, and external hrefs while preserving clean geometry', () => {
    const evilSvg = `
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 200" onload="alert(1)">
        <script>alert('xss')</script>
        <foreignObject width="100" height="100"><div>bad</div></foreignObject>
        <image href="https://evil.example/track.png" width="10" height="10" />
        <line x1="10" y1="10" x2="200" y2="100" stroke="#000" onclick="steal()" />
      </svg>
    `;
    const clean = sanitizeSvgForRaster(evilSvg);
    expect(clean).not.toBeNull();
    expect(clean!.svg).not.toMatch(/script/i);
    expect(clean!.svg).not.toMatch(/foreignobject/i);
    expect(clean!.svg).not.toMatch(/onload|onclick/i);
    expect(clean!.svg).not.toContain('evil.example');
    expect(clean!.svg).toContain('<line');
    expect(clean!.width).toBe(300);
    expect(clean!.height).toBe(200);

    const decoded = decodeSvgDataUrl(
      'data:image/svg+xml;utf8,' + encodeURIComponent('<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"/></svg>'),
    );
    expect(decoded).toContain('<circle');

    // Verify extractDocxHtmlStructured preserves headings and tables
    const structured = extractDocxHtmlStructured('<h1>化学</h1><h2>第一章</h2>');
    expect(structured.text).toContain('# 化学');
    expect(structured.text).toContain('## 第一章');
  });
});
