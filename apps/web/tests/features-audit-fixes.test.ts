import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { matchClozeBlankOffsets } from '@/features/english/EnglishView';
import {
  clearSelectionState,
  createEmptySelectionState,
  pruneNonExistentSelection,
  toggleItemSelection,
  undoSelectionState,
} from '@/lib/librarySelection';
import { parseLooseJson, parsePlainTextQuestions } from '@/lib/parsers';
import { parseMediaSegments } from '@/lib/text';

describe('web-features audit fixes', () => {
  describe('matchClozeBlankOffsets', () => {
    it('skips prose numbers colliding with cloze blank numbers', () => {
      const passage = [
        'People live within 30 minutes of a park and 28 of 32% to 35% improved.',
        'This was a 29 study. Research may be 30 , with 31 benefits.',
        'They include better 32 functioning and 33 sleep for 34 children or 35 ,',
        'even when about 35 percent disagree.',
      ].join(' ');
      const nos = [28, 29, 30, 31, 32, 33, 34, 35];
      const matches = matchClozeBlankOffsets(passage, nos);

      expect(matches.size).toBe(nos.length);
      let prevStart = -1;
      for (const no of nos) {
        const hit = matches.get(no);
        expect(hit, `blank ${no} missing`).toBeDefined();
        expect(hit!.start).toBeGreaterThan(prevStart);
        prevStart = hit!.start;
      }

      expect(passage.slice(matches.get(30)!.start - 8, matches.get(30)!.end + 2)).toBe(' may be 30 ,');
      expect(passage.slice(matches.get(32)!.start - 7, matches.get(32)!.end + 12)).toBe('better 32 functioning');
      expect(passage.slice(matches.get(35)!.start - 12, matches.get(35)!.end + 2)).toBe('children or 35 ,');
    });

    it('handles explicit blank delimiters, dates, hyphen ranges, and comma-thousands', () => {
      const passage = [
        'On June 11, 2009, around 12,000 to 15,000 trees grew.',
        'Scores were 12-15 points above average.',
        'Some rely -11- on seeds, 12 and others 13 grow, up to 3,000 miles.',
        'It was 14 true and 15 common.',
      ].join(' ');
      const nos = [11, 12, 13, 14, 15];
      const matches = matchClozeBlankOffsets(passage, nos);

      expect(matches.size).toBe(5);
      expect(passage.slice(matches.get(11)!.start - 1, matches.get(11)!.end + 1)).toBe('-11-');
      expect(passage.slice(matches.get(12)!.start - 1, matches.get(12)!.end + 4)).toBe(' 12 and');
      expect(passage.slice(matches.get(15)!.start - 4, matches.get(15)!.end + 7)).toBe('and 15 common');
    });

    it('matches all real English cloze papers monotonically without hijacking % / thousands / ranges', () => {
      const papersDir = path.resolve(process.cwd(), '../../english/papers');
      if (!fs.existsSync(papersDir)) return;
      const files = fs.readdirSync(papersDir).filter((f) => f.endsWith('.json'));
      expect(files.length).toBeGreaterThan(50);

      for (const file of files) {
        const json = JSON.parse(fs.readFileSync(path.join(papersDir, file), 'utf8')) as {
          sections?: Record<string, { label?: string; passage?: string; words?: string[] }>;
          questions?: Array<{ no: number; sec: string }>;
        };
        const secs = json.sections || {};
        const qs = json.questions || [];
        for (const [secKey, sm] of Object.entries(secs)) {
          const rawPassage = sm.passage || '';
          const secQs = qs.filter((q) => q.sec === secKey);
          const hasBank = Array.isArray(sm.words) && sm.words.length > 0;
          const isCloze =
            rawPassage && secQs.length && (hasBank || /选词填空|完形|cloze/i.test(String(sm.label || '')));
          if (!isCloze) continue;

          const nos = secQs.map((q) => q.no).sort((a, b) => a - b);
          const matches = matchClozeBlankOffsets(rawPassage, nos);
          let prevStart = -1;
          for (const no of nos) {
            const hit = matches.get(no);
            if (!hit) continue;
            expect(hit.start, `${file} Q${no} non-monotonic`).toBeGreaterThan(prevStart);
            prevStart = hit.start;
            const after = rawPassage.slice(hit.end, hit.end + 10);
            expect(after, `${file} Q${no} hijacked %`).not.toMatch(/^\s*(?:%|percent\b)/i);
            expect(after, `${file} Q${no} hijacked thousands`).not.toMatch(/^,\d{3}/);
          }
        }
      }
    });
  });

  describe('librarySelection undo pruning', () => {
    it('prunes deleted IDs from history even when selectedIds is empty', () => {
      let st = createEmptySelectionState();
      st = toggleItemSelection(st, 'q1');
      st = toggleItemSelection(st, 'q2');
      st = clearSelectionState(st);
      expect(st.selectedIds.size).toBe(0);
      expect(st.history.length).toBeGreaterThan(0);

      // Delete both q1 and q2 from the pool
      st = pruneNonExistentSelection(st, new Set(['q3']));
      expect(st.selectedIds.size).toBe(0);
      expect(st.history).toHaveLength(0);

      const afterUndo = undoSelectionState(st, new Set(['q3']));
      expect(afterUndo.selectedIds.size).toBe(0);
    });

    it('keeps surviving IDs in history and filters undo against validIds', () => {
      let st = createEmptySelectionState();
      st = toggleItemSelection(st, 'q1');
      st = toggleItemSelection(st, 'q2');
      st = toggleItemSelection(st, 'q3');

      // Suppose q2 is removed from pool
      const validPool = new Set(['q1', 'q3']);
      st = pruneNonExistentSelection(st, validPool);
      expect(Array.from(st.selectedIds).sort()).toEqual(['q1', 'q3']);

      const undone = undoSelectionState(st, validPool);
      expect(undone.selectedIds.has('q2')).toBe(false);
      expect(undone.selectedIds.has('q1')).toBe(true);
    });
  });

  describe('parseMediaSegments rejected media safety', () => {
    it('does not duplicate preceding text when an image URL fails SAFE_IMG_URL_RE', () => {
      const segs = parseMediaSegments('前缀文字 [图1] 中间 [图2] 结尾', [
        { type: 'img', key: '图1', src: 'http://insecure.example.com/a.png', alt: 'bad' },
        { type: 'img', key: '图2', src: 'https://safe.example.com/b.png', alt: 'ok' },
      ]);
      const combinedText = segs
        .filter((s) => s.kind === 'text')
        .map((s) => s.text)
        .join('');
      expect(combinedText.match(/前缀文字/g)?.length).toBe(1);
      expect(combinedText).toContain('[图1]');
      expect(segs.some((s) => s.kind === 'img' && s.key === '图2')).toBe(true);
    });

    it('does not duplicate preceding text when a table item lacks valid html', () => {
      const segs = parseMediaSegments('说明 [表1] 后文', [
        { type: 'table', key: '表1', html: undefined as unknown as string },
      ]);
      expect(segs).toEqual([{ kind: 'text', text: '说明 [表1] 后文' }]);
    });
  });

  describe('tryAutoRepairJson string literal preservation', () => {
    it('strips trailing commas outside strings without mutating string contents', () => {
      const raw = `{
  "desc": "Array sample [1, ] and object {a,}",
  "arr": [1, 2,],
}`;
      const res = parseLooseJson(raw);
      expect(res.autoRepaired).toBe(true);
      expect(res.data).toEqual({
        desc: 'Array sample [1, ] and object {a,}',
        arr: [1, 2],
      });
    });
  });

  describe('parsePlainTextQuestions multi-line stem safety', () => {
    it('does not treat English stem lines starting with "A " as options', () => {
      const text = `
1. Which statement about TCP is correct?
A network protocol provides reliable transport.
A. Connection-oriented
B. Connectionless
答案：A
`;
      const res = parsePlainTextQuestions(text, 'Net', 'Ch1');
      expect(res.questions).toHaveLength(1);
      expect(res.questions[0].type).toBe('mcq');
      expect(res.questions[0].q).toContain('A network protocol provides reliable transport.');
      expect(res.questions[0].o).toEqual(['Connection-oriented', 'Connectionless']);
      expect(res.questions[0].a).toBe('A');
    });

    it('still accepts sequential space-delimited A/B options after a stem line', () => {
      const text = `
1. Transport layer protocol?
A TCP
B UDP
答案：A
`;
      const res = parsePlainTextQuestions(text, 'Net', 'Ch1');
      expect(res.questions).toHaveLength(1);
      expect(res.questions[0].o).toEqual(['TCP', 'UDP']);
      expect(res.questions[0].a).toBe('A');
    });
  });
});
