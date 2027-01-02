import 'fake-indexeddb/auto';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LAB_SETTINGS, type HistoryEntry, type LabHistoryEntry, type Question } from '@qs/shared';
import { deleteUserDb } from '../src/db';
import { SyncEngine } from '../src/sync/engine';
import { deleteLabDb } from '../src/lab/db';
import { LabSyncEngine } from '../src/lab/syncEngine';
import { labSyncApi, syncApi } from '../src/lib/api';
import { getUnreferencedMedia, parseMediaSegments } from '../src/lib/text';
import { sanitizeSvgForRaster } from '../src/lib/mediaUpload';
import { questionContentKey, samplePracticeQuestions } from '../src/lib/sampler';
import { readPaperAttemptHistory } from '../src/lib/englishUtils';
import { CustomSelect, computeSelectPopoverPosition } from '../src/components/ui/CustomSelect';
import { Button } from '../src/components/ui/Button';
import { QuizToolsMenu } from '../src/components/ui/QuizToolsMenu';
import { Modal } from '../src/components/ui/Modal';
import { useBi } from '../src/i18n/useBi';
import { EnglishView, matchClozeBlankOffsets } from '../src/features/english/EnglishView';
import { mapOrigLettersToDisplay } from '../src/lab/LabQuizView';
import type { LiveStudySnapshot } from '../src/sync/hooks';

beforeAll(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

describe('Full deep audit web regressions', () => {
  const containers: HTMLElement[] = [];

  afterEach(async () => {
    while (containers.length) {
      containers.pop()?.remove();
    }
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  function mount(node: React.ReactElement) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    containers.push(container);
    const root = createRoot(container);
    act(() => {
      root.render(node);
    });
    return {
      container,
      rerender: (next: React.ReactElement) => {
        act(() => {
          root.render(next);
        });
      },
      unmount: () => {
        act(() => {
          root.unmount();
        });
      },
    };
  }

  it('F-01: renders per-question A/B/C/D options for Kaoyan cloze without word bank and lets user answer', async () => {
    const kaoyanPaper = {
      id: 'kaoyan1-2025',
      title: '2025 Kaoyan English I',
      sections: {
        secA: {
          label: 'Section I Use of English (完形填空)',
          passage: 'People often wonder __1__ language shapes thought __2__ everyday life.',
        },
      },
      questions: [
        { no: 1, sec: 'secA', q: '1', o: ['A. how', 'B. what', 'C. which', 'D. whom'] },
        { no: 2, sec: 'secA', q: '2', o: ['A. at', 'B. in', 'C. on', 'D. by'] },
      ],
    };

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/english/keys.json')) {
        return new Response(JSON.stringify({ 'kaoyan1-2025': { '1': 'A', '2': 'B' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/english/index-cet4.json') || url.endsWith('/english/index-cet6.json')) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/english/index-kaoyan.json')) {
        return new Response(
          JSON.stringify([
            {
              id: 'kaoyan1-2025',
              title: '2025 Kaoyan English I',
              file: 'kaoyan1-2025.json',
              qCount: 2,
              hasKey: true,
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/english/kaoyan1-2025.json')) {
        return new Response(JSON.stringify(kaoyanPaper), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });

    const emptyData: LiveStudySnapshot = {
      loading: false,
      questions: [],
      trashQuestions: [],
      history: [],
      flagsMap: new Map(),
      englishProgressMap: new Map(),
      bankName: '',
      lastPracticeTime: null,
    };

    const { unmount } = mount(<EnglishView data={emptyData} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Switch category tab to Kaoyan
    const kaoyanTab = Array.from(document.querySelectorAll('button')).find((b) =>
      /考研|Graduate/i.test(b.textContent || ''),
    );
    expect(kaoyanTab).toBeDefined();
    await act(async () => {
      kaoyanTab!.click();
      await Promise.resolve();
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 10));
    });

    // Open the paper card via its primary action button ("开始" / "Open")
    const paperBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      /^(开始|Open|继续|Resume|查看|Review)$/.test((b.textContent || '').trim()),
    );
    expect(document.body.textContent).toContain('2025 Kaoyan English I');
    expect(paperBtn).toBeDefined();
    await act(async () => {
      paperBtn!.click();
      await Promise.resolve();
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 10));
    });

    const choicesBox = document.querySelector('[data-testid="eng-cloze-choices"]');
    expect(choicesBox).not.toBeNull();
    const optA = document.querySelector('[data-testid="eng-cloze-opt-A"]') as HTMLButtonElement | null;
    const optB = document.querySelector('[data-testid="eng-cloze-opt-B"]') as HTMLButtonElement | null;
    expect(optA).not.toBeNull();
    expect(optB).not.toBeNull();
    expect(optA!.textContent).toContain('how');

    await act(async () => {
      optA!.click();
    });

    // Auto-advanced to Q2 and now shows Q2's options ('in' on B)
    const optBAfter = document.querySelector('[data-testid="eng-cloze-opt-B"]');
    expect(optBAfter?.textContent).toContain('in');
    expect(fetchMock).toHaveBeenCalled();
    unmount();
  });

  it('F-01b: matchClozeBlankOffsets matches underscore-adjacent blanks such as (29_______', () => {
    const passage = 'A rare condition (29_______ many researchers around the world in 2017.';
    const hits = matchClozeBlankOffsets(passage, [29]);
    expect(hits.has(29)).toBe(true);
    const range = hits.get(29)!;
    expect(passage.slice(range.start, range.end)).toContain('29');
  });

  it('F-03: SyncEngine caps cumulative append_history entries per push at <= 5000', async () => {
    const uid = 'audit-sync-cap-user';
    await deleteUserDb(uid);
    const engine = new SyncEngine(uid);
    try {
      const makeChunk = (prefix: string, n: number): HistoryEntry[] =>
        Array.from({ length: n }, (_, i) => ({
          rid: `${prefix}-${i}`,
          id: 'q1',
          r: true,
          t: 1_700_000_000_000 + i,
        }));

      for (let b = 0; b < 6; b += 1) {
        await engine.appendHistory(makeChunk(`b${b}`, 1000));
      }

      const pushedEntryCounts: number[] = [];
      vi.spyOn(syncApi, 'push').mockImplementation(async (mutations) => {
        const count = mutations.reduce(
          (acc, m) => acc + (m.op === 'append_history' ? m.entries.length : 0),
          0,
        );
        pushedEntryCounts.push(count);
        return {
          ok: true,
          cursor: pushedEntryCounts.length,
          version: 1,
          results: mutations.map((m) => ({ opId: m.opId, op: m.op, status: 'applied' as const })),
        };
      });
      vi.spyOn(syncApi, 'pull').mockResolvedValue({
        ok: true,
        cursor: 2,
        version: 1,
        historyResetRequired: false,
        meta: { bankName: null, lastPracticeTime: null },
        questions: [],
        history: [],
        flags: [],
        englishProgress: [],
      });

      const ok = await engine.syncNow({ quiet: true });
      expect(ok).toBe(true);
      expect(pushedEntryCounts).toEqual([5000, 1000]);
    } finally {
      engine.destroy();
      await deleteUserDb(uid);
    }
  });

  it('F-03, F-04 & F-06: LabSyncEngine caps push history <= 5000, rebinds dependsOnOpId on oversized split, and coalesces updateSettings', async () => {
    const uid = 'audit-lab-sync-user';
    await deleteLabDb(uid);
    const engine = new LabSyncEngine(uid);
    try {
      // F-06: Coalescing updateSettings keeps only one pending settings op in outbox
      await engine.updateSettings({ ...DEFAULT_LAB_SETTINGS, desiredRetention: 0.85 });
      await engine.updateSettings({ ...DEFAULT_LAB_SETTINGS, desiredRetention: 0.92 });
      const settingsOps = (await engine.db.outbox.toArray()).filter(
        (o) => o.mutation.op === 'lab_update_settings',
      );
      expect(settingsOps.length).toBe(1);
      if (settingsOps[0].mutation.op === 'lab_update_settings') {
        expect(settingsOps[0].mutation.settings.desiredRetention).toBe(0.92);
      }

      // F-04: Oversized lab_append_history (>2000) rebinds dependent lab_update_history.dependsOnOpId
      const bigEntries: LabHistoryEntry[] = Array.from({ length: 2200 }, (_, i) => ({
        rid: `ovr-${i}`,
        id: 'q1',
        r: true,
        t: 1_700_000_000_000 + i,
      }));
      const targetEntry = bigEntries[1500];
      await engine.db.outbox.add({
        opId: 'legacy-oversized-op',
        op: 'lab_append_history',
        mutation: {
          opId: 'legacy-oversized-op',
          op: 'lab_append_history',
          entries: bigEntries,
        },
        createdAt: 1,
      });
      await engine.db.outbox.add({
        opId: 'dep-update-op',
        op: 'lab_update_history',
        mutation: {
          opId: 'dep-update-op',
          op: 'lab_update_history',
          rid: targetEntry.rid,
          conf: 1,
          questionId: targetEntry.id,
          answeredAt: targetEntry.t,
          dependsOnOpId: 'legacy-oversized-op',
        },
        createdAt: 2,
      });

      const seenMutations: Array<{ opId: string; op: string; dependsOnOpId?: string; entries?: LabHistoryEntry[] }> = [];
      vi.spyOn(labSyncApi, 'push').mockImplementation(async (mutations) => {
        const entrySum = mutations.reduce(
          (acc, m) => acc + (m.op === 'lab_append_history' ? m.entries.length : 0),
          0,
        );
        expect(entrySum).toBeLessThanOrEqual(5000);
        for (const m of mutations) {
          seenMutations.push(m as (typeof seenMutations)[number]);
        }
        return {
          ok: true,
          cursor: 1,
          version: 1,
          results: mutations.map((m) => ({ opId: m.opId, op: m.op, status: 'applied' as const })),
        };
      });
      vi.spyOn(labSyncApi, 'pull').mockResolvedValue({
        ok: true,
        cursor: 1,
        bankCursor: 1,
        version: 1,
        historyResetRequired: false,
        meta: { bankName: null, lastPracticeTime: null },
        settings: { ...DEFAULT_LAB_SETTINGS, desiredRetention: 0.92 },
        questions: [],
        history: [],
        flags: [],
      });

      const ok = await engine.syncNow({ quiet: true });
      expect(ok).toBe(true);
      const upd = seenMutations.find((m) => m.opId === 'dep-update-op');
      expect(upd?.dependsOnOpId).toBeDefined();
      expect(upd?.dependsOnOpId).not.toBe('legacy-oversized-op');
      const ownerChunk = seenMutations.find((m) => m.opId === upd?.dependsOnOpId);
      expect(ownerChunk?.entries?.some((e) => e.rid === targetEntry.rid)).toBe(true);
    } finally {
      engine.destroy();
      await deleteLabDb(uid);
    }
  });

  it('F-13: media placeholder regex handles math interval [0, 1) next to [图1] without swallowing or leaking explanation media', () => {
    const media = [
      { key: '图1', type: 'img' as const, src: '/media/u/aaaaaaaaaaaaaaaa/11111111111111111111111111111111.png' },
      { key: '图2', type: 'img' as const, src: '/media/u/aaaaaaaaaaaaaaaa/22222222222222222222222222222222.png' },
    ];
    const segs = parseMediaSegments('当 x ∈ [0, 1) 时，如图所示 [图1]。', media);
    expect(segs.some((s) => s.kind === 'img' && s.key === '图1')).toBe(true);

    const unref = getUnreferencedMedia({
      q: '当 x ∈ [0, 1) 时，如图所示 [图1]',
      o: ['A', 'B'],
      a: 'A',
      d: '解析见 [0, 1) 处的 [图2]',
      media,
    });
    expect(unref).toEqual([]);
  });

  it('SVG sanitizer preserves aspect ratio for single-dimension viewBox and strips unsafe root attrs', () => {
    const raw =
      '<svg width="400" viewBox="0 0 800 400" onload="alert(1)" href="https://evil.test" style="background:url(https://evil.test)"><rect width="100" height="100"/></svg>';
    const clean = sanitizeSvgForRaster(raw);
    expect(clean).not.toBeNull();
    expect(clean!.width).toBe(400);
    expect(clean!.height).toBe(200);
    expect(clean!.svg).not.toContain('onload');
    expect(clean!.svg).not.toContain('evil.test');
  });

  it('sampler distinguishes questions with different media or passage', () => {
    const q1: Question = {
      id: 'q1',
      type: 'mcq',
      q: '如图，答案是？',
      o: ['1', '2'],
      a: 'A',
      sub: 'S',
      chap: 'C',
      d: '',
      media: [{ key: '图1', type: 'img', src: '/media/u/aaaaaaaaaaaaaaaa/11111111111111111111111111111111.png' }],
    };
    const q2: Question = {
      ...q1,
      id: 'q2',
      media: [{ key: '图1', type: 'img', src: '/media/u/aaaaaaaaaaaaaaaa/22222222222222222222222222222222.png' }],
    };
    expect(questionContentKey(q1)).not.toBe(questionContentKey(q2));
    const sampled = samplePracticeQuestions([q1, q2], [], 2);
    expect(sampled.length).toBe(2);
  });

  it('CustomSelect upward popover anchors bottom to layoutVh when visualViewport is shrunk', () => {
    const pos = computeSelectPopoverPosition({
      rect: { left: 20, right: 220, top: 410, bottom: 446, width: 200 },
      vw: 390,
      vh: 460,
      layoutVh: 844,
      optionCount: 8,
      groupCount: 0,
      fullWidth: true,
      align: 'left',
      measuredMenuW: 200,
    });
    expect(pos.placement).toBe('top');
    expect(pos.bottom).toBe(844 - 410 + 6);
  });

  it('readPaperAttemptHistory ignores retryWrongOnly results', () => {
    localStorage.clear();
    const list = readPaperAttemptHistory(
      'cet4-test-retry',
      { correct: 2, total: 2, ts: 123456, retryWrongOnly: true },
      'u1',
    );
    expect(list).toEqual([]);
  });

  it('useBi returns a referentially stable callback across re-renders', () => {
    const refs: Array<(zh: string, en: string) => string> = [];
    const Probe: React.FC<{ tick: number }> = ({ tick }) => {
      const { bi } = useBi();
      refs.push(bi);
      return <span>{tick}</span>;
    };
    const { rerender, unmount } = mount(<Probe tick={1} />);
    rerender(<Probe tick={2} />);
    expect(refs.length).toBe(2);
    expect(refs[0]).toBe(refs[1]);
    unmount();
  });

  it('Modal portals to document.body and preserves .lab-theme ancestor class', () => {
    const { unmount } = mount(
      <div className="lab-theme">
        <div style={{ transform: 'translateY(10px)' }}>
          <Modal open onClose={() => undefined} title="Lab Dialog">
            <p>Inside portal</p>
          </Modal>
        </div>
      </div>,
    );
    const dialog = document.body.querySelector('[role="dialog"][aria-modal="true"]');
    expect(dialog).not.toBeNull();
    const portalBackdrop = dialog?.parentElement;
    expect(portalBackdrop?.parentElement).toBe(document.body);
    expect(portalBackdrop?.className).toContain('lab-theme');
    unmount();
  });

  it('F-02: mapOrigLettersToDisplay translates original answer letters to shuffled display slots', () => {
    // optionOrder [2, 0, 3, 1] => A shows orig C(2), B shows orig A(0), C shows orig D(3), D shows orig B(1)
    expect(mapOrigLettersToDisplay('A', [2, 0, 3, 1])).toBe('B');
    expect(mapOrigLettersToDisplay('AC', [2, 0, 3, 1])).toBe('AB');
    expect(mapOrigLettersToDisplay('B', [2, 0, 3, 1])).toBe('D');
  });

  it('Button icon sizes use p-0 without px-3 collision so icons never collapse', () => {
    const { container, unmount } = mount(
      <div>
        <Button size="icon" aria-label="back">
          <svg width="18" height="18" />
        </Button>
        <Button size="icon-sm" aria-label="star">
          <svg width="16" height="16" />
        </Button>
      </div>,
    );
    const buttons = Array.from(container.querySelectorAll('button'));
    expect(buttons[0].className).toContain('p-0');
    expect(buttons[0].className).not.toContain('px-3');
    expect(buttons[0].className).toContain('w-9 h-9');
    expect(buttons[1].className).toContain('p-0');
    expect(buttons[1].className).not.toContain('px-3');
    expect(buttons[1].className).toContain('w-8 h-8');
    unmount();
  });

  it('QuizToolsMenu opens Combo-styled bottom sheet on click and triggers selected action', () => {
    const onStar = vi.fn();
    const onEdit = vi.fn();
    const { unmount } = mount(
      <div className="lab-theme">
        <QuizToolsMenu
          testId="timer-menu-btn"
          sheetTestId="timer-menu-sheet"
          label="00:12"
          title="题目操作"
          ariaLabel="计时与题目菜单"
          items={[
            { key: 'star', label: '收藏本题', icon: <span />, active: true, tone: 'amber', onSelect: onStar },
            { key: 'edit', label: '编辑题目', icon: <span />, onSelect: onEdit },
          ]}
        />
      </div>,
    );
    const trigger = document.querySelector('[data-testid="timer-menu-btn"]') as HTMLButtonElement;
    expect(trigger).not.toBeNull();
    expect(trigger.textContent).toContain('00:12');

    act(() => {
      trigger.click();
    });

    const sheet = document.body.querySelector('[data-testid="timer-menu-sheet"]');
    expect(sheet).not.toBeNull();
    expect(sheet?.parentElement?.className).toContain('lab-theme');

    const editBtn = document.body.querySelector('[data-testid="quiz-tools-item-edit"]') as HTMLButtonElement;
    expect(editBtn).not.toBeNull();
    act(() => {
      editBtn.click();
    });
    expect(onEdit).toHaveBeenCalledTimes(1);
    unmount();
  });
});
