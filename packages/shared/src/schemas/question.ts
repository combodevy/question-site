import { z } from 'zod';
import { parseFillBlanks, serializeFillBlanks } from '../domain/fill.js';

export const UNSAFE_OBJECT_KEYS = new Set([
    '__proto__',
    'prototype',
    'constructor',
    'toString',
    'valueOf',
    'hasOwnProperty',
    'isPrototypeOf',
    'propertyIsEnumerable',
    'toLocaleString',
    '__defineGetter__',
    '__defineSetter__',
    '__lookupGetter__',
    '__lookupSetter__',
]);

export function isSafeKey(k: unknown): k is string {
    return (
        typeof k === 'string' &&
        k.trim().length > 0 &&
        k.length <= 200 &&
        !UNSAFE_OBJECT_KEYS.has(k) &&
        !UNSAFE_OBJECT_KEYS.has(k.trim())
    );
}

export const QuestionTypeSchema = z.enum(['mcq', 'multi', 'tf', 'fill', 'qa']);
export type QuestionType = z.infer<typeof QuestionTypeSchema>;

const SAFE_LOCAL_MEDIA_RE =
    /^\/media\/(?!.*(?:\.\.|\\))[\w\-./]+\.(?:png|jpe?g|gif|webp)$/i;
const SAFE_RASTER_DATA_URL_RE =
    /^data:image\/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i;
const SAFE_SVG_DATA_URL_RE = /^data:image\/svg\+xml(?:;[^,]*)?,/i;

function isBlockedHostOrIp(rawHostname: string): boolean {
    const host = rawHostname.toLowerCase().replace(/\.+$/, '');
    if (!host) return true;
    if (
        host === 'localhost' ||
        host.endsWith('.localhost') ||
        host.endsWith('.local') ||
        host.endsWith('.internal')
    ) {
        return true;
    }

    // IPv6 literal (WHATWG URL wraps IPv6 hostnames in brackets)
    if (host.startsWith('[') && host.endsWith(']')) {
        const inner = host.slice(1, -1).toLowerCase();
        if (
            inner === '::' ||
            inner === '::1' ||
            inner === '0:0:0:0:0:0:0:0' ||
            inner === '0:0:0:0:0:0:0:1' ||
            inner.startsWith('fe8') ||
            inner.startsWith('fe9') ||
            inner.startsWith('fea') ||
            inner.startsWith('feb') ||
            inner.startsWith('fc') ||
            inner.startsWith('fd') ||
            inner.startsWith('::ffff:') ||
            inner.startsWith('0:0:0:0:0:ffff:')
        ) {
            return true;
        }
        return false;
    }

    // Canonical IPv4 dotted quad (WHATWG URL normalizes decimal/hex/short IPv4 to dotted quad)
    const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (v4) {
        const a = Number(v4[1]);
        const b = Number(v4[2]);
        const c = Number(v4[3]);
        const d = Number(v4[4]);
        if (a > 255 || b > 255 || c > 255 || d > 255) return true;
        if (a === 0 || a === 10 || a === 127) return true;
        if (a === 169 && b === 254) return true; // link-local & cloud metadata
        if (a === 172 && b >= 16 && b <= 31) return true;
        if (a === 192 && b === 168) return true;
        if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
        if (a >= 224) return true; // multicast/reserved
        return false;
    }

    // Reject raw numeric / hex integer IPv4 encodings if runtime URL parser left them unnormalized
    if (/^(?:0x[0-9a-f]+|\d+|0[0-7]+)$/i.test(host)) return true;
    return false;
}

/**
 * Strictly validates that an external URL is public HTTPS without credentials,
 * loopback, RFC1918 private networks, link-local/metadata IPs, or unsafe markup characters.
 */
export function isSafePublicHttpsUrl(raw: unknown): raw is string {
    if (typeof raw !== 'string') return false;
    const s = raw.trim();
    if (!s || s.length > 4096 || /[\s"'<>\\`\x00-\x1f\x7f]/.test(s)) return false;
    if (!/^https:\/\//i.test(s)) return false;
    try {
        const u = new URL(s);
        if (u.protocol !== 'https:') return false;
        if (u.username !== '' || u.password !== '') return false;
        if (isBlockedHostOrIp(u.hostname)) return false;
        return true;
    } catch {
        return false;
    }
}

function hasValidRasterBase64Magic(dataUrl: string): boolean {
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx < 0) return false;
    const b64Head = dataUrl.slice(commaIdx + 1, commaIdx + 64).replace(/\s+/g, '');
    if (b64Head.length < 16) return false;
    const padded = b64Head.slice(0, 16);
    try {
        let bytes: Uint8Array;
        if (typeof Buffer !== 'undefined') {
            bytes = Buffer.from(padded, 'base64');
        } else if (typeof atob === 'function') {
            const bin = atob(padded);
            bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
        } else {
            return true;
        }
        if (bytes.length < 12) return false;
        // PNG
        if (
            bytes[0] === 0x89 &&
            bytes[1] === 0x50 &&
            bytes[2] === 0x4e &&
            bytes[3] === 0x47 &&
            bytes[4] === 0x0d &&
            bytes[5] === 0x0a &&
            bytes[6] === 0x1a &&
            bytes[7] === 0x0a
        ) {
            return true;
        }
        // JPEG
        if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true;
        // GIF87a / GIF89a
        if (
            bytes[0] === 0x47 &&
            bytes[1] === 0x49 &&
            bytes[2] === 0x46 &&
            bytes[3] === 0x38 &&
            (bytes[4] === 0x37 || bytes[4] === 0x39) &&
            bytes[5] === 0x61
        ) {
            return true;
        }
        // WebP (RIFF....WEBP)
        if (
            bytes[0] === 0x52 &&
            bytes[1] === 0x49 &&
            bytes[2] === 0x46 &&
            bytes[3] === 0x46 &&
            bytes[8] === 0x57 &&
            bytes[9] === 0x45 &&
            bytes[10] === 0x42 &&
            bytes[11] === 0x50
        ) {
            return true;
        }
        return false;
    } catch {
        return false;
    }
}

export function isServerSafeImageUrl(raw: unknown): raw is string {
    if (typeof raw !== 'string') return false;
    const s = raw.trim();
    if (!s || s.length > 7_000_000) return false;
    if (SAFE_LOCAL_MEDIA_RE.test(s)) return true;
    if (SAFE_RASTER_DATA_URL_RE.test(s)) return hasValidRasterBase64Magic(s);
    return isSafePublicHttpsUrl(s);
}

export function isClientSafeImageUrl(raw: unknown): raw is string {
    if (isServerSafeImageUrl(raw)) return true;
    if (typeof raw !== 'string') return false;
    const s = raw.trim();
    return s.length > 0 && s.length <= 700_000 && SAFE_SVG_DATA_URL_RE.test(s);
}

const ALLOWED_TABLE_TAG_NAMES = new Set([
    'table',
    'thead',
    'tbody',
    'tfoot',
    'tr',
    'th',
    'td',
    'caption',
    'colgroup',
    'col',
]);

const DROP_BLOCK_TAG_NAMES = new Set([
    'script',
    'style',
    'iframe',
    'object',
    'embed',
    'svg',
    'math',
    'noscript',
    'template',
]);

function escapeHtmlTextNode(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function parseBoundedCellSpanAttrs(rawAttrs: string): string {
    let out = '';
    const csMatch = /\bcolspan\s*=\s*(?:"(\d{1,4})"|'(\d{1,4})'|(\d{1,4}))/i.exec(rawAttrs);
    if (csMatch) {
        const n = Math.min(50, Math.max(1, parseInt(csMatch[1] || csMatch[2] || csMatch[3] || '1', 10) || 1));
        out += ` colspan="${n}"`;
    }
    const rsMatch = /\browspan\s*=\s*(?:"(\d{1,4})"|'(\d{1,4})'|(\d{1,4}))/i.exec(rawAttrs);
    if (rsMatch) {
        const n = Math.min(50, Math.max(1, parseInt(rsMatch[1] || rsMatch[2] || rsMatch[3] || '1', 10) || 1));
        out += ` rowspan="${n}"`;
    }
    return out;
}

/**
 * Linear-time O(N) deterministic state-machine HTML table sanitizer for backend
 * storage boundaries. Immune to ReDoS and single-pass tag-reconstruction attacks:
 * - Drops executable/embedded rawtext blocks completely (even unclosed or spaced close tags)
 * - Emits ONLY allowlisted table tags (strictly inside a single outer <table>...</table>)
 * - Preserves ONLY bounded numeric colspan/rowspan (1..50) on td/th
 * - HTML-escapes every character outside verified allowlisted tokens
 */
export function sanitizeMediaTableHtmlText(rawHtml: string): string {
    const s = String(rawHtml ?? '').slice(0, 100_000);
    const len = s.length;
    const out: string[] = [];
    let i = 0;
    let tableDepth = 0;
    let emittedRootTable = false;
    let tagCount = 0;
    const MAX_TAGS = 5000;

    const findTagEnd = (startIdx: number): number => {
        let quote = '';
        for (let j = startIdx; j < len; j += 1) {
            const ch = s[j];
            if (quote) {
                if (ch === quote) quote = '';
            } else if (ch === '"' || ch === "'") {
                quote = ch;
            } else if (ch === '>') {
                return j;
            }
        }
        return -1;
    };

    const skipUntilClosingBlockTag = (startIdx: number, tagName: string): number => {
        const lower = s.toLowerCase();
        const needle = `</${tagName}`;
        let pos = startIdx;
        while (pos < len) {
            const hit = lower.indexOf(needle, pos);
            if (hit < 0) return len;
            let k = hit + needle.length;
            while (k < len && (s[k] === ' ' || s[k] === '\t' || s[k] === '\r' || s[k] === '\n')) {
                k += 1;
            }
            if (k < len && s[k] === '>') {
                return k + 1;
            }
            pos = hit + needle.length;
        }
        return len;
    };

    while (i < len) {
        const lt = s.indexOf('<', i);
        if (lt < 0) {
            if (tableDepth === 1) out.push(escapeHtmlTextNode(s.slice(i)));
            break;
        }
        if (lt > i && tableDepth === 1) {
            out.push(escapeHtmlTextNode(s.slice(i, lt)));
        }

        // HTML comment <!-- ... -->
        if (s.startsWith('<!--', lt)) {
            const endComment = s.indexOf('-->', lt + 4);
            i = endComment >= 0 ? endComment + 3 : len;
            continue;
        }

        // Processing instruction / DOCTYPE / CDATA
        if (s[lt + 1] === '!' || s[lt + 1] === '?') {
            const endDecl = s.indexOf('>', lt + 2);
            i = endDecl >= 0 ? endDecl + 1 : len;
            continue;
        }

        const isClosing = s[lt + 1] === '/';
        const nameStart = isClosing ? lt + 2 : lt + 1;
        let nameEnd = nameStart;
        while (nameEnd < len && /[a-zA-Z0-9:-]/.test(s[nameEnd])) {
            nameEnd += 1;
        }

        // Stray '<' that is not a valid tag opener -> emit escaped text if inside table
        if (nameEnd === nameStart || !/[a-zA-Z]/.test(s[nameStart])) {
            if (tableDepth === 1) out.push('&lt;');
            i = lt + 1;
            continue;
        }

        const tagEnd = findTagEnd(nameEnd);
        if (tagEnd < 0) {
            // Unclosed tag at EOF -> drop safely
            break;
        }

        const tag = s.slice(nameStart, nameEnd).toLowerCase();
        const rawAttrs = s.slice(nameEnd, tagEnd);
        i = tagEnd + 1;

        if (!isClosing && DROP_BLOCK_TAG_NAMES.has(tag)) {
            if (!rawAttrs.trimEnd().endsWith('/')) {
                i = skipUntilClosingBlockTag(i, tag);
            }
            continue;
        }

        if (!ALLOWED_TABLE_TAG_NAMES.has(tag)) {
            continue;
        }

        if (tag === 'table') {
            if (!isClosing) {
                if (!emittedRootTable) {
                    emittedRootTable = true;
                    tableDepth = 1;
                    out.push('<table>');
                    tagCount += 1;
                } else {
                    tableDepth += 1;
                }
            } else if (tableDepth > 0) {
                if (tableDepth === 1) {
                    out.push('</table>');
                    tableDepth = 0;
                    break;
                }
                tableDepth -= 1;
            }
            continue;
        }

        if (tableDepth !== 1) continue;
        if (tagCount >= MAX_TAGS) continue;
        tagCount += 1;

        if (isClosing) {
            out.push(`</${tag}>`);
        } else {
            const attrs = tag === 'td' || tag === 'th' ? parseBoundedCellSpanAttrs(rawAttrs) : '';
            out.push(`<${tag}${attrs}>`);
        }
    }

    if (!emittedRootTable) return '';
    if (tableDepth > 0) out.push('</table>');
    return out.join('').trim();
}

export function sanitizeMediaListForStorage(media: MediaItem[] | undefined): MediaItem[] | undefined {
    if (!Array.isArray(media) || media.length === 0) return undefined;
    const out: MediaItem[] = [];
    for (const item of media.slice(0, 50)) {
        if (!item || typeof item !== 'object') continue;
        if (item.type === 'table') {
            const cleanHtml = sanitizeMediaTableHtmlText(item.html);
            if (!cleanHtml || !cleanHtml.startsWith('<table>') || !cleanHtml.endsWith('</table>')) continue;
            out.push({
                type: 'table',
                key: String(item.key || '').slice(0, 100),
                html: cleanHtml,
                ...(typeof item.caption === 'string' && item.caption
                    ? { caption: item.caption.slice(0, 500) }
                    : {}),
            });
        } else if (isServerSafeImageUrl(item.src)) {
            out.push({
                type: 'img',
                key: String(item.key || '').slice(0, 100),
                src: item.src.trim(),
                ...(typeof item.alt === 'string' && item.alt
                    ? { alt: item.alt.slice(0, 500) }
                    : {}),
            });
        }
    }
    return out.length > 0 ? out : undefined;
}

export const MediaImgSchema = z.object({
    type: z.literal('img').optional().default('img'),
    key: z.string().max(100),
    src: z
        .string()
        .max(7_000_000)
        .refine((v) => isClientSafeImageUrl(v), '图片地址格式不安全或不受支持'),
    alt: z.string().max(500).optional(),
});

export const MediaTableSchema = z.object({
    type: z.literal('table'),
    key: z.string().max(100),
    html: z.string().max(100_000),
    caption: z.string().max(500).optional(),
});

export const MediaItemSchema = z.union([MediaImgSchema, MediaTableSchema]);
export type MediaItem = z.infer<typeof MediaItemSchema>;

export const QuestionSchema = z.object({
    id: z.string().min(1).max(200),
    type: QuestionTypeSchema,
    q: z.string().max(20000),
    o: z.array(z.string().max(10000)).max(26).default([]),
    a: z.string().max(20000),
    sub: z.string().min(1).max(200),
    chap: z.string().min(1).max(200),
    d: z.string().max(30000).default(''),
    media: z.array(MediaItemSchema).max(50).optional(),
    psg: z.string().max(60000).optional(),
    _editedAt: z.number().finite().optional(),
    selfCheck: z.boolean().optional(),
});
export type Question = z.infer<typeof QuestionSchema>;

export interface ChoiceRemapSuccess {
    ok: true;
    options: string[];
    answer: string;
    autoFixed: boolean;
    remappedFrom?: string;
}

export interface ChoiceRemapFailure {
    ok: false;
    error: string;
}

export type ChoiceRemapResult = ChoiceRemapSuccess | ChoiceRemapFailure;

const OPTION_PREFIX_RE = /^\s*([A-ZＡ-Ｚ])([.．、，)\）])\s*/;

function toAsciiUpperLetter(ch: string): string {
    const code = ch.charCodeAt(0);
    if (code >= 0xff21 && code <= 0xff3a) {
        return String.fromCharCode(code - 0xff21 + 65);
    }
    return ch.toUpperCase();
}

function normalizeFullWidthUpperLetters(str: string): string {
    return str.replace(/[Ａ-Ｚ]/g, (ch) => toAsciiUpperLetter(ch));
}

function matchCandidateOptionPrefix(rawStr: string): { label: string; rest: string } | null {
    const m = rawStr.match(OPTION_PREFIX_RE);
    if (!m) return null;
    const label = toAsciiUpperLetter(m[1]);
    const sep = m[2];
    const rest = rawStr.slice(m[0].length).trim();

    // Never treat combined-choice expressions or chemical/element lists ("A、B均正确", "C、N、O", "H、O") as option labels
    if (
        (sep === '、' || sep === '，') &&
        /^[A-ZＡ-Ｚ](?:[a-z]?(?:[、，,]|$)|[、，,\s与和及均都对错])/.test(rest)
    ) {
        return null;
    }
    // Never treat compact abbreviations ("U.S.A.", "A.M.", "B.C.") as option labels
    if (sep === '.' && m[0].trim() === `${m[1]}.` && /^[A-Z]\./.test(rest)) {
        return null;
    }
    return { label, rest };
}

/**
 * Compacts empty choice options while remapping the answer letter(s) from their
 * original option slots (before compaction) to their new positions (after compaction).
 * Rejects answers that point to an empty option, duplicate/conflicting explicit labels,
 * or out-of-range letters instead of silently pointing at a different option.
 */
export function remapChoiceOptionsAndAnswer(
    rawOptions: unknown[],
    rawAnswer: string,
    qType: 'mcq' | 'multi',
    strictLabels = true
): ChoiceRemapResult {
    const aText = String(rawAnswer ?? '').trim();
    if (!aText) {
        return { ok: false, error: '缺少正确答案 (a)' };
    }
    const aNormalized = normalizeFullWidthUpperLetters(aText);

    // Pre-scan option list to distinguish real option label prefixes (e.g. A./B./C.)
    // from domain content that happens to start with "<Letter><punct>" (e.g. "E. coli", "S. aureus").
    const scanned = rawOptions.map((raw, origIdx) => {
        const rawStr = raw == null ? '' : String(raw).trim();
        const posLetter = origIdx < 26 ? String.fromCharCode(65 + origIdx) : '';
        const cand = rawStr ? matchCandidateOptionPrefix(rawStr) : null;
        return { rawStr, posLetter, cand };
    });
    const nonEmptyRawCount = scanned.filter((s) => s.rawStr.length > 0).length;
    const candidateCount = scanned.filter((s) => s.cand !== null).length;
    const matchingPosCount = scanned.filter(
        (s) => s.cand !== null && s.posLetter && s.cand.label === s.posLetter
    ).length;
    const treatAsLabeledList =
        (candidateCount >= 2 && matchingPosCount >= 1) ||
        (candidateCount >= 1 && candidateCount === nonEmptyRawCount && matchingPosCount >= 1);

    const origToNew = new Map<string, string>();
    const emptyOrigLetters = new Set<string>();
    const seenExplicitLabels = new Set<string>();
    const opts: string[] = [];
    let hadEmptyBeforeNonEmpty = false;
    let sawEmpty = false;

    for (let origIdx = 0; origIdx < scanned.length; origIdx += 1) {
        const { rawStr, posLetter, cand } = scanned[origIdx];
        const useLabel =
            cand !== null &&
            (treatAsLabeledList || (cand.rest === '' && Boolean(posLetter) && cand.label === posLetter));
        const explicitLabel = useLabel ? cand.label : null;
        const cleaned = useLabel ? cand.rest : rawStr;

        if (strictLabels && explicitLabel) {
            if (seenExplicitLabels.has(explicitLabel)) {
                return { ok: false, error: `选项标签 ${explicitLabel} 重复` };
            }
            if (posLetter && explicitLabel !== posLetter) {
                return {
                    ok: false,
                    error: `选项标签 ${explicitLabel} 与所在位置 ${posLetter} 冲突`,
                };
            }
            seenExplicitLabels.add(explicitLabel);
        }

        const slotLetter = explicitLabel || posLetter;
        if (!cleaned) {
            if (slotLetter) emptyOrigLetters.add(slotLetter);
            sawEmpty = true;
            continue;
        }

        if (sawEmpty) hadEmptyBeforeNonEmpty = true;
        const newLetter = String.fromCharCode(65 + opts.length);
        opts.push(cleaned);
        if (slotLetter) origToNew.set(slotLetter, newLetter);
        if (posLetter && posLetter !== slotLetter && !origToNew.has(posLetter)) {
            origToNew.set(posLetter, newLetter);
        }
    }

    if (opts.length < 2) {
        return { ok: false, error: `有效选项不足 2 个（当前 ${opts.length} 个）` };
    }
    if (opts.length > 16) {
        return { ok: false, error: `选项过多（${opts.length} 个，上限 16 个）` };
    }

    const maxNewLetter = String.fromCharCode(64 + opts.length);
    const maxOrigLetter = String.fromCharCode(64 + Math.min(26, rawOptions.length));

    if (qType === 'mcq') {
        let aUp = aNormalized.toUpperCase();
        let autoFixed = aNormalized !== aText;
        if (!/^[A-Z]$/.test(aUp)) {
            const exactTextIdx = opts.findIndex((o) => o.toLowerCase() === aText.toLowerCase());
            if (exactTextIdx >= 0) {
                return {
                    ok: true,
                    options: opts,
                    answer: String.fromCharCode(65 + exactTextIdx),
                    autoFixed: true,
                };
            }
        }
        // Reject multi-answer strings like "A、B", "A B", "A, B", "A/B" instead of silently truncating to "A"
        const looksMultiAnswer = /^(?:选项|ANSWER\s*[:：]?\s*)?[A-Z](?:[,，、\s;/|]+[A-Z])+$/.test(aUp);
        const leadMatch = looksMultiAnswer
            ? null
            : aUp.match(/^(?:选项|ANSWER\s*[:：]?\s*)?([A-Z])(?:[.．、，)\）\s].*)?$/i);
        if (leadMatch && aUp.length > 1) {
            const candidate = leadMatch[1].toUpperCase();
            if (origToNew.has(candidate) || emptyOrigLetters.has(candidate)) {
                aUp = candidate;
                autoFixed = true;
            }
        }

        if (!/^[A-Z]$/.test(aUp)) {
            return {
                ok: false,
                error: `单选题答案 "${aText}" 不在有效选项范围 A–${maxNewLetter} 内`,
            };
        }
        if (emptyOrigLetters.has(aUp)) {
            return {
                ok: false,
                error: `单选题答案 "${aUp}" 指向空选项，已拒绝导入`,
            };
        }
        const remapped = origToNew.get(aUp);
        if (!remapped || remapped > maxNewLetter) {
            return {
                ok: false,
                error: `单选题答案 "${aText}" 不在有效选项范围 A–${maxOrigLetter} 内`,
            };
        }
        const wasRemapped = remapped !== aUp;
        return {
            ok: true,
            options: opts,
            answer: remapped,
            autoFixed: autoFixed || wasRemapped || hadEmptyBeforeNonEmpty,
            ...(wasRemapped ? { remappedFrom: aUp } : {}),
        };
    }

    // Multi-choice
    const cleanedLetters = aNormalized.toUpperCase().replace(/[,，、\s;/|]+/g, '');
    if (!/^[A-Z]+$/.test(cleanedLetters)) {
        return { ok: false, error: `多选题答案 "${aText}" 必须是字母组合（如 AB）` };
    }
    const rawLetters = Array.from(new Set(cleanedLetters.split('')));
    const mappedLetters: string[] = [];
    for (const ch of rawLetters) {
        if (emptyOrigLetters.has(ch)) {
            return {
                ok: false,
                error: `多选题答案 "${aText}" 包含指向空选项的字母 ${ch}，已拒绝导入`,
            };
        }
        const mapped = origToNew.get(ch);
        if (!mapped || mapped > maxNewLetter) {
            return {
                ok: false,
                error: `多选题答案 "${aText}" 含有超出范围 A–${maxOrigLetter} 的字母`,
            };
        }
        mappedLetters.push(mapped);
    }

    const uniqSorted = Array.from(new Set(mappedLetters)).sort();
    const joined = uniqSorted.join('');
    const origSorted = rawLetters.slice().sort().join('');
    const wasRemapped = joined !== origSorted;
    return {
        ok: true,
        options: opts,
        answer: joined,
        autoFixed: joined !== aText || hadEmptyBeforeNonEmpty,
        ...(wasRemapped ? { remappedFrom: origSorted } : {}),
    };
}

export function normalizeQuestion(
    raw: unknown,
    defaultSub = '默认科目',
    defaultChap = '默认章节'
): Question | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const r = raw as Record<string, unknown>;

    const qText =
        (typeof r.q === 'string' && r.q) ||
        (typeof r.stem === 'string' && r.stem) ||
        (typeof r.question === 'string' && r.question) ||
        (typeof r.title === 'string' && r.title) ||
        '';

    let opts: unknown[] = [];
    if (Array.isArray(r.o)) opts = r.o;
    else if (Array.isArray(r.options)) opts = r.options;
    else if (typeof r.options === 'string') {
        try {
            const parsed = JSON.parse(r.options);
            if (Array.isArray(parsed)) opts = parsed;
        } catch {
            opts = [];
        }
    }
    const cleanOpts = opts
        .map((o) => String(o == null ? '' : o).trim())
        .filter(Boolean);

    const aText =
        (typeof r.a === 'string' && r.a) ||
        (typeof r.ans === 'string' && r.ans) ||
        (typeof r.answer === 'string' && r.answer) ||
        (typeof r.correct === 'string' && r.correct) ||
        '';

    let type: QuestionType;
    const rawType = typeof r.type === 'string' ? r.type.trim().toLowerCase() : r.type;
    if (rawType === '单选' || rawType === '单选题') type = 'mcq';
    else if (rawType === '多选' || rawType === '多选题') type = 'multi';
    else if (rawType === '判断' || rawType === '判断题') type = 'tf';
    else if (rawType === '填空' || rawType === '填空题') type = 'fill';
    else if (
        rawType === 'qa' ||
        rawType === 'essay' ||
        rawType === 'short' ||
        rawType === 'shortanswer' ||
        rawType === 'subjective' ||
        rawType === '问答' ||
        rawType === '问答题' ||
        rawType === '简答' ||
        rawType === '简答题' ||
        rawType === '主观' ||
        rawType === '主观题' ||
        rawType === '论述' ||
        rawType === '论述题'
    ) {
        type = 'qa';
    } else if (
        rawType === 'mcq' ||
        rawType === 'multi' ||
        rawType === 'tf' ||
        rawType === 'fill' ||
        rawType === 'qa'
    ) {
        type = rawType;
    } else {
        type =
            cleanOpts.length === 2 &&
            (cleanOpts.includes('正确') || cleanOpts.includes('对') || cleanOpts.includes('True'))
                ? 'tf'
                : aText.trim().length > 1
                  ? 'multi'
                  : 'mcq';
    }

    let finalOpts = cleanOpts;
    let finalAns = type === 'fill' || type === 'qa' ? aText.trim() : normalizeFullWidthUpperLetters(aText).toUpperCase().trim();
    const hasEmptyOrPrefixEmptySlot =
        cleanOpts.length < opts.length ||
        opts.some((o) => {
            const s = o == null ? '' : String(o).trim();
            const cand = s ? matchCandidateOptionPrefix(s) : null;
            return cand !== null && cand.rest === '';
        });
    if ((type === 'mcq' || type === 'multi') && opts.length > 0 && hasEmptyOrPrefixEmptySlot) {
        const remapped = remapChoiceOptionsAndAnswer(opts, aText, type, false);
        if (!remapped.ok) {
            return null;
        }
        finalOpts = remapped.options;
        finalAns = remapped.answer;
    }

    const rawSub =
        (typeof r.sub === 'string' && r.sub.trim()) ||
        (typeof r.subject === 'string' && r.subject.trim()) ||
        defaultSub;
    const rawChap =
        (typeof r.chap === 'string' && r.chap.trim()) ||
        (typeof r.chapter === 'string' && r.chapter.trim()) ||
        (type === 'multi'
            ? '多选题'
            : type === 'tf'
              ? '判断题'
              : type === 'fill'
                ? '填空题'
                : type === 'qa'
                  ? '问答题'
                  : '单选题');

    const sub = isSafeKey(rawSub) ? rawSub : '默认科目';
    const chap = isSafeKey(rawChap) ? rawChap : defaultChap;
    const id = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : crypto.randomUUID();
    const d =
        typeof r.d === 'string'
            ? r.d
            : typeof r.desc === 'string'
              ? r.desc
              : typeof r.analysis === 'string'
                ? r.analysis
                : typeof r.explanation === 'string'
                  ? r.explanation
                  : '';

    const out: Question = {
        id,
        type,
        q: qText,
        o: finalOpts,
        a: finalAns,
        sub,
        chap,
        d,
    };

    if (Array.isArray(r.media)) out.media = r.media as MediaItem[];
    if (typeof r.psg === 'string' && r.psg) out.psg = r.psg;
    if (typeof r._editedAt === 'number' && Number.isFinite(r._editedAt)) {
        out._editedAt = r._editedAt;
    }
    if (typeof r.selfCheck === 'boolean') out.selfCheck = r.selfCheck;
    return out;
}

export type StrictQuestionValidationResult =
    | { ok: true; question: Question; autoFixed: boolean }
    | { ok: false; error: string };

const STRICT_TF_TRUE = new Set(['t', 'true', 'y', 'yes', '对', '正确', '是', '1', '√', '✓', '✔']);
const STRICT_TF_FALSE = new Set(['f', 'false', 'n', 'no', '错', '错误', '否', '0', '×', '✕', '✖']);

const STRICT_TYPE_ALIAS: Record<string, QuestionType> = {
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

/**
 * Strict question validator shared across Admin JSON/visual save, Admin API, and sync boundaries.
 * Rejects missing IDs (when requireId=true), empty stems/answers, overlong subject/chapter/stem/answer,
 * and any choice option compaction where the answer points to an empty or invalid slot.
 */
export function validateStrictQuestion(
    raw: unknown,
    opts?: {
        requireId?: boolean;
        strictLabels?: boolean;
        defaultSub?: string;
        defaultChap?: string;
    }
): StrictQuestionValidationResult {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, error: '题目条目必须是有效的 JSON 对象' };
    }
    const r = raw as Record<string, unknown>;
    let autoFixed = false;

    const rawId = typeof r.id === 'string' ? r.id.trim() : '';
    if (opts?.requireId && !rawId) {
        return { ok: false, error: '题目缺少有效的非空 id' };
    }

    const qRaw =
        typeof r.q === 'string'
            ? r.q
            : typeof r.stem === 'string'
              ? r.stem
              : typeof r.question === 'string'
                ? r.question
                : typeof r.title === 'string'
                  ? r.title
                  : '';
    const qText = qRaw.trim();
    if (!qText) {
        return { ok: false, error: '缺少题干内容 (q)' };
    }
    if (qText.length > 20000) {
        return { ok: false, error: '题干过长（上限 20000 字符）' };
    }

    const rawTypeStr = typeof r.type === 'string' ? r.type.trim().toLowerCase() : '';
    const type = STRICT_TYPE_ALIAS[rawTypeStr];
    if (!type) {
        return {
            ok: false,
            error: `无效或缺失的题型 "${String(r.type ?? '')}"（仅支持 mcq/multi/tf/fill/qa）`,
        };
    }
    if (r.type !== type) autoFixed = true;

    let rawAns = '';
    if (typeof r.a === 'string') rawAns = r.a;
    else if (typeof r.answer === 'string') rawAns = r.answer;
    else if (typeof r.ans === 'string') rawAns = r.ans;
    else if (typeof r.correct === 'string') rawAns = r.correct;
    else if (typeof r.a === 'boolean') {
        rawAns = r.a ? 'T' : 'F';
        autoFixed = true;
    } else if (typeof r.a === 'number') {
        rawAns = String(r.a);
    }
    let aText = rawAns.trim();
    if (!aText) {
        return { ok: false, error: '缺少正确答案 (a)' };
    }

    let finalOpts: string[] = [];
    if (type === 'mcq' || type === 'multi') {
        let rawOpts: unknown[] | null = null;
        if (Array.isArray(r.o)) rawOpts = r.o;
        else if (Array.isArray(r.options)) rawOpts = r.options;
        else if (Array.isArray(r.choices)) rawOpts = r.choices;
        if (!rawOpts) {
            return { ok: false, error: '选择题缺少选项数组 (o)' };
        }
        const remapped = remapChoiceOptionsAndAnswer(
            rawOpts,
            aText,
            type,
            opts?.strictLabels ?? true
        );
        if (!remapped.ok) {
            return { ok: false, error: remapped.error };
        }
        finalOpts = remapped.options;
        aText = remapped.answer;
        if (remapped.autoFixed) autoFixed = true;
    } else if (type === 'tf') {
        const low = aText.toLowerCase();
        if (STRICT_TF_TRUE.has(low)) {
            if (aText !== 'T') autoFixed = true;
            aText = 'T';
        } else if (STRICT_TF_FALSE.has(low)) {
            if (aText !== 'F') autoFixed = true;
            aText = 'F';
        } else {
            return { ok: false, error: `判断题答案 "${aText}" 不是 T 或 F` };
        }
    } else if (type === 'fill') {
        if (aText.length > 2000) {
            return { ok: false, error: '填空题答案过长（上限 2000 字符）' };
        }
        const parsedBlanks = parseFillBlanks(aText);
        if (parsedBlanks.length === 0) {
            return { ok: false, error: '填空题答案缺少有效内容' };
        }
        const canonical = serializeFillBlanks(parsedBlanks.map((alts) => alts.join('|')));
        if (canonical !== aText) {
            aText = canonical;
            autoFixed = true;
        }
    }

    if (aText.length > 20000) {
        return { ok: false, error: '答案过长（上限 20000 字符）' };
    }

    const rawSub =
        (typeof r.sub === 'string' && r.sub.trim()) ||
        (typeof r.subject === 'string' && r.subject.trim()) ||
        opts?.defaultSub ||
        '';
    if (!rawSub) {
        return { ok: false, error: '缺少科目名称 (sub)' };
    }
    if (rawSub.length > 200) {
        return { ok: false, error: `科目名称过长（${rawSub.length} 字符，上限 200 字符）` };
    }
    if (!isSafeKey(rawSub)) {
        return { ok: false, error: `科目名称 "${rawSub}" 不合法` };
    }

    const rawChap =
        (typeof r.chap === 'string' && r.chap.trim()) ||
        (typeof r.chapter === 'string' && r.chapter.trim()) ||
        opts?.defaultChap ||
        '';
    if (!rawChap) {
        return { ok: false, error: '缺少章节名称 (chap)' };
    }
    if (rawChap.length > 200) {
        return { ok: false, error: `章节名称过长（${rawChap.length} 字符，上限 200 字符）` };
    }
    if (!isSafeKey(rawChap)) {
        return { ok: false, error: `章节名称 "${rawChap}" 不合法` };
    }

    const d =
        typeof r.d === 'string'
            ? r.d
            : typeof r.desc === 'string'
              ? r.desc
              : typeof r.analysis === 'string'
                ? r.analysis
                : typeof r.explanation === 'string'
                  ? r.explanation
                  : '';

    const candidate: Question = {
        id: rawId || crypto.randomUUID(),
        type,
        q: qText,
        o: finalOpts,
        a: aText,
        sub: rawSub,
        chap: rawChap,
        d,
    };

    if (r.media !== undefined) {
        if (!Array.isArray(r.media)) {
            return { ok: false, error: 'media 字段必须是数组' };
        }
        const parsedMedia = z.array(MediaItemSchema).safeParse(r.media);
        if (!parsedMedia.success) {
            return {
                ok: false,
                error: `media 字段无效：${parsedMedia.error.issues[0]?.message || '格式错误'}`,
            };
        }
        if (parsedMedia.data.length > 0) candidate.media = parsedMedia.data;
    }

    if (typeof r.psg === 'string' && r.psg) candidate.psg = r.psg;
    if (typeof r._editedAt === 'number' && Number.isFinite(r._editedAt)) {
        candidate._editedAt = r._editedAt;
    }
    if (typeof r.selfCheck === 'boolean') candidate.selfCheck = r.selfCheck;

    const schemaCheck = QuestionSchema.safeParse(candidate);
    if (!schemaCheck.success) {
        return {
            ok: false,
            error: schemaCheck.error.issues[0]?.message || '题目字段校验失败',
        };
    }

    return { ok: true, question: schemaCheck.data, autoFixed };
}

export function questionFingerprint(q: {
    q: string;
    o: string[];
    a: string;
    type: string;
    sub: string;
    chap: string;
    media?: unknown;
    psg?: string | null;
}): string {
    return JSON.stringify({
        q: q.q,
        o: q.o,
        a: q.a,
        type: q.type,
        sub: q.sub,
        chap: q.chap,
        media: q.media || null,
        psg: q.psg || null,
    });
}
