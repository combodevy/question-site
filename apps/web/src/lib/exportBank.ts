import { formatFillAnswerDisplay, type MediaItem, type Question } from '@qs/shared';
import {
  escapeHtml,
  getUnreferencedMedia,
  isSafeImgUrl,
  naturalCompare,
  parseMediaSegments,
  sanitizeTableHTML,
} from '@/lib/text';

export type ExportFormat =
  | 'zip_bundle'
  | 'docx'
  | 'print_pdf'
  | 'html'
  | 'json'
  | 'markdown'
  | 'csv'
  | 'anki';

export type ExportAnswerMode = 'inline' | 'end' | 'none';
export type ExportImageMode = 'include' | 'link' | 'none';

export interface QuestionStudyMeta {
  wrongCount?: number;
  correctCount?: number;
  starred?: boolean;
}

export interface ExportBankOptions {
  format: ExportFormat;
  title?: string;
  filenameBase?: string;
  answerMode: ExportAnswerMode;
  includeExplanations: boolean;
  includePassages: boolean;
  imageMode: ExportImageMode;
  groupBySubjectChapter: boolean;
  includeExamHeader: boolean;
  includeStudyMeta: boolean;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  accentHex?: string;
  studyMetaMap?: Map<string, QuestionStudyMeta>;
  onProgress?: (progress: ExportProgressInfo) => void;
}

export interface ExportProgressInfo {
  phase: 'preparing' | 'fetching_media' | 'packaging' | 'done';
  percent: number;
  mediaDone: number;
  mediaTotal: number;
  label: string;
}

export interface ExportExecutionResult {
  filename: string;
  blob?: Blob;
  byteSize: number;
  questionCount: number;
  imageCount: number;
  failedImageCount: number;
  openedWindow?: boolean;
  format: ExportFormat;
}

export interface MediaExportSummary {
  questionsWithImages: number;
  totalImageRefs: number;
  uniqueImageCount: number;
  tableCount: number;
}

export interface ResolvedImageAsset {
  originalSrc: string;
  archiveName: string; // e.g. img_001.png
  zipPath: string; // e.g. images/img_001.png
  ankiFilename: string; // e.g. qs_img_001.png
  mime: string;
  ext: string;
  bytes: Uint8Array;
  dataUrl: string;
  widthPx: number;
  heightPx: number;
}

const TYPE_LABEL_ZH: Record<string, string> = {
  mcq: '单选',
  multi: '多选',
  tf: '判断',
  fill: '填空',
  qa: '问答',
};

const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

const EXT_TO_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

/**
 * Inspect questions to count how many questions contain images / unique image assets / tables.
 */
export function summarizeQuestionsMedia(questions: Question[]): MediaExportSummary {
  let questionsWithImages = 0;
  let totalImageRefs = 0;
  let tableCount = 0;
  const uniqueUrls = new Set<string>();

  for (const q of questions) {
    if (!Array.isArray(q.media) || q.media.length === 0) continue;
    let hasImg = false;
    for (const m of q.media) {
      if (!m) continue;
      if (m.type === 'table') {
        tableCount += 1;
      } else if (isSafeImgUrl(m.src)) {
        hasImg = true;
        totalImageRefs += 1;
        uniqueUrls.add(m.src);
      }
    }
    if (hasImg) questionsWithImages += 1;
  }

  return {
    questionsWithImages,
    totalImageRefs,
    uniqueImageCount: uniqueUrls.size,
    tableCount,
  };
}

export function sanitizeExportFilename(raw: string, fallback = 'QuestionBank'): string {
  const clean = String(raw || '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return clean || fallback;
}

export function formatExportBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function uint8ToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let bin = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    bin += String.fromCharCode(...slice);
  }
  return btoa(bin);
}

function base64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const MAX_EXPORT_IMAGE_BYTES = 10 * 1024 * 1024;
const EXPORT_FETCH_TIMEOUT_MS = 15_000;

export const EXPORT_TOOLBAR_SCRIPT =
  "(function(){var p=document.getElementById('printBtn');if(p)p.addEventListener('click',function(){window.print();});var c=document.getElementById('closeBtn');if(c)c.addEventListener('click',function(){window.close();});var t=document.getElementById('toggleAnsBtn');if(t)t.addEventListener('click',function(){document.body.classList.toggle('hide-ans');t.textContent=document.body.classList.contains('hide-ans')?'\\u663e\\u793a\\u7b54\\u6848\\u4e0e\\u89e3\\u6790':'\\u9690\\u85cf\\u7b54\\u6848\\uff08\\u81ea\\u6d4b\\u6a21\\u5f0f\\uff09';});})();";
export const EXPORT_TOOLBAR_SCRIPT_CSP_HASH =
  'sha256-BlBvc6gJq+CRVSYukOaBWbEwhbGyH2JSxB1QacmcFBg=';

function detectValidRasterMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return 'image/gif';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

/**
 * Pure binary header dimension parser (PNG / JPEG / GIF / WebP).
 * Works synchronously in browsers, workers, and Node/jsdom without DOM Image decoding.
 */
export function readImageDimensions(bytes: Uint8Array): { width: number; height: number } {
  const fallback = { width: 640, height: 360 };
  if (bytes.length < 16) return fallback;

  // PNG: bytes 16..23 contain big-endian width & height in IHDR
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes.length >= 24) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const w = view.getUint32(16, false);
    const h = view.getUint32(20, false);
    if (w > 0 && h > 0 && w < 30000 && h < 30000) return { width: w, height: h };
  }

  // GIF: bytes 6..9 little-endian width & height
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes.length >= 10) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const w = view.getUint16(6, true);
    const h = view.getUint16(8, true);
    if (w > 0 && h > 0) return { width: w, height: h };
  }

  // JPEG: scan SOF0..SOF3 markers
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 8 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = bytes[offset + 1];
      offset += 2;
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > bytes.length) break;
      const segLen = (bytes[offset] << 8) | bytes[offset + 1];
      if (segLen < 2 || offset + segLen > bytes.length) break;
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        if (offset + 7 <= bytes.length) {
          const h = (bytes[offset + 3] << 8) | bytes[offset + 4];
          const w = (bytes[offset + 5] << 8) | bytes[offset + 6];
          if (w > 0 && h > 0) return { width: w, height: h };
        }
        break;
      }
      offset += segLen;
    }
  }

  // WebP: RIFF....WEBP VP8 / VP8L / VP8X
  if (
    bytes.length >= 30 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (chunk === 'VP8X' && bytes.length >= 30) {
      const w = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const h = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      if (w > 0 && h > 0) return { width: w, height: h };
    } else if (chunk === 'VP8 ' && bytes.length >= 30) {
      const w = view.getUint16(26, true) & 0x3fff;
      const h = view.getUint16(28, true) & 0x3fff;
      if (w > 0 && h > 0) return { width: w, height: h };
    } else if (chunk === 'VP8L' && bytes.length >= 25) {
      const bits = view.getUint32(21, true);
      const w = (bits & 0x3fff) + 1;
      const h = ((bits >> 14) & 0x3fff) + 1;
      if (w > 0 && h > 0) return { width: w, height: h };
    }
  }

  return fallback;
}

/**
 * Resolve & deduplicate all unique image assets across the export pool.
 * Supports server `/media/u/...` URLs, inline `data:image/...` URIs, and HTTPS URLs.
 */
export async function resolveExportMediaAssets(
  questions: Question[],
  onStep?: (done: number, total: number) => void,
): Promise<{ assets: Map<string, ResolvedImageAsset>; failedUrls: string[] }> {
  const uniqueUrls: string[] = [];
  const seen = new Set<string>();

  for (const q of questions) {
    if (!Array.isArray(q.media)) continue;
    for (const m of q.media) {
      if (!m || m.type === 'table') continue;
      if (isSafeImgUrl(m.src) && !seen.has(m.src)) {
        seen.add(m.src);
        uniqueUrls.push(m.src);
      }
    }
  }

  const assets = new Map<string, ResolvedImageAsset>();
  const failedUrls: string[] = [];
  const total = uniqueUrls.length;
  if (total === 0) return { assets, failedUrls };

  let done = 0;
  let seq = 0;
  const CONCURRENCY = 5;
  let cursor = 0;

  const worker = async () => {
    while (cursor < uniqueUrls.length) {
      const idx = cursor;
      cursor += 1;
      const src = uniqueUrls[idx];
      try {
        let bytes: Uint8Array;
        let mime = 'image/png';

        const dataMatch = src.match(/^data:(image\/(?:png|jpe?g|gif|webp));base64,([A-Za-z0-9+/=\r\n]+)$/i);
        if (dataMatch) {
          bytes = base64ToUint8(dataMatch[2].replace(/\s+/g, ''));
          if (bytes.byteLength === 0 || bytes.byteLength > MAX_EXPORT_IMAGE_BYTES) {
            throw new Error('Invalid image byte size');
          }
          const verifiedMime = detectValidRasterMime(bytes);
          if (!verifiedMime) throw new Error('Invalid raster image signature');
          mime = verifiedMime;
        } else {
          const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
          const timer = controller ? setTimeout(() => controller.abort(), EXPORT_FETCH_TIMEOUT_MS) : null;
          try {
            const resp = await fetch(src, {
              credentials: 'omit',
              redirect: 'error',
              referrerPolicy: 'no-referrer',
              ...(controller ? { signal: controller.signal } : {}),
            });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const cl = Number(resp.headers.get('content-length') || '0');
            if (Number.isFinite(cl) && cl > MAX_EXPORT_IMAGE_BYTES) {
              throw new Error('Image exceeds export size limit');
            }
            if (resp.body && typeof resp.body.getReader === 'function') {
              const reader = resp.body.getReader();
              const chunks: Uint8Array[] = [];
              let received = 0;
              try {
                while (true) {
                  const { done: streamDone, value } = await reader.read();
                  if (streamDone) break;
                  if (value) {
                    received += value.byteLength;
                    if (received > MAX_EXPORT_IMAGE_BYTES) {
                      await reader.cancel().catch(() => undefined);
                      throw new Error('Image exceeds export size limit');
                    }
                    chunks.push(value);
                  }
                }
              } finally {
                reader.releaseLock();
              }
              bytes = new Uint8Array(received);
              let offset = 0;
              for (const chunk of chunks) {
                bytes.set(chunk, offset);
                offset += chunk.byteLength;
              }
            } else {
              const buf = await resp.arrayBuffer();
              bytes = new Uint8Array(buf);
            }
            if (bytes.byteLength === 0 || bytes.byteLength > MAX_EXPORT_IMAGE_BYTES) {
              throw new Error('Invalid image response size');
            }
            const verifiedMime = detectValidRasterMime(bytes);
            if (!verifiedMime) {
              throw new Error('Remote resource is not a valid raster image');
            }
            mime = verifiedMime;
          } finally {
            if (timer) clearTimeout(timer);
          }
        }

        const normMime = mime === 'image/jpg' ? 'image/jpeg' : mime;
        const ext = MIME_TO_EXT[normMime] || 'png';
        seq += 1;
        const padded = String(seq).padStart(3, '0');
        const archiveName = `img_${padded}.${ext}`;
        const dims = readImageDimensions(bytes);
        const dataUrl = dataMatch ? src : `data:${normMime};base64,${uint8ToBase64(bytes)}`;

        assets.set(src, {
          originalSrc: src,
          archiveName,
          zipPath: `images/${archiveName}`,
          ankiFilename: `qs_${archiveName}`,
          mime: normMime,
          ext,
          bytes,
          dataUrl,
          widthPx: dims.width,
          heightPx: dims.height,
        });
      } catch {
        failedUrls.push(src);
      } finally {
        done += 1;
        onStep?.(done, total);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, total) }, () => worker()));
  return { assets, failedUrls };
}

function cryptoRandomInt(maxExclusive: number): number {
  if (maxExclusive <= 1) return 0;
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const arr = new Uint32Array(1);
    const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
    let val = 0;
    do {
      crypto.getRandomValues(arr);
      val = arr[0];
    } while (val >= limit);
    return val % maxExclusive;
  }
  return Math.floor(Math.random() * maxExclusive);
}

function shuffleArray<T>(list: T[]): T[] {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = cryptoRandomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Shuffles choice options for MCQ / Multi questions while accurately remapping answer letters.
 */
export function shuffleQuestionOptions(q: Question): Question {
  if ((q.type !== 'mcq' && q.type !== 'multi') || !Array.isArray(q.o) || q.o.length < 2) {
    return q;
  }
  const indexed = q.o.map((text, origIdx) => ({
    text,
    origLetter: String.fromCharCode(65 + origIdx),
  }));
  const shuffled = shuffleArray(indexed);
  const origToNew = new Map<string, string>();
  shuffled.forEach((item, newIdx) => {
    origToNew.set(item.origLetter, String.fromCharCode(65 + newIdx));
  });

  const answerLetters = q.a
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .split('')
    .map((ch) => origToNew.get(ch) || ch);
  const nextAns =
    q.type === 'multi'
      ? Array.from(new Set(answerLetters)).sort().join('')
      : answerLetters[0] || q.a;

  return {
    ...q,
    o: shuffled.map((item) => item.text),
    a: nextAns,
  };
}

function prepareExportQuestions(
  rawQuestions: Question[],
  opts: ExportBankOptions,
): Question[] {
  let list = rawQuestions.map((q) => {
    const cloned: Question = {
      ...q,
      o: Array.isArray(q.o) ? q.o.slice() : [],
      media: Array.isArray(q.media) ? q.media.map((m) => ({ ...m })) : undefined,
    };
    if (!opts.includePassages) delete cloned.psg;
    if (opts.imageMode === 'none' && cloned.media) {
      const onlyTables = cloned.media.filter((m) => m.type === 'table');
      cloned.media = onlyTables.length > 0 ? onlyTables : undefined;
    }
    return opts.shuffleOptions ? shuffleQuestionOptions(cloned) : cloned;
  });

  if (opts.shuffleQuestions) {
    list = shuffleArray(list);
  } else if (opts.groupBySubjectChapter) {
    list.sort(
      (a, b) => naturalCompare(a.sub, b.sub) || naturalCompare(a.chap, b.chap),
    );
  }
  return list;
}

function formatAnswerPlain(q: Question): string {
  if (q.type === 'tf') return q.a === 'T' ? '正确 (T)' : '错误 (F)';
  if (q.type === 'fill') return formatFillAnswerDisplay(q.a);
  return q.a;
}

function formatStudyMetaText(
  q: Question,
  metaMap?: Map<string, QuestionStudyMeta>,
): string {
  if (!metaMap) return '';
  const m = metaMap.get(q.id);
  if (!m) return '';
  const bits: string[] = [];
  if (m.starred) bits.push('已收藏');
  if ((m.wrongCount || 0) > 0) bits.push(`错 ${m.wrongCount} 次`);
  if ((m.correctCount || 0) > 0) bits.push(`对 ${m.correctCount} 次`);
  return bits.join(' / ');
}

function stripHtmlTags(html: string): string {
  return String(html || '')
    .replace(/<\/tr>/gi, '\n')
    .replace(/<\/(?:td|th)>/gi, ' | ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .trim();
}

function parseTableRows(html: string): string[][] {
  const safe = sanitizeTableHTML(html);
  const rows: string[][] = [];
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(safe, 'text/html');
    const trList = doc.querySelectorAll('tr');
    trList.forEach((tr) => {
      const cells: string[] = [];
      tr.querySelectorAll('th, td').forEach((cell) => {
        cells.push((cell.textContent || '').trim());
      });
      if (cells.length > 0) rows.push(cells);
    });
  }
  if (rows.length > 0) return rows;
  const fallbackLines = stripHtmlTags(safe)
    .split('\n')
    .map((line) =>
      line
        .split('|')
        .map((c) => c.trim())
        .filter(Boolean),
    )
    .filter((r) => r.length > 0);
  return fallbackLines;
}

function tableToMarkdown(html: string, caption?: string): string {
  const rows = parseTableRows(html);
  if (rows.length === 0) return '';
  const colCount = Math.max(...rows.map((r) => r.length));
  const normRow = (r: string[]) =>
    Array.from({ length: colCount }, (_, i) => (r[i] || '').replace(/\|/g, '\\|').replace(/\n+/g, ' '));
  const head = normRow(rows[0]);
  const lines: string[] = [];
  if (caption) lines.push(`*${caption}*`);
  lines.push(`| ${head.join(' | ')} |`);
  lines.push(`| ${head.map(() => '---').join(' | ')} |`);
  for (let i = 1; i < rows.length; i++) {
    lines.push(`| ${normRow(rows[i]).join(' | ')} |`);
  }
  return lines.join('\n');
}

function rewriteMediaForJson(
  questions: Question[],
  assets: Map<string, ResolvedImageAsset>,
  mode: 'zip' | 'inline' | 'link' | 'none',
  opts: ExportBankOptions,
): Record<string, Record<string, Array<Record<string, unknown>>>> {
  const out: Record<string, Record<string, Array<Record<string, unknown>>>> = Object.create(null);

  for (const q of questions) {
    if (!Object.prototype.hasOwnProperty.call(out, q.sub)) out[q.sub] = Object.create(null);
    if (!Object.prototype.hasOwnProperty.call(out[q.sub], q.chap)) out[q.sub][q.chap] = [];

    const item: Record<string, unknown> = {
      id: q.id,
      type: q.type,
      q: q.q,
      o: q.o,
      a: opts.answerMode === 'none' ? '' : q.a,
      d: opts.answerMode === 'none' || !opts.includeExplanations ? '' : q.d,
    };

    if (opts.includePassages && q.psg) item.psg = q.psg;
    if (q.selfCheck) item.selfCheck = true;

    if (Array.isArray(q.media) && q.media.length > 0 && mode !== 'none') {
      const nextMedia: MediaItem[] = [];
      for (const m of q.media) {
        if (m.type === 'table') {
          nextMedia.push({ ...m, html: sanitizeTableHTML(m.html) });
        } else {
          const resolved = assets.get(m.src);
          const nextSrc =
            mode === 'zip' && resolved
              ? resolved.zipPath
              : mode === 'inline' && resolved
                ? resolved.dataUrl
                : m.src;
          nextMedia.push({
            type: 'img',
            key: m.key,
            src: nextSrc,
            ...(m.alt ? { alt: m.alt } : {}),
          });
        }
      }
      if (nextMedia.length > 0) item.media = nextMedia;
    }

    if (opts.includeStudyMeta && opts.studyMetaMap) {
      const meta = opts.studyMetaMap.get(q.id);
      if (meta && (meta.starred || meta.wrongCount || meta.correctCount)) {
        item._studyMeta = meta;
      }
    }

    out[q.sub][q.chap].push(item);
  }

  return out;
}

function renderMarkdownText(
  text: string,
  media: MediaItem[] | undefined,
  assets: Map<string, ResolvedImageAsset>,
  imgTarget: 'zip' | 'inline' | 'link' | 'none',
): string {
  const segs = parseMediaSegments(text, media);
  return segs
    .map((seg) => {
      if (seg.kind === 'text') return seg.text;
      if (seg.kind === 'table') {
        return `\n\n${tableToMarkdown(seg.html, seg.caption)}\n\n`;
      }
      if (imgTarget === 'none') return '';
      const resolved = assets.get(seg.src);
      const rawSrc =
        imgTarget === 'zip' && resolved
          ? resolved.zipPath
          : imgTarget === 'inline' && resolved
            ? resolved.dataUrl
            : seg.src;
      const src = rawSrc.replace(/[()<>\s]/g, (ch) => encodeURIComponent(ch));
      const alt = (seg.alt || seg.key || '配图').replace(/[\[\]()]/g, '');
      return `\n\n![${alt}](${src})\n\n`;
    })
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function buildMarkdownDocument(
  questions: Question[],
  assets: Map<string, ResolvedImageAsset>,
  imgTarget: 'zip' | 'inline' | 'link' | 'none',
  opts: ExportBankOptions,
): string {
  const title = opts.title?.trim() || '题库导出';
  const lines: string[] = [];
  lines.push(`# ${title}`);
  lines.push('');
  lines.push(`> 共 ${questions.length} 题 | 导出日期 ${new Date().toISOString().slice(0, 10)}`);
  if (opts.includeExamHeader) {
    lines.push('');
    lines.push('姓名：______________    学号：______________    得分：______________');
  }
  lines.push('');

  const endAnswers: Array<{ num: number; q: Question }> = [];
  let prevSub = '';
  let prevChap = '';

  questions.forEach((q, idx) => {
    const num = idx + 1;
    if (opts.groupBySubjectChapter && !opts.shuffleQuestions) {
      if (q.sub !== prevSub) {
        lines.push(`## ${q.sub}`);
        lines.push('');
        prevSub = q.sub;
        prevChap = '';
      }
      if (q.chap !== prevChap) {
        lines.push(`### ${q.chap}`);
        lines.push('');
        prevChap = q.chap;
      }
    }

    if (opts.includePassages && q.psg) {
      const psgMd = renderMarkdownText(q.psg, q.media, assets, imgTarget);
      lines.push(
        psgMd
          .split('\n')
          .map((l) => `> ${l}`)
          .join('\n'),
      );
      lines.push('');
    }

    const typeLabel = TYPE_LABEL_ZH[q.type] || q.type;
    const stemMd = renderMarkdownText(q.q, q.media, assets, imgTarget);
    const metaTag = opts.includeStudyMeta ? formatStudyMetaText(q, opts.studyMetaMap) : '';
    const metaSuffix = metaTag ? ` *(${metaTag})*` : '';
    lines.push(`**${num}. [${typeLabel}]** ${stemMd}${metaSuffix}`);

    // Append unreferenced legacy media below stem
    const unref = getUnreferencedMedia(q);
    for (const m of unref) {
      if (m.type === 'table') {
        lines.push('');
        lines.push(tableToMarkdown(m.html, m.caption));
      } else if (imgTarget !== 'none') {
        const resolved = assets.get(m.src);
        const rawSrc =
          imgTarget === 'zip' && resolved
            ? resolved.zipPath
            : imgTarget === 'inline' && resolved
              ? resolved.dataUrl
              : m.src;
        const src = rawSrc.replace(/[()<>\s]/g, (ch) => encodeURIComponent(ch));
        const alt = (m.alt || m.key || '配图').replace(/[\[\]()]/g, '');
        lines.push('');
        lines.push(`![${alt}](${src})`);
      }
    }

    if ((q.type === 'mcq' || q.type === 'multi') && q.o.length > 0) {
      lines.push('');
      q.o.forEach((optText, oi) => {
        const optMd = renderMarkdownText(optText, q.media, assets, imgTarget);
        lines.push(`- **${String.fromCharCode(65 + oi)}.** ${optMd}`);
      });
    }

    if (opts.answerMode === 'inline') {
      const ansBody =
        q.type === 'qa'
          ? renderMarkdownText(q.a, q.media, assets, imgTarget)
          : formatAnswerPlain(q);
      lines.push('');
      lines.push(`**答案：** ${ansBody}`);
      if (opts.includeExplanations && q.d) {
        const expMd = renderMarkdownText(q.d, q.media, assets, imgTarget);
        lines.push(`**解析：** ${expMd}`);
      }
    } else if (opts.answerMode === 'end') {
      endAnswers.push({ num, q });
      lines.push('');
      lines.push('作答：________________________');
    } else {
      lines.push('');
      lines.push('作答：________________________');
    }

    lines.push('');
  });

  if (opts.answerMode === 'end' && endAnswers.length > 0) {
    lines.push('---');
    lines.push('');
    lines.push('## 参考答案与解析');
    lines.push('');
    for (const { num, q } of endAnswers) {
      const ansBody =
        q.type === 'qa'
          ? renderMarkdownText(q.a, q.media, assets, imgTarget)
          : formatAnswerPlain(q);
      lines.push(`**${num}. 答案：** ${ansBody}`);
      if (opts.includeExplanations && q.d) {
        const expMd = renderMarkdownText(q.d, q.media, assets, imgTarget);
        lines.push(`> 解析：${expMd}`);
      }
      lines.push('');
    }
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n');
}

function renderHtmlSegments(
  text: string,
  media: MediaItem[] | undefined,
  assets: Map<string, ResolvedImageAsset>,
  imageMode: ExportImageMode,
): string {
  const segs = parseMediaSegments(text, media);
  return segs
    .map((seg) => {
      if (seg.kind === 'text') return escapeHtml(seg.text);
      if (seg.kind === 'table') {
        const cap = seg.caption ? `<div class="media-cap">${escapeHtml(seg.caption)}</div>` : '';
        return `<div class="media-table">${cap}${seg.html}</div>`;
      }
      if (imageMode === 'none') return '';
      const resolved = assets.get(seg.src);
      const src = imageMode === 'include' && resolved ? resolved.dataUrl : seg.src;
      return `<div class="media-wrap"><img class="media-img" referrerpolicy="no-referrer" src="${escapeHtml(src)}" alt="${escapeHtml(seg.alt)}" /></div>`;
    })
    .join('');
}

export function buildStandaloneHtmlDocument(
  questions: Question[],
  assets: Map<string, ResolvedImageAsset>,
  opts: ExportBankOptions,
  interactiveMode: boolean,
): string {
  const title = escapeHtml(opts.title?.trim() || '题库试卷');
  const accent = /^#[0-9a-fA-F]{6}$/.test(opts.accentHex || '') ? opts.accentHex! : '#0F766E';
  const dateStr = new Date().toISOString().slice(0, 10);

  let prevSub = '';
  let prevChap = '';
  const bodyParts: string[] = [];
  const endAnswerParts: string[] = [];

  questions.forEach((q, idx) => {
    const num = idx + 1;
    if (opts.groupBySubjectChapter && !opts.shuffleQuestions) {
      if (q.sub !== prevSub) {
        bodyParts.push(`<h2 class="sub-h">${escapeHtml(q.sub)}</h2>`);
        prevSub = q.sub;
        prevChap = '';
      }
      if (q.chap !== prevChap) {
        bodyParts.push(`<h3 class="chap-h">${escapeHtml(q.chap)}</h3>`);
        prevChap = q.chap;
      }
    }

    const psgHtml =
      opts.includePassages && q.psg
        ? `<div class="psg">${renderHtmlSegments(q.psg, q.media, assets, opts.imageMode)}</div>`
        : '';

    const unrefHtml = getUnreferencedMedia(q)
      .map((m) => {
        if (m.type === 'table') {
          const cap = m.caption ? `<div class="media-cap">${escapeHtml(m.caption)}</div>` : '';
          return `<div class="media-table">${cap}${sanitizeTableHTML(m.html)}</div>`;
        }
        if (opts.imageMode === 'none') return '';
        const resolved = assets.get(m.src);
        const src = opts.imageMode === 'include' && resolved ? resolved.dataUrl : m.src;
        return `<div class="media-wrap"><img class="media-img" referrerpolicy="no-referrer" src="${escapeHtml(src)}" alt="${escapeHtml(m.alt || m.key)}" /></div>`;
      })
      .join('');

    const stemHtml = renderHtmlSegments(q.q, q.media, assets, opts.imageMode);
    const metaText = opts.includeStudyMeta ? formatStudyMetaText(q, opts.studyMetaMap) : '';
    const metaBadge = metaText ? `<span class="meta-tag">${escapeHtml(metaText)}</span>` : '';

    const optsHtml =
      (q.type === 'mcq' || q.type === 'multi') && q.o.length > 0
        ? `<div class="opts">${q.o
            .map(
              (o, i) =>
                `<div class="opt"><span class="opt-k">${String.fromCharCode(65 + i)}.</span><span>${renderHtmlSegments(o, q.media, assets, opts.imageMode)}</span></div>`,
            )
            .join('')}</div>`
        : '';

    const ansBodyHtml =
      q.type === 'qa'
        ? renderHtmlSegments(q.a, q.media, assets, opts.imageMode)
        : escapeHtml(formatAnswerPlain(q));
    const expHtml =
      opts.includeExplanations && q.d
        ? `<div class="exp"><b>解析：</b><span>${renderHtmlSegments(q.d, q.media, assets, opts.imageMode)}</span></div>`
        : '';

    let footerHtml = '';
    if (opts.answerMode === 'inline') {
      footerHtml = `<div class="ans-box"><div><b>答案：</b><span>${ansBodyHtml}</span></div>${expHtml}</div>`;
    } else if (opts.answerMode === 'end') {
      footerHtml = `<div class="write-line">作答：________________________</div>`;
      endAnswerParts.push(
        `<div class="ans-row"><b>${num}.</b> <span class="ans-val">${ansBodyHtml}</span>${expHtml}</div>`,
      );
    } else {
      footerHtml = `<div class="write-line">作答：________________________</div>`;
    }

    const typeLabel = TYPE_LABEL_ZH[q.type] || q.type;
    bodyParts.push(
      `<article class="q-card">${psgHtml}<div class="stem"><span class="q-num">${num}.</span><span class="q-type">${escapeHtml(typeLabel)}</span><span class="q-text">${stemHtml}</span>${metaBadge}</div>${unrefHtml}${optsHtml}${footerHtml}</article>`,
    );
  });

  const endSection =
    opts.answerMode === 'end' && endAnswerParts.length > 0
      ? `<section class="end-answers"><h2 class="sub-h">参考答案与解析</h2>${endAnswerParts.join('\n')}</section>`
      : '';

  const examHeaderHtml = opts.includeExamHeader
    ? `<div class="exam-fields"><span>姓名：________________</span><span>学号：________________</span><span>得分：________</span></div>`
    : '';

  const hasToggleableAnswers = interactiveMode && opts.answerMode !== 'none';

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta name="referrer" content="no-referrer" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data: https:; script-src '${EXPORT_TOOLBAR_SCRIPT_CSP_HASH}'; base-uri 'none'; form-action 'none'; object-src 'none'" />
<title>${title}</title>
<style>
  :root { --accent: ${accent}; }
  @page { size: A4; margin: 16mm 14mm; }
  * { box-sizing: border-box; }
  body { font: 10.5pt/1.68 "InterVar","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif; color: #18181b; margin: 0; background: #f6f5f1; }
  .toolbar { position: sticky; top: 0; z-index: 20; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 10px 18px; background: rgba(255,255,255,0.92); backdrop-filter: blur(12px); border-bottom: 1px solid #e5e2da; }
  .toolbar button { padding: 7px 14px; border-radius: 999px; border: 1px solid var(--accent); background: var(--accent); color: #fff; font-size: 13px; font-weight: 600; cursor: pointer; }
  .toolbar button.ghost { background: #fff; color: #18181b; border-color: #d4d4d8; }
  .toolbar .info { margin-left: auto; font-size: 12px; color: #71717a; }
  .sheet { max-width: 192mm; margin: 16px auto 28px; padding: 22px 26px; background: #fff; border-radius: 14px; box-shadow: 0 6px 24px -10px rgba(0,0,0,0.08); }
  h1 { text-align: center; font-size: 18pt; margin: 0 0 6px; letter-spacing: -0.01em; }
  .meta { text-align: center; font-size: 9.5pt; color: #64646e; margin-bottom: 14px; border-bottom: 2px solid var(--accent); padding-bottom: 10px; }
  .exam-fields { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 10px; font-size: 10pt; margin: 0 0 14px; padding: 8px 12px; border: 1px dashed #cbd5e1; border-radius: 8px; color: #3f3f46; }
  .sub-h { font-size: 13pt; border-bottom: 1.5px solid #27272a; padding-bottom: 4px; margin: 20px 0 8px; color: #18181b; }
  .chap-h { font-size: 11pt; margin: 12px 0 6px; color: var(--accent); }
  .q-card { padding: 10px 0; border-top: 1px solid #ecebe5; break-inside: avoid; }
  .psg { margin: 0 0 8px; padding: 8px 12px; border-left: 3px solid var(--accent); background: #f8fafc; font-size: 9.8pt; white-space: pre-wrap; border-radius: 0 6px 6px 0; }
  .stem { white-space: pre-wrap; }
  .q-num { font-weight: 700; margin-right: 4px; }
  .q-type { display: inline-block; font-size: 8.5pt; font-weight: 600; padding: 1px 6px; border-radius: 4px; background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--accent); margin-right: 6px; vertical-align: 1px; }
  .meta-tag { display: inline-block; font-size: 8.5pt; color: #71717a; background: #f4f4f5; padding: 1px 6px; border-radius: 4px; margin-left: 8px; }
  .opts { margin: 6px 0 2px 18px; display: flex; flex-direction: column; gap: 3px; }
  .opt { display: flex; gap: 6px; white-space: pre-wrap; }
  .opt-k { font-weight: 600; color: #3f3f46; flex-shrink: 0; }
  .ans-box { margin: 8px 0 0 18px; padding: 7px 10px; border-radius: 8px; background: color-mix(in srgb, var(--accent) 8%, #fff); border-left: 3px solid var(--accent); font-size: 9.5pt; color: #18181b; white-space: pre-wrap; }
  .ans-box b { color: var(--accent); }
  .exp { color: #52525b; margin-top: 4px; }
  .write-line { margin: 8px 0 0 18px; font-size: 9.5pt; color: #71717a; }
  .media-wrap { margin: 6px 0 6px 18px; }
  .media-img { max-width: 68%; max-height: 280px; height: auto; border-radius: 6px; border: 1px solid #e4e4e7; background: #fff; }
  .media-cap { font-size: 9pt; color: #52525b; margin-bottom: 3px; font-weight: 600; }
  .media-table { margin: 6px 0 6px 18px; overflow-x: auto; }
  .media-table table { border-collapse: collapse; font-size: 9.5pt; }
  .media-table th, .media-table td { border: 1px solid #a1a1aa; padding: 4px 8px; }
  .end-answers { page-break-before: always; break-before: page; margin-top: 24px; }
  .ans-row { padding: 6px 0; border-top: 1px solid #ecebe5; font-size: 9.8pt; white-space: pre-wrap; }
  .ans-val { color: var(--accent); font-weight: 600; }
  body.hide-ans .ans-box, body.hide-ans .end-answers { display: none; }
  @media print { .toolbar { display: none !important; } body { background: #fff; } .sheet { margin: 0; padding: 0; border-radius: 0; box-shadow: none; } }
</style>
</head>
<body>
  <div class="toolbar no-print">
    <button type="button" id="printBtn">打印 / 另存为 PDF</button>
    ${
      hasToggleableAnswers
        ? `<button type="button" class="ghost" id="toggleAnsBtn">隐藏答案（自测模式）</button>`
        : ''
    }
    ${!interactiveMode ? `<button type="button" class="ghost" id="closeBtn">关闭</button>` : ''}
    <span class="info">共 ${questions.length} 题 | 生成于 ${dateStr}</span>
  </div>
  <main class="sheet">
    <h1>${title}</h1>
    <div class="meta">共 ${questions.length} 题 | 生成于 ${dateStr}</div>
    ${examHeaderHtml}
    ${bodyParts.join('\n')}
    ${endSection}
  </main>
  <script>${EXPORT_TOOLBAR_SCRIPT}</script>
</body>
</html>`;
}

function escapeXml(str: string): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

/**
 * Generates a real, standards-compliant Office Open XML (.docx) archive with
 * embedded images preserving exact aspect ratios, styled headings, Word tables,
 * and inline/end/none answer layouts. Compatible with Microsoft Word, WPS, and Mammoth re-import!
 */
export async function buildDocxBlob(
  questions: Question[],
  assets: Map<string, ResolvedImageAsset>,
  opts: ExportBankOptions,
): Promise<Blob> {
  const JSZipMod = await import('jszip');
  const JSZip = (JSZipMod.default || JSZipMod) as typeof JSZipMod.default;
  const zip = new JSZip();

  const accentHex = (/^#([0-9a-fA-F]{6})$/.exec(opts.accentHex || '')?.[1] || '0F766E').toUpperCase();
  const title = opts.title?.trim() || '题库导出文档';
  const dateStr = new Date().toISOString().slice(0, 10);

  // Track unique embedded images inside word/media/
  const relEntries: Array<{ rId: string; target: string; asset: ResolvedImageAsset }> = [];
  const srcToRelId = new Map<string, string>();
  const usedExts = new Set<string>();
  let nextRelIdx = 2; // rId1 reserved for styles.xml
  let docPrId = 1;

  const ensureImageRel = (src: string): { rId: string; asset: ResolvedImageAsset } | null => {
    if (opts.imageMode === 'none') return null;
    const asset = assets.get(src);
    if (!asset) return null;
    const existing = srcToRelId.get(src);
    if (existing) return { rId: existing, asset };
    const rId = `rId${nextRelIdx++}`;
    const target = `media/${asset.archiveName}`;
    srcToRelId.set(src, rId);
    usedExts.add(asset.ext);
    relEntries.push({ rId, target, asset });
    return { rId, asset };
  };

  const makeRun = (
    text: string,
    style?: { bold?: boolean; color?: string; sizeHalfPt?: number; italic?: boolean },
  ): string => {
    const rPrBits: string[] = [];
    if (style?.bold) rPrBits.push('<w:b/>');
    if (style?.italic) rPrBits.push('<w:i/>');
    if (style?.color) rPrBits.push(`<w:color w:val="${style.color}"/>`);
    if (style?.sizeHalfPt) {
      rPrBits.push(`<w:sz w:val="${style.sizeHalfPt}"/><w:szCs w:val="${style.sizeHalfPt}"/>`);
    }
    const rPr = rPrBits.length ? `<w:rPr>${rPrBits.join('')}</w:rPr>` : '';
    const lines = String(text ?? '').split(/\r?\n/);
    const inner = lines
      .map((line, i) => `${i > 0 ? '<w:br/>' : ''}<w:t xml:space="preserve">${escapeXml(line)}</w:t>`)
      .join('');
    return `<w:r>${rPr}${inner}</w:r>`;
  };

  const makePara = (
    runsXml: string,
    pOpts?: {
      pStyle?: string;
      spaceBefore?: number;
      spaceAfter?: number;
      indentLeft?: number;
      align?: 'center' | 'left';
      borderLeftColor?: string;
      shadingFill?: string;
      pageBreakBefore?: boolean;
    },
  ): string => {
    const pPr: string[] = [];
    if (pOpts?.pStyle) pPr.push(`<w:pStyle w:val="${pOpts.pStyle}"/>`);
    if (pOpts?.pageBreakBefore) pPr.push('<w:pageBreakBefore/>');
    if (pOpts?.align) pPr.push(`<w:jc w:val="${pOpts.align}"/>`);
    if (pOpts?.spaceBefore !== undefined || pOpts?.spaceAfter !== undefined) {
      pPr.push(
        `<w:spacing w:before="${pOpts.spaceBefore ?? 40}" w:after="${pOpts.spaceAfter ?? 80}" w:line="300" w:lineRule="auto"/>`,
      );
    }
    if (pOpts?.indentLeft) pPr.push(`<w:ind w:left="${pOpts.indentLeft}"/>`);
    if (pOpts?.borderLeftColor) {
      pPr.push(
        `<w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="${pOpts.borderLeftColor}"/></w:pBdr>`,
      );
    }
    if (pOpts?.shadingFill) {
      pPr.push(`<w:shd w:val="clear" w:color="auto" w:fill="${pOpts.shadingFill}"/>`);
    }
    return `<w:p>${pPr.length ? `<w:pPr>${pPr.join('')}</w:pPr>` : ''}${runsXml}</w:p>`;
  };

  const makeImagePara = (rId: string, asset: ResolvedImageAsset, alt: string, indentLeft = 240): string => {
    // Fit nicely inside A4 printable width (max 12.8 cm width, max 9.5 cm height)
    const MAX_W_EMU = 4608000; // ~12.8cm
    const MAX_H_EMU = 3420000; // ~9.5cm
    const EMU_PER_PX = 9525;
    let cx = Math.max(1, asset.widthPx) * EMU_PER_PX;
    let cy = Math.max(1, asset.heightPx) * EMU_PER_PX;
    const scale = Math.min(1, MAX_W_EMU / cx, MAX_H_EMU / cy);
    cx = Math.round(cx * scale);
    cy = Math.round(cy * scale);
    const id = docPrId++;
    const safeAlt = escapeXml(alt || asset.archiveName);

    const drawing =
      `<w:r><w:drawing>` +
      `<wp:inline distT="0" distB="0" distL="0" distR="0">` +
      `<wp:extent cx="${cx}" cy="${cy}"/>` +
      `<wp:docPr id="${id}" name="${safeAlt}" descr="${safeAlt}"/>` +
      `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">` +
      `<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
      `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
      `<pic:nvPicPr><pic:cNvPr id="${id}" name="${escapeXml(asset.archiveName)}"/><pic:cNvPicPr/></pic:nvPicPr>` +
      `<pic:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
      `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
      `</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;

    return makePara(drawing, { indentLeft, spaceBefore: 60, spaceAfter: 80 });
  };

  const makeWordTable = (html: string, caption?: string): string => {
    const rows = parseTableRows(html);
    if (rows.length === 0) return '';
    const capPara = caption
      ? makePara(makeRun(caption, { bold: true, sizeHalfPt: 19, color: '52525B' }), {
          indentLeft: 240,
          spaceBefore: 60,
          spaceAfter: 30,
        })
      : '';
    const trXml = rows
      .map(
        (r, ri) =>
          `<w:tr>${r
            .map(
              (cell) =>
                `<w:tc><w:tcPr><w:tcBorders><w:top w:val="single" w:sz="4" w:color="CBD5E1"/><w:bottom w:val="single" w:sz="4" w:color="CBD5E1"/><w:left w:val="single" w:sz="4" w:color="CBD5E1"/><w:right w:val="single" w:sz="4" w:color="CBD5E1"/></w:tcBorders>${
                  ri === 0 ? '<w:shd w:val="clear" w:color="auto" w:fill="F4F4F5"/>' : ''
                }</w:tcPr>${makePara(
                  makeRun(cell, { bold: ri === 0, sizeHalfPt: 19 }),
                  { spaceBefore: 30, spaceAfter: 30 },
                )}</w:tc>`,
            )
            .join('')}</w:tr>`,
      )
      .join('');
    return `${capPara}<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblInd w:w="240" w:type="dxa"/></w:tblPr>${trXml}</w:tbl>`;
  };

  const renderRichBlocks = (
    prefixRuns: string,
    text: string,
    media: MediaItem[] | undefined,
    pOpts: Parameters<typeof makePara>[1],
    textStyle?: Parameters<typeof makeRun>[1],
  ): string[] => {
    const blocks: string[] = [];
    const segs = parseMediaSegments(text, media);
    let curRuns = prefixRuns;

    const flushRuns = () => {
      if (curRuns) {
        blocks.push(makePara(curRuns, pOpts));
        curRuns = '';
      }
    };

    for (const seg of segs) {
      if (seg.kind === 'text') {
        curRuns += makeRun(seg.text, textStyle);
      } else if (seg.kind === 'table') {
        flushRuns();
        const tbl = makeWordTable(seg.html, seg.caption);
        if (tbl) blocks.push(tbl);
      } else {
        const embedded = ensureImageRel(seg.src);
        if (embedded) {
          flushRuns();
          blocks.push(
            makeImagePara(embedded.rId, embedded.asset, seg.alt, (pOpts?.indentLeft ?? 0) + 180),
          );
        } else if (opts.imageMode === 'link') {
          curRuns += makeRun(` [${seg.alt || seg.key}: ${seg.src}] `, {
            italic: true,
            color: '71717A',
            sizeHalfPt: 19,
          });
        }
      }
    }
    flushRuns();
    return blocks;
  };

  const bodyBlocks: string[] = [];
  // Title & subtitle
  bodyBlocks.push(
    makePara(makeRun(title, { bold: true, sizeHalfPt: 34, color: '18181B' }), {
      align: 'center',
      spaceBefore: 40,
      spaceAfter: 80,
    }),
  );
  bodyBlocks.push(
    makePara(
      makeRun(`共 ${questions.length} 题  |  导出日期：${dateStr}`, {
        sizeHalfPt: 19,
        color: '71717A',
      }),
      { align: 'center', spaceBefore: 0, spaceAfter: 160 },
    ),
  );
  if (opts.includeExamHeader) {
    bodyBlocks.push(
      makePara(
        makeRun('姓名：________________    学号：________________    得分：________', {
          sizeHalfPt: 20,
          color: '3F3F46',
        }),
        { align: 'center', spaceBefore: 40, spaceAfter: 200, shadingFill: 'F8FAFC' },
      ),
    );
  }

  let prevSub = '';
  let prevChap = '';
  const endAnswers: Array<{ num: number; q: Question }> = [];

  questions.forEach((q, idx) => {
    const num = idx + 1;
    if (opts.groupBySubjectChapter && !opts.shuffleQuestions) {
      if (q.sub !== prevSub) {
        bodyBlocks.push(
          makePara(makeRun(q.sub, { bold: true, sizeHalfPt: 26, color: '18181B' }), {
            pStyle: 'Heading1',
            spaceBefore: 220,
            spaceAfter: 80,
          }),
        );
        prevSub = q.sub;
        prevChap = '';
      }
      if (q.chap !== prevChap) {
        bodyBlocks.push(
          makePara(makeRun(q.chap, { bold: true, sizeHalfPt: 22, color: accentHex }), {
            pStyle: 'Heading2',
            spaceBefore: 140,
            spaceAfter: 60,
          }),
        );
        prevChap = q.chap;
      }
    }

    if (opts.includePassages && q.psg) {
      bodyBlocks.push(
        ...renderRichBlocks(
          makeRun('【材料】', { bold: true, sizeHalfPt: 19, color: accentHex }),
          q.psg,
          q.media,
          {
            indentLeft: 180,
            spaceBefore: 80,
            spaceAfter: 60,
            borderLeftColor: accentHex,
            shadingFill: 'F8FAFC',
          },
          { sizeHalfPt: 19, color: '3F3F46' },
        ),
      );
    }

    const typeLabel = TYPE_LABEL_ZH[q.type] || q.type;
    const metaText = opts.includeStudyMeta ? formatStudyMetaText(q, opts.studyMetaMap) : '';
    const stemPrefix =
      makeRun(`${num}. `, { bold: true, sizeHalfPt: 21, color: '18181B' }) +
      makeRun(`[${typeLabel}] `, { bold: true, sizeHalfPt: 19, color: accentHex });
    const stemSuffixText = metaText ? `  (${metaText})` : '';
    bodyBlocks.push(
      ...renderRichBlocks(
        stemPrefix,
        `${q.q}${stemSuffixText}`,
        q.media,
        { spaceBefore: 110, spaceAfter: 50 },
        { sizeHalfPt: 21, color: '18181B' },
      ),
    );

    // Unreferenced legacy media attached directly to stem
    for (const m of getUnreferencedMedia(q)) {
      if (m.type === 'table') {
        const tbl = makeWordTable(m.html, m.caption);
        if (tbl) bodyBlocks.push(tbl);
      } else {
        const embedded = ensureImageRel(m.src);
        if (embedded) {
          bodyBlocks.push(makeImagePara(embedded.rId, embedded.asset, m.alt || m.key, 240));
        }
      }
    }

    if ((q.type === 'mcq' || q.type === 'multi') && q.o.length > 0) {
      q.o.forEach((optText, oi) => {
        bodyBlocks.push(
          ...renderRichBlocks(
            makeRun(`${String.fromCharCode(65 + oi)}. `, {
              bold: true,
              sizeHalfPt: 20,
              color: '3F3F46',
            }),
            optText,
            q.media,
            { indentLeft: 320, spaceBefore: 25, spaceAfter: 25 },
            { sizeHalfPt: 20, color: '27272A' },
          ),
        );
      });
    }

    if (opts.answerMode === 'inline') {
      if (q.type === 'qa') {
        bodyBlocks.push(
          ...renderRichBlocks(
            makeRun('答案：', { bold: true, sizeHalfPt: 19, color: accentHex }),
            q.a,
            q.media,
            { indentLeft: 320, spaceBefore: 50, spaceAfter: 30, borderLeftColor: accentHex },
            { sizeHalfPt: 19, color: '18181B' },
          ),
        );
      } else {
        bodyBlocks.push(
          makePara(
            makeRun('答案：', { bold: true, sizeHalfPt: 19, color: accentHex }) +
              makeRun(formatAnswerPlain(q), { bold: true, sizeHalfPt: 19, color: '18181B' }),
            { indentLeft: 320, spaceBefore: 50, spaceAfter: 30 },
          ),
        );
      }

      if (opts.includeExplanations && q.d) {
        bodyBlocks.push(
          ...renderRichBlocks(
            makeRun('解析：', { bold: true, sizeHalfPt: 19, color: '52525B' }),
            q.d,
            q.media,
            { indentLeft: 320, spaceBefore: 20, spaceAfter: 80 },
            { sizeHalfPt: 19, color: '52525B' },
          ),
        );
      }
    } else {
      if (opts.answerMode === 'end') endAnswers.push({ num, q });
      bodyBlocks.push(
        makePara(makeRun('作答：________________________', { sizeHalfPt: 19, color: '71717A' }), {
          indentLeft: 320,
          spaceBefore: 40,
          spaceAfter: 90,
        }),
      );
    }
  });

  if (opts.answerMode === 'end' && endAnswers.length > 0) {
    bodyBlocks.push(
      makePara(makeRun('参考答案与解析', { bold: true, sizeHalfPt: 26, color: accentHex }), {
        pStyle: 'Heading1',
        pageBreakBefore: true,
        spaceBefore: 60,
        spaceAfter: 120,
      }),
    );
    for (const { num, q } of endAnswers) {
      if (q.type === 'qa') {
        bodyBlocks.push(
          ...renderRichBlocks(
            makeRun(`${num}. 答案：`, { bold: true, sizeHalfPt: 19, color: accentHex }),
            q.a,
            q.media,
            { spaceBefore: 50, spaceAfter: 30 },
            { sizeHalfPt: 19, color: '18181B' },
          ),
        );
      } else {
        bodyBlocks.push(
          makePara(
            makeRun(`${num}. `, { bold: true, sizeHalfPt: 19, color: '18181B' }) +
              makeRun(formatAnswerPlain(q), { bold: true, sizeHalfPt: 19, color: accentHex }),
            { spaceBefore: 40, spaceAfter: 30 },
          ),
        );
      }
      if (opts.includeExplanations && q.d) {
        bodyBlocks.push(
          ...renderRichBlocks(
            makeRun('解析：', { bold: true, sizeHalfPt: 19, color: '52525B' }),
            q.d,
            q.media,
            { indentLeft: 280, spaceBefore: 15, spaceAfter: 60 },
            { sizeHalfPt: 19, color: '52525B' },
          ),
        );
      }
    }
  }

  // Write media files into word/media/
  for (const rel of relEntries) {
    zip.file(`word/${rel.target}`, rel.asset.bytes);
  }

  const extDefaults = Array.from(usedExts)
    .map((ext) => {
      const ct = EXT_TO_MIME[ext] || 'image/png';
      return `<Default Extension="${ext}" ContentType="${ct}"/>`;
    })
    .join('');

  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      extDefaults +
      `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
      `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
      `</Types>`,
  );

  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
      `</Relationships>`,
  );

  const imgRelsXml = relEntries
    .map(
      (r) =>
        `<Relationship Id="${r.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${r.target}"/>`,
    )
    .join('');

  zip.file(
    'word/_rels/document.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      imgRelsXml +
      `</Relationships>`,
  );

  zip.file(
    'word/styles.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
      `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Microsoft YaHei"/><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr></w:rPrDefault></w:docDefaults>` +
      `<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:b/><w:sz w:val="26"/></w:rPr></w:style>` +
      `<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:rPr><w:b/><w:sz w:val="22"/></w:rPr></w:style>` +
      `</w:styles>`,
  );

  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ` +
      `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ` +
      `xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">` +
      `<w:body>${bodyBlocks.join('')}` +
      `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr>` +
      `</w:body></w:document>`,
  );

  return zip.generateAsync({
    type: 'blob',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    compression: 'DEFLATE',
  });
}

export function csvCell(val: unknown): string {
  let s = String(val ?? '');
  // Neutralize Excel / WPS / LibreOffice CSV formula injection (=, +, -, @, |, leading control/whitespace/BOM)
  // while preserving plain numeric literals
  if (
    /^(?:[\s\u0000-\u001F\uFEFF\u200B]*[=+\-@|]|[\t\r\n])/.test(s) &&
    !/^[+-]?\d+(?:\.\d+)?$/.test(s.trim())
  ) {
    s = `'${s}`;
  }
  if (/[",;\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function buildCsvDocument(questions: Question[], opts: ExportBankOptions): string {
  const includeAns = opts.answerMode !== 'none';
  const maxOpts = Math.max(4, ...questions.map((q) => q.o.length));
  const headers = ['序号', '科目', '章节', '题型'];
  if (opts.includePassages) headers.push('短文材料');
  headers.push('题干');
  for (let i = 0; i < maxOpts; i++) headers.push(`选项${String.fromCharCode(65 + i)}`);
  if (includeAns) headers.push('答案');
  if (includeAns && opts.includeExplanations) headers.push('解析');
  if (opts.imageMode !== 'none') headers.push('配图数量');
  if (opts.includeStudyMeta) headers.push('学习记录');

  const lines = [headers.map(csvCell).join(',')];
  questions.forEach((q, idx) => {
    const row: Array<string | number> = [idx + 1, q.sub, q.chap, TYPE_LABEL_ZH[q.type] || q.type];
    if (opts.includePassages) row.push(q.psg || '');
    row.push(q.q);
    for (let i = 0; i < maxOpts; i++) row.push(q.o[i] || '');
    if (includeAns) row.push(formatAnswerPlain(q));
    if (includeAns && opts.includeExplanations) row.push(q.d || '');
    if (opts.imageMode !== 'none') {
      const imgCount = (q.media || []).filter((m) => m.type !== 'table').length;
      row.push(imgCount);
    }
    if (opts.includeStudyMeta) row.push(formatStudyMetaText(q, opts.studyMetaMap));
    lines.push(row.map(csvCell).join(','));
  });

  // UTF-8 BOM so Excel / WPS opens Chinese cleanly
  return `\uFEFF${lines.join('\r\n')}`;
}

function renderAnkiFieldHtml(
  text: string,
  media: MediaItem[] | undefined,
  assets: Map<string, ResolvedImageAsset>,
  imageMode: ExportImageMode,
): string {
  const segs = parseMediaSegments(text, media);
  return segs
    .map((seg) => {
      if (seg.kind === 'text') return escapeHtml(seg.text).replace(/\r?\n/g, '<br>');
      if (seg.kind === 'table') return seg.html.replace(/\r?\n/g, '');
      if (imageMode === 'none') return '';
      const resolved = assets.get(seg.src);
      if (imageMode === 'include' && resolved) {
        return `<br><img src="${escapeHtml(resolved.ankiFilename)}" alt="${escapeHtml(seg.alt)}"><br>`;
      }
      return `<br><img src="${escapeHtml(seg.src)}" alt="${escapeHtml(seg.alt)}"><br>`;
    })
    .join('')
    .replace(/\t+/g, ' ');
}

export function buildAnkiTsvDocument(
  questions: Question[],
  assets: Map<string, ResolvedImageAsset>,
  opts: ExportBankOptions,
): string {
  const lines = ['#separator:tab', '#html:true', '#columns:Front\tBack\tTags'];

  for (const q of questions) {
    const frontParts: string[] = [];
    if (opts.includePassages && q.psg) {
      frontParts.push(
        `<blockquote>${renderAnkiFieldHtml(q.psg, q.media, assets, opts.imageMode)}</blockquote>`,
      );
    }
    frontParts.push(
      `<b>[${escapeHtml(TYPE_LABEL_ZH[q.type] || q.type)}]</b> ${renderAnkiFieldHtml(q.q, q.media, assets, opts.imageMode)}`,
    );
    for (const m of getUnreferencedMedia(q)) {
      if (m.type === 'table') {
        frontParts.push(sanitizeTableHTML(m.html).replace(/\r?\n/g, ''));
      } else if (opts.imageMode !== 'none') {
        const resolved = assets.get(m.src);
        const src = opts.imageMode === 'include' && resolved ? resolved.ankiFilename : m.src;
        frontParts.push(`<img src="${escapeHtml(src)}" alt="${escapeHtml(m.alt || m.key)}">`);
      }
    }
    if ((q.type === 'mcq' || q.type === 'multi') && q.o.length > 0) {
      frontParts.push(
        q.o
          .map(
            (o, i) =>
              `${String.fromCharCode(65 + i)}. ${renderAnkiFieldHtml(o, q.media, assets, opts.imageMode)}`,
          )
          .join('<br>'),
      );
    }

    const backParts: string[] = [];
    if (opts.answerMode !== 'none') {
      const ansHtml =
        q.type === 'qa'
          ? renderAnkiFieldHtml(q.a, q.media, assets, opts.imageMode)
          : escapeHtml(formatAnswerPlain(q));
      backParts.push(`<b>答案：</b>${ansHtml}`);
      if (opts.includeExplanations && q.d) {
        backParts.push(`<b>解析：</b>${renderAnkiFieldHtml(q.d, q.media, assets, opts.imageMode)}`);
      }
    }

    const tags = [q.sub, q.chap, q.type]
      .map((t) => String(t || '').trim().replace(/\s+/g, '_'))
      .filter(Boolean)
      .join(' ');

    const front = frontParts.join('<br>').replace(/[\r\n\t]+/g, ' ');
    const back = backParts.join('<br><br>').replace(/[\r\n\t]+/g, ' ');
    lines.push(`${front}\t${back}\t${tags}`);
  }

  return lines.join('\n');
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/**
 * Unified multi-format & media-preserving bank export pipeline.
 */
export async function executeBankExport(
  rawQuestions: Question[],
  opts: ExportBankOptions,
  runtime?: { skipDownload?: boolean },
): Promise<ExportExecutionResult> {
  if (!rawQuestions.length) {
    throw new Error('没有可导出的题目');
  }

  opts.onProgress?.({
    phase: 'preparing',
    percent: 12,
    mediaDone: 0,
    mediaTotal: 0,
    label: '正在整理题目结构',
  });

  const questions = prepareExportQuestions(rawQuestions, opts);
  const mediaSummary = summarizeQuestionsMedia(questions);
  const needsMediaBytes =
    opts.imageMode === 'include' &&
    mediaSummary.uniqueImageCount > 0 &&
    opts.format !== 'csv';

  let assets = new Map<string, ResolvedImageAsset>();
  let failedImageCount = 0;

  if (needsMediaBytes) {
    opts.onProgress?.({
      phase: 'fetching_media',
      percent: 20,
      mediaDone: 0,
      mediaTotal: mediaSummary.uniqueImageCount,
      label: `正在打包图片 0 / ${mediaSummary.uniqueImageCount}`,
    });
    const res = await resolveExportMediaAssets(questions, (done, total) => {
      const pct = 20 + Math.round((done / Math.max(1, total)) * 48);
      opts.onProgress?.({
        phase: 'fetching_media',
        percent: pct,
        mediaDone: done,
        mediaTotal: total,
        label: `正在打包图片 ${done} / ${total}`,
      });
    });
    assets = res.assets;
    failedImageCount = res.failedUrls.length;
  }

  opts.onProgress?.({
    phase: 'packaging',
    percent: 78,
    mediaDone: assets.size,
    mediaTotal: needsMediaBytes ? mediaSummary.uniqueImageCount : 0,
    label: '正在生成导出文件',
  });

  const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const baseName = sanitizeExportFilename(opts.filenameBase || opts.title || 'QuestionBank');
  let blob: Blob | undefined;
  let filename = `${baseName}_${dateTag}.json`;
  let openedWindow = false;

  if (opts.format === 'zip_bundle') {
    const JSZipMod = await import('jszip');
    const JSZip = (JSZipMod.default || JSZipMod) as typeof JSZipMod.default;
    const zip = new JSZip();

    const jsonObj = rewriteMediaForJson(
      questions,
      assets,
      opts.imageMode === 'include' ? 'zip' : opts.imageMode,
      opts,
    );
    zip.file('questions.json', JSON.stringify(jsonObj, null, 2));
    zip.file(
      'questions.md',
      buildMarkdownDocument(
        questions,
        assets,
        opts.imageMode === 'include' ? 'zip' : opts.imageMode,
        opts,
      ),
    );
    for (const asset of assets.values()) {
      zip.file(asset.zipPath, asset.bytes);
    }
    const readme = [
      `${opts.title || 'Question Bank'} 完整图文导出包`,
      `导出日期：${new Date().toISOString().slice(0, 10)}`,
      `题目总数：${questions.length} 题`,
      `随包原图：${assets.size} 张`,
      '',
      '使用说明：',
      '1. 将本 .zip 压缩包直接拖入本站 "导入" 窗口，即可无损还原全部题目与配图。',
      '2. questions.json 为标准结构化题库数据，questions.md 可直接在 Typora / Obsidian / Notion 中浏览。',
    ].join('\n');
    zip.file('README.txt', readme);

    blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
    filename = `${baseName}_${dateTag}.zip`;
  } else if (opts.format === 'docx') {
    blob = await buildDocxBlob(questions, assets, opts);
    filename = `${baseName}_${dateTag}.docx`;
  } else if (opts.format === 'json') {
    const jsonMode = opts.imageMode === 'include' ? 'inline' : opts.imageMode;
    const jsonObj = rewriteMediaForJson(questions, assets, jsonMode, opts);
    blob = new Blob([JSON.stringify(jsonObj, null, 2)], { type: 'application/json;charset=utf-8' });
    filename = `${baseName}_${dateTag}.json`;
  } else if (opts.format === 'markdown') {
    if (opts.imageMode === 'include' && assets.size > 0) {
      const JSZipMod = await import('jszip');
      const JSZip = (JSZipMod.default || JSZipMod) as typeof JSZipMod.default;
      const zip = new JSZip();
      zip.file('questions.md', buildMarkdownDocument(questions, assets, 'zip', opts));
      for (const asset of assets.values()) {
        zip.file(asset.zipPath, asset.bytes);
      }
      blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
      filename = `${baseName}_md_${dateTag}.zip`;
    } else {
      const md = buildMarkdownDocument(
        questions,
        assets,
        opts.imageMode === 'include' ? 'inline' : opts.imageMode,
        opts,
      );
      blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      filename = `${baseName}_${dateTag}.md`;
    }
  } else if (opts.format === 'html') {
    const html = buildStandaloneHtmlDocument(questions, assets, opts, true);
    blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    filename = `${baseName}_${dateTag}.html`;
  } else if (opts.format === 'print_pdf') {
    const html = buildStandaloneHtmlDocument(questions, assets, opts, false);
    const bytesLen = new TextEncoder().encode(html).byteLength;
    filename = `${baseName}_${dateTag}.pdf`;
    if (!runtime?.skipDownload) {
      const win = window.open('', '_blank');
      if (!win) {
        throw new Error('弹出窗口被浏览器拦截，请允许弹窗或改选 "离线网页 / Word" 导出');
      }
      try {
        win.opener = null;
      } catch {
        // ignore read-only opener in strict test environments
      }
      win.document.open();
      win.document.write(html);
      win.document.close();
      openedWindow = true;
    }
    opts.onProgress?.({
      phase: 'done',
      percent: 100,
      mediaDone: assets.size,
      mediaTotal: needsMediaBytes ? mediaSummary.uniqueImageCount : 0,
      label: '打印预览已就绪',
    });
    return {
      filename,
      byteSize: bytesLen,
      questionCount: questions.length,
      imageCount: assets.size,
      failedImageCount,
      openedWindow,
      format: opts.format,
    };
  } else if (opts.format === 'csv') {
    const csv = buildCsvDocument(questions, opts);
    blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    filename = `${baseName}_${dateTag}.csv`;
  } else if (opts.format === 'anki') {
    const tsv = buildAnkiTsvDocument(questions, assets, opts);
    if (opts.imageMode === 'include' && assets.size > 0) {
      const JSZipMod = await import('jszip');
      const JSZip = (JSZipMod.default || JSZipMod) as typeof JSZipMod.default;
      const zip = new JSZip();
      zip.file('anki_deck.tsv', tsv);
      for (const asset of assets.values()) {
        zip.file(`collection.media/${asset.ankiFilename}`, asset.bytes);
      }
      zip.file(
        'README.txt',
        '导入说明：\n1. 将 collection.media/ 目录下的图片复制到 Anki 本地媒体目录。\n2. 在 Anki 中导入 anki_deck.tsv（制表符分隔，勾选允许 HTML）。\n',
      );
      blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
      filename = `${baseName}_anki_${dateTag}.zip`;
    } else {
      blob = new Blob([tsv], { type: 'text/tab-separated-values;charset=utf-8' });
      filename = `${baseName}_anki_${dateTag}.tsv`;
    }
  }

  if (blob && !runtime?.skipDownload) {
    triggerBlobDownload(blob, filename);
  }

  opts.onProgress?.({
    phase: 'done',
    percent: 100,
    mediaDone: assets.size,
    mediaTotal: needsMediaBytes ? mediaSummary.uniqueImageCount : 0,
    label: '导出完成',
  });

  return {
    filename,
    blob,
    byteSize: blob?.size ?? 0,
    questionCount: questions.length,
    imageCount: assets.size,
    failedImageCount,
    format: opts.format,
  };
}

/**
 * Generates clean clipboard-ready Markdown/plain text honoring user answer/explanation toggles.
 */
export function buildClipboardExportText(
  rawQuestions: Question[],
  opts: ExportBankOptions,
): string {
  const prepared = prepareExportQuestions(rawQuestions, {
    ...opts,
    imageMode: opts.imageMode === 'none' ? 'none' : 'link',
  });
  return buildMarkdownDocument(prepared, new Map(), opts.imageMode === 'none' ? 'none' : 'link', opts);
}
