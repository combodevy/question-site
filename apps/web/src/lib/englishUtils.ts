import { isSafePublicHttpsUrl } from '@qs/shared';

export const ENG_FONT_STORAGE_KEY = 'qs_eng_psg_font_v1';
export const ENG_HIGHLIGHTS_PREFIX = 'qs_eng_highlights_v1_';
export const ENG_FLAGS_PREFIX = 'qs_eng_flags_v1_';
export const ENG_ATTEMPTS_PREFIX = 'qs_eng_attempts_v1_';

export interface EnglishSectionScore {
  sec: string;
  label: string;
  correct: number;
  total: number;
}

export interface EnglishAttemptRecord {
  ts: number;
  correct: number;
  total: number;
  answeredCount: number;
  elapsedSec?: number;
  selfCheck?: boolean;
  partial?: boolean;
  sectionScores?: EnglishSectionScore[];
}

export interface PassageHighlight {
  id: string;
  text: string;
  style: 'highlight' | 'underline';
}

export function readEnglishFontSize(defaultSize = 15): number {
  try {
    const raw = Number.parseInt(localStorage.getItem(ENG_FONT_STORAGE_KEY) || '', 10);
    if (Number.isFinite(raw) && raw >= 12 && raw <= 22) return raw;
  } catch {
    // ignore
  }
  return defaultSize;
}

export function saveEnglishFontSize(size: number): void {
  const clamped = Math.max(12, Math.min(22, Math.round(size)));
  try {
    localStorage.setItem(ENG_FONT_STORAGE_KEY, String(clamped));
  } catch {
    // ignore
  }
}

export function formatTimerSeconds(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export interface EnglishClockState {
  accumMs: number;
  runningSince: number | null;
}

export function createEnglishClock(initialAccumMs = 0, runningSince: number | null = null): EnglishClockState {
  return { accumMs: Math.max(0, initialAccumMs), runningSince };
}

export function startEnglishClock(clock: EnglishClockState, nowMs: number): EnglishClockState {
  if (clock.runningSince !== null) return clock;
  return { accumMs: clock.accumMs, runningSince: nowMs };
}

export function pauseEnglishClock(clock: EnglishClockState, nowMs: number): EnglishClockState {
  if (clock.runningSince === null) return clock;
  const delta = Math.max(0, nowMs - clock.runningSince);
  return { accumMs: clock.accumMs + delta, runningSince: null };
}

export function resetEnglishClock(running: boolean, nowMs: number): EnglishClockState {
  return { accumMs: 0, runningSince: running ? nowMs : null };
}

export function getEnglishClockElapsedSec(clock: EnglishClockState, nowMs: number): number {
  const runningDelta = clock.runningSince !== null ? Math.max(0, nowMs - clock.runningSince) : 0;
  return Math.max(0, Math.floor((clock.accumMs + runningDelta) / 1000));
}

function scopedPaperKey(prefix: string, paperId: string, userId?: string): string {
  return userId ? `${prefix}${userId}::${paperId}` : `${prefix}${paperId}`;
}

export function readPaperHighlights(
  paperId: string,
  userId?: string,
): Record<string, PassageHighlight[]> {
  try {
    const raw = JSON.parse(
      localStorage.getItem(scopedPaperKey(ENG_HIGHLIGHTS_PREFIX, paperId, userId)) || '{}',
    );
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const clean: Record<string, PassageHighlight[]> = Object.create(null);
      let keyCount = 0;
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        if (!Array.isArray(v)) continue;
        if (++keyCount > 500) break;
        const validItems: PassageHighlight[] = [];
        for (const item of v) {
          if (validItems.length >= 200) break;
          if (!item || typeof item !== 'object') continue;
          const rec = item as Partial<PassageHighlight>;
          if (
            typeof rec.id === 'string' &&
            rec.id.length > 0 &&
            rec.id.length <= 128 &&
            typeof rec.text === 'string' &&
            rec.text.length > 0 &&
            (rec.style === 'highlight' || rec.style === 'underline')
          ) {
            validItems.push({
              id: rec.id,
              text: rec.text.slice(0, 500),
              style: rec.style,
            });
          }
        }
        if (validItems.length > 0) clean[k] = validItems;
      }
      return clean;
    }
  } catch {
    // ignore
  }
  return {};
}

export function savePaperHighlights(
  paperId: string,
  map: Record<string, PassageHighlight[]>,
  userId?: string,
): void {
  try {
    localStorage.setItem(
      scopedPaperKey(ENG_HIGHLIGHTS_PREFIX, paperId, userId),
      JSON.stringify(map),
    );
  } catch {
    // ignore
  }
}

export function readPaperFlags(paperId: string, userId?: string): number[] {
  try {
    const raw = JSON.parse(
      localStorage.getItem(scopedPaperKey(ENG_FLAGS_PREFIX, paperId, userId)) || '[]',
    );
    if (Array.isArray(raw)) {
      return raw.filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
    }
  } catch {
    // ignore
  }
  return [];
}

export function savePaperFlags(paperId: string, flaggedNos: number[], userId?: string): void {
  try {
    localStorage.setItem(
      scopedPaperKey(ENG_FLAGS_PREFIX, paperId, userId),
      JSON.stringify(flaggedNos),
    );
  } catch {
    // ignore
  }
}

export function readPaperAttemptHistory(
  paperId: string,
  fromResult?: Record<string, unknown> | null,
  userId?: string,
): EnglishAttemptRecord[] {
  const merged: EnglishAttemptRecord[] = [];
  const seen = new Set<number>();

  const pushRecord = (rec: unknown) => {
    if (!rec || typeof rec !== 'object') return;
    const r = rec as Partial<EnglishAttemptRecord>;
    if (typeof r.ts !== 'number' || !Number.isFinite(r.ts)) return;
    if (seen.has(r.ts)) return;
    seen.add(r.ts);
    merged.push({
      ts: r.ts,
      correct: Number(r.correct) || 0,
      total: Number(r.total) || 0,
      answeredCount: Number(r.answeredCount ?? r.total) || 0,
      elapsedSec: typeof r.elapsedSec === 'number' ? r.elapsedSec : undefined,
      selfCheck: Boolean(r.selfCheck),
      partial: Boolean(r.partial),
      sectionScores: Array.isArray(r.sectionScores) ? r.sectionScores : undefined,
    });
  };

  if (fromResult && typeof fromResult === 'object') {
    const arr = (fromResult as { attempts?: unknown[] }).attempts;
    if (Array.isArray(arr)) {
      for (const item of arr) pushRecord(item);
    }
    if (!(fromResult as { retryWrongOnly?: boolean }).retryWrongOnly) {
      pushRecord(fromResult);
    }
  }

  try {
    const raw = JSON.parse(
      localStorage.getItem(scopedPaperKey(ENG_ATTEMPTS_PREFIX, paperId, userId)) || '[]',
    );
    if (Array.isArray(raw)) {
      for (const item of raw) pushRecord(item);
    }
  } catch {
    // ignore
  }

  merged.sort((a, b) => a.ts - b.ts);
  return merged;
}

export function appendPaperAttemptHistory(
  paperId: string,
  record: EnglishAttemptRecord,
  existingFromResult?: Record<string, unknown> | null,
  userId?: string,
): EnglishAttemptRecord[] {
  const prev = readPaperAttemptHistory(paperId, existingFromResult, userId);
  const next = [...prev.filter((x) => x.ts !== record.ts), record].slice(-20);
  try {
    localStorage.setItem(
      scopedPaperKey(ENG_ATTEMPTS_PREFIX, paperId, userId),
      JSON.stringify(next),
    );
  } catch {
    // ignore
  }
  return next;
}

export function parseParagraphMarker(para: string): {
  badgeText: string;
  letter: string;
  body: string;
} | null {
  const match = para.match(/^(\[([A-O])\][.)]?|([A-O])[.)])\s+([\s\S]*)$/);
  if (!match) return null;
  const letter = (match[2] || match[3] || '').toUpperCase();
  if (!letter) return null;
  return {
    badgeText: match[1],
    letter,
    body: match[4],
  };
}

export function buildWordUsageMap(
  answers: Record<string, string>,
  questionNos: number[],
): Map<string, number[]> {
  const map = new Map<string, number[]>();
  const sortedNos = [...questionNos].sort((a, b) => a - b);
  for (const no of sortedNos) {
    const letter = (answers[String(no)] || '').toUpperCase();
    if (!letter) continue;
    const arr = map.get(letter) || [];
    arr.push(no);
    map.set(letter, arr);
  }
  return map;
}

export function findNextTargetQuestion(
  secNos: number[],
  currentNo: number,
  answers: Record<string, string>,
): number {
  if (secNos.length === 0) return currentNo;
  const curIdx = secNos.indexOf(currentNo);
  // First look for next unanswered after currentNo
  for (let i = curIdx + 1; i < secNos.length; i++) {
    if (!answers[String(secNos[i])]) return secNos[i];
  }
  // Then wrap around to earlier unanswered in the section
  for (let i = 0; i < curIdx; i++) {
    if (!answers[String(secNos[i])]) return secNos[i];
  }
  // Otherwise advance sequentially if possible
  if (curIdx >= 0 && curIdx + 1 < secNos.length) return secNos[curIdx + 1];
  return currentNo;
}

const WORD_CHAR_RE = /[A-Za-z'-]/;

/**
 * Extract the English word around a character offset inside a text node.
 */
export function extractEnglishWordFromTextAtOffset(text: string, offset: number): string | null {
  if (!text) return null;
  let pos = Math.max(0, Math.min(offset, text.length - 1));
  if (!WORD_CHAR_RE.test(text[pos])) {
    if (pos > 0 && WORD_CHAR_RE.test(text[pos - 1])) {
      pos -= 1;
    } else if (pos + 1 < text.length && WORD_CHAR_RE.test(text[pos + 1])) {
      pos += 1;
    } else {
      return null;
    }
  }

  let start = pos;
  while (start > 0 && WORD_CHAR_RE.test(text[start - 1])) start -= 1;
  let end = pos;
  while (end < text.length - 1 && WORD_CHAR_RE.test(text[end + 1])) end += 1;

  const raw = text.slice(start, end + 1).replace(/^['-]+|['-]+$/g, '');
  if (!/^[A-Za-z][A-Za-z'-]{1,28}$/.test(raw)) return null;
  return raw;
}

/**
 * Cross-browser touch/click point -> English word extractor (zero extra DOM spans).
 */
export function extractWordAtClientPoint(clientX: number, clientY: number): string | null {
  if (typeof document === 'undefined') return null;
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node | null; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };

  let node: Node | null = null;
  let offset = 0;

  if (typeof doc.caretRangeFromPoint === 'function') {
    const range = doc.caretRangeFromPoint(clientX, clientY);
    if (range) {
      node = range.startContainer;
      offset = range.startOffset;
    }
  } else if (typeof doc.caretPositionFromPoint === 'function') {
    const pos = doc.caretPositionFromPoint(clientX, clientY);
    if (pos) {
      node = pos.offsetNode;
      offset = pos.offset;
    }
  }

  if (!node || node.nodeType !== Node.TEXT_NODE) return null;
  return extractEnglishWordFromTextAtOffset(node.textContent || '', offset);
}

/**
 * Generate base-form fallback candidates for inflected English words (e.g. hampered -> hamper, studies -> study).
 */
export function getWordCandidatesForLookup(rawWord: string): string[] {
  const cleaned = rawWord.trim().toLowerCase().replace(/^[^a-z]+|[^a-z'-]+$/gi, '');
  if (!cleaned) return [];
  const out = [cleaned];
  const push = (w: string) => {
    if (w.length >= 2 && !out.includes(w)) out.push(w);
  };

  if (cleaned.endsWith('ies') && cleaned.length > 4) {
    push(cleaned.slice(0, -3) + 'y');
  }
  if (cleaned.endsWith('ied') && cleaned.length > 4) {
    push(cleaned.slice(0, -3) + 'y');
  }
  if (cleaned.endsWith('es') && cleaned.length > 4) {
    push(cleaned.slice(0, -2));
    push(cleaned.slice(0, -1));
  } else if (cleaned.endsWith('s') && !cleaned.endsWith('ss') && cleaned.length > 3) {
    push(cleaned.slice(0, -1));
  }
  if (cleaned.endsWith('ing') && cleaned.length > 5) {
    const stem = cleaned.slice(0, -3);
    push(stem);
    push(stem + 'e');
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2]) {
      push(stem.slice(0, -1));
    }
  }
  if (cleaned.endsWith('ed') && cleaned.length > 4) {
    const stem = cleaned.slice(0, -2);
    push(stem);
    push(stem + 'e');
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2]) {
      push(stem.slice(0, -1));
    }
  }
  if (cleaned.endsWith('ly') && cleaned.length > 4) {
    push(cleaned.slice(0, -2));
  }
  return out.slice(0, 4);
}

export interface WordLookupResult {
  word: string;
  matchedLemma?: string;
  phonetic?: string;
  audioUrl?: string;
  zhMeaning?: string;
  meanings: Array<{ partOfSpeech: string; definition: string; example?: string }>;
  error?: boolean;
}

const wordLookupCache = new Map<string, WordLookupResult>();

function isSafeExternalAudioUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!isSafePublicHttpsUrl(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    if (typeof window !== 'undefined' && parsed.origin === window.location.origin) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function fetchDictionaryEntry(word: string): Promise<{
  matchedWord: string;
  phonetic?: string;
  audioUrl?: string;
  meanings: WordLookupResult['meanings'];
} | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(
      `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`,
      { signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer' },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as Array<{
      phonetic?: string;
      phonetics?: Array<{ text?: string; audio?: string }>;
      meanings?: Array<{
        partOfSpeech?: string;
        definitions?: Array<{ definition?: string; example?: string }>;
      }>;
    }>;
    const first = data[0];
    if (!first) return null;
    const phonetic =
      first.phonetic || first.phonetics?.find((p) => p.text)?.text || undefined;
    const rawAudio = first.phonetics?.find((p) => isSafeExternalAudioUrl(p.audio))?.audio;
    const audioUrl = isSafeExternalAudioUrl(rawAudio) ? rawAudio : undefined;
    const meanings: WordLookupResult['meanings'] = [];
    for (const m of first.meanings || []) {
      const def = m.definitions?.[0];
      if (def?.definition) {
        meanings.push({
          partOfSpeech: m.partOfSpeech || '',
          definition: def.definition,
          example: def.example,
        });
      }
      if (meanings.length >= 3) break;
    }
    return { matchedWord: word, phonetic, audioUrl, meanings };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchChineseGloss(text: string): Promise<string | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(
      `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=en|zh-CN`,
      { signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer' },
    );
    if (!res.ok) return undefined;
    const data = (await res.json()) as {
      responseData?: { translatedText?: string };
      matches?: Array<{ translation?: string; quality?: number | string }>;
    };
    const main = String(data?.responseData?.translatedText || '').trim();
    if (!main || main.toLowerCase() === text.toLowerCase()) return undefined;
    // Filter out API quota warning strings
    if (/MYMEMORY WARNING|QUERY LENGTH LIMIT/i.test(main)) return undefined;
    return main;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export async function lookupEnglishWord(rawWord: string): Promise<WordLookupResult> {
  const trimmed = rawWord.trim();
  const isPhrase = /\s+/.test(trimmed);
  const key = trimmed.toLowerCase();
  if (!key) {
    return { word: rawWord, meanings: [], error: true };
  }
  const cached = wordLookupCache.get(key);
  if (cached) return cached;

  if (isPhrase) {
    const zhMeaning = await fetchChineseGloss(trimmed);
    const out: WordLookupResult = {
      word: trimmed,
      zhMeaning,
      meanings: [],
      error: !zhMeaning,
    };
    if (zhMeaning) wordLookupCache.set(key, out);
    return out;
  }

  const candidates = getWordCandidatesForLookup(trimmed);
  const primary = candidates[0] || key;

  const [dictPrimary, zhMeaning] = await Promise.all([
    fetchDictionaryEntry(primary),
    fetchChineseGloss(primary),
  ]);

  let dictEntry = dictPrimary;
  if (!dictEntry && candidates.length > 1) {
    for (let i = 1; i < candidates.length; i++) {
      const attempt = await fetchDictionaryEntry(candidates[i]);
      if (attempt) {
        dictEntry = attempt;
        break;
      }
    }
  }

  const out: WordLookupResult = {
    word: primary,
    matchedLemma: dictEntry && dictEntry.matchedWord !== primary ? dictEntry.matchedWord : undefined,
    phonetic: dictEntry?.phonetic,
    audioUrl: dictEntry?.audioUrl,
    zhMeaning,
    meanings: dictEntry?.meanings || [],
    error: !dictEntry && !zhMeaning,
  };

  if (!out.error) {
    wordLookupCache.set(key, out);
  }
  return out;
}

export function speakEnglishWord(word: string, audioUrl?: string): void {
  if (typeof window === 'undefined' || !word) return;
  if (isSafeExternalAudioUrl(audioUrl)) {
    try {
      const audio = new Audio();
      audio.crossOrigin = 'anonymous';
      audio.src = audioUrl;
      void audio.play().catch(() => speakViaWebSpeech(word));
      return;
    } catch {
      // fall through
    }
  }
  speakViaWebSpeech(word);
}

function speakViaWebSpeech(word: string): void {
  try {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(word);
      utter.lang = 'en-US';
      utter.rate = 0.92;
      window.speechSynthesis.speak(utter);
    }
  } catch {
    // ignore
  }
}
