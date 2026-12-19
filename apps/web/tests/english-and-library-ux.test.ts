import { describe, expect, it } from 'vitest';
import {
  appendPaperAttemptHistory,
  buildWordUsageMap,
  extractEnglishWordFromTextAtOffset,
  findNextTargetQuestion,
  formatTimerSeconds,
  getWordCandidatesForLookup,
  parseParagraphMarker,
  readPaperAttemptHistory,
  readPaperFlags,
  readPaperHighlights,
  savePaperFlags,
  savePaperHighlights,
} from '../src/lib/englishUtils';
import {
  matchesMasteryFilter,
  parseQuestionMeta,
  type QuestionPerfStat,
} from '../src/lib/libraryUtils';

describe('english past paper UX helpers', () => {
  it('tracks reusable word usage across multiple blanks without blocking', () => {
    const map = buildWordUsageMap({ '26': 'A', '27': 'C', '31': 'A' }, [26, 27, 28, 31]);
    expect(map.get('A')).toEqual([26, 31]);
    expect(map.get('C')).toEqual([27]);
    expect(map.get('B')).toBeUndefined();
  });

  it('auto-advances to the next unanswered blank in section', () => {
    const secNos = [26, 27, 28, 29];
    expect(findNextTargetQuestion(secNos, 26, { '26': 'A' })).toBe(27);
    expect(findNextTargetQuestion(secNos, 26, { '26': 'A', '27': 'B' })).toBe(28);
    // Wraps around when later blanks are filled
    expect(findNextTargetQuestion(secNos, 28, { '27': 'B', '28': 'C', '29': 'D' })).toBe(26);
    // Advances sequentially if all filled
    expect(findNextTargetQuestion(secNos, 27, { '26': 'A', '27': 'B', '28': 'C', '29': 'D' })).toBe(28);
  });

  it('formats timer seconds accurately', () => {
    expect(formatTimerSeconds(0)).toBe('00:00');
    expect(formatTimerSeconds(65)).toBe('01:05');
    expect(formatTimerSeconds(3661)).toBe('1:01:01');
  });

  it('extracts English word cleanly around a tap offset', () => {
    const sentence = 'Children learn about emotions and well-being quickly.';
    expect(extractEnglishWordFromTextAtOffset(sentence, 2)).toBe('Children');
    expect(extractEnglishWordFromTextAtOffset(sentence, 24)).toBe('emotions');
    expect(extractEnglishWordFromTextAtOffset(sentence, 38)).toBe('well-being');
    expect(extractEnglishWordFromTextAtOffset('12345 678', 2)).toBeNull();
  });

  it('generates lemmatized lookup fallback candidates for inflected words', () => {
    expect(getWordCandidatesForLookup('hampered')).toContain('hamper');
    expect(getWordCandidatesForLookup('studies')).toContain('study');
    expect(getWordCandidatesForLookup('running')).toContain('run');
    expect(getWordCandidatesForLookup('quickly')).toContain('quick');
  });

  it('parses Section B paragraph markers in [A], A., and A) formats without false positives', () => {
    expect(parseParagraphMarker('[A] The study shows a clear trend.')).toEqual({
      badgeText: '[A]',
      letter: 'A',
      body: 'The study shows a clear trend.',
    });
    expect(parseParagraphMarker('[O] Final paragraph content.')).toEqual({
      badgeText: '[O]',
      letter: 'O',
      body: 'Final paragraph content.',
    });
    expect(parseParagraphMarker('B. Second paragraph.')).toEqual({
      badgeText: 'B.',
      letter: 'B',
      body: 'Second paragraph.',
    });
    expect(parseParagraphMarker('C) Third paragraph.')).toEqual({
      badgeText: 'C)',
      letter: 'C',
      body: 'Third paragraph.',
    });
    expect(parseParagraphMarker('A regular English sentence starting with A.')).toBeNull();
  });

  it('isolates paper highlights, flags, and attempt history by userId', () => {
    const store = new Map<string, string>();
    const orig = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    });
    try {
      savePaperFlags('cet4-test', [26, 27], 'user-a');
      savePaperFlags('cet4-test', [46], 'user-b');
      expect(readPaperFlags('cet4-test', 'user-a')).toEqual([26, 27]);
      expect(readPaperFlags('cet4-test', 'user-b')).toEqual([46]);

      savePaperHighlights(
        'cet4-test',
        { secA: [{ id: '1', text: 'important', style: 'highlight' }] },
        'user-a',
      );
      expect(readPaperHighlights('cet4-test', 'user-a').secA?.length).toBe(1);
      expect(readPaperHighlights('cet4-test', 'user-b')).toEqual({});

      appendPaperAttemptHistory(
        'cet4-test',
        { ts: 1000, correct: 20, total: 30, answeredCount: 30 },
        null,
        'user-a',
      );
      expect(readPaperAttemptHistory('cet4-test', null, 'user-a').length).toBe(1);
      expect(readPaperAttemptHistory('cet4-test', null, 'user-b').length).toBe(0);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: orig });
    }
  });
});

describe('library metadata parser & mastery filter', () => {
  it('extracts difficulty, topic/knowledge point, and remaining explanation cleanly', () => {
    const parsed1 = parseQuestionMeta('难度：Moderate | 考查点：1.1 E-commerce basics\n详细解析说明');
    expect(parsed1.difficulty).toBe('Moderate');
    expect(parsed1.topic).toBe('1.1 E-commerce basics');
    expect(parsed1.rest).toBe('详细解析说明');

    const parsed2 = parseQuestionMeta('Difficulty: Easy / Learning Objective: Define B2B');
    expect(parsed2.difficulty).toBe('Easy');
    expect(parsed2.topic).toBe('Define B2B');
    expect(parsed2.rest).toBe('');
  });

  it('filters questions accurately by mastery state', () => {
    const neverDone = undefined;
    const wrongOnly: QuestionPerfStat = {
      attempts: 2,
      correct: 0,
      wrong: 2,
      errRate: 100,
      avgSec: 5,
      dueAt: 100,
      lastCorrect: false,
    };
    const rightOnly: QuestionPerfStat = {
      attempts: 1,
      correct: 1,
      wrong: 0,
      errRate: 0,
      avgSec: 4,
      dueAt: 200,
      lastCorrect: true,
    };

    expect(matchesMasteryFilter('unattempted', neverDone)).toBe(true);
    expect(matchesMasteryFilter('unattempted', wrongOnly)).toBe(false);
    expect(matchesMasteryFilter('wrong', wrongOnly)).toBe(true);
    expect(matchesMasteryFilter('wrong', rightOnly)).toBe(false);
    expect(matchesMasteryFilter('correct', rightOnly)).toBe(true);
    expect(matchesMasteryFilter('correct', wrongOnly)).toBe(false);
  });
});
