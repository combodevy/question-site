import { describe, expect, it } from 'vitest';
import type { HistoryEntry, Question } from '@qs/shared';
import {
  computeQuestionWeight,
  questionContentKey,
  samplePracticeQuestions,
} from '../src/lib/sampler';

function makeQ(id: string, sub: string, stem?: string): Question {
  return {
    id,
    type: 'mcq',
    q: stem || `Question stem ${id}`,
    o: ['Option A', 'Option B'],
    a: 'A',
    sub,
    chap: 'Chapter 1',
    d: '',
  };
}

describe('True-random gently error-weighted deduplicated sampler', () => {
  it('never returns duplicate IDs or identical duplicate question content within a drawn set', () => {
    const pool: Question[] = [
      makeQ('q1', 'Math', 'What is 1 + 1?'),
      makeQ('q1-dup-id', 'Math', 'What is 1 + 1?'), // identical content under another ID!
      makeQ('q1-dup-punct', 'Math', 'What is 1 + 1？'), // identical after normalization!
      ...Array.from({ length: 25 }, (_, i) => makeQ(`q-${i + 2}`, 'Math')),
    ];

    for (let trial = 0; trial < 20; trial += 1) {
      const picked = samplePracticeQuestions(pool, [], 20);
      expect(picked).toHaveLength(20);
      const idSet = new Set(picked.map((q) => q.id));
      const contentSet = new Set(picked.map((q) => questionContentKey(q)));
      expect(idSet.size).toBe(20);
      expect(contentSet.size).toBe(20);
    }
  });

  it('produces genuinely non-deterministic orderings across consecutive draws', () => {
    const pool = Array.from({ length: 50 }, (_, i) => makeQ(`q-${i}`, 'Econ'));
    const signatures = new Set<string>();
    for (let i = 0; i < 8; i += 1) {
      const picked = samplePracticeQuestions(pool, [], 20);
      signatures.add(picked.map((q) => q.id).join(','));
    }
    expect(signatures.size).toBeGreaterThanOrEqual(7);
  });

  it('gently boosts frequently missed questions without overwhelming the pool or front-loading them', () => {
    expect(computeQuestionWeight(undefined)).toBe(1);
    expect(computeQuestionWeight({ total: 4, wrong: 0, lastTs: 100, lastWrong: false })).toBe(1);
    const chronicW = computeQuestionWeight({ total: 4, wrong: 4, lastTs: 200, lastWrong: true });
    expect(chronicW).toBeGreaterThan(1.5);
    expect(chronicW).toBeLessThanOrEqual(2.25);

    const pool = Array.from({ length: 60 }, (_, i) => makeQ(`q-${i}`, 'Trade'));
    const history: HistoryEntry[] = [];
    // Mark first 5 questions as frequently missed
    for (let i = 0; i < 5; i += 1) {
      history.push(
        { rid: `r-${i}-1`, id: `q-${i}`, r: false, t: 1000 + i },
        { rid: `r-${i}-2`, id: `q-${i}`, r: false, t: 2000 + i },
        { rid: `r-${i}-3`, id: `q-${i}`, r: false, t: 3000 + i },
      );
    }

    let missedHits = 0;
    let normalHits = 0;
    let missedPosSum = 0;
    const trials = 600;
    for (let t = 0; t < trials; t += 1) {
      const picked = samplePracticeQuestions(pool, history, 20);
      picked.forEach((q, idx) => {
        const num = parseInt(q.id.slice(2), 10);
        if (num < 5) {
          missedHits += 1;
          missedPosSum += idx;
        } else {
          normalHits += 1;
        }
      });
    }

    const missedRate = missedHits / (5 * trials);
    const normalRate = normalHits / (55 * trials);
    // Boosted noticeably (>1.25x) but gently (<2.5x)
    expect(missedRate).toBeGreaterThan(normalRate * 1.25);
    expect(missedRate).toBeLessThan(normalRate * 2.5);

    // Average index should sit near the middle (9.5 ± 1.5), confirming no front-loading
    const avgPos = missedPosSum / missedHits;
    expect(avgPos).toBeGreaterThan(7.5);
    expect(avgPos).toBeLessThan(11.5);
  });
});
