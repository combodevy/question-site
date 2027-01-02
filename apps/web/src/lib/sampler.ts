import type { HistoryEntry, Question } from '@qs/shared';
import { normalizeQuestionText } from './text';

/**
 * Unbiased uniform float in (0, 1) backed by Web Crypto CSPRNG when available.
 */
export function cryptoRandomFloat(): number {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint32Array(2);
    crypto.getRandomValues(buf);
    // Construct a 53-bit uniform integer in [0, 2^53 - 1], then map strictly inside (0, 1)
    const high = buf[0] >>> 5; // 27 bits
    const low = buf[1] >>> 6; // 26 bits
    const int53 = high * 67108864 + low;
    return (int53 + 0.5) / 9007199254740992;
  }
  const r = Math.random();
  return r <= 0 ? 1e-12 : r >= 1 ? 1 - 1e-12 : r;
}

/**
 * Unbiased integer in [0, maxExclusive - 1] using CSPRNG with rejection sampling.
 */
export function cryptoRandomInt(maxExclusive: number): number {
  if (maxExclusive <= 1) return 0;
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
    const buf = new Uint32Array(1);
    let val = 0;
    do {
      crypto.getRandomValues(buf);
      val = buf[0];
    } while (val >= limit);
    return val % maxExclusive;
  }
  return Math.floor(Math.random() * maxExclusive);
}

/**
 * In-place-free cryptographic Fisher-Yates shuffle.
 */
export function shuffleCrypto<T>(items: readonly T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = cryptoRandomInt(i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

export function questionContentKey(
  q: Pick<Question, 'type' | 'q' | 'o' | 'a'> & { media?: Question['media']; psg?: Question['psg'] },
): string {
  const stem = normalizeQuestionText(q.q);
  const opts = Array.isArray(q.o) ? q.o.map((o) => normalizeQuestionText(o)).join('|') : '';
  const ans = normalizeQuestionText(q.a);
  const psg = q.psg ? normalizeQuestionText(q.psg) : '';
  const mediaSig = Array.isArray(q.media) && q.media.length > 0
    ? q.media
        .map((m) => (m.type === 'table' ? `t:${m.html}` : `i:${m.src}`))
        .join(',')
    : '';
  return `${q.type}|${stem}|${opts}|${ans}|${psg}|${mediaSig}`;
}

interface QuestionErrorStats {
  total: number;
  wrong: number;
  lastTs: number;
  lastWrong: boolean;
}

/**
 * Computes a gentle, bounded sampling weight in [1.0, 2.25] based on error history.
 * Higher-error questions appear modestly more often without dominating the session.
 */
export function computeQuestionWeight(stat?: QuestionErrorStats): number {
  if (!stat || stat.wrong <= 0 || stat.total <= 0) return 1;
  const errRate = Math.min(1, stat.wrong / stat.total);
  const raw = 1 + 0.55 * errRate + 0.15 * Math.min(3, stat.wrong) + (stat.lastWrong ? 0.25 : 0);
  return Math.min(2.25, Math.max(1, raw));
}

/**
 * Draws up to `count` distinct questions using:
 * 1. Deduplication by both question ID and normalized content fingerprint (never two identical questions).
 * 2. Exact weighted sampling without replacement (Efraimidis-Spirakis exponential keys) using Web Crypto CSPRNG,
 *    with a subtle weight boost for frequently missed questions.
 * 3. Final cryptographic Fisher-Yates shuffle so boosted items are dispersed uniformly across the set.
 */
export function samplePracticeQuestions<T extends Question>(
  pool: readonly T[],
  history: readonly HistoryEntry[],
  count: number,
  rng: () => number = cryptoRandomFloat,
): T[] {
  if (!pool.length || count <= 0) return [];

  // Aggregate per-question error statistics
  const statsById = new Map<string, QuestionErrorStats>();
  for (const h of history) {
    let cur = statsById.get(h.id);
    if (!cur) {
      cur = { total: 0, wrong: 0, lastTs: -Infinity, lastWrong: false };
      statsById.set(h.id, cur);
    }
    cur.total += 1;
    if (!h.r) cur.wrong += 1;
    if (h.t >= cur.lastTs) {
      cur.lastTs = h.t;
      cur.lastWrong = !h.r;
    }
  }

  // Deduplicate by ID and normalized content fingerprint so identical questions can never repeat in one set
  const seenIds = new Set<string>();
  const byContent = new Map<string, { item: T; weight: number }>();
  const candidates: Array<{ item: T; weight: number }> = [];

  for (const q of pool) {
    if (seenIds.has(q.id)) continue;
    seenIds.add(q.id);
    const weight = computeQuestionWeight(statsById.get(q.id));
    const cKey = questionContentKey(q);
    const existing = byContent.get(cKey);
    if (!existing) {
      const entry = { item: q, weight };
      byContent.set(cKey, entry);
      candidates.push(entry);
    } else if (weight > existing.weight) {
      existing.item = q;
      existing.weight = weight;
    }
  }

  const targetCount = Math.min(count, candidates.length);
  if (targetCount <= 0) return [];

  // Efraimidis-Spirakis exact weighted sampling without replacement: smallest (-ln(u) / w) wins
  const keyed = candidates.map((c) => {
    const rawU = rng();
    const u = rawU <= 0 ? 1e-12 : rawU >= 1 ? 1 - 1e-12 : rawU;
    return {
      item: c.item,
      key: -Math.log(u) / c.weight,
    };
  });

  keyed.sort((a, b) => a.key - b.key);
  const picked = keyed.slice(0, targetCount).map((x) => x.item);

  // Final unbiased shuffle so higher-weight items do not cluster near the beginning
  return shuffleCrypto(picked);
}
