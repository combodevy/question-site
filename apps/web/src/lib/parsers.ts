import {
  UNSAFE_OBJECT_KEYS,
  UpsertQuestionDataSchema,
  countStemBlanks,
  formatFillAnswerDisplay,
  parseFillBlanks,
  remapChoiceOptionsAndAnswer,
  serializeFillBlanks,
  type MediaItem,
  type Question,
  type QuestionType,
} from '@qs/shared';
import {
  allocateNextMediaKey,
  escapeHtml,
  getUnreferencedMedia,
  isSafeImgUrl,
  naturalCompare,
  normalizeQuestionText,
  parseMediaSegments,
  sanitizeTableHTML,
} from './text';
import { decodeSvgDataUrl, rasterizeSvgToPngBlob } from './mediaUpload';

export interface JsonSyntaxDiag {
  rawError: string;
  line: number;
  col: number;
  hint: string;
  snippetLines: Array<{ num: number; text: string; isError: boolean }>;
  autoRepairedSyntax?: boolean;
}

export interface LooseJsonResult {
  data: unknown;
  autoRepaired: boolean;
  diag?: JsonSyntaxDiag;
}

function stripTrailingCommasOutsideStrings(src: string): string {
  let out = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < src.length && (src[j] === ' ' || src[j] === '\t' || src[j] === '\r' || src[j] === '\n')) {
        j++;
      }
      if (src[j] === '}' || src[j] === ']') {
        continue;
      }
    }
    out += ch;
  }
  return out;
}

function tryAutoRepairJson(raw: string): string {
  let out = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < raw.length && raw[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i++;
      i++;
      continue;
    }
    out += ch;
  }
  return stripTrailingCommasOutsideStrings(out);
}

function buildJsonSyntaxDiag(src: string, err: unknown): JsonSyntaxDiag {
  const msg = String((err instanceof Error ? err.message : err) || 'SyntaxError');
  let depthBrace = 0;
  let depthBracket = 0;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depthBrace++;
    else if (ch === '}') depthBrace--;
    else if (ch === '[') depthBracket++;
    else if (ch === ']') depthBracket--;
  }

  const lines = src.split(/\r?\n/);
  let line = 0;
  let col = 0;
  const lcMatch = msg.match(/line\s+(\d+)\s+column\s+(\d+)/i);
  const posMatch = msg.match(/position\s+(\d+)/i);

  if (lcMatch) {
    line = parseInt(lcMatch[1], 10);
    col = parseInt(lcMatch[2], 10);
  } else if (posMatch) {
    const pos = parseInt(posMatch[1], 10);
    let acc = 0;
    for (let i = 0; i < lines.length; i++) {
      const len = lines[i].length + 1;
      if (acc + len > pos || i === lines.length - 1) {
        line = i + 1;
        col = Math.max(1, pos - acc + 1);
        break;
      }
      acc += len;
    }
  } else if (inStr || depthBrace > 0 || depthBracket > 0) {
    line = lines.length;
    col = (lines[lines.length - 1] || '').length + 1;
  }

  let hint: string;
  if (inStr || depthBrace > 0 || depthBracket > 0) {
    hint = `检测到 JSON 末尾未闭合（${depthBrace > 0 ? `缺 ${depthBrace} 个 "}" ` : ''}${depthBracket > 0 ? `缺 ${depthBracket} 个 "]" ` : ''}${inStr ? '双引号未闭合' : ''}），通常由长输出被截断引起。`;
  } else if (/Unexpected token/i.test(msg) || /Expected/i.test(msg)) {
    hint = '常见原因：题干或选项含未转义英文双引号 "、上行末尾漏写逗号 ,，或误用了中文全角符号（：，“”）。';
  } else {
    hint = '请对照高亮行与模板检查 JSON 结构。';
  }

  const snippetLines: JsonSyntaxDiag['snippetLines'] = [];
  if (line >= 1 && line <= lines.length) {
    const startL = Math.max(1, line - 1);
    const endL = Math.min(lines.length, line + 1);
    for (let l = startL; l <= endL; l++) {
      snippetLines.push({
        num: l,
        text: (lines[l - 1] || '').slice(0, 160),
        isError: l === line,
      });
    }
  }

  return { rawError: msg, line, col, hint, snippetLines };
}

export function parseLooseJson(text: string): LooseJsonResult {
  const s = String(text ?? '')
    .replace(/^[\uFEFF\u200B-\u200D]+/, '')
    .trim();
  if (!s) {
    return {
      data: null,
      autoRepaired: false,
      diag: {
        rawError: 'Empty input',
        line: 0,
        col: 0,
        hint: '文件内容为空，请确认输入了有效的 JSON 或文本。',
        snippetLines: [],
      },
    };
  }

  try {
    return { data: JSON.parse(s), autoRepaired: false };
  } catch {
    // try loose extraction
  }

  let candidate = s;
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence?.[1]) {
    candidate = fence[1].trim();
    try {
      return { data: JSON.parse(candidate), autoRepaired: true };
    } catch {
      // fall through
    }
  } else {
    const firstBrace = s.indexOf('{');
    const firstBracket = s.indexOf('[');
    let startIdx = -1;
    let endIdx = -1;
    if (firstBrace !== -1 && (firstBracket === -1 || firstBrace < firstBracket)) {
      startIdx = firstBrace;
      endIdx = s.lastIndexOf('}');
    } else if (firstBracket !== -1) {
      startIdx = firstBracket;
      endIdx = s.lastIndexOf(']');
    }
    if (startIdx !== -1 && endIdx > startIdx) {
      candidate = s.slice(startIdx, endIdx + 1);
      try {
        return { data: JSON.parse(candidate), autoRepaired: true };
      } catch {
        // fall through
      }
    }
  }

  try {
    const repaired = tryAutoRepairJson(candidate);
    const data = JSON.parse(repaired);
    return { data, autoRepaired: true };
  } catch (err) {
    return { data: null, autoRepaired: false, diag: buildJsonSyntaxDiag(candidate, err) };
  }
}

export interface InvalidImportItem {
  loc: string;
  id: string;
  q: string;
  reason: string;
}

export interface SanitizeStats {
  fixedIds: number;
  ignored: number;
  autoFixed: number;
  invalidItems: InvalidImportItem[];
  missingMediaNames?: string[];
}

export interface SanitizedImportResult {
  questions: Question[];
  grouped: Record<string, Record<string, Question[]>>;
  stats: SanitizeStats;
}

const UNSAFE_KEYS = UNSAFE_OBJECT_KEYS;

function stripCtrl(s: unknown): string {
  return String(s ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
}

function hashId(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  }
  return 'auto-' + (h >>> 0).toString(36);
}

export interface SanitizeBankOptions {
  uploadedMediaByName?: Record<string, string>;
  allowSvgDataUrl?: boolean;
}

const MAX_IMPORT_IMG_SRC_LEN = 7_000_000;
const IMPORT_SVG_DATA_URL_RE = /^data:image\/svg\+xml(?:;[^,]*)?,/i;

const LOCAL_IMG_FILENAME_RE = /\.(?:png|jpe?g|webp|gif)$/i;
const MARKDOWN_IMG_RE =
  /!\[([^\]\r\n]{0,200})\]\(\s*<?([^)\s>]{1,2048})>?(?:\s+["'][^"'\r\n]{0,200}["'])?\s*\)/g;

function detectValidRasterMime(bytes: Uint8Array): string | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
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

function extractLocalImageFilename(rawSrc: string): string | null {
  const clean = rawSrc.trim();
  if (!clean) return null;
  if (/^(?:https?:\/\/|data:|blob:|\/media\/|javascript:)/i.test(clean)) return null;
  const normalized = clean.replace(/\\/g, '/').replace(/^\.\//, '');
  const base = (normalized.split('/').pop() || normalized).trim();
  let decoded = base;
  try {
    decoded = decodeURIComponent(base);
  } catch {
    // keep raw base
  }
  if (!decoded || !LOCAL_IMG_FILENAME_RE.test(decoded)) return null;
  return decoded;
}

function resolveUploadedMediaSrc(
  rawSrc: string,
  uploadedMediaByName?: Record<string, string>,
): string {
  const clean = rawSrc.trim();
  if (!clean || !uploadedMediaByName) return clean;
  if (isSafeImgUrl(clean)) return clean;

  const normalized = clean.replace(/\\/g, '/').replace(/^\.\//, '');
  const base = normalized.split('/').pop() || normalized;
  let decodedNorm = normalized;
  let decodedBase = base;
  try {
    decodedNorm = decodeURIComponent(normalized);
    decodedBase = decodeURIComponent(base);
  } catch {
    // ignore malformed percent encoding
  }
  const candidates = [
    clean,
    clean.toLowerCase(),
    normalized,
    normalized.toLowerCase(),
    base,
    base.toLowerCase(),
    decodedNorm,
    decodedNorm.toLowerCase(),
    decodedBase,
    decodedBase.toLowerCase(),
  ];
  for (const key of candidates) {
    if (!Object.prototype.hasOwnProperty.call(uploadedMediaByName, key)) continue;
    const hit = uploadedMediaByName[key];
    if (hit && isSafeImgUrl(hit)) return hit;
  }
  return clean;
}

function canonicalizeImportedMediaKey(rawKey: string, isTable: boolean): string {
  const trimmed = rawKey.trim();
  if (!trimmed) return '';
  const m = trimmed.match(/^(图|表|fig|figure|image|img|table)\s*(\d+)$/i);
  if (m) {
    return `${isTable ? '表' : '图'}${m[2]}`;
  }
  return trimmed;
}

export function sanitizeImportedBank(
  obj: unknown,
  defaultSub = '导入题目',
  defaultChap = '未分类',
  sanitizeOpts?: SanitizeBankOptions,
): SanitizedImportResult {
  const allowed = new Set<QuestionType>(['mcq', 'multi', 'tf', 'fill', 'qa']);
  const grouped: Record<string, Record<string, Question[]>> = Object.create(null);
  const flat: Question[] = [];
  const seenIds = new Set<string>();
  const invalidItems: InvalidImportItem[] = [];
  const missingMediaSet = new Set<string>();
  let fixedIds = 0;
  let ignored = 0;
  let autoFixed = 0;

  if (!obj || typeof obj !== 'object') {
    return { questions: [], grouped, stats: { fixedIds, ignored, autoFixed, invalidItems } };
  }

  const groupFlatList = (arr: unknown[]): Record<string, Record<string, unknown[]>> => {
    const out: Record<string, Record<string, unknown[]>> = Object.create(null);
    for (const q of arr) {
      if (!q || typeof q !== 'object') {
        ignored++;
        continue;
      }
      const r = q as Record<string, unknown>;
      const sRaw = r.sub || r.subject || r.category || r.course || '';
      const cRaw = r.chap || r.chapter || r.section || r.unit || '';
      const sClean = stripCtrl(sRaw) || defaultSub;
      const cClean = stripCtrl(cRaw) || defaultChap;
      const s = UNSAFE_KEYS.has(sClean) ? defaultSub : sClean;
      const c = UNSAFE_KEYS.has(cClean) ? defaultChap : cClean;
      if (!Object.prototype.hasOwnProperty.call(out, s)) out[s] = Object.create(null);
      if (!Object.prototype.hasOwnProperty.call(out[s], c)) out[s][c] = [];
      out[s][c].push(r);
    }
    return out;
  };

  let bank: Record<string, unknown>;
  const rawObj = obj as Record<string, unknown>;
  if (Array.isArray(obj)) {
    bank = groupFlatList(obj);
    autoFixed++;
  } else if (
    Array.isArray(rawObj.questions || rawObj.data || rawObj.items || rawObj.list)
  ) {
    const arr = (rawObj.questions || rawObj.data || rawObj.items || rawObj.list) as unknown[];
    bank = groupFlatList(arr);
    autoFixed++;
  } else if (
    typeof rawObj.q === 'string' ||
    typeof rawObj.question === 'string' ||
    typeof rawObj.stem === 'string'
  ) {
    bank = groupFlatList([rawObj]);
    autoFixed++;
  } else {
    bank = Object.create(null);
    for (const [k, v] of Object.entries(rawObj)) {
      if (UNSAFE_KEYS.has(k)) {
        ignored++;
        continue;
      }
      if (Array.isArray(v)) {
        const chapMap: Record<string, unknown> = Object.create(null);
        chapMap[defaultChap] = v;
        bank[k] = chapMap;
        autoFixed++;
      } else if (v && typeof v === 'object') {
        bank[k] = v;
      }
    }
  }

  const recordInvalid = (
    sub: string,
    chap: string,
    idx: number,
    copy: Record<string, unknown>,
    reason: string,
  ) => {
    ignored++;
    if (invalidItems.length < 50) {
      const qPreview = stripCtrl(copy.q || copy.question || copy.stem || '').slice(0, 60);
      invalidItems.push({
        loc: `${sub} / ${chap} #${idx + 1}`,
        id: typeof copy.id === 'string' && copy.id ? copy.id : `#${idx + 1}`,
        q: qPreview || '（无题干内容）',
        reason,
      });
    }
  };

  const TYPE_ALIAS: Record<string, QuestionType> = {
    mcq: 'mcq',
    single: 'mcq',
    singlechoice: 'mcq',
    单选: 'mcq',
    单选题: 'mcq',
    multi: 'multi',
    multiple: 'multi',
    multiplechoice: 'multi',
    多选: 'multi',
    多选题: 'multi',
    tf: 'tf',
    judge: 'tf',
    boolean: 'tf',
    truefalse: 'tf',
    判断: 'tf',
    判断题: 'tf',
    fill: 'fill',
    blank: 'fill',
    completion: 'fill',
    填空: 'fill',
    填空题: 'fill',
    qa: 'qa',
    essay: 'qa',
    short: 'qa',
    shortanswer: 'qa',
    subjective: 'qa',
    问答: 'qa',
    问答题: 'qa',
    简答: 'qa',
    简答题: 'qa',
    主观: 'qa',
    主观题: 'qa',
    论述: 'qa',
    论述题: 'qa',
  };

  for (const [rawSub, chapDict] of Object.entries(bank)) {
    if (!chapDict || typeof chapDict !== 'object' || Array.isArray(chapDict)) continue;
    const sub = stripCtrl(rawSub);
    if (!sub || UNSAFE_KEYS.has(sub)) {
      ignored++;
      continue;
    }

    for (const [rawChap, arr] of Object.entries(chapDict as Record<string, unknown>)) {
      if (!Array.isArray(arr)) continue;
      const chap = stripCtrl(rawChap);
      if (!chap || UNSAFE_KEYS.has(chap)) {
        ignored += arr.length;
        continue;
      }

      const cleanedQs: Question[] = [];
      arr.forEach((rawItem, idx) => {
        if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
          recordInvalid(sub, chap, idx, {}, '题目条目不是合法对象');
          return;
        }
        const copy: Record<string, unknown> = { ...(rawItem as Record<string, unknown>) };

        if (sub.length > 200) {
          recordInvalid(sub, chap, idx, copy, `科目名称过长（${sub.length} 字符，最多 200 字符）`);
          return;
        }
        if (chap.length > 200) {
          recordInvalid(sub, chap, idx, copy, `章节名称过长（${chap.length} 字符，最多 200 字符）`);
          return;
        }

        if (copy.q == null && copy.question != null) {
          copy.q = copy.question;
          autoFixed++;
        }
        if (copy.q == null && copy.stem != null) {
          copy.q = copy.stem;
          autoFixed++;
        }
        if (copy.q == null && copy.title != null) {
          copy.q = copy.title;
          autoFixed++;
        }
        if (copy.a == null && copy.answer != null) {
          copy.a = copy.answer;
          autoFixed++;
        }
        if (copy.a == null && copy.correct != null) {
          copy.a = copy.correct;
          autoFixed++;
        }
        if (copy.a == null && copy.ans != null) {
          copy.a = copy.ans;
          autoFixed++;
        }
        if (!Array.isArray(copy.o)) {
          if (Array.isArray(copy.options)) {
            copy.o = copy.options;
            autoFixed++;
          } else if (Array.isArray(copy.choices)) {
            copy.o = copy.choices;
            autoFixed++;
          }
        }
        if (copy.d == null) {
          if (copy.desc != null) copy.d = copy.desc;
          else if (copy.analysis != null) copy.d = copy.analysis;
          else if (copy.explanation != null) copy.d = copy.explanation;
        }

        if (Array.isArray(copy.a)) {
          const isOpts = Array.isArray(copy.o) && copy.o.length >= 2;
          const rawTypeLow = typeof copy.type === 'string' ? copy.type.trim().toLowerCase() : '';
          const mappedType = TYPE_ALIAS[rawTypeLow];
          const stemStr = String(copy.q ?? '');
          const isMultiBlankFill = !isOpts && (mappedType === 'fill' || countStemBlanks(stemStr) >= 2);
          if (isMultiBlankFill) {
            copy.a = serializeFillBlanks(
              copy.a.map((x) =>
                Array.isArray(x)
                  ? x
                      .map((subItem) => String(subItem ?? '').trim())
                      .filter(Boolean)
                      .join('|')
                  : String(x ?? '').trim(),
              ),
            );
          } else if (mappedType === 'qa') {
            copy.a = copy.a
              .map((x) => String(x ?? '').trim())
              .filter(Boolean)
              .join('\n');
          } else {
            copy.a = copy.a
              .map((x) => String(x ?? '').trim())
              .filter(Boolean)
              .join(isOpts ? '' : '|');
          }
          autoFixed++;
        } else if (typeof copy.a === 'boolean') {
          copy.a = copy.a ? 'T' : 'F';
          autoFixed++;
        } else if (typeof copy.a === 'number') {
          copy.a = String(copy.a);
        }

        if (typeof copy.type === 'string') {
          const tl = copy.type.trim().toLowerCase();
          if (TYPE_ALIAS[tl]) {
            if (copy.type !== TYPE_ALIAS[tl]) autoFixed++;
            copy.type = TYPE_ALIAS[tl];
          }
        } else if (!copy.type) {
          const ansRaw = String(copy.a ?? '').trim();
          const stemStr = String(copy.q ?? '').trim();
          if (Array.isArray(copy.o) && copy.o.length >= 2) {
            const lettersOnly = ansRaw.replace(/[^A-Za-z]/g, '');
            copy.type = lettersOnly.length > 1 ? 'multi' : 'mcq';
            autoFixed++;
          } else if (
            ['t', 'f', 'true', 'false', '对', '错', '正确', '错误', '√', '×', '是', '否'].includes(
              ansRaw.toLowerCase(),
            )
          ) {
            copy.type = 'tf';
            autoFixed++;
          } else if (ansRaw) {
            const hasBlankMarkers = countStemBlanks(stemStr) > 0;
            const looksSubjective =
              ansRaw.includes('\n') ||
              ansRaw.length > 40 ||
              (!hasBlankMarkers &&
                /(简述|论述|阐述|解释|说明|分析|比较|区别|优缺点|原理|概述|总结|什么是|为什么|如何|谈谈|\b(explain|describe|discuss|compare|what is)\b)/i.test(
                  stemStr,
                ));
            copy.type = looksSubjective ? 'qa' : 'fill';
            autoFixed++;
          }
        }

        const qType = copy.type as QuestionType;
        if (!allowed.has(qType)) {
          recordInvalid(
            sub,
            chap,
            idx,
            copy,
            `不支持的题型 "${String(copy.type || '空')}"（仅支持 mcq/multi/tf/fill/qa）`,
          );
          return;
        }

        const qText = String(copy.q ?? '').trim();
        let aText = String(copy.a ?? '').trim();

        if (!qText) {
          recordInvalid(sub, chap, idx, copy, '缺少题干内容 (q)');
          return;
        }
        if (qText.length > 20000) {
          recordInvalid(sub, chap, idx, copy, '题干过长（超过 20000 字符）');
          return;
        }
        if (!aText) {
          recordInvalid(sub, chap, idx, copy, '缺少正确答案 (a)');
          return;
        }

        let opts: string[] = [];
        if (qType === 'mcq' || qType === 'multi') {
          if (!Array.isArray(copy.o)) {
            recordInvalid(sub, chap, idx, copy, '选择题缺少选项列表 (o)');
            return;
          }
          const remapped = remapChoiceOptionsAndAnswer(copy.o, aText, qType, true);
          if (!remapped.ok) {
            recordInvalid(sub, chap, idx, copy, remapped.error);
            return;
          }
          opts = remapped.options;
          aText = remapped.answer;
          if (remapped.autoFixed) autoFixed++;
        } else if (qType === 'tf') {
          const low = aText.toLowerCase();
          const okInputs = ['t', 'true', 'y', 'yes', '对', '正确', '是', '1', '√', '✓', '✔'];
          const noInputs = ['f', 'false', 'n', 'no', '错', '错误', '否', '0', '×', '✕', '✖'];
          if (okInputs.includes(low)) {
            if (aText !== 'T') autoFixed++;
            aText = 'T';
          } else if (noInputs.includes(low)) {
            if (aText !== 'F') autoFixed++;
            aText = 'F';
          } else {
            recordInvalid(sub, chap, idx, copy, `判断题答案 "${aText}" 无法识别`);
            return;
          }
        } else if (qType === 'fill') {
          const serialized = serializeFillBlanks(parseFillBlanks(aText).map((b) => b.join('|')));
          if (!serialized) {
            recordInvalid(sub, chap, idx, copy, '填空题答案为空');
            return;
          }
          aText = serialized;
          if (aText.length > 2000) {
            recordInvalid(sub, chap, idx, copy, '填空题答案过长（超过 2000 字符）');
            return;
          }
        } else if (qType === 'qa') {
          if (!aText) {
            recordInvalid(sub, chap, idx, copy, '问答题参考答案为空');
            return;
          }
        }

        if (aText.length > 20000) {
          recordInvalid(sub, chap, idx, copy, '答案过长（超过 20000 字符）');
          return;
        }

        let qid = typeof copy.id === 'string' ? copy.id.trim() : '';
        if (!qid) {
          qid = hashId(JSON.stringify([sub, chap, qType, qText, aText, opts]));
          fixedIds++;
        } else if (seenIds.has(qid)) {
          const base = qid;
          let n = 2;
          while (seenIds.has(`${base}-d${n}`)) n++;
          qid = `${base}-d${n}`;
          fixedIds++;
        }
        seenIds.add(qid);

        const qObj: Question = {
          id: qid,
          type: qType,
          q: qText,
          o: opts,
          a: aText,
          sub,
          chap,
          d: String(copy.d ?? ''),
        };
        if (typeof copy.psg === 'string' && copy.psg) qObj.psg = copy.psg;

        const validMedia: MediaItem[] = [];
        const addResolvedImage = (
          rawSrc: string,
          preferredKey?: string,
          alt?: string,
        ): string | null => {
          const resolvedSrc = resolveUploadedMediaSrc(
            rawSrc,
            sanitizeOpts?.uploadedMediaByName,
          );
          const isSafeRaster =
            isSafeImgUrl(resolvedSrc) && resolvedSrc.length <= MAX_IMPORT_IMG_SRC_LEN;
          const isAllowedSvg =
            Boolean(sanitizeOpts?.allowSvgDataUrl) &&
            IMPORT_SVG_DATA_URL_RE.test(resolvedSrc) &&
            resolvedSrc.length <= 700_000;
          if (isSafeRaster || isAllowedSvg) {
            const existing = validMedia.find(
              (item) => item.type !== 'table' && item.src === resolvedSrc,
            );
            if (existing && !preferredKey) {
              return existing.key;
            }
            const key =
              (preferredKey && canonicalizeImportedMediaKey(preferredKey, false)) ||
              allocateNextMediaKey(validMedia, '图');
            validMedia.push({
              type: 'img',
              key,
              src: resolvedSrc,
              ...(alt && alt.trim() ? { alt: alt.trim() } : {}),
            });
            return key;
          }
          const missingName = extractLocalImageFilename(rawSrc);
          if (missingName) missingMediaSet.add(missingName);
          return null;
        };

        if (Array.isArray(copy.media)) {
          for (const m of copy.media) {
            if (!m || typeof m !== 'object') continue;
            const mr = m as Record<string, unknown>;
            const rawKey = typeof mr.key === 'string' ? mr.key.trim() : '';
            const mt = mr.type || 'img';
            if (mt === 'table') {
              if (
                rawKey &&
                typeof mr.html === 'string' &&
                /<table[\s>]/i.test(mr.html) &&
                mr.html.length <= 50000
              ) {
                validMedia.push({
                  type: 'table',
                  key: canonicalizeImportedMediaKey(rawKey, true) || rawKey,
                  html: mr.html,
                  ...(typeof mr.caption === 'string' && mr.caption ? { caption: mr.caption } : {}),
                });
              }
              continue;
            }
            const srcStr =
              typeof mr.src === 'string'
                ? mr.src
                : typeof mr.url === 'string'
                  ? mr.url
                  : '';
            if (srcStr) {
              addResolvedImage(
                srcStr,
                rawKey || undefined,
                typeof mr.alt === 'string' ? mr.alt : undefined,
              );
            }
          }
        }

        // Normalize common AI shorthand image fields (image/img/picture/pic/images/imgs/pictures)
        const shorthandEntries: unknown[] = [];
        for (const field of ['image', 'img', 'picture', 'pic']) {
          if (copy[field] != null) shorthandEntries.push(copy[field]);
        }
        for (const field of ['images', 'imgs', 'pictures']) {
          if (Array.isArray(copy[field])) shorthandEntries.push(...(copy[field] as unknown[]));
        }
        for (const entry of shorthandEntries) {
          if (typeof entry === 'string' && entry.trim()) {
            const addedKey = addResolvedImage(entry);
            if (addedKey) autoFixed++;
          } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
            const er = entry as Record<string, unknown>;
            const s =
              typeof er.src === 'string'
                ? er.src
                : typeof er.url === 'string'
                  ? er.url
                  : '';
            if (s.trim()) {
              const addedKey = addResolvedImage(
                s,
                typeof er.key === 'string' ? er.key : undefined,
                typeof er.alt === 'string' ? er.alt : undefined,
              );
              if (addedKey) autoFixed++;
            }
          }
        }

        // Extract inline Markdown images ![alt](src) in stem, options, answer, explanation, and passage
        const extractMarkdownImages = (txt: string): string => {
          if (!txt || txt.length > 200_000 || !txt.includes('![')) return txt;
          const rx = new RegExp(MARKDOWN_IMG_RE.source, 'g');
          return txt.replace(rx, (full, alt: string, rawSrc: string) => {
            const key = addResolvedImage(rawSrc, undefined, alt);
            if (!key) return full;
            autoFixed++;
            return `[${key}]`;
          });
        };

        qObj.q = extractMarkdownImages(qObj.q);
        qObj.o = qObj.o.map((optStr) => extractMarkdownImages(optStr));
        qObj.a = extractMarkdownImages(qObj.a);
        qObj.d = extractMarkdownImages(qObj.d);
        if (qObj.psg) qObj.psg = extractMarkdownImages(qObj.psg);

        if (validMedia.length > 0) qObj.media = validMedia;
        if (typeof copy._editedAt === 'number' && Number.isFinite(copy._editedAt)) {
          qObj._editedAt = copy._editedAt;
        }
        if (typeof copy.selfCheck === 'boolean') qObj.selfCheck = copy.selfCheck;

        const syncContract = UpsertQuestionDataSchema.safeParse(qObj);
        if (!syncContract.success) {
          recordInvalid(
            sub,
            chap,
            idx,
            copy,
            `不符合云端同步契约：${syncContract.error.issues[0]?.message || '字段格式无效'}`,
          );
          return;
        }

        cleanedQs.push(qObj);
        flat.push(qObj);
      });

      if (cleanedQs.length > 0) {
        if (!Object.prototype.hasOwnProperty.call(grouped, sub)) grouped[sub] = Object.create(null);
        grouped[sub][chap] = (grouped[sub][chap] || []).concat(cleanedQs);
      }
    }
  }

  return {
    questions: flat,
    grouped,
    stats: {
      fixedIds,
      ignored,
      autoFixed,
      invalidItems,
      ...(missingMediaSet.size > 0 ? { missingMediaNames: Array.from(missingMediaSet) } : {}),
    },
  };
}

function normalizeMediaForCompare(media: MediaItem[] | undefined): Array<{
  type: string;
  key: string;
  src: string;
  alt: string;
  html: string;
  caption: string;
}> {
  if (!Array.isArray(media) || media.length === 0) return [];
  return media.map((m) => {
    if (m.type === 'table') {
      return {
        type: 'table',
        key: m.key || '',
        src: '',
        alt: '',
        html: m.html || '',
        caption: m.caption || '',
      };
    }
    return {
      type: 'img',
      key: m.key || '',
      src: m.src || '',
      alt: m.alt || '',
      html: '',
      caption: '',
    };
  });
}

export function areQuestionsContentEqual(a: Question, b: Question): boolean {
  if (
    a.type !== b.type ||
    a.q !== b.q ||
    a.a !== b.a ||
    a.sub !== b.sub ||
    a.chap !== b.chap ||
    (a.d || '') !== (b.d || '') ||
    (a.psg || '') !== (b.psg || '') ||
    Boolean(a.selfCheck) !== Boolean(b.selfCheck)
  ) {
    return false;
  }
  const ao = Array.isArray(a.o) ? a.o : [];
  const bo = Array.isArray(b.o) ? b.o : [];
  if (ao.length !== bo.length) return false;
  for (let i = 0; i < ao.length; i += 1) {
    if (ao[i] !== bo[i]) return false;
  }
  const am = normalizeMediaForCompare(a.media);
  const bm = normalizeMediaForCompare(b.media);
  if (am.length !== bm.length) return false;
  for (let i = 0; i < am.length; i += 1) {
    const x = am[i];
    const y = bm[i];
    if (
      x.type !== y.type ||
      x.key !== y.key ||
      x.src !== y.src ||
      x.alt !== y.alt ||
      x.html !== y.html ||
      x.caption !== y.caption
    ) {
      return false;
    }
  }
  return true;
}

const EXPLICIT_TYPE_PREFIX_RE =
  /^(?:[\[【(（]\s*(单选题?|多选题?|不定项|判断题?|是非题?|填空题?|问答题?|简答题?|主观题?|论述题?|mcq|multi|tf|fill|qa)\s*[\]】)）]\s*)/i;

const CHAPTER_LIKE_TITLE_RE =
  /^(?:第\s*[0-9零〇一二两三四五六七八九十百千]+\s*[章节课单元部分篇讲]|chapter\s*\d+|unit\s*\d+|part\s*\d+|section\s*\d+)/i;

function matchHeadingDirective(line: string): { kind: 'sub' | 'chap'; value: string } | null {
  const clean = line.trim();
  if (!clean) return null;
  const subTag = clean.match(/^(?:【科目】|科目\s*[:：])\s*(.+)$/);
  if (subTag && subTag[1].trim()) {
    return { kind: 'sub', value: subTag[1].trim().slice(0, 200) };
  }
  const chapTag = clean.match(/^(?:【章节】|章节\s*[:：])\s*(.+)$/);
  if (chapTag && chapTag[1].trim()) {
    return { kind: 'chap', value: chapTag[1].trim().slice(0, 200) };
  }
  const mdHeading = clean.match(/^(#{1,3})\s+(.+)$/);
  if (mdHeading) {
    const level = mdHeading[1].length;
    let rawTitle = mdHeading[2].trimEnd();
    let hashEnd = rawTitle.length;
    while (hashEnd > 0 && rawTitle[hashEnd - 1] === '#') hashEnd -= 1;
    if (hashEnd < rawTitle.length && hashEnd > 0 && /\s/.test(rawTitle[hashEnd - 1])) {
      rawTitle = rawTitle.slice(0, hashEnd).trimEnd();
    }
    const title = rawTitle.trim();
    if (!title || title.length > 200) return null;
    if (level === 1 && !CHAPTER_LIKE_TITLE_RE.test(title)) {
      return { kind: 'sub', value: title };
    }
    return { kind: 'chap', value: title };
  }
  return null;
}

/**
 * Pure text / Markdown / DOCX / HTML / PDF question parser:
 * Supports subject/chapter headings (`# 科目` / `## 章节` / `【科目】` / `【章节】`),
 * numbered blocks ("1. ...", "1、...", "(1) ..."), explicit type tags ("[单选]"),
 * reading passages ("材料：..."), options A./A、 (including image-only options),
 * answer lines ("答案：A" / "Answer: AC" / "对" / "错"), and explanations ("解析：...").
 */
export function parsePlainTextQuestions(
  rawText: string,
  defaultSub = '导入题目',
  defaultChap = '文本解析',
  sanitizeOpts?: SanitizeBankOptions,
): SanitizedImportResult {
  const normalized = String(rawText ?? '').replace(/\r/g, '');
  const lines = normalized.split('\n');

  interface BlockEntry {
    text: string;
    sub: string;
    chap: string;
  }

  const blocks: BlockEntry[] = [];
  let cur: string[] = [];
  let curSub = defaultSub;
  let curChap = defaultChap;
  let blockSub = curSub;
  let blockChap = curChap;

  const flushCur = () => {
    const joined = cur.join('\n').trim();
    if (joined) {
      blocks.push({ text: joined, sub: blockSub, chap: blockChap });
    }
    cur = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (cur.length) cur.push('');
      continue;
    }
    const heading = matchHeadingDirective(trimmed);
    if (heading) {
      flushCur();
      if (heading.kind === 'sub') curSub = heading.value;
      else curChap = heading.value;
      continue;
    }
    if (/^(?:\d{1,4}[.、．)\）]|[(（]\d{1,4}[)）]|第\d{1,4}题)\s*\S/.test(trimmed)) {
      if (cur.length > 0) flushCur();
      blockSub = curSub;
      blockChap = curChap;
      cur = [trimmed];
    } else {
      if (cur.length === 0) {
        blockSub = curSub;
        blockChap = curChap;
      }
      cur.push(trimmed);
    }
  }
  flushCur();

  const parsedItems: Array<Record<string, unknown>> = [];
  for (const entry of blocks) {
    const block = entry.text;
    if (!block) continue;
    const bLines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (!bLines.length) continue;

    // Extract answer, explanation, and optional reading passage lines
    let answer = '';
    let explanation = '';
    let passage = '';
    let section: 'stem' | 'opts' | 'answer' | 'explanation' | 'passage' = 'stem';
    const opts: string[] = [];
    const stemParts: string[] = [];

    for (let li = 0; li < bLines.length; li++) {
      const l = bLines[li];
      const psgColonMatch = l.match(/^(?:【?(?:阅读)?材料】?|【?短文】?|Passage)\s*[:：]\s*(.*)$/i);
      if (psgColonMatch && section !== 'answer' && section !== 'explanation') {
        passage = (psgColonMatch[1] || '').trim();
        section = 'passage';
        continue;
      }
      const ansColonMatch = l.match(/^(?:【?答案】?|参考答案|正确答案|Answer)\s*[:：]\s*(.*)$/i);
      const ansSpaceMatch = !ansColonMatch
        ? l.match(/^(?:【?答案】?|参考答案|正确答案|Answer)\s+(.+)$/i)
        : null;
      if (ansColonMatch || ansSpaceMatch) {
        answer = ((ansColonMatch ? ansColonMatch[1] : ansSpaceMatch?.[1]) || '').trim();
        section = 'answer';
        continue;
      }
      const expColonMatch = l.match(/^(?:【?解析】?|答案解析|详解|Explanation|Analysis)\s*[:：]\s*(.*)$/i);
      const expSpaceMatch = !expColonMatch
        ? l.match(/^(?:【?解析】?|答案解析|详解|Explanation|Analysis)\s+(.+)$/i)
        : null;
      if (expColonMatch || expSpaceMatch) {
        explanation = ((expColonMatch ? expColonMatch[1] : expSpaceMatch?.[1]) || '').trim();
        section = 'explanation';
        continue;
      }
      const punctOptMatch = l.match(/^([A-P])[.．、)\）]\s*(.*)$/);
      if (
        punctOptMatch &&
        section !== 'answer' &&
        section !== 'explanation' &&
        (punctOptMatch[2].trim().length > 0 || stemParts.length > 0 || opts.length > 0)
      ) {
        opts.push(punctOptMatch[2].trim());
        section = 'opts';
        continue;
      }
      if (section !== 'answer' && section !== 'explanation' && stemParts.length > 0) {
        const spaceOptMatch = l.match(/^([A-P])\s+(.+)$/);
        if (spaceOptMatch) {
          const expectedLetter = String.fromCharCode(65 + opts.length);
          const nextLine = bLines[li + 1] || '';
          const canStartOptions =
            opts.length > 0 || /^B\s+\S/.test(nextLine);
          if (spaceOptMatch[1] === expectedLetter && canStartOptions) {
            opts.push(spaceOptMatch[2].trim());
            section = 'opts';
            continue;
          }
        }
      }
      if (section === 'explanation') {
        explanation = explanation ? `${explanation}\n${l}` : l;
      } else if (section === 'answer') {
        answer = answer ? `${answer}\n${l}` : l;
      } else if (section === 'passage') {
        passage = passage ? `${passage}\n${l}` : l;
      } else if (!opts.length) {
        stemParts.push(l);
      } else {
        opts[opts.length - 1] = opts[opts.length - 1] ? `${opts[opts.length - 1]} ${l}` : l;
      }
    }

    let qText = stemParts
      .join('\n')
      .replace(/^(?:\d{1,4}[.、．)\）]|[(（]\d{1,4}[)）]|第\d{1,4}题)\s*/, '')
      .trim();

    // Recognize optional explicit type prefix e.g. "[单选]" / "【问答】"
    let explicitType: QuestionType | null = null;
    const typeMatch = qText.match(EXPLICIT_TYPE_PREFIX_RE);
    if (typeMatch) {
      const rawTag = typeMatch[1].toLowerCase();
      if (/^(单选|mcq)/.test(rawTag)) explicitType = 'mcq';
      else if (/^(多选|不定项|multi)/.test(rawTag)) explicitType = 'multi';
      else if (/^(判断|是非|tf)/.test(rawTag)) explicitType = 'tf';
      else if (/^(填空|fill)/.test(rawTag)) explicitType = 'fill';
      else if (/^(问答|简答|主观|论述|qa)/.test(rawTag)) explicitType = 'qa';
      qText = qText.slice(typeMatch[0].length).trim();
    }

    // Inline answer in stem e.g. "( A )" or "（B）" if no explicit Answer: line found
    if (!answer) {
      const inlineMatch = qText.match(/[（(]\s*([A-Pa-p]+|[对错√×TFtf]{1,5})\s*[）)]\s*$/);
      if (inlineMatch) {
        answer = inlineMatch[1];
        qText = qText.slice(0, inlineMatch.index).trim() + ' ( )';
      }
    }

    if (!qText || !answer) continue;

    let type: QuestionType = explicitType || 'mcq';
    if (!explicitType) {
      if (opts.length >= 2) {
        const letters = answer.toUpperCase().replace(/[^A-P]/g, '');
        type = letters.length > 1 ? 'multi' : 'mcq';
      } else if (/^(t|f|true|false|对|错|正确|错误|√|×)$/i.test(answer.trim())) {
        type = 'tf';
      } else {
        const hasBlankMarkers = countStemBlanks(qText) > 0;
        const looksSubjective =
          answer.includes('\n') ||
          answer.length > 40 ||
          (!hasBlankMarkers &&
            /(简述|论述|阐述|解释|说明|分析|比较|区别|优缺点|原理|概述|总结|什么是|为什么|如何|谈谈|\b(explain|describe|discuss|compare|what is)\b)/i.test(
              qText,
            ));
        type = looksSubjective ? 'qa' : 'fill';
      }
    }

    parsedItems.push({
      type,
      q: qText,
      o: opts,
      a: answer,
      d: explanation,
      ...(passage ? { psg: passage } : {}),
      sub: entry.sub,
      chap: entry.chap,
    });
  }

  return sanitizeImportedBank(parsedItems, defaultSub, defaultChap, sanitizeOpts);
}

export interface ExtractedDocxImage {
  token: string;
  blob: Blob;
  mime: string;
  previewDataUrl: string;
}

export interface ExtractedHtmlTable {
  token: string;
  html: string;
}

export interface ExtractedFileResult {
  kind: 'json' | 'text';
  text: string;
  images?: ExtractedDocxImage[];
  tables?: ExtractedHtmlTable[];
  skippedImages?: number;
  /** Map from archive-relative filename variants -> preview data URL (populated for .zip packs) */
  zipMediaByName?: Record<string, string>;
  /** Map from preview data URL -> original binary Blob ready for server upload */
  zipPendingBlobs?: Map<string, Blob>;
  zipSourceSummary?: string;
}

const DOCX_IMG_TOKEN_RE = /__QS_DOCX_IMG_(\d+)__/g;
const DOCX_TABLE_TOKEN_RE = /__QS_DOCX_TABLE_(\d+)__/g;
const SUPPORTED_DOCX_IMG_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function base64ToBlob(base64: string, mime: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function mimeFromImageFilename(filename: string): string | null {
  const low = filename.toLowerCase();
  if (low.endsWith('.png')) return 'image/png';
  if (low.endsWith('.jpg') || low.endsWith('.jpeg')) return 'image/jpeg';
  if (low.endsWith('.webp')) return 'image/webp';
  if (low.endsWith('.gif')) return 'image/gif';
  if (low.endsWith('.svg')) return 'image/svg+xml';
  return null;
}

/**
 * Converts Word/HTML markup into structured plain text while preserving
 * embedded `__QS_DOCX_IMG_N__` tokens, data tables (`__QS_DOCX_TABLE_N__`),
 * heading structure (`#`/`##`), and auto-numbered `<ol>` question/option lists.
 */
export function extractDocxHtmlStructured(html: string): {
  text: string;
  tables: ExtractedHtmlTable[];
} {
  if (!html) return { text: '', tables: [] };
  const doc = new DOMParser().parseFromString(html, 'text/html');
  if (!doc.body) return { text: '', tables: [] };
  const out: string[] = [];
  const tables: ExtractedHtmlTable[] = [];
  const MAX_DOM_DEPTH = 64;
  const MAX_DOM_NODES = 100_000;
  const MAX_EXTRACTED_TABLES = 200;
  let visitedNodes = 0;

  const childNodesGetter =
    typeof Node !== 'undefined'
      ? Object.getOwnPropertyDescriptor(Node.prototype, 'childNodes')?.get
      : undefined;
  const tagNameGetter =
    typeof Element !== 'undefined'
      ? Object.getOwnPropertyDescriptor(Element.prototype, 'tagName')?.get
      : undefined;
  const getChildren = (n: Node): Node[] =>
    Array.from((childNodesGetter ? childNodesGetter.call(n) : n.childNodes) as ArrayLike<Node>);
  const getTag = (el: Element): string =>
    String(tagNameGetter ? tagNameGetter.call(el) : el.tagName).toUpperCase();

  const emitNode = (node: Node, olDepth: number, domDepth: number): void => {
    if (domDepth > MAX_DOM_DEPTH || visitedNodes >= MAX_DOM_NODES) return;
    visitedNodes += 1;
    if (node.nodeType === 3) {
      const txt = (node.textContent || '').replace(/\r/g, '');
      if (txt) out.push(txt);
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = getTag(el);

    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') {
      return;
    }

    if (tag === 'BR') {
      out.push('\n');
      return;
    }

    if (tag === 'IMG') {
      const src = (Element.prototype.getAttribute.call(el, 'src') || '').trim();
      if (/^__QS_DOCX_IMG_\d+__$/.test(src)) {
        out.push(` ${src} `);
      }
      return;
    }

    if (tag === 'H1' || tag === 'H2' || tag === 'H3') {
      const bufStart = out.length;
      for (const child of getChildren(el)) {
        emitNode(child, olDepth, domDepth + 1);
      }
      const hText = out.slice(bufStart).join('').replace(/\s+/g, ' ').trim();
      out.length = bufStart;
      if (!hText) return;
      const looksLikeQuestionLine =
        /^(?:\d{1,4}[.、．)\）]|[(（]\d{1,4}[)）]|第\d{1,4}题|[A-P][.．、)\）]|(?:【?答案】?|参考答案|正确答案|Answer|【?解析】?|答案解析|详解|Explanation|Analysis|【?科目】?|【?章节】?|科目|章节)\s*[:：]?)/i.test(
          hText,
        );
      if (looksLikeQuestionLine || hText.includes('__QS_DOCX_IMG_')) {
        out.push(`\n${hText}\n`);
      } else {
        const prefix = tag === 'H1' ? '#' : '##';
        out.push(`\n${prefix} ${hText}\n`);
      }
      return;
    }

    if (tag === 'TABLE') {
      const rows = el.querySelectorAll('tr');
      const maxCols = Array.from(rows).reduce(
        (m, r) => Math.max(m, r.querySelectorAll('th, td').length),
        0,
      );
      const rawInnerText = (el.textContent || '').trim();
      const hasEmbeddedImg = Boolean(el.querySelector('img'));
      const looksLikeExamLayoutTable =
        /(?:【?答案】?|参考答案|正确答案|Answer)\s*[:：]/i.test(rawInnerText);
      if (
        tables.length < MAX_EXTRACTED_TABLES &&
        rows.length >= 2 &&
        maxCols >= 2 &&
        !hasEmbeddedImg &&
        !looksLikeExamLayoutTable &&
        el.outerHTML.length <= 45000
      ) {
        const cleanHtml = sanitizeTableHTML(el.outerHTML);
        const token = `__QS_DOCX_TABLE_${tables.length}__`;
        tables.push({ token, html: cleanHtml });
        out.push(`\n${token}\n`);
        return;
      }
    }

    if (tag === 'OL') {
      const startAttr = parseInt(Element.prototype.getAttribute.call(el, 'start') || '1', 10);
      const startNum = Number.isFinite(startAttr) ? startAttr : 1;
      const items = getChildren(el).filter(
        (c): c is Element => c.nodeType === 1 && getTag(c as Element) === 'LI',
      );
      items.forEach((li, idx) => {
        const bufStart = out.length;
        for (const child of getChildren(li)) {
          emitNode(child, olDepth + 1, domDepth + 1);
        }
        const itemText = out.slice(bufStart).join('').trim();
        out.length = bufStart;
        if (!itemText) return;

        const alreadyPrefixed =
          /^(?:\d{1,4}[.、．)\）]|[(（]\d{1,4}[)）]|第\d{1,4}题|[A-P][.．、)\）]|(?:【?答案】?|参考答案|正确答案|Answer|【?解析】?|答案解析|详解|Explanation|Analysis)\s*[:：]?)/i.test(
            itemText,
          );
        if (!alreadyPrefixed) {
          if (olDepth === 0) {
            out.push(`\n${startNum + idx}. ${itemText}\n`);
            return;
          }
          if (olDepth === 1 && items.length >= 2 && items.length <= 16 && idx < 16) {
            out.push(`\n${String.fromCharCode(65 + idx)}. ${itemText}\n`);
            return;
          }
        }
        out.push(`\n${itemText}\n`);
      });
      return;
    }

    if (tag === 'UL') {
      for (const child of getChildren(el)) {
        if (child.nodeType !== 1) continue;
        out.push('\n');
        emitNode(child, olDepth, domDepth + 1);
        out.push('\n');
      }
      return;
    }

    if (tag === 'TR') {
      const cells = getChildren(el).filter(
        (c): c is Element =>
          c.nodeType === 1 && (getTag(c as Element) === 'TD' || getTag(c as Element) === 'TH'),
      );
      const cellTexts: string[] = [];
      for (const cell of cells) {
        const bufStart = out.length;
        for (const child of getChildren(cell)) {
          emitNode(child, olDepth, domDepth + 1);
        }
        const t = out.slice(bufStart).join('').replace(/\s+/g, ' ').trim();
        out.length = bufStart;
        if (t) cellTexts.push(t);
      }
      if (cellTexts.length) {
        out.push(`\n${cellTexts.join('  ')}\n`);
      }
      return;
    }

    const isBlock =
      tag === 'P' ||
      tag === 'DIV' ||
      tag === 'LI' ||
      tag === 'BLOCKQUOTE' ||
      tag === 'SECTION' ||
      tag === 'ARTICLE' ||
      /^H[1-6]$/.test(tag);

    if (isBlock) out.push('\n');
    for (const child of getChildren(el)) {
      emitNode(child, olDepth, domDepth + 1);
    }
    if (isBlock) out.push('\n');
  };

  for (const child of getChildren(doc.body)) {
    emitNode(child, 0, 0);
  }

  const text = out
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text, tables };
}

export function extractDocxHtmlToStructuredText(html: string): string {
  return extractDocxHtmlStructured(html).text;
}

/**
 * Replaces `__QS_DOCX_IMG_N__` and `__QS_DOCX_TABLE_N__` tokens across stem, options,
 * answer, explanation, and passage with per-question `[图N]` / `[表N]` placeholders.
 */
export function bindExtractedImagesToQuestions(
  questions: Question[],
  images: ExtractedDocxImage[],
  tables: ExtractedHtmlTable[] = [],
): {
  questions: Question[];
  pendingBlobBySrc: Map<string, Blob>;
  boundImageCount: number;
} {
  const byToken = new Map<string, ExtractedDocxImage>();
  for (const img of images) {
    byToken.set(img.token, img);
  }
  const byTableToken = new Map<string, ExtractedHtmlTable>();
  for (const tbl of tables) {
    byTableToken.set(tbl.token, tbl);
  }
  const pendingBlobBySrc = new Map<string, Blob>();
  let boundImageCount = 0;

  const updated = questions.map((q) => {
    const tokenToKey = new Map<string, string>();
    const tableTokenToKey = new Map<string, string>();
    const nextMedia: MediaItem[] = Array.isArray(q.media) ? [...q.media] : [];

    const replaceTokens = (raw: string): string => {
      if (!raw || (!raw.includes('__QS_DOCX_IMG_') && !raw.includes('__QS_DOCX_TABLE_'))) {
        return raw;
      }
      let out = raw;
      if (out.includes('__QS_DOCX_IMG_')) {
        out = out.replace(DOCX_IMG_TOKEN_RE, (fullToken) => {
          const img = byToken.get(fullToken);
          if (!img) return '';
          let key = tokenToKey.get(fullToken);
          if (!key) {
            key = allocateNextMediaKey(nextMedia, '图');
            tokenToKey.set(fullToken, key);
            nextMedia.push({
              type: 'img',
              key,
              src: img.previewDataUrl,
              alt: key,
            });
            pendingBlobBySrc.set(img.previewDataUrl, img.blob);
            boundImageCount += 1;
          }
          return `[${key}]`;
        });
      }
      if (out.includes('__QS_DOCX_TABLE_')) {
        out = out.replace(DOCX_TABLE_TOKEN_RE, (fullToken) => {
          const tbl = byTableToken.get(fullToken);
          if (!tbl) return '';
          let key = tableTokenToKey.get(fullToken);
          if (!key) {
            key = allocateNextMediaKey(nextMedia, '表');
            tableTokenToKey.set(fullToken, key);
            nextMedia.push({
              type: 'table',
              key,
              html: tbl.html,
            });
          }
          return `[${key}]`;
        });
      }
      return out.replace(/[ \t]{2,}/g, ' ').trim();
    };

    const nextQText = replaceTokens(q.q);
    const nextOpts = q.o.map((opt) => replaceTokens(opt));
    const nextAns = replaceTokens(q.a);
    const nextExp = replaceTokens(q.d || '');
    const nextPsg = q.psg ? replaceTokens(q.psg) : undefined;

    return {
      ...q,
      q: nextQText,
      o: nextOpts,
      a: nextAns,
      d: nextExp,
      ...(nextPsg ? { psg: nextPsg } : {}),
      ...(nextMedia.length > 0 ? { media: nextMedia } : {}),
    };
  });

  return { questions: updated, pendingBlobBySrc, boundImageCount };
}

/**
 * Rasterizes any `data:image/svg+xml` entries in parsed questions into crisp PNG blobs
 * so they can be uploaded safely to `/api/media/upload` (server stays strictly raster-only).
 */
export async function prepareImportedSvgs(questions: Question[]): Promise<{
  questions: Question[];
  pendingBlobBySrc: Map<string, Blob>;
  convertedCount: number;
  failedCount: number;
}> {
  const pendingBlobBySrc = new Map<string, Blob>();
  const cache = new Map<string, { blob: Blob; previewDataUrl: string } | null>();
  let convertedCount = 0;
  let failedCount = 0;

  const updated: Question[] = [];
  for (const q of questions) {
    if (!Array.isArray(q.media) || !q.media.some((m) => m.type !== 'table' && IMPORT_SVG_DATA_URL_RE.test(m.src))) {
      updated.push(q);
      continue;
    }
    const nextMedia: MediaItem[] = [];
    for (const m of q.media) {
      if (m.type === 'table' || !IMPORT_SVG_DATA_URL_RE.test(m.src)) {
        nextMedia.push(m);
        continue;
      }
      let raster = cache.get(m.src);
      if (raster === undefined) {
        const svgMarkup = decodeSvgDataUrl(m.src);
        raster = svgMarkup ? await rasterizeSvgToPngBlob(svgMarkup) : null;
        cache.set(m.src, raster);
      }
      if (raster) {
        pendingBlobBySrc.set(raster.previewDataUrl, raster.blob);
        nextMedia.push({ ...m, src: raster.previewDataUrl });
        convertedCount += 1;
      } else {
        failedCount += 1;
      }
    }
    const nextQ: Question = { ...q };
    if (nextMedia.length > 0) nextQ.media = nextMedia;
    else delete nextQ.media;
    updated.push(nextQ);
  }

  return { questions: updated, pendingBlobBySrc, convertedCount, failedCount };
}

async function extractHtmlBankContent(
  rawHtml: string,
  zipMediaByName?: Record<string, string>,
  zipPendingBlobs?: Map<string, Blob>,
): Promise<ExtractedFileResult> {
  const doc = new DOMParser().parseFromString(rawHtml, 'text/html');
  if (!doc.body) {
    return { kind: 'text', text: '', images: [], tables: [], skippedImages: 0 };
  }

  // Check if HTML embeds a canonical JSON bank inside <script type="application/json">
  const jsonScripts = Array.from(doc.querySelectorAll('script[type="application/json"]'));
  for (const sc of jsonScripts) {
    const body = (sc.textContent || '').trim();
    if (body.startsWith('{') || body.startsWith('[')) {
      const loose = parseLooseJson(body);
      if (loose.data && typeof loose.data === 'object') {
        return {
          kind: 'json',
          text: body,
          ...(zipMediaByName ? { zipMediaByName } : {}),
          ...(zipPendingBlobs ? { zipPendingBlobs } : {}),
        };
      }
    }
  }

  const images: ExtractedDocxImage[] = [];
  let skippedImages = 0;

  // Replace inline <svg> diagrams with rasterized PNG tokens (bounded + skip disconnected nested SVGs)
  for (const svgEl of Array.from(doc.body.querySelectorAll('svg'))) {
    if (!svgEl.isConnected) continue;
    if (images.length >= MAX_DOCX_IMAGES) {
      skippedImages += 1;
      svgEl.remove();
      continue;
    }
    const raster = await rasterizeSvgToPngBlob(svgEl.outerHTML);
    if (raster) {
      const token = `__QS_DOCX_IMG_${images.length}__`;
      images.push({
        token,
        blob: raster.blob,
        mime: 'image/png',
        previewDataUrl: raster.previewDataUrl,
      });
      const imgPlaceholder = doc.createElement('img');
      imgPlaceholder.setAttribute('src', token);
      svgEl.replaceWith(imgPlaceholder);
    } else {
      skippedImages += 1;
      svgEl.remove();
    }
  }

  // Replace <img> tags (data:image/*, local zip image paths, or data:image/svg+xml) with tokens
  for (const imgEl of Array.from(doc.body.querySelectorAll('img'))) {
    if (!imgEl.isConnected) continue;
    const rawSrc = (Element.prototype.getAttribute.call(imgEl, 'src') || '').trim();
    if (!rawSrc) continue;
    if (/^__QS_DOCX_IMG_\d+__$/.test(rawSrc)) continue;
    if (images.length >= MAX_DOCX_IMAGES) {
      skippedImages += 1;
      imgEl.remove();
      continue;
    }
    if (IMPORT_SVG_DATA_URL_RE.test(rawSrc)) {
      const svgMarkup = decodeSvgDataUrl(rawSrc);
      const raster = svgMarkup ? await rasterizeSvgToPngBlob(svgMarkup) : null;
      if (raster) {
        const token = `__QS_DOCX_IMG_${images.length}__`;
        images.push({
          token,
          blob: raster.blob,
          mime: 'image/png',
          previewDataUrl: raster.previewDataUrl,
        });
        imgEl.setAttribute('src', token);
      } else {
        skippedImages += 1;
        imgEl.remove();
      }
      continue;
    }
    const resolved = zipMediaByName ? resolveUploadedMediaSrc(rawSrc, zipMediaByName) : rawSrc;
    const blobFromZip = zipPendingBlobs?.get(resolved);
    if (blobFromZip) {
      const token = `__QS_DOCX_IMG_${images.length}__`;
      images.push({
        token,
        blob: blobFromZip,
        mime: blobFromZip.type || 'image/png',
        previewDataUrl: resolved,
      });
      imgEl.setAttribute('src', token);
      continue;
    }
    const rasterBlob = dataUrlToBlob(resolved);
    if (rasterBlob) {
      const token = `__QS_DOCX_IMG_${images.length}__`;
      images.push({
        token,
        blob: rasterBlob,
        mime: rasterBlob.type || 'image/png',
        previewDataUrl: resolved,
      });
      imgEl.setAttribute('src', token);
      continue;
    }
    if (isSafeImgUrl(resolved)) {
      // Keep external https:// or /media/... as Markdown image so sanitizeImportedBank binds it
      const alt = (Element.prototype.getAttribute.call(imgEl, 'alt') || '配图').replace(/[\[\]()]/g, '');
      imgEl.replaceWith(doc.createTextNode(` ![${alt}](${resolved}) `));
    }
  }

  const structured = extractDocxHtmlStructured(doc.body.innerHTML);
  return {
    kind: 'text',
    text: structured.text,
    images,
    tables: structured.tables,
    skippedImages,
  };
}

const MAX_ZIP_FILE_BYTES = 100 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 1000;
const MAX_ZIP_UNCOMPRESSED_BYTES = 120 * 1024 * 1024;
const MAX_ZIP_TEXT_ENTRY_BYTES = 25 * 1024 * 1024;
const MAX_ZIP_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_ZIP_SVG_BYTES = 512 * 1024;
const MAX_DOCX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_DOCX_IMAGES = 300;
const MAX_DOCX_SINGLE_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_PDF_FILE_BYTES = 50 * 1024 * 1024;
const MAX_PDF_PAGES = 500;
const MAX_TEXT_FILE_BYTES = 25 * 1024 * 1024;

export function isSafeZipEntryPath(rawPath: string): boolean {
  if (!rawPath || rawPath.includes('\0') || /^[a-zA-Z]:/.test(rawPath)) return false;
  // Block absolute POSIX/Windows/UNC paths (CVE-2026-152875 / GHSA-j83x-g55v-wv2r)
  if (rawPath.startsWith('/') || rawPath.startsWith('\\')) return false;
  const norm = rawPath.replace(/\\/g, '/');
  const parts = norm.split('/');
  return !parts.some((seg) => seg === '..' || UNSAFE_KEYS.has(seg));
}

function getZipEntryDeclaredSize(entry: unknown): number {
  const rec = entry as { _data?: { uncompressedSize?: number } };
  const sz = rec?._data?.uncompressedSize;
  return typeof sz === 'number' && Number.isFinite(sz) && sz >= 0 ? sz : 0;
}

function registerZipImageLookup(
  map: Record<string, string>,
  fullPath: string,
  previewUrl: string,
): void {
  const norm = fullPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = norm.split('/').filter(Boolean);
  const base = parts[parts.length - 1] || norm;
  const variants = new Set<string>([norm, norm.toLowerCase(), base, base.toLowerCase()]);
  // Also strip top-level wrapper folder (e.g. "my-bank/images/q1.png" -> "images/q1.png")
  if (parts.length >= 2) {
    const sub = parts.slice(1).join('/');
    variants.add(sub);
    variants.add(sub.toLowerCase());
  }
  for (const v of variants) {
    if (!map[v]) map[v] = previewUrl;
  }
}

function readFileAsArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') {
    return blob.arrayBuffer();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) resolve(reader.result);
      else reject(new Error('无法读取文件二进制内容'));
    };
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
    reader.readAsArrayBuffer(blob);
  });
}

function readFileAsText(blob: Blob): Promise<string> {
  if (typeof blob.text === 'function') {
    return blob.text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error || new Error('读取文本失败'));
    reader.readAsText(blob, 'utf-8');
  });
}

async function readZipEntryStreamBounded(
  entry: {
    async: (type: 'uint8array') => Promise<Uint8Array>;
    internalStream?: (type: 'uint8array') => {
      on: (event: string, cb: (...args: unknown[]) => void) => unknown;
      pause?: () => void;
      resume?: () => void;
    };
  },
  singleLimit: number,
  remainingTotalBudget: number,
): Promise<Uint8Array> {
  const effectiveMax = Math.min(singleLimit, remainingTotalBudget);
  if (effectiveMax <= 0) {
    throw new Error('ZIP 解压后体积超过安全上限');
  }
  if (typeof entry.internalStream !== 'function') {
    const bytes = await entry.async('uint8array');
    if (bytes.byteLength > effectiveMax) {
      throw new Error('ZIP 解压后体积超过安全上限');
    }
    return bytes;
  }

  return new Promise<Uint8Array>((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let received = 0;
    let settled = false;
    const stream = entry.internalStream!('uint8array');

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      try {
        stream.pause?.();
      } catch {
        // ignore
      }
      reject(err);
    };

    stream.on('data', (chunk: unknown) => {
      if (settled) return;
      const u8 = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk as ArrayBuffer);
      received += u8.byteLength;
      if (received > effectiveMax) {
        fail(new Error('ZIP 解压后体积超过安全上限'));
        return;
      }
      chunks.push(u8);
    });
    stream.on('error', (err: unknown) => {
      fail(err instanceof Error ? err : new Error(String(err || 'ZIP 解压失败')));
    });
    stream.on('end', () => {
      if (settled) return;
      settled = true;
      const out = new Uint8Array(received);
      let offset = 0;
      for (const c of chunks) {
        out.set(c, offset);
        offset += c.byteLength;
      }
      resolve(out);
    });
    stream.resume?.();
  });
}

async function extractZipBankFile(file: File): Promise<ExtractedFileResult> {
  if (file.size > MAX_ZIP_FILE_BYTES) {
    throw new Error('ZIP 文件体积超过 100MB 安全上限');
  }
  const JSZipMod = await import('jszip');
  const JSZip = (JSZipMod.default || JSZipMod) as typeof JSZipMod.default;
  const zip = await JSZip.loadAsync(await readFileAsArrayBuffer(file));

  const rawEntries = Object.values(zip.files);
  if (rawEntries.length > MAX_ZIP_ENTRIES * 2) {
    throw new Error(`ZIP 压缩包内条目过多（${rawEntries.length} > ${MAX_ZIP_ENTRIES * 2}）`);
  }

  const allEntries = rawEntries.filter((entry) => {
    if (entry.dir) return false;
    // Skip Unix symlink entries (0120000 in st_mode)
    if (typeof entry.unixPermissions === 'number' && (entry.unixPermissions & 0o170000) === 0o120000) {
      return false;
    }
    const rawEntryName =
      (entry as unknown as { unsafeOriginalName?: string }).unsafeOriginalName || entry.name;
    if (!isSafeZipEntryPath(rawEntryName) || !isSafeZipEntryPath(entry.name)) return false;
    const p = entry.name.replace(/\\/g, '/');
    if (p.startsWith('__MACOSX/') || p.includes('/__MACOSX/')) return false;
    const base = p.split('/').pop() || '';
    if (!base || base.startsWith('.') || base === 'Thumbs.db') return false;
    return true;
  });

  if (allEntries.length > MAX_ZIP_ENTRIES) {
    throw new Error(`ZIP 压缩包内文件过多（${allEntries.length} > ${MAX_ZIP_ENTRIES}）`);
  }

  let totalBytes = 0;
  const readBoundedBytes = async (
    entry: (typeof allEntries)[number],
    singleLimit: number,
  ): Promise<Uint8Array> => {
    const declared = getZipEntryDeclaredSize(entry);
    if (declared > singleLimit || totalBytes + declared > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new Error('ZIP 解压后体积超过安全上限');
    }
    const bytes = await readZipEntryStreamBounded(
      entry,
      singleLimit,
      MAX_ZIP_UNCOMPRESSED_BYTES - totalBytes,
    );
    totalBytes += bytes.byteLength;
    return bytes;
  };
  const readBoundedText = async (entry: (typeof allEntries)[number]): Promise<string> => {
    const bytes = await readBoundedBytes(entry, MAX_ZIP_TEXT_ENTRY_BYTES);
    return new TextDecoder('utf-8').decode(bytes);
  };

  const zipMediaByName: Record<string, string> = Object.create(null);
  const zipPendingBlobs = new Map<string, Blob>();
  let skippedImages = 0;

  const jsonEntries: typeof allEntries = [];
  const docxEntries: typeof allEntries = [];
  const htmlEntries: typeof allEntries = [];
  const textEntries: typeof allEntries = [];

  for (const entry of allEntries) {
    const low = entry.name.toLowerCase();
    const imgMime = mimeFromImageFilename(low);
    if (imgMime) {
      const declared = getZipEntryDeclaredSize(entry);
      const maxForImg = imgMime === 'image/svg+xml' ? MAX_ZIP_SVG_BYTES : MAX_ZIP_IMAGE_BYTES;
      if (declared > maxForImg) {
        skippedImages += 1;
        continue;
      }
      if (totalBytes + declared > MAX_ZIP_UNCOMPRESSED_BYTES) {
        throw new Error('ZIP 解压后体积超过 120MB 安全上限');
      }
      let bytes: Uint8Array;
      try {
        bytes = await readZipEntryStreamBounded(
          entry,
          maxForImg,
          MAX_ZIP_UNCOMPRESSED_BYTES - totalBytes,
        );
      } catch {
        skippedImages += 1;
        continue;
      }
      totalBytes += bytes.byteLength;
      if (imgMime === 'image/svg+xml') {
        const svgText = new TextDecoder('utf-8').decode(bytes);
        const raster = await rasterizeSvgToPngBlob(svgText);
        if (raster) {
          zipPendingBlobs.set(raster.previewDataUrl, raster.blob);
          registerZipImageLookup(zipMediaByName, entry.name, raster.previewDataUrl);
        } else {
          skippedImages += 1;
        }
        continue;
      }
      const verifiedMime = detectValidRasterMime(bytes);
      if (!verifiedMime) {
        skippedImages += 1;
        continue;
      }
      const b64 = uint8ToBase64(bytes);
      const previewUrl = `data:${verifiedMime};base64,${b64}`;
      const blob = new Blob(
        [bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer],
        { type: verifiedMime },
      );
      zipPendingBlobs.set(previewUrl, blob);
      registerZipImageLookup(zipMediaByName, entry.name, previewUrl);
      continue;
    }

    if (low.endsWith('.json')) jsonEntries.push(entry);
    else if (low.endsWith('.docx')) docxEntries.push(entry);
    else if (low.endsWith('.html') || low.endsWith('.htm')) htmlEntries.push(entry);
    else if (low.endsWith('.md') || low.endsWith('.txt')) textEntries.push(entry);
  }

  // Priority 1: JSON bank(s) inside ZIP
  if (jsonEntries.length > 0) {
    const nonMetaJson = jsonEntries.filter(
      (e) => !/(?:^|\/)(?:package|manifest|meta|metadata)\.json$/i.test(e.name),
    );
    const chosen = nonMetaJson.length > 0 ? nonMetaJson : jsonEntries;
    chosen.sort((a, b) => {
      const score = (n: string) =>
        /(?:^|\/)(?:questions|bank|quiz|index)\.json$/i.test(n) ? 0 : 1;
      return score(a.name) - score(b.name) || a.name.localeCompare(b.name);
    });

    if (chosen.length === 1) {
      const text = await readBoundedText(chosen[0]);
      return {
        kind: 'json',
        text,
        skippedImages,
        zipMediaByName,
        zipPendingBlobs,
        zipSourceSummary: chosen[0].name,
      };
    }

    // Multiple JSON files inside ZIP: merge all into a unified flat list
    const mergedList: unknown[] = [];
    for (const entry of chosen) {
      const text = await readBoundedText(entry);
      const loose = parseLooseJson(text);
      if (loose.data && typeof loose.data === 'object') {
        const subSan = sanitizeImportedBank(loose.data, '导入题目', '未分类', {
          uploadedMediaByName: zipMediaByName,
          allowSvgDataUrl: true,
        });
        mergedList.push(...subSan.questions);
      }
    }
    return {
      kind: 'json',
      text: JSON.stringify(mergedList),
      skippedImages,
      zipMediaByName,
      zipPendingBlobs,
      zipSourceSummary: `${chosen.length} 个 JSON 文件`,
    };
  }

  // Priority 2: Word (.docx) inside ZIP
  if (docxEntries.length > 0) {
    const bytes = await readBoundedBytes(docxEntries[0], MAX_ZIP_TEXT_ENTRY_BYTES);
    const docxFile = new File(
      [bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer],
      docxEntries[0].name.split('/').pop() || 'bank.docx',
      { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
    );
    return extractTextFromFile(docxFile);
  }

  // Priority 3: Self-contained HTML inside ZIP
  if (htmlEntries.length > 0) {
    const html = await readBoundedText(htmlEntries[0]);
    return extractHtmlBankContent(html, zipMediaByName, zipPendingBlobs);
  }

  // Priority 4: Markdown / Plain text inside ZIP
  if (textEntries.length > 0) {
    textEntries.sort((a, b) => a.name.localeCompare(b.name));
    const parts: string[] = [];
    for (const entry of textEntries) {
      parts.push(await readBoundedText(entry));
    }
    return {
      kind: 'text',
      text: parts.join('\n\n'),
      skippedImages,
      zipMediaByName,
      zipPendingBlobs,
      zipSourceSummary: textEntries.map((e) => e.name).join(', '),
    };
  }

  throw new Error('ZIP 压缩包内未找到题库文件（支持 .json / .docx / .md / .txt / .html）');
}

export async function extractTextFromFile(file: File): Promise<ExtractedFileResult> {
  const name = file.name.toLowerCase();
  if (name.endsWith('.zip')) {
    return extractZipBankFile(file);
  }
  if (name.endsWith('.json')) {
    if (file.size > MAX_TEXT_FILE_BYTES) {
      throw new Error('JSON 文件体积超过 25MB 安全上限');
    }
    return { kind: 'json', text: await readFileAsText(file) };
  }
  if (name.endsWith('.html') || name.endsWith('.htm')) {
    if (file.size > MAX_TEXT_FILE_BYTES) {
      throw new Error('HTML 文件体积超过 25MB 安全上限');
    }
    return extractHtmlBankContent(await readFileAsText(file));
  }
  if (name.endsWith('.docx')) {
    if (file.size > MAX_DOCX_FILE_BYTES) {
      throw new Error('Word (.docx) 文件体积超过 50MB 安全上限');
    }
    const arrayBuffer = await readFileAsArrayBuffer(file);
    // Pre-validate OOXML ZIP container against ZIP bombs before invoking mammoth
    const JSZipMod = await import('jszip');
    const JSZip = (JSZipMod.default || JSZipMod) as typeof JSZipMod.default;
    const docxZip = await JSZip.loadAsync(arrayBuffer);
    const docxEntries = Object.values(docxZip.files);
    if (docxEntries.length > 2000) {
      throw new Error('Word (.docx) 内部文件数超过安全上限');
    }
    let docxTotalUncompressed = 0;
    for (const entry of docxEntries) {
      if (entry.dir) continue;
      if (!isSafeZipEntryPath(entry.name)) {
        throw new Error('Word (.docx) 包含不安全路径条目');
      }
      const declared = getZipEntryDeclaredSize(entry);
      const entryMax = /\.xml$/i.test(entry.name) ? MAX_ZIP_TEXT_ENTRY_BYTES : MAX_DOCX_FILE_BYTES;
      if (declared > entryMax) {
        throw new Error('Word (.docx) 解压后条目体积超过安全上限');
      }
      docxTotalUncompressed += declared;
      if (docxTotalUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES) {
        throw new Error('Word (.docx) 解压后总体积超过 120MB 安全上限');
      }
    }

    const mammothMod = await import('mammoth');
    const mammoth = (mammothMod.default || mammothMod) as typeof mammothMod;
    const images: ExtractedDocxImage[] = [];
    let skippedImages = 0;
    let totalDocxImageBytes = 0;
    const MAX_DOCX_TOTAL_IMAGE_BYTES = 50 * 1024 * 1024;

    if (typeof mammoth.convertToHtml === 'function' && mammoth.images?.imgElement) {
      const res = await mammoth.convertToHtml(
        { arrayBuffer },
        {
          convertImage: mammoth.images.imgElement(async (image) => {
            if (images.length >= MAX_DOCX_IMAGES) {
              skippedImages += 1;
              return { src: '' };
            }
            const rawMime = String(image.contentType || '').toLowerCase();
            const mime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
            // Reject unsupported MIME types BEFORE allocating base64 strings in memory
            if (mime !== 'image/svg+xml' && !SUPPORTED_DOCX_IMG_MIMES.has(mime)) {
              skippedImages += 1;
              return { src: '' };
            }
            const reader = image as unknown as {
              readAsBase64String?: () => Promise<string>;
              read?: (encoding: string) => Promise<string>;
            };
            const b64 =
              typeof reader.readAsBase64String === 'function'
                ? await reader.readAsBase64String()
                : typeof reader.read === 'function'
                  ? await reader.read('base64')
                  : '';
            const maxSingleB64 =
              mime === 'image/svg+xml'
                ? Math.ceil((MAX_ZIP_SVG_BYTES * 4) / 3)
                : Math.ceil((MAX_DOCX_SINGLE_IMAGE_BYTES * 4) / 3);
            if (!b64 || b64.length > maxSingleB64) {
              skippedImages += 1;
              return { src: '' };
            }
            if (mime === 'image/svg+xml') {
              const svgMarkup = decodeSvgDataUrl(`data:image/svg+xml;base64,${b64}`);
              const raster = svgMarkup ? await rasterizeSvgToPngBlob(svgMarkup) : null;
              if (!raster || totalDocxImageBytes + raster.blob.size > MAX_DOCX_TOTAL_IMAGE_BYTES) {
                skippedImages += 1;
                return { src: '' };
              }
              totalDocxImageBytes += raster.blob.size;
              const token = `__QS_DOCX_IMG_${images.length}__`;
              images.push({
                token,
                blob: raster.blob,
                mime: 'image/png',
                previewDataUrl: raster.previewDataUrl,
              });
              return { src: token };
            }
            const blob = base64ToBlob(b64, mime);
            const rawBytes = new Uint8Array(await readFileAsArrayBuffer(blob));
            const verifiedMime = detectValidRasterMime(rawBytes);
            if (!verifiedMime || totalDocxImageBytes + rawBytes.byteLength > MAX_DOCX_TOTAL_IMAGE_BYTES) {
              skippedImages += 1;
              return { src: '' };
            }
            totalDocxImageBytes += rawBytes.byteLength;
            const token = `__QS_DOCX_IMG_${images.length}__`;
            images.push({
              token,
              blob: verifiedMime === mime ? blob : new Blob([rawBytes], { type: verifiedMime }),
              mime: verifiedMime,
              previewDataUrl: `data:${verifiedMime};base64,${b64}`,
            });
            return { src: token };
          }),
        },
      );
      const structured = extractDocxHtmlStructured(res.value || '');
      return {
        kind: 'text',
        text: structured.text,
        images,
        tables: structured.tables,
        skippedImages,
      };
    }

    const res = await mammoth.extractRawText({ arrayBuffer });
    return { kind: 'text', text: res.value || '', images: [], skippedImages: 0 };
  }
  if (name.endsWith('.pdf')) {
    if (file.size > MAX_PDF_FILE_BYTES) {
      throw new Error('PDF 文件体积超过 50MB 安全上限');
    }
    const pdfjs = await import('pdfjs-dist');
    const workerUrl = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url);
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl.toString();
    const bytes = new Uint8Array(await readFileAsArrayBuffer(file));
    // Disable PDF JavaScript evaluation, active scripting, and font-face execution (CVE-2024-4367 / CVE-2026-16633)
    const loadingTask = pdfjs.getDocument({
      data: bytes,
      isEvalSupported: false,
      enableScripting: false,
      disableFontFace: true,
      useSystemFonts: false,
    } as Parameters<typeof pdfjs.getDocument>[0]);
    const doc = await loadingTask.promise;
    const pages: string[] = [];
    const MAX_PDF_TOTAL_CHARS = 10_000_000;
    let totalPdfChars = 0;
    try {
      const maxPages = Math.min(doc.numPages, MAX_PDF_PAGES);
      for (let i = 1; i <= maxPages; i++) {
        const page = await doc.getPage(i);
        try {
          const content = await page.getTextContent();
          const lines: string[] = [];
          let curLine = '';
          let prevY: number | null = null;
          let prevLineHeight = 12;
          for (const rawIt of content.items) {
            if (!('str' in rawIt)) continue;
            const item = rawIt as { str: string; hasEOL?: boolean; transform?: number[]; height?: number };
            const str = item.str;
            const y = Array.isArray(item.transform) && typeof item.transform[5] === 'number' ? item.transform[5] : null;
            const h = typeof item.height === 'number' && item.height > 2 ? item.height : prevLineHeight;

            if (prevY !== null && y !== null && Math.abs(y - prevY) > Math.max(4, h * 0.45)) {
              if (curLine.trim()) lines.push(curLine.trimEnd());
              curLine = '';
            }
            if (str) {
              if (curLine && !curLine.endsWith(' ') && !str.startsWith(' ')) {
                // Insert space only between ASCII words; avoid breaking CJK tokens unnecessarily
                const prevCh = curLine[curLine.length - 1];
                const nextCh = str[0];
                if (/[A-Za-z0-9.,;:!?)]/.test(prevCh) && /[A-Za-z0-9(]/.test(nextCh)) {
                  curLine += ' ';
                }
              }
              curLine += str;
            }
            if (y !== null) {
              prevY = y;
              prevLineHeight = h;
            }
            if (item.hasEOL) {
              if (curLine.trim()) lines.push(curLine.trimEnd());
              curLine = '';
              prevY = null;
            }
          }
          if (curLine.trim()) lines.push(curLine.trimEnd());
          const pageText = lines.join('\n');
          totalPdfChars += pageText.length;
          if (totalPdfChars > MAX_PDF_TOTAL_CHARS) {
            pages.push(pageText.slice(0, Math.max(0, MAX_PDF_TOTAL_CHARS - (totalPdfChars - pageText.length))));
            break;
          }
          pages.push(pageText);
        } finally {
          try {
            page.cleanup();
          } catch {
            // ignore page cleanup error
          }
        }
      }
      return { kind: 'text', text: pages.join('\n\n') };
    } finally {
      await loadingTask.destroy().catch(() => undefined);
    }
  }
  if (file.size > MAX_TEXT_FILE_BYTES) {
    throw new Error('文本文件体积超过 25MB 安全上限');
  }
  const text = await readFileAsText(file);
  const trimmed = text.trim();
  if (
    trimmed.startsWith('{') ||
    trimmed.startsWith('[') ||
    /^```(?:json)?\s*\r?\n\s*[\{\[]/i.test(trimmed)
  ) {
    return { kind: 'json', text };
  }
  return { kind: 'text', text };
}

export function findSimilarPairs(
  existing: Question[],
  incoming: Question[],
): Array<{ existing: Question; incoming: Question; score: number }> {
  const SIMILARITY_THRESHOLD = 0.85;
  const MIN_NORM_LEN = 6;
  const CAP = 100;
  const bySub = new Map<string, Array<{ q: Question; norm: string }>>();
  for (const q of existing) {
    const norm = normalizeQuestionText(q.q);
    if (norm.length < MIN_NORM_LEN) continue;
    const arr = bySub.get(q.sub) || [];
    arr.push({ q, norm });
    bySub.set(q.sub, arr);
  }

  const out: Array<{ existing: Question; incoming: Question; score: number }> = [];
  for (const inc of incoming) {
    if (out.length >= CAP) break;
    const normNew = normalizeQuestionText(inc.q);
    if (normNew.length < MIN_NORM_LEN) continue;
    const cands = bySub.get(inc.sub) || [];
    for (const c of cands) {
      if (c.q.id === inc.id) continue;
      if (c.norm === normNew) {
        out.push({ existing: c.q, incoming: inc, score: 1 });
        break;
      }
      const maxLen = Math.max(c.norm.length, normNew.length);
      if (Math.abs(c.norm.length - normNew.length) > maxLen * (1 - SIMILARITY_THRESHOLD)) continue;
      if (c.norm.includes(normNew) || normNew.includes(c.norm)) {
        const minLen = Math.min(c.norm.length, normNew.length);
        const ratio = minLen / maxLen;
        if (ratio >= SIMILARITY_THRESHOLD) {
          out.push({ existing: c.q, incoming: inc, score: ratio });
          break;
        }
      }
    }
  }
  return out;
}

export function exportBankJson(questions: Question[], filename?: string): void {
  const out: Record<string, Record<string, Array<Omit<Question, 'sub' | 'chap'>>>> = Object.create(null);
  for (const q of questions) {
    if (!Object.prototype.hasOwnProperty.call(out, q.sub)) out[q.sub] = Object.create(null);
    if (!Object.prototype.hasOwnProperty.call(out[q.sub], q.chap)) out[q.sub][q.chap] = [];
    const { sub: _s, chap: _c, ...rest } = q;
    out[q.sub][q.chap].push(rest);
  }
  const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || `QuestionBank_${Date.now()}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function openPrintableSheet(
  questions: Question[],
  opts: { title?: string; showAnswers?: boolean; showExplanations?: boolean } = {},
): boolean {
  const win = window.open('', '_blank');
  if (!win) return false;
  try {
    win.opener = null;
  } catch {
    // ignore read-only opener
  }

  const grouped: Record<string, Record<string, Question[]>> = {};
  for (const q of questions) {
    if (!grouped[q.sub]) grouped[q.sub] = {};
    if (!grouped[q.sub][q.chap]) grouped[q.sub][q.chap] = [];
    grouped[q.sub][q.chap].push(q);
  }

  const typeLabel: Record<string, string> = {
    mcq: '单选',
    multi: '多选',
    tf: '判断',
    fill: '填空',
    qa: '问答',
  };

  const renderInlineMediaHtml = (text: string, media?: MediaItem[]): string => {
    const segs = parseMediaSegments(text, media);
    return segs
      .map((seg) => {
        if (seg.kind === 'text') return escapeHtml(seg.text);
        if (seg.kind === 'table') {
          const cap = seg.caption ? `<div class="media-cap">${escapeHtml(seg.caption)}</div>` : '';
          return `<div class="media-table">${cap}${seg.html}</div>`;
        }
        return `<div><img class="media-img" referrerpolicy="no-referrer" src="${escapeHtml(seg.src)}" alt="${escapeHtml(seg.alt)}"></div>`;
      })
      .join('');
  };

  let n = 0;
  const parts: string[] = [];
  for (const sub of Object.keys(grouped).sort(naturalCompare)) {
    const chaps = grouped[sub];
    const subCount = Object.values(chaps).reduce((acc, a) => acc + a.length, 0);
    parts.push(`<section><h2>${escapeHtml(sub)} <span>(${subCount})</span></h2>`);
    for (const chap of Object.keys(chaps).sort(naturalCompare)) {
      const arr = chaps[chap];
      parts.push(`<h3>${escapeHtml(chap)} <span>(${arr.length})</span></h3>`);
      for (const q of arr) {
        n++;
        // Only append unreferenced legacy media below stem; explanation-only images stay inside explanation
        const legacyMediaHtml = getUnreferencedMedia(q)
          .map((m) =>
            m.type === 'table'
              ? `<div class="media-table">${sanitizeTableHTML(m.html)}</div>`
              : isSafeImgUrl(m.src)
                ? `<div><img class="media-img" referrerpolicy="no-referrer" src="${escapeHtml(m.src)}" alt="${escapeHtml(m.alt || m.key)}"></div>`
                : '',
          )
          .join('');
        const psgHtml = q.psg
          ? `<div class="psg" style="margin:6px 0 8px;padding:8px 10px;border-left:3px solid #94a3b8;background:#f8fafc;font-size:13px;line-height:1.65;white-space:pre-wrap">${renderInlineMediaHtml(q.psg, q.media)}</div>`
          : '';
        const stemHtml = renderInlineMediaHtml(q.q, q.media);
        const optsHtml =
          q.type === 'mcq' || q.type === 'multi'
            ? (q.o || [])
                .map(
                  (o, i) =>
                    `<div class="opt">${String.fromCharCode(65 + i)}. ${renderInlineMediaHtml(o, q.media)}</div>`,
                )
                .join('')
            : '';
        const ansHtmlBody =
          q.type === 'tf'
            ? escapeHtml(q.a === 'T' ? '√ 正确' : '× 错误')
            : q.type === 'fill'
              ? escapeHtml(formatFillAnswerDisplay(q.a))
              : q.type === 'qa'
                ? renderInlineMediaHtml(q.a, q.media)
                : escapeHtml(q.a);
        const ansHtml = opts.showAnswers
          ? `<div class="ans"><b>答案：</b><span style="white-space:pre-wrap">${ansHtmlBody}</span>${
              opts.showExplanations && q.d
                ? `<div class="exp"><b>解析：</b><span style="white-space:pre-wrap">${renderInlineMediaHtml(
                    q.d,
                    q.media,
                  )}</span></div>`
                : ''
            }</div>`
          : `<div class="myans">作答：________________________</div>`;
        parts.push(
          `<div class="q">${psgHtml}<div class="stem"><b>${n}. [${escapeHtml(typeLabel[q.type] || q.type)}]</b> <span style="white-space:pre-wrap">${stemHtml}</span></div>${legacyMediaHtml}${optsHtml}${ansHtml}</div>`,
        );
      }
    }
    parts.push('</section>');
  }

  const title = escapeHtml(opts.title || '题库打印卷');
  const printScript =
    "(function(){var p=document.getElementById('printBtn');if(p)p.addEventListener('click',function(){window.print();});var c=document.getElementById('closeBtn');if(c)c.addEventListener('click',function(){window.close();});var t=document.getElementById('toggleAnsBtn');if(t)t.addEventListener('click',function(){document.body.classList.toggle('hide-ans');t.textContent=document.body.classList.contains('hide-ans')?'\\u663e\\u793a\\u7b54\\u6848\\u4e0e\\u89e3\\u6790':'\\u9690\\u85cf\\u7b54\\u6848\\uff08\\u81ea\\u6d4b\\u6a21\\u5f0f\\uff09';});})();";
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="referrer" content="no-referrer" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data: https:; script-src 'sha256-BlBvc6gJq+CRVSYukOaBWbEwhbGyH2JSxB1QacmcFBg='; base-uri 'none'; form-action 'none'; object-src 'none'" />
<title>${title}</title>
<style>
  @page { size: A4; margin: 16mm 14mm; }
  body { font: 10.5pt/1.65 "InterVar", "PingFang SC", "Microsoft YaHei", sans-serif; color: #18181b; margin: 0; background: #f7f6f2; }
  .bar { position: sticky; top: 0; display: flex; gap: 10px; align-items: center; padding: 10px 18px; background: #fff; border-bottom: 1px solid #e5e2da; }
  .bar button { padding: 6px 14px; border-radius: 8px; border: 1px solid #0f766e; background: #0f766e; color: #fff; font-weight: 600; cursor: pointer; }
  .bar button.ghost { background: #fff; color: #18181b; border-color: #d4d4d8; }
  .sheet { max-width: 185mm; margin: 14px auto; padding: 16px 20px; background: #fff; border-radius: 10px; }
  h1 { text-align: center; font-size: 18pt; margin: 0 0 6px; }
  .meta { text-align: center; font-size: 9.5pt; color: #64646e; margin-bottom: 16px; border-bottom: 2px solid #18181b; padding-bottom: 10px; }
  h2 { font-size: 13pt; border-bottom: 1.5px solid #18181b; padding-bottom: 3px; margin: 18px 0 6px; }
  h2 span, h3 span { font-size: 9pt; color: #64646e; font-weight: normal; }
  h3 { font-size: 11pt; margin: 12px 0 4px; color: #27272a; }
  .q { padding: 6px 0; border-top: 1px solid #ecebe5; break-inside: avoid; }
  .opt { margin-left: 16px; }
  .ans { margin: 4px 0 0 16px; font-size: 9.5pt; color: #0f766e; }
  .exp { color: #52525b; margin-top: 2px; }
  .myans { margin: 4px 0 0 16px; font-size: 9.5pt; color: #71717a; }
  .media-img { max-width: 55%; height: auto; margin: 6px 0; border-radius: 4px; border: 1px solid #e4e4e7; }
  .media-table table { border-collapse: collapse; margin: 6px 0; }
  .media-table th, .media-table td { border: 1px solid #a1a1aa; padding: 3px 8px; }
  @media print { .bar { display: none; } body { background: #fff; } .sheet { margin: 0; padding: 0; border-radius: 0; } }
</style>
</head>
<body>
  <div class="bar no-print">
    <button type="button" id="printBtn">打印 / 另存为 PDF</button>
    <button type="button" class="ghost" id="closeBtn">关闭</button>
    <span style="font-size:12px;color:#64646e">共 ${n} 道题</span>
  </div>
  <div class="sheet">
    <h1>${title}</h1>
    <div class="meta">共 ${n} 题 | 生成于 ${new Date().toISOString().slice(0, 10)}</div>
    ${parts.join('\n')}
  </div>
  <script>${printScript}</script>
</body>
</html>`;

  win.document.open();
  win.document.write(html);
  win.document.close();
  return true;
}

export const BANK_TEMPLATE_JSON = JSON.stringify(
  {
    计算机网络: {
      '第一章 概述': [
        {
          id: 'net-101',
          type: 'mcq',
          q: 'HTTP 协议默认使用的 TCP 端口号是？',
          o: ['21', '22', '80', '443'],
          a: 'C',
          d: 'HTTP 默认使用 80 端口，HTTPS 默认使用 443 端口。',
        },
        {
          id: 'net-102',
          type: 'multi',
          q: '以下哪些协议属于传输层协议？',
          o: ['TCP', 'IP', 'UDP', 'ICMP'],
          a: 'AC',
          d: 'TCP 与 UDP 位于 OSI/TCP-IP 传输层；IP 与 ICMP 位于网络层。',
        },
        {
          id: 'net-103',
          type: 'tf',
          q: 'TCP 提供面向连接的可靠字节流服务。',
          o: [],
          a: 'T',
          d: 'TCP 通过三次握手建立连接，并提供确认重传与流量控制。',
        },
        {
          id: 'net-104',
          type: 'fill',
          q: '传输控制协议的英文缩写是 __，HTTPS 默认端口为 __。',
          o: [],
          a: 'TCP|传输控制协议;;443',
          d: '多个空位使用 ";;" 分隔，单个空位内的同义答案使用 "|" 分隔。',
        },
        {
          id: 'net-105',
          type: 'qa',
          q: '简述三次握手建立 TCP 连接的过程，并结合下表说明各报文标志位含义。\n[表1]',
          o: [],
          a: '1. 客户端发送 SYN 报文请求建立连接；\n2. 服务端回复 SYN+ACK 报文确认并同步序号；\n3. 客户端回传 ACK 报文，连接进入 ESTABLISHED 状态。',
          d: '核心在于双向确认初始序列号并防历史失效连接。如需补充示意图，可在题库编辑器中直接 Ctrl+V 粘贴截图生成 [图1]。',
          media: [
            {
              type: 'table',
              key: '表1',
              caption: 'TCP 三次握手关键标志位',
              html: '<table><thead><tr><th>阶段</th><th>方向</th><th>标志位</th></tr></thead><tbody><tr><td>第一次</td><td>客户端 -> 服务端</td><td>SYN=1</td></tr><tr><td>第二次</td><td>服务端 -> 客户端</td><td>SYN=1, ACK=1</td></tr><tr><td>第三次</td><td>客户端 -> 服务端</td><td>ACK=1</td></tr></tbody></table>',
            },
          ],
        },
      ],
    },
  },
  null,
  2,
);

export function dataUrlToBlob(dataUrl: string): Blob | null {
  const m = dataUrl.match(/^data:(image\/(?:png|jpe?g|gif|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!m) return null;
  const rawMime = m[1].toLowerCase();
  const mime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
  try {
    return base64ToBlob(m[2].replace(/\s+/g, ''), mime);
  } catch {
    return null;
  }
}

export function buildAiFormatPrompt(
  uploadedImages?: Array<{ name: string; url: string }>,
): string {
  if (!uploadedImages || uploadedImages.length === 0) {
    return AI_IMPORT_PROMPT;
  }
  const lines = uploadedImages.map((img, i) => `${i + 1}. ${img.name} -> ${img.url}`);
  return `${AI_IMPORT_PROMPT}\n\n以下是我已上传到本题库服务器的题目图片（请在整理 JSON 时，直接将对应站内路径填入对应题目的 media[].src）：\n${lines.join('\n')}`;
}

export const AI_IMPORT_PROMPT = `请把我提供的题目资料（PDF、Word、图片、截图或文字）一条龙整理成可直接导入刷题平台的题库文件（严格还原原题内容，不要自行杜撰新题，不要编造假图片链接）。

【一、根据题目是否含图，自动选择最省心的交付方式】
1. 若题目带有配图（强烈推荐由你一条龙打包，我无需手动单独上传图片）：
   - 首选方案 A（最精准，推荐）：输出 1 个可直接下载的 .zip 题库包，内部结构如下：
     - questions.json（标准题库 JSON，见下方格式）
     - images/ 目录（请用脚本从我发给你的 PDF/Word/图片中精准裁剪或提取每一张题干图、选项图、解析图，保存为 PNG/JPG/WebP，如 images/q1_stem.png、images/q1_exp.png；在 questions.json 对应题目的 media[].src 中直接写相对路径 "images/q1_stem.png" 即可，导入时系统会自动把所有图片存入服务器并绑定到对应题目！）
   - 首选方案 B（若更适合导出文档）：输出 1 份可直接下载的 .docx Word 文档（或单文件 .html），按下方 Word/Markdown 排版规范直接把裁剪好的原图插入到对应题干、选项或解析位置即可，系统拖入后会自动抽图存服务器并分好科目章节。
   - 兜底方案 C（仅当当前对话环境无法生成 .zip / .docx 下载文件时）：
     - 若原图是数据表，优先转为 media 里的标准 HTML table；
     - 若原图是几何图、电路图、坐标曲线、流程图、树结构等清晰示意图，可在 media[].src 直接内嵌简洁清晰的矢量图 data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 360">...</svg>（系统导入时会自动安全渲染成高清 PNG 存入服务器）；
     - 若是复杂照片/扫描图且无法打包文件，有原始 https:// 链接可直接保留，否则在对应位置写 "[待补图：简短描述]"，严禁编造假 URL 或残缺 Base64。
2. 若题目全部是纯文字（不带图）：
   - 直接输出合法 JSON 代码块即可（无需多余解释，我一键复制粘贴就能导入）。

【二、questions.json 标准结构（用于 .zip 包内或纯文字 JSON 输出）】
顶层结构：{ "科目名": { "章节名": [ 题目数组 ] } }（科目名、章节名均不超过 200 字）。
每道题包含字段：
- id: 唯一字符串（如 "phys-101"）
- type: "mcq"（单选）| "multi"（多选）| "tf"（判断）| "fill"（填空）| "qa"（问答/简答）
- q: 题干文本（不超过 20000 字）
- o: 选项字符串数组（mcq/multi 必填且至少 2 个非空选项，不带 A./B. 前缀；tf/fill/qa 填 []）
- a: 标准答案（mcq 填单个大写字母 "A"；multi 填按字母序拼接如 "AC"；tf 填 "T" 或 "F"；fill 单空同义词用 "|" 分隔，多空用 ";;" 分隔如 "TCP|传输控制协议;;443"；qa 填完整参考答案，支持换行）
- d: 详细解析（字符串，可空）
- psg: 关联阅读短文材料（可选字符串，有则刷题时自动左右分栏）
- media: 富媒体数组（可选，支持图片与表格；题干 q、选项 o、问答题答案 a、解析 d、阅读材料 psg 均可用 [图1]、[图2]、[表1] 占位，同一题内编号不重复）：
  - 图片项：{ "type": "img", "key": "图1", "src": "images/q1_stem.png", "alt": "图片简短说明" }（支持 .zip 内相对路径、data:image/svg+xml 矢量图、Base64 或 https:// 链接）
  - 表格项：{ "type": "table", "key": "表1", "caption": "表标题（可选）", "html": "<table>...</table>" }（仅用 table/thead/tbody/tr/th/td 与 colspan/rowspan）

【三、.docx Word / .md / .html 规范排版（选方案 B 时严格遵循）】
# 科目名
## 第一章 章节名
1. [单选] 如图所示电路，求电流 I 的大小：
（此处直接插入题干图片）
A. 1A
B. 2A
C. 3A
D. 4A
答案：B
解析：
（此处直接插入解析配图，如有）
根据欧姆定律 I = U / R = 2A。

（提示：题型标签支持 [单选]/[多选]/[判断]/[填空]/[问答]；如需阅读短文可在题干前加 "材料：..."；选项也可直接插图。）`;
