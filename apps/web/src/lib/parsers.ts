import {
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
  naturalCompare,
  normalizeQuestionText,
  parseMediaSegments,
  sanitizeTableHTML,
  SAFE_IMG_URL_RE,
} from './text';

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

const UNSAFE_KEYS = new Set([
  '__proto__',
  'prototype',
  'constructor',
  'toString',
  'valueOf',
  'hasOwnProperty',
]);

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
}

const LOCAL_IMG_FILENAME_RE = /\.(?:png|jpe?g|webp|gif)$/i;
const MARKDOWN_IMG_RE = /!\[([^\]\r\n]*)\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g;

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
  if (SAFE_IMG_URL_RE.test(clean)) return clean;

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
    const hit = uploadedMediaByName[key];
    if (hit && SAFE_IMG_URL_RE.test(hit)) return hit;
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
  const grouped: Record<string, Record<string, Question[]>> = {};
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
    const out: Record<string, Record<string, unknown[]>> = {};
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
      if (!out[s]) out[s] = {};
      if (!out[s][c]) out[s][c] = [];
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
    bank = {};
    for (const [k, v] of Object.entries(rawObj)) {
      if (UNSAFE_KEYS.has(k)) {
        ignored++;
        continue;
      }
      if (Array.isArray(v)) {
        bank[k] = { [defaultChap]: v };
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
          if (SAFE_IMG_URL_RE.test(resolvedSrc) && resolvedSrc.length <= 500000) {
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
          if (!txt || !txt.includes('![')) return txt;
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
        if (!grouped[sub]) grouped[sub] = {};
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

/**
 * Pure text / DOCX / PDF question parser:
 * Supports numbered blocks ("1. ...", "1、...", "(1) ...") with options A./A、,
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
  const blocks: string[] = [];
  let cur: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (cur.length) cur.push('');
      continue;
    }
    if (/^(?:\d{1,4}[.、．)\）]|[(（]\d{1,4}[)）]|第\d{1,4}题)\s*\S/.test(trimmed) && cur.length > 0) {
      blocks.push(cur.join('\n').trim());
      cur = [trimmed];
    } else {
      cur.push(trimmed);
    }
  }
  if (cur.length) blocks.push(cur.join('\n').trim());

  const parsedItems: Array<Record<string, unknown>> = [];
  for (const block of blocks) {
    if (!block) continue;
    const bLines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (!bLines.length) continue;

    // Extract answer and explanation lines from bottom/middle
    let answer = '';
    let explanation = '';
    let inAnswer = false;
    let inExplanation = false;
    const opts: string[] = [];
    const stemParts: string[] = [];

    for (let li = 0; li < bLines.length; li++) {
      const l = bLines[li];
      const ansColonMatch = l.match(/^(?:【?答案】?|参考答案|正确答案|Answer)\s*[:：]\s*(.*)$/i);
      const ansSpaceMatch = !ansColonMatch
        ? l.match(/^(?:【?答案】?|参考答案|正确答案|Answer)\s+(.+)$/i)
        : null;
      if (ansColonMatch || ansSpaceMatch) {
        answer = ((ansColonMatch ? ansColonMatch[1] : ansSpaceMatch?.[1]) || '').trim();
        inAnswer = true;
        inExplanation = false;
        continue;
      }
      const expColonMatch = l.match(/^(?:【?解析】?|答案解析|详解|Explanation|Analysis)\s*[:：]\s*(.*)$/i);
      const expSpaceMatch = !expColonMatch
        ? l.match(/^(?:【?解析】?|答案解析|详解|Explanation|Analysis)\s+(.+)$/i)
        : null;
      if (expColonMatch || expSpaceMatch) {
        explanation = ((expColonMatch ? expColonMatch[1] : expSpaceMatch?.[1]) || '').trim();
        inExplanation = true;
        inAnswer = false;
        continue;
      }
      const punctOptMatch = l.match(/^([A-P])[.．、)\）]\s*(.+)$/);
      if (punctOptMatch && !inAnswer && !inExplanation) {
        opts.push(punctOptMatch[2].trim());
        continue;
      }
      if (!inAnswer && !inExplanation && stemParts.length > 0) {
        const spaceOptMatch = l.match(/^([A-P])\s+(.+)$/);
        if (spaceOptMatch) {
          const expectedLetter = String.fromCharCode(65 + opts.length);
          const nextLine = bLines[li + 1] || '';
          const canStartOptions =
            opts.length > 0 || /^B\s+\S/.test(nextLine);
          if (spaceOptMatch[1] === expectedLetter && canStartOptions) {
            opts.push(spaceOptMatch[2].trim());
            continue;
          }
        }
      }
      if (inExplanation) {
        explanation = explanation ? `${explanation}\n${l}` : l;
      } else if (inAnswer) {
        answer = answer ? `${answer}\n${l}` : l;
      } else if (!opts.length) {
        stemParts.push(l);
      } else {
        opts[opts.length - 1] += ' ' + l;
      }
    }

    let qText = stemParts.join('\n').replace(/^(?:\d{1,4}[.、．)\）]|[(（]\d{1,4}[)）]|第\d{1,4}题)\s*/, '').trim();
    // Inline answer in stem e.g. "( A )" or "（B）" if no explicit Answer: line found
    if (!answer) {
      const inlineMatch = qText.match(/[（(]\s*([A-Pa-p]+|[对错√×TFtf]{1,5})\s*[）)]\s*$/);
      if (inlineMatch) {
        answer = inlineMatch[1];
        qText = qText.slice(0, inlineMatch.index).trim() + ' ( )';
      }
    }

    if (!qText || !answer) continue;

    let type: QuestionType = 'mcq';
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

    parsedItems.push({
      type,
      q: qText,
      o: opts,
      a: answer,
      d: explanation,
      sub: defaultSub,
      chap: defaultChap,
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

export interface ExtractedFileResult {
  kind: 'json' | 'text';
  text: string;
  images?: ExtractedDocxImage[];
  skippedImages?: number;
}

const DOCX_IMG_TOKEN_RE = /__QS_DOCX_IMG_(\d+)__/g;
const SUPPORTED_DOCX_IMG_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function base64ToBlob(base64: string, mime: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

/**
 * Converts mammoth HTML output into structured plain text while preserving
 * embedded `__QS_DOCX_IMG_N__` tokens and Word auto-numbered `<ol>` question/option lists.
 */
export function extractDocxHtmlToStructuredText(html: string): string {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out: string[] = [];

  const emitNode = (node: Node, olDepth: number): void => {
    if (node.nodeType === 3) {
      const txt = (node.textContent || '').replace(/\r/g, '');
      if (txt) out.push(txt);
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = el.tagName;

    if (tag === 'BR') {
      out.push('\n');
      return;
    }

    if (tag === 'IMG') {
      const src = (el.getAttribute('src') || '').trim();
      if (/^__QS_DOCX_IMG_\d+__$/.test(src)) {
        out.push(` ${src} `);
      }
      return;
    }

    if (tag === 'OL') {
      const startAttr = parseInt(el.getAttribute('start') || '1', 10);
      const startNum = Number.isFinite(startAttr) ? startAttr : 1;
      const items = Array.from(el.children).filter((c) => c.tagName === 'LI');
      items.forEach((li, idx) => {
        const bufStart = out.length;
        for (const child of Array.from(li.childNodes)) {
          emitNode(child, olDepth + 1);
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
      for (const child of Array.from(el.children)) {
        out.push('\n');
        emitNode(child, olDepth);
        out.push('\n');
      }
      return;
    }

    if (tag === 'TR') {
      const cells = Array.from(el.children).filter((c) => c.tagName === 'TD' || c.tagName === 'TH');
      const cellTexts: string[] = [];
      for (const cell of cells) {
        const bufStart = out.length;
        for (const child of Array.from(cell.childNodes)) {
          emitNode(child, olDepth);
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
    for (const child of Array.from(el.childNodes)) {
      emitNode(child, olDepth);
    }
    if (isBlock) out.push('\n');
  };

  for (const child of Array.from(doc.body.childNodes)) {
    emitNode(child, 0);
  }

  return out
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Replaces `__QS_DOCX_IMG_N__` tokens across stem, options, answer, and explanation with
 * per-question `[图1]`, `[图2]`, ... placeholders and attaches preview `MediaItem` entries.
 */
export function bindExtractedImagesToQuestions(
  questions: Question[],
  images: ExtractedDocxImage[],
): {
  questions: Question[];
  pendingBlobBySrc: Map<string, Blob>;
  boundImageCount: number;
} {
  const byToken = new Map<string, ExtractedDocxImage>();
  for (const img of images) {
    byToken.set(img.token, img);
  }
  const pendingBlobBySrc = new Map<string, Blob>();
  let boundImageCount = 0;

  const updated = questions.map((q) => {
    const tokenToKey = new Map<string, string>();
    const nextMedia: MediaItem[] = Array.isArray(q.media) ? [...q.media] : [];

    const replaceTokens = (raw: string): string => {
      if (!raw || !raw.includes('__QS_DOCX_IMG_')) return raw;
      return raw
        .replace(DOCX_IMG_TOKEN_RE, (fullToken) => {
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
        })
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
    };

    const nextQText = replaceTokens(q.q);
    const nextOpts = q.o.map((opt) => replaceTokens(opt));
    const nextAns = replaceTokens(q.a);
    const nextExp = replaceTokens(q.d || '');

    return {
      ...q,
      q: nextQText,
      o: nextOpts,
      a: nextAns,
      d: nextExp,
      ...(nextMedia.length > 0 ? { media: nextMedia } : {}),
    };
  });

  return { questions: updated, pendingBlobBySrc, boundImageCount };
}

export async function extractTextFromFile(file: File): Promise<ExtractedFileResult> {
  const name = file.name.toLowerCase();
  if (name.endsWith('.json')) {
    return { kind: 'json', text: await file.text() };
  }
  if (name.endsWith('.docx')) {
    const mammothMod = await import('mammoth');
    const mammoth = (mammothMod.default || mammothMod) as typeof mammothMod;
    const arrayBuffer = await file.arrayBuffer();
    const images: ExtractedDocxImage[] = [];
    let skippedImages = 0;

    if (typeof mammoth.convertToHtml === 'function' && mammoth.images?.imgElement) {
      const res = await mammoth.convertToHtml(
        { arrayBuffer },
        {
          convertImage: mammoth.images.imgElement(async (image) => {
            const rawMime = String(image.contentType || '').toLowerCase();
            const mime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
            if (!SUPPORTED_DOCX_IMG_MIMES.has(mime)) {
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
            if (!b64) {
              skippedImages += 1;
              return { src: '' };
            }
            const token = `__QS_DOCX_IMG_${images.length}__`;
            const blob = base64ToBlob(b64, mime);
            images.push({
              token,
              blob,
              mime,
              previewDataUrl: `data:${mime};base64,${b64}`,
            });
            return { src: token };
          }),
        },
      );
      const text = extractDocxHtmlToStructuredText(res.value || '');
      return { kind: 'text', text, images, skippedImages };
    }

    const res = await mammoth.extractRawText({ arrayBuffer });
    return { kind: 'text', text: res.value || '', images: [], skippedImages: 0 };
  }
  if (name.endsWith('.pdf')) {
    const pdfjs = await import('pdfjs-dist');
    const workerUrl = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url);
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl.toString();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const doc = await pdfjs.getDocument({ data: bytes }).promise;
    const pages: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const strings = content.items
        .map((it) => ('str' in it ? it.str : ''))
        .filter(Boolean);
      pages.push(strings.join(' '));
    }
    return { kind: 'text', text: pages.join('\n\n') };
  }
  const text = await file.text();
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
  const out: Record<string, Record<string, Array<Omit<Question, 'sub' | 'chap'>>>> = {};
  for (const q of questions) {
    if (!out[q.sub]) out[q.sub] = {};
    if (!out[q.sub][q.chap]) out[q.sub][q.chap] = [];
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
        return `<div><img class="media-img" src="${escapeHtml(seg.src)}" alt="${escapeHtml(seg.alt)}"></div>`;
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
              : SAFE_IMG_URL_RE.test(m.src)
                ? `<div><img class="media-img" src="${escapeHtml(m.src)}" alt="${escapeHtml(m.alt || m.key)}"></div>`
                : '',
          )
          .join('');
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
          `<div class="q"><div class="stem"><b>${n}. [${escapeHtml(typeLabel[q.type] || q.type)}]</b> <span style="white-space:pre-wrap">${stemHtml}</span></div>${legacyMediaHtml}${optsHtml}${ansHtml}</div>`,
        );
      }
    }
    parts.push('</section>');
  }

  const title = escapeHtml(opts.title || '题库打印卷');
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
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
    <button onclick="window.print()">打印 / 另存为 PDF</button>
    <button class="ghost" onclick="window.close()">关闭</button>
    <span style="font-size:12px;color:#64646e">共 ${n} 道题</span>
  </div>
  <div class="sheet">
    <h1>${title}</h1>
    <div class="meta">共 ${n} 题 | 生成于 ${new Date().toISOString().slice(0, 10)}</div>
    ${parts.join('\n')}
  </div>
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

export const AI_IMPORT_PROMPT = `请把我提供的题目整理成标准 JSON 题库格式（严格还原原题内容，不要自行杜撰新题）。要求：
1. 顶层结构为 { "科目名": { "章节名": [ 题目数组 ] } }（科目名、章节名均不超过 200 字）。
2. 每道题包含字段：
   - id: 唯一字符串（如 "subj-101"）
   - type: "mcq"（单选）| "multi"（多选）| "tf"（判断）| "fill"（填空）| "qa"（问答/简答）
   - q: 题干文本（不超过 20000 字）
   - o: 选项字符串数组（mcq/multi 必填且至少 2 个非空选项，不带 A./B. 前缀；tf/fill/qa 填 []）
   - a: 标准答案（mcq 填单个大写字母 "A"；multi 填按字母序拼接如 "AC"；tf 填 "T" 或 "F"；fill 单空同义词用 "|" 分隔，多空用 ";;" 分隔如 "TCP|传输控制协议;;443"；qa 填完整参考答案文本，支持换行）
   - d: 详细解析（字符串，可空）
   - psg: 关联阅读短文材料（可选字符串，有则作答时自动左右分栏）
   - media: 富媒体数组（可选，支持图片与表格）
3. 题目配图与表格规范（题干 q、选项 o、问答题答案 a、解析 d 均支持占位符）：
   - 占位符格式：图片用 [图1]、[图2]…，表格用 [表1]、[表2]…；同一道题内所有位置共享同一个 media 数组且编号不重复（例如题干放 [图1]，解析放 [图2]）。
   - media 图片项格式：{ "type": "img", "key": "图1", "src": "/media/u/...（优先填我上传到本题库服务器的站内路径，也支持 https:// 外部图片链接）", "alt": "图片简短说明" }（仅支持 PNG/JPEG/WebP/GIF，不支持 SVG）。
   - media 表格项格式：{ "type": "table", "key": "表1", "caption": "表标题（可选）", "html": "<table>...</table>" }（优先把原题数据表转成纯净 HTML 表格，仅使用 table/thead/tbody/tr/th/td 及 colspan/rowspan）。
   - 配图填写规则：若我在下方附上了已上传到服务器的图片清单，请直接把对应的 /media/u/... 路径填入对应题目的 media[].src；若我只提供了图片文件名（如 fig1.png），src 可先填原文件名（导入时随同名图片自动上传绑定）；若暂未提供图片或链接，严禁编造假 URL 或残缺 Base64，不要写无效 media 项，在对应位置写 "[待补图：简短描述]" 即可（导入预览中可一键补传图片到服务器）。
4. 只输出合法 JSON，不要多余解释。`;
