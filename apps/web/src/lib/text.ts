import { pinyin } from 'pinyin-pro';
import { isSafePublicHttpsUrl, type MediaItem } from '@qs/shared';

const ZH_DIGIT_MAP: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};
const ZH_UNIT_MAP: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };

export function zhNumToInt(zh: string): number | null {
  if (!zh) return null;
  let total = 0;
  let current = 0;
  for (let i = 0; i < zh.length; i++) {
    const ch = zh[i];
    if (ch in ZH_DIGIT_MAP) {
      current = ZH_DIGIT_MAP[ch];
    } else if (ch in ZH_UNIT_MAP) {
      const u = ZH_UNIT_MAP[ch];
      total += (current === 0 ? 1 : current) * u;
      current = 0;
    } else {
      return null;
    }
  }
  return total + current;
}

function normalizeForSort(str: string): string {
  let s = String(str ?? '').trim();
  s = s.replace(/第([零〇一二两三四五六七八九十百千]+)\s*([章节课单元部分篇讲])/g, (m, zh, unit) => {
    const n = zhNumToInt(zh);
    return n !== null ? `第${n}${unit}` : m;
  });
  s = s.replace(/^([（(]?)\s*([零〇一二两三四五六七八九十百千]+)\s*([)）、.．\s])/, (m, pre, zh, suf) => {
    const n = zhNumToInt(zh);
    return n !== null ? `${pre}${n}${suf}` : m;
  });
  return s;
}

export function naturalCompare(a: string, b: string): number {
  return normalizeForSort(a).localeCompare(normalizeForSort(b), undefined, {
    numeric: true,
    sensitivity: 'base',
  });
}

export function isChapterListOutOfOrder(chapters: string[]): boolean {
  if (!Array.isArray(chapters) || chapters.length < 2) return false;
  const numberedRe =
    /(?:^|\b)(?:chapter|chap|ch|unit|part|section|lesson|module|week|lecture)\s*\.?\s*\d+|第\s*[0-9零〇一二两三四五六七八九十百千]+\s*[章节课单元部分篇讲]|^\s*[（(]?[0-9零〇一二两三四五六七八九十]+[)）、.．\s-]/i;
  const numberedCount = chapters.filter((c) => numberedRe.test(String(c || ''))).length;
  if (numberedCount < 2) return false;
  const sorted = [...chapters].sort(naturalCompare);
  return chapters.some((c, i) => c !== sorted[i]);
}

export function toPinyinStr(text: string): string {
  if (!text) return '';
  try {
    return pinyin(text, { toneType: 'none', separator: '' }).toLowerCase();
  } catch {
    return String(text).toLowerCase();
  }
}

export function escapeHtml(text: unknown): string {
  if (text == null) return '';
  return String(text).replace(/[&<>"']/g, (m) => {
    const map: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return map[m] || m;
  });
}

export function editDistance(a: string, b: string, cutoff = Infinity): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Int32Array(n + 1);
  let cur = new Int32Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    let rowMin = i;
    const ai = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const val =
        ai === b.charCodeAt(j - 1)
          ? prev[j - 1]
          : 1 + Math.min(prev[j], cur[j - 1], prev[j - 1]);
      cur[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > cutoff) return cutoff + 1;
    const tmp = prev;
    prev = cur;
    cur = tmp;
  }
  return prev[n];
}

export function fuzzyMatch(text: string, query: string): boolean {
  if (!query || query.length < 3 || query.length > 24 || text.length > 4_000) return false;
  const tolerance = Math.min(3, Math.max(1, Math.floor(query.length / 6)));
  const latinQuery = /^[a-z0-9]+$/.test(query);
  const isAlnum = (c: string | undefined) => c !== undefined && /[a-z0-9]/.test(c);
  const low = text.toLowerCase();

  for (let i = 0; i <= low.length - query.length + tolerance; i++) {
    if (latinQuery && low[i] && /[a-z]/.test(low[i]) && i > 0 && isAlnum(low[i - 1])) {
      continue;
    }
    const sub = low.substring(i, i + query.length);
    if (editDistance(sub, query, tolerance) <= tolerance) return true;
  }
  return false;
}

export function matchesSearchQuery(text: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (!text) return false;
  if (text.toLowerCase().includes(q)) return true;
  if (/^[a-z0-9]+$/i.test(q) && toPinyinStr(text).includes(q)) return true;
  return fuzzyMatch(text, q);
}

export interface TextSegment {
  text: string;
  hit: boolean;
}

export function highlightSegments(text: string, query: string): TextSegment[] {
  if (!text) return [];
  const q = query.trim();
  if (!q) return [{ text, hit: false }];

  const isPinyin = /^[a-z0-9]+$/i.test(q);
  if (isPinyin && text.length <= 5_000 && q.length <= 64) {
    const pq = q.toLowerCase();
    const pairs: Array<{ char: string; py: string }> = [];
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (/[\u4e00-\u9fff]/.test(ch)) {
        const py = pinyin(ch, { toneType: 'none', type: 'string' }).replace(/\s/g, '').toLowerCase();
        pairs.push({ char: ch, py });
      } else {
        pairs.push({ char: ch, py: ch.toLowerCase() });
      }
    }

    const ranges: Array<[number, number]> = [];
    for (let i = 0; i < pairs.length; i++) {
      let combined = '';
      for (let j = i; j < pairs.length; j++) {
        combined += pairs[j].py;
        if (combined === pq) {
          ranges.push([i, j]);
          break;
        }
        if (combined.length > pq.length) {
          const withoutLast = combined.slice(0, combined.length - pairs[j].py.length);
          const remaining = pq.slice(withoutLast.length);
          if (withoutLast === pq.slice(0, withoutLast.length) && pairs[j].py.startsWith(remaining)) {
            ranges.push([i, j]);
          }
          break;
        }
        if (!pq.startsWith(combined)) break;
      }
    }

    if (ranges.length > 0) {
      const hitSet = new Set<number>();
      for (const [s, e] of ranges) {
        for (let k = s; k <= e; k++) hitSet.add(k);
      }
      const segs: TextSegment[] = [];
      let buf = '';
      let curHit = hitSet.has(0);
      for (let i = 0; i < text.length; i++) {
        const h = hitSet.has(i);
        if (h !== curHit && buf) {
          segs.push({ text: buf, hit: curHit });
          buf = '';
        }
        curHit = h;
        buf += text[i];
      }
      if (buf) segs.push({ text: buf, hit: curHit });
      return segs;
    }
  }

  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const reg = new RegExp(`(${escaped})`, 'gi');
  const segs: TextSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = reg.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segs.push({ text: text.slice(lastIndex, match.index), hit: false });
    }
    segs.push({ text: match[0], hit: true });
    lastIndex = match.index + match[0].length;
    if (match[0].length === 0) reg.lastIndex++;
  }
  if (lastIndex < text.length) {
    segs.push({ text: text.slice(lastIndex), hit: false });
  }
  return segs.length ? segs : [{ text, hit: false }];
}

const ALLOWED_TABLE_CHILD_TAGS = new Set([
  'THEAD',
  'TBODY',
  'TFOOT',
  'TR',
  'TH',
  'TD',
  'CAPTION',
  'COLGROUP',
  'COL',
]);
const MAX_TABLE_DEPTH = 16;
const MAX_TABLE_NODES = 5000;

const safeNodeChildNodes = (node: Node): Node[] => {
  const getter =
    typeof Node !== 'undefined'
      ? Object.getOwnPropertyDescriptor(Node.prototype, 'childNodes')?.get
      : undefined;
  const list = getter ? getter.call(node) : node.childNodes;
  return Array.from(list as ArrayLike<Node>);
};

const safeElementTagName = (el: Element): string => {
  const getter =
    typeof Element !== 'undefined'
      ? Object.getOwnPropertyDescriptor(Element.prototype, 'tagName')?.get
      : undefined;
  return String(getter ? getter.call(el) : el.tagName).toUpperCase();
};

export function sanitizeTableHTML(html: string): string {
  const raw = String(html ?? '').slice(0, 100_000);
  if (typeof DOMParser === 'undefined') {
    return escapeHtml(raw).slice(0, 500);
  }
  const doc = new DOMParser().parseFromString(raw, 'text/html');
  const root = doc.body?.querySelector('table');
  if (!root) return escapeHtml(raw).slice(0, 500);

  let nodeBudget = MAX_TABLE_NODES;
  const clean = (node: Node, depth: number): string => {
    if (depth > MAX_TABLE_DEPTH || nodeBudget <= 0) return '';
    const out: string[] = [];
    for (const child of safeNodeChildNodes(node)) {
      if (nodeBudget <= 0) break;
      nodeBudget -= 1;
      if (child.nodeType === 3) {
        out.push(escapeHtml(child.textContent));
        continue;
      }
      if (child.nodeType !== 1) continue;
      const el = child as Element;
      const tag = safeElementTagName(el);
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'IFRAME' || tag === 'OBJECT' || tag === 'EMBED') {
        continue;
      }
      if (!ALLOWED_TABLE_CHILD_TAGS.has(tag)) {
        out.push(escapeHtml(el.textContent));
        continue;
      }
      let attrs = '';
      if (tag === 'TD' || tag === 'TH') {
        const cs = Element.prototype.getAttribute.call(el, 'colspan');
        if (cs) attrs += ` colspan="${Math.min(50, Math.max(1, parseInt(cs, 10) || 1))}"`;
        const rs = Element.prototype.getAttribute.call(el, 'rowspan');
        if (rs) attrs += ` rowspan="${Math.min(50, Math.max(1, parseInt(rs, 10) || 1))}"`;
      }
      out.push(`<${tag.toLowerCase()}${attrs}>${clean(el, depth + 1)}</${tag.toLowerCase()}>`);
    }
    return out.join('');
  };

  return `<table>${clean(root, 0)}</table>`;
}

export const SAFE_IMG_URL_RE =
  /^(?:https:\/\/(?!(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\]|\[::ffff:127(?:\.\d{1,3}){3}\])(?::\d+)?(?:\/|$|\?|#))[^\s"'<>\\`]+$|\/media\/(?!.*(?:\.\.|\\))[\w\-./]+\.(?:png|jpe?g|gif|webp)$|data:image\/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]+$)/i;

const SAFE_LOCAL_MEDIA_RE =
  /^\/media\/(?!.*(?:\.\.|\\))[\w\-./]+\.(?:png|jpe?g|gif|webp)$/i;
const SAFE_DATA_IMAGE_RE =
  /^data:image\/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i;

export function isSafeImgUrl(src: unknown): boolean {
  if (typeof src !== 'string') return false;
  const s = src.trim();
  if (!s || s.length > 10 * 1024 * 1024) return false;
  if (/^https:\/\//i.test(s)) {
    return isSafePublicHttpsUrl(s);
  }
  if (s.startsWith('/media/')) {
    return SAFE_LOCAL_MEDIA_RE.test(s);
  }
  if (/^data:image\//i.test(s)) {
    return SAFE_DATA_IMAGE_RE.test(s);
  }
  return false;
}

export function normalizeMediaKey(raw: string): string {
  const clean = String(raw ?? '').trim();
  if (!clean) return '';
  const m = clean.match(/^(图|表|fig|figure|image|img|table)\s*(\d+)$/i);
  if (m) {
    const prefix = m[1].toLowerCase();
    const kind = prefix === '表' || prefix === 'table' ? '表' : '图';
    return `${kind}${m[2]}`;
  }
  return clean.toLowerCase();
}

export function allocateNextMediaKey(
  media: MediaItem[] | undefined,
  prefix: '图' | '表' = '图',
): string {
  let maxNum = 0;
  if (Array.isArray(media)) {
    const rx = new RegExp(`^${prefix}(\\d+)$`);
    for (const item of media) {
      if (!item || typeof item.key !== 'string') continue;
      const normalized = normalizeMediaKey(item.key);
      const m = normalized.match(rx);
      if (m) {
        const n = parseInt(m[1], 10);
        if (Number.isFinite(n) && n > maxNum) maxNum = n;
      }
    }
  }
  return `${prefix}${maxNum + 1}`;
}

export function stripMediaPlaceholder(text: string, key: string): string {
  const normalized = normalizeMediaKey(key);
  const m = normalized.match(/^(图|表)(\d+)$/);
  let rx: RegExp;
  if (m) {
    const [, kind, num] = m;
    const aliases = kind === '图' ? '(?:图|fig|figure|image|img)' : '(?:表|table)';
    rx = new RegExp(`[ \\t]*[\\[【]${aliases}\\s*${num}[\\]】][ \\t]*`, 'gi');
  } else {
    const escaped = key.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!escaped) return text;
    rx = new RegExp(`[ \\t]*[\\[【]${escaped}[\\]】][ \\t]*`, 'gi');
  }
  return text.replace(rx, (match, offset: number, full: string) => {
    const before = offset > 0 ? full[offset - 1] : '';
    const after = offset + match.length < full.length ? full[offset + match.length] : '';
    if (before === '\n' && after === '\n') return '';
    return '';
  }).replace(/\n{3,}/g, '\n\n');
}

export type MediaSegment =
  | { kind: 'text'; text: string }
  | { kind: 'img'; key: string; src: string; alt: string }
  | { kind: 'table'; key: string; html: string; caption?: string };

function buildMediaLookup(media: MediaItem[]): Map<string, MediaItem> {
  const map = new Map<string, MediaItem>();
  for (const m of media) {
    if (!m || typeof m.key !== 'string') continue;
    const trimmed = m.key.trim();
    if (!trimmed) continue;
    map.set(trimmed, m);
    map.set(trimmed.toLowerCase(), m);
    const norm = normalizeMediaKey(trimmed);
    if (norm && !map.has(norm)) map.set(norm, m);
  }
  return map;
}

const MEDIA_PLACEHOLDER_RE = /[\[【]\s*([^[\]【\]\r\n]{1,40})\s*[\]】]/g;

export function parseMediaSegments(text: string, media?: MediaItem[]): MediaSegment[] {
  const str = String(text ?? '');
  if (!Array.isArray(media) || media.length === 0) {
    return str ? [{ kind: 'text', text: str }] : [];
  }

  const map = buildMediaLookup(media);
  const rx = new RegExp(MEDIA_PLACEHOLDER_RE.source, 'g');
  const segments: MediaSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = rx.exec(str)) !== null) {
    const rawInside = match[1].trim();
    const normKey = normalizeMediaKey(rawInside);
    const item = map.get(rawInside) || map.get(rawInside.toLowerCase()) || map.get(normKey);
    if (!item) continue;

    if (item.type === 'table') {
      if (typeof item.html !== 'string') continue;
      if (match.index > lastIndex) {
        segments.push({ kind: 'text', text: str.slice(lastIndex, match.index) });
      }
      segments.push({
        kind: 'table',
        key: normKey || item.key,
        html: sanitizeTableHTML(item.html),
        caption: item.caption,
      });
      lastIndex = match.index + match[0].length;
    } else if ('src' in item && isSafeImgUrl(item.src)) {
      if (match.index > lastIndex) {
        segments.push({ kind: 'text', text: str.slice(lastIndex, match.index) });
      }
      segments.push({
        kind: 'img',
        key: normKey || item.key,
        src: item.src,
        alt: item.alt || item.key || normKey,
      });
      lastIndex = match.index + match[0].length;
    }
  }

  if (lastIndex < str.length) {
    segments.push({ kind: 'text', text: str.slice(lastIndex) });
  }
  return segments;
}

/**
 * Returns media items attached to a question that are NOT referenced by any placeholder
 * in q / o / a / d / psg. Used by stem views so images never disappear if an AI or user
 * omits `[图1]`, while explanation-only images referenced in `d` never leak before answering.
 */
export function getUnreferencedMedia(question: {
  q?: string;
  o?: string[];
  a?: string;
  d?: string;
  psg?: string;
  media?: MediaItem[];
}): MediaItem[] {
  if (!Array.isArray(question.media) || question.media.length === 0) return [];
  const combined = [
    question.q || '',
    ...(Array.isArray(question.o) ? question.o : []),
    question.a || '',
    question.d || '',
    question.psg || '',
  ].join('\n');

  const map = buildMediaLookup(question.media);
  const referenced = new Set<MediaItem>();
  const rx = new RegExp(MEDIA_PLACEHOLDER_RE.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = rx.exec(combined)) !== null) {
    const rawInside = match[1].trim();
    const normKey = normalizeMediaKey(rawInside);
    const hit = map.get(rawInside) || map.get(rawInside.toLowerCase()) || map.get(normKey);
    if (hit) referenced.add(hit);
  }

  return question.media.filter((m) => {
    if (referenced.has(m)) return false;
    if (m.type === 'table') return typeof m.html === 'string' && m.html.length > 0;
    return isSafeImgUrl(m.src);
  });
}

export function localDayKey(ts: number | Date): string {
  const d = ts instanceof Date ? ts : new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate(),
  ).padStart(2, '0')}`;
}

export function normalizeQuestionText(text: string): string {
  if (!text) return '';
  return String(text)
    .toLowerCase()
    .replace(/[\s\u3000]/g, '')
    .replace(/[，。,.、；;！!？?()[\]【】'"“”‘’]/g, '');
}
