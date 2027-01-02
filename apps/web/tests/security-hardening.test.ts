import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import type { Question } from '@qs/shared';
import {
  EXPORT_TOOLBAR_SCRIPT_CSP_HASH,
  buildCsvDocument,
  buildStandaloneHtmlDocument,
  csvCell,
  executeBankExport,
} from '@/lib/exportBank';
import { extractTextFromFile, isSafeZipEntryPath } from '@/lib/parsers';
import { SAFE_IMG_URL_RE, sanitizeTableHTML } from '@/lib/text';
import { sanitizeSvgForRaster } from '@/lib/mediaUpload';

const WEB_ROOT = path.resolve(__dirname, '..');

describe('Frontend security hardening & strict CSP readiness', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('has zero inline <script> blocks in index.html, lab.html, and admin.html (strict script-src self CSP)', () => {
    expect(fs.existsSync(path.join(WEB_ROOT, 'public', 'theme-boot.js'))).toBe(true);
    for (const file of ['index.html', 'lab.html', 'admin.html']) {
      const html = fs.readFileSync(path.join(WEB_ROOT, file), 'utf8');
      expect(html).toContain('<script src="/theme-boot.js"></script>');
      // Every <script> tag must have a src attribute (no inline script bodies)
      const scriptTags = html.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) || [];
      expect(scriptTags.length).toBeGreaterThan(0);
      for (const tag of scriptTags) {
        expect(tag).toMatch(/^<script\b[^>]*\bsrc="/i);
      }
    }
  });

  it('neutralizes CSV formula injection while keeping plain numeric values intact', () => {
    expect(csvCell('=HYPERLINK("https://evil.test","click")')).toBe(
      `"'=HYPERLINK(""https://evil.test"",""click"")"`,
    );
    expect(csvCell('+CMD|/C calc!A0')).toBe("'+CMD|/C calc!A0");
    expect(csvCell('-2+3+cmd|/C calc')).toBe("'-2+3+cmd|/C calc");
    expect(csvCell('@SUM(1+1)')).toBe("'@SUM(1+1)");
    expect(csvCell('\t=1+1')).toBe("'\t=1+1");

    // Plain numeric cells are preserved cleanly
    expect(csvCell('42')).toBe('42');
    expect(csvCell('-3.14')).toBe('-3.14');
    expect(csvCell('+100')).toBe('+100');

    const q: Question = {
      id: 'csv-sec-1',
      type: 'qa',
      sub: '=1+1',
      chap: 'C1',
      q: '@SUM(A1:A2)',
      o: [],
      a: '+cmd|calc',
      d: '',
    };
    const csv = buildCsvDocument([q], {
      format: 'csv',
      answerMode: 'inline',
      includeExplanations: false,
      includePassages: false,
      imageMode: 'none',
      groupBySubjectChapter: false,
      includeExamHeader: false,
      includeStudyMeta: false,
      shuffleQuestions: false,
      shuffleOptions: false,
    });
    expect(csv).toContain("'=1+1");
    expect(csv).toContain("'@SUM(A1:A2)");
    expect(csv).toContain("'+cmd|calc");
  });

  it('embeds exact SHA-256 CSP hash in standalone exported HTML with zero inline onclick attributes', () => {
    const q: Question = {
      id: 'html-sec-1',
      type: 'tf',
      sub: 'Sec',
      chap: 'C1',
      q: 'Check <img src=x onerror=alert(1)>',
      o: [],
      a: 'T',
      d: '<script>alert(1)</script>',
    };
    const html = buildStandaloneHtmlDocument([q], new Map(), {
      format: 'html',
      answerMode: 'inline',
      includeExplanations: true,
      includePassages: false,
      imageMode: 'none',
      groupBySubjectChapter: false,
      includeExamHeader: false,
      includeStudyMeta: false,
      shuffleQuestions: false,
      shuffleOptions: false,
    }, true);

    expect(html).toContain(`script-src '${EXPORT_TOOLBAR_SCRIPT_CSP_HASH}'`);
    expect(html).not.toMatch(/\bonclick=/i);
    expect(html).not.toContain('<script>alert(1)</script>');

    // Verify exact SHA-256 hash matches the sole <script> tag body
    const scriptMatches = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g));
    expect(scriptMatches).toHaveLength(1);
    const actualHash =
      'sha256-' + crypto.createHash('sha256').update(scriptMatches[0][1], 'utf8').digest('base64');
    expect(actualHash).toBe(EXPORT_TOOLBAR_SCRIPT_CSP_HASH);
  });

  it('rejects non-image HTML payloads during export media resolution', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<html><script>alert(1)</script></html>', {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      })),
    );
    const q: Question = {
      id: 'q-spoof',
      type: 'tf',
      sub: 'Sec',
      chap: 'C1',
      q: 'Spoof [图1]',
      o: [],
      a: 'T',
      d: '',
      media: [{ type: 'img', key: '图1', src: 'https://cdn.example.com/spoof.png' }],
    };
    const res = await executeBankExport(
      [q],
      {
        format: 'json',
        answerMode: 'inline',
        includeExplanations: false,
        includePassages: false,
        imageMode: 'include',
        groupBySubjectChapter: false,
        includeExamHeader: false,
        includeStudyMeta: false,
        shuffleQuestions: false,
        shuffleOptions: false,
      },
      { skipDownload: true },
    );
    expect(res.imageCount).toBe(0);
    expect(res.failedImageCount).toBe(1);
  });

  it('hardens SAFE_IMG_URL_RE, sanitizeTableHTML, and sanitizeSvgForRaster against XSS/SSRF/DoS', () => {
    // SAFE_IMG_URL_RE
    expect(SAFE_IMG_URL_RE.test('/media/u/abcdef0123456789/0123456789abcdef0123456789abcdef.png')).toBe(true);
    expect(SAFE_IMG_URL_RE.test('https://cdn.example.com/diagram.png')).toBe(true);
    expect(SAFE_IMG_URL_RE.test('https://localhost/secret.png')).toBe(false);
    expect(SAFE_IMG_URL_RE.test('https://127.0.0.1:8787/api/auth/me')).toBe(false);
    expect(SAFE_IMG_URL_RE.test('https://evil.com/x" onclick="alert(1)')).toBe(false);
    expect(SAFE_IMG_URL_RE.test('javascript:alert(1)')).toBe(false);
    expect(SAFE_IMG_URL_RE.test('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);

    // sanitizeTableHTML
    const dirtyTable =
      '<table><tr><th colspan="99999" rowspan="999" onclick="x()">A<script>alert(1)</script></th><td><table><tr><td>nested</td></tr></table></td></tr></table>';
    const cleanTable = sanitizeTableHTML(dirtyTable);
    expect(cleanTable).toContain('colspan="50"');
    expect(cleanTable).toContain('rowspan="50"');
    expect(cleanTable).not.toContain('onclick');
    expect(cleanTable).not.toContain('<script');
    // Only single outer table remains (nested table flattened to safe text)
    expect((cleanTable.match(/<table/gi) || []).length).toBe(1);

    // sanitizeSvgForRaster
    expect(
      sanitizeSvgForRaster('<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg>&xxe;</svg>'),
    ).toBeNull();
    const evilSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><g id="a"><use href="#b"/></g></defs><script>alert(1)</script><image href="https://evil.test/track.png"/><animate attributeName="href" to="javascript:alert(1)"/><rect width="50" height="50" style="fill:url(https://evil.test/x)"/></svg>';
    const cleanSvg = sanitizeSvgForRaster(evilSvg);
    expect(cleanSvg).not.toBeNull();
    expect(cleanSvg!.svg).not.toContain('<script');
    expect(cleanSvg!.svg).not.toContain('<image');
    expect(cleanSvg!.svg).not.toContain('<animate');
    expect(cleanSvg!.svg).not.toContain('<use');
    expect(cleanSvg!.svg).not.toContain('evil.test');
  });

  it('ignores path-traversal entries in ZIP imports', async () => {
    expect(isSafeZipEntryPath('questions.json')).toBe(true);
    expect(isSafeZipEntryPath('images/fig1.png')).toBe(true);
    expect(isSafeZipEntryPath('../../etc/evil.json')).toBe(false);
    expect(isSafeZipEntryPath('sub/../evil.json')).toBe(false);
    expect(isSafeZipEntryPath('C:\\Windows\\evil.json')).toBe(false);
    expect(isSafeZipEntryPath('bad\0name.json')).toBe(false);

    // Craft a real ZIP binary containing raw "../evil.json" bytes in both local & central directory headers
    const zip = new JSZip();
    zip.file('XX/evil.json', JSON.stringify([{ type: 'tf', q: 'Evil', o: [], a: 'T' }]));
    zip.file(
      'questions.json',
      JSON.stringify([{ type: 'tf', q: 'Safe question', o: [], a: 'T', sub: 'S', chap: 'C' }]),
    );
    const buf = await zip.generateAsync({ type: 'uint8array' });
    // Replace ASCII "XX/evil.json" with "../evil.json" in the raw ZIP headers (same 12-byte length!)
    const from = new TextEncoder().encode('XX/evil.json');
    const to = new TextEncoder().encode('../evil.json');
    for (let i = 0; i <= buf.length - from.length; i++) {
      let match = true;
      for (let j = 0; j < from.length; j++) {
        if (buf[i + j] !== from[j]) {
          match = false;
          break;
        }
      }
      if (match) buf.set(to, i);
    }
    const file = new File([buf as BlobPart], 'safe.zip', { type: 'application/zip' });
    const extracted = await extractTextFromFile(file);
    expect(extracted.kind).toBe('json');
    expect(extracted.text).toContain('Safe question');
    expect(extracted.text).not.toContain('Evil');
  });
});
