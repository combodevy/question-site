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

export function readPaperHighlights(paperId: string): Record<string, PassageHighlight[]> {
  try {
    const raw = JSON.parse(localStorage.getItem(`${ENG_HIGHLIGHTS_PREFIX}${paperId}`) || '{}');
    if (raw && typeof raw === 'object') return raw as Record<string, PassageHighlight[]>;
  } catch {
    // ignore
  }
  return {};
}

export function savePaperHighlights(
  paperId: string,
  map: Record<string, PassageHighlight[]>,
): void {
  try {
    localStorage.setItem(`${ENG_HIGHLIGHTS_PREFIX}${paperId}`, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function readPaperFlags(paperId: string): number[] {
  try {
    const raw = JSON.parse(localStorage.getItem(`${ENG_FLAGS_PREFIX}${paperId}`) || '[]');
    if (Array.isArray(raw)) {
      return raw.filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
    }
  } catch {
    // ignore
  }
  return [];
}

export function savePaperFlags(paperId: string, flaggedNos: number[]): void {
  try {
    localStorage.setItem(`${ENG_FLAGS_PREFIX}${paperId}`, JSON.stringify(flaggedNos));
  } catch {
    // ignore
  }
}

export function readPaperAttemptHistory(
  paperId: string,
  fromResult?: Record<string, unknown> | null,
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
    pushRecord(fromResult);
  }

  try {
    const raw = JSON.parse(localStorage.getItem(`${ENG_ATTEMPTS_PREFIX}${paperId}`) || '[]');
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
): EnglishAttemptRecord[] {
  const prev = readPaperAttemptHistory(paperId, existingFromResult);
  const next = [...prev.filter((x) => x.ts !== record.ts), record].slice(-20);
  try {
    localStorage.setItem(`${ENG_ATTEMPTS_PREFIX}${paperId}`, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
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

export interface WordLookupResult {
  word: string;
  phonetic?: string;
  meanings: Array<{ partOfSpeech: string; definition: string; example?: string }>;
  error?: boolean;
}

const wordLookupCache = new Map<string, WordLookupResult>();

export async function lookupEnglishWord(rawWord: string): Promise<WordLookupResult> {
  const cleaned = rawWord.trim().toLowerCase().replace(/^[^a-z]+|[^a-z'-]+$/gi, '');
  if (!cleaned) {
    return { word: rawWord, meanings: [], error: true };
  }
  const cached = wordLookupCache.get(cleaned);
  if (cached) return cached;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(
      `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(cleaned)}`,
      { signal: controller.signal },
    );
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as Array<{
      phonetic?: string;
      phonetics?: Array<{ text?: string }>;
      meanings?: Array<{
        partOfSpeech?: string;
        definitions?: Array<{ definition?: string; example?: string }>;
      }>;
    }>;
    const first = data[0];
    const phonetic =
      first?.phonetic || first?.phonetics?.find((p) => p.text)?.text || undefined;
    const meanings: WordLookupResult['meanings'] = [];
    for (const m of first?.meanings || []) {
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
    const out: WordLookupResult = { word: cleaned, phonetic, meanings };
    wordLookupCache.set(cleaned, out);
    return out;
  } catch {
    return { word: cleaned, meanings: [], error: true };
  }
}
