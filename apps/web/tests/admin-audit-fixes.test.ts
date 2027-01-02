import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Question } from '@qs/shared';
import {
  computePendingAdminDeletes,
  isAdminSaveSnapshotCurrent,
  parseRawQuestionsJson,
  reconcileAdminSaveResponse,
  stripLegacyQuestionAliases,
  stripLegacyQuestionsAliases,
  validateQuestionListStrict,
  type AdminSaveSnapshot,
  type LoadedBankContext,
} from '../src/admin/bankEditorHelpers';

const WEB_ROOT = path.resolve(__dirname, '..');

describe('Admin audit fixes (bank editor helpers & PWA/Vite hardening)', () => {
  it('strips legacy duplicate alias fields so clearing d: "" in Raw JSON is never resurrected', () => {
    const hydrated = stripLegacyQuestionAliases({
      id: 'q1',
      type: 'mcq' as const,
      sub: 'Math',
      chap: 'C1',
      q: '1+1=?',
      o: ['1', '2'],
      a: 'B',
      d: '',
      stem: 'OLD STEM',
      options: ['old1', 'old2'],
      ans: 'A',
      analysis: 'OLD EXPLANATION TO NOT RESURRECT',
    });

    expect(hydrated).toEqual({
      id: 'q1',
      type: 'mcq',
      sub: 'Math',
      chap: 'C1',
      q: '1+1=?',
      o: ['1', '2'],
      a: 'B',
      d: '',
    });
    expect('stem' in hydrated).toBe(false);
    expect('options' in hydrated).toBe(false);
    expect('ans' in hydrated).toBe(false);
    expect('analysis' in hydrated).toBe(false);

    const parsed = parseRawQuestionsJson(JSON.stringify(stripLegacyQuestionsAliases([hydrated])));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.questions[0].d).toBe('');
    }
  });

  it('keeps non-object entries intact and preserves media/psg/selfCheck when stripping aliases', () => {
    const withMeta = {
      id: 'q2',
      type: 'mcq' as const,
      sub: 'Eng',
      chap: 'Reading',
      q: 'Read [图1]',
      o: ['A', 'B'],
      a: 'A',
      d: 'keep me',
      psg: 'passage text',
      selfCheck: true,
      media: [{ type: 'img' as const, key: '图1', src: 'https://example.com/1.png' }],
      analysis: 'stale alias',
    };
    const cleaned = stripLegacyQuestionAliases(withMeta);
    expect(cleaned.psg).toBe('passage text');
    expect(cleaned.selfCheck).toBe(true);
    expect(cleaned.media).toHaveLength(1);
    expect(cleaned.d).toBe('keep me');
    expect('analysis' in cleaned).toBe(false);
    expect(stripLegacyQuestionAliases(null)).toBeNull();
  });

  it('detects context or draft changes occurring while delete confirm dialog is open', () => {
    const q1: Question = {
      id: 'q1',
      type: 'tf',
      sub: 'S',
      chap: 'C',
      q: 'Q1',
      o: [],
      a: 'T',
      d: '',
    };
    const ctx: LoadedBankContext = {
      userId: 'u1',
      setId: 10,
      version: 3,
      bankName: 'Bank1',
      serverQuestionIds: ['q1', 'q2'],
    };
    const snap: AdminSaveSnapshot = {
      userId: 'u1',
      setId: 10,
      loadSeq: 5,
      draftRev: 7,
      sentQuestions: [q1],
      sentDeleteIds: ['q2'],
    };

    expect(
      isAdminSaveSnapshotCurrent({
        snapshot: snap,
        currentLoadSeq: 5,
        currentSelectedUid: 'u1',
        currentLoadedCtx: ctx,
        currentDraftRev: 7,
      }),
    ).toBe(true);

    // User switched while confirm modal was open
    expect(
      isAdminSaveSnapshotCurrent({
        snapshot: snap,
        currentLoadSeq: 6,
        currentSelectedUid: 'u2',
        currentLoadedCtx: { ...ctx, userId: 'u2', setId: 11 },
        currentDraftRev: 7,
      }),
    ).toBe(false);

    // Draft changed while confirm modal was open
    expect(
      isAdminSaveSnapshotCurrent({
        snapshot: snap,
        currentLoadSeq: 5,
        currentSelectedUid: 'u1',
        currentLoadedCtx: ctx,
        currentDraftRev: 8,
      }),
    ).toBe(false);

    // Pending delete guard & save reconciliation stay aligned across modes
    expect(
      computePendingAdminDeletes({
        mode: 'json',
        serverQuestionIds: ['q1', 'q2'],
        nextQuestions: [q1],
        explicitDeletedIds: [],
      }),
    ).toEqual(['q2']);
    expect(
      reconcileAdminSaveResponse({
        snapshot: snap,
        currentLoadSeq: 5,
        currentSelectedUid: 'u1',
        currentLoadedCtx: ctx,
        currentDraftRev: 7,
        serverVersion: 4,
      }).kind,
    ).toBe('apply_clean');

    const badDup = validateQuestionListStrict([q1, q1]);
    expect(badDup.ok).toBe(false);
  });

  it('hardens vite.config.ts PWA denylist, admin globIgnores, runtimeCaching, and static middleware', () => {
    const cfg = fs.readFileSync(path.join(WEB_ROOT, 'vite.config.ts'), 'utf8');

    // Broadened admin/lab route exclusions (covers /admin, /admin/, /admin.html, /lab, /lab/, /lab.html)
    expect(cfg).toContain('/^\\/admin(?:\\/|\\.html|$)/');
    expect(cfg).toContain('/^\\/lab(?:\\/|\\.html|$)/');

    // Broadened globIgnores covering future admin css/chunks
    expect(cfg).toContain("'**/admin.html'");
    expect(cfg).toContain("'**/assets/admin-*'");

    // Runtime caching for /english/ and /fonts/ using same-origin pathname matching
    expect(cfg).toContain('runtimeCaching:');
    expect(cfg).toContain('StaleWhileRevalidate');
    expect(cfg).toContain('sameOrigin && /^\\/(english|fonts)\\//.test(url.pathname)');

    // Hardened dev/preview static middleware (per-subdirectory + realpathSync containment)
    expect(cfg).toContain('decodeURIComponent(rawUrl)');
    expect(cfg).toContain('res.statusCode = 400');
    expect(cfg).toContain('!resolved.startsWith(allowedDir + path.sep)');
    expect(cfg).toContain('!realFile.startsWith(realAllowedDir + path.sep)');
    expect(cfg).toContain('injectRegister: null');
  });
});
