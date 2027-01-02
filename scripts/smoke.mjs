#!/usr/bin/env node
/**
 * Isolated end-to-end HTTP smoke test against the built API bundle (`apps/api/dist/server.mjs`)
 * and built Web artifacts (`apps/web/dist`). Uses a fresh temporary SQLite DB and ephemeral port,
 * never touching production data or leaving behind files.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API_BUNDLE = path.join(ROOT, 'apps', 'api', 'dist', 'server.mjs');
const WEB_DIST = path.join(ROOT, 'apps', 'web', 'dist');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForServer(baseUrl, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/auth/accounts`);
      if (res.status === 200) return;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Smoke API server did not become ready within ${timeoutMs}ms`);
}

async function reqJson(baseUrl, endpoint, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${endpoint}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

async function main() {
  assert.ok(fs.existsSync(API_BUNDLE), `Missing ${API_BUNDLE} — run npm run build:api first`);
  for (const rel of ['index.html', 'lab.html', 'admin.html', 'sw.js']) {
    assert.ok(
      fs.existsSync(path.join(WEB_DIST, rel)),
      `Missing apps/web/dist/${rel} — run npm run build:web first`,
    );
  }
  const swContent = fs.readFileSync(path.join(WEB_DIST, 'sw.js'), 'utf8');
  assert.ok(!swContent.includes('url:"admin.html"'), 'sw.js must not precache admin.html');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-smoke-'));
  const dbPath = path.join(tmpDir, 'smoke.db');
  const mediaDir = path.join(tmpDir, 'media');
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  const child = spawn(process.execPath, [API_BUNDLE], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DB_PATH: dbPath,
      MEDIA_DIR: mediaDir,
      JWT_SECRET: 'smoke-test-jwt-secret-key-at-least-32-chars',
      NODE_ENV: 'test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderrBuf = '';
  child.stderr.on('data', (d) => {
    stderrBuf += d.toString();
  });

  try {
    await waitForServer(baseUrl);

    // 1. Auth guard on protected endpoints
    const unauthMe = await reqJson(baseUrl, '/api/auth/me');
    assert.equal(unauthMe.status, 401, '/api/auth/me must require auth');

    // 2. Signup + me
    const signup = await reqJson(baseUrl, '/api/auth/signup', {
      method: 'POST',
      body: { username: 'smoke_user', password: 'SmokePassword123' },
    });
    assert.equal(signup.status, 200, `Signup failed: ${signup.text}`);
    const token = signup.json?.token;
    assert.ok(typeof token === 'string' && token.length > 10, 'Signup must return JWT token');

    const me = await reqJson(baseUrl, '/api/auth/me', { token });
    assert.equal(me.status, 200);
    assert.equal(me.json?.user?.username, 'smoke_user');

    // 3. Classic sync push + pull + in-place update_history
    const push1 = await reqJson(baseUrl, '/api/sync/push', {
      method: 'POST',
      token,
      body: {
        mutations: [
          {
            opId: 'smoke-q1',
            op: 'upsert_question',
            question: {
              id: 'sq1',
              type: 'mcq',
              q: '2+2=?',
              o: ['1', '4'],
              a: 'B',
              sub: 'Math',
              chap: 'C1',
              d: '',
            },
          },
          {
            opId: 'smoke-h1',
            op: 'append_history',
            entries: [{ rid: 's-rid-1', id: 'sq1', r: false, t: 1700000000000, d: 1200 }],
          },
          {
            opId: 'smoke-u1',
            op: 'update_history',
            rid: 's-rid-1',
            r: true,
          },
        ],
      },
    });
    assert.equal(push1.status, 200, `Sync push failed: ${push1.text}`);
    assert.deepEqual(
      push1.json?.results?.map((r) => r.status),
      ['applied', 'applied', 'applied'],
    );

    const pull1 = await reqJson(baseUrl, '/api/sync/pull?cursor=0', { token });
    assert.equal(pull1.status, 200);
    assert.equal(pull1.json?.questions?.length, 1);
    assert.equal(pull1.json?.history?.length, 1);
    assert.equal(pull1.json?.history?.[0]?.r, true);

    // 4. Lab sync isolation check
    const labPush = await reqJson(baseUrl, '/api/lab/sync/push', {
      method: 'POST',
      token,
      body: {
        mutations: [
          {
            opId: 'smoke-lab-h1',
            op: 'lab_append_history',
            entries: [{ rid: 'lab-s-1', id: 'sq1', r: true, t: 1700000005000, conf: 3 }],
          },
        ],
      },
    });
    assert.equal(labPush.status, 200);
    const labPull = await reqJson(baseUrl, '/api/lab/sync/pull?cursor=0&bankCursor=0', { token });
    assert.equal(labPull.status, 200);
    assert.equal(labPull.json?.history?.length, 1);

    // 4b. Cross-op rid conflict rejection check
    const conflictPush = await reqJson(baseUrl, '/api/sync/push', {
      method: 'POST',
      token,
      body: {
        mutations: [
          {
            opId: 'smoke-conflict-rid',
            op: 'append_history',
            entries: [{ rid: 's-rid-1', id: 'other-q', r: false, t: 1700009999999 }],
          },
        ],
      },
    });
    assert.equal(conflictPush.status, 200);
    assert.equal(conflictPush.json?.results?.[0]?.status, 'conflict');

    // 5. Cloud backup create + read-back content verification
    const bkPayload = {
      Math: { C1: [{ id: 'sq1', type: 'mcq', q: '2+2=?', o: ['1', '4'], a: 'B' }] },
    };
    const bk = await reqJson(baseUrl, '/api/user-backups', {
      method: 'POST',
      token,
      body: { type: 'bank', payload: bkPayload },
    });
    assert.equal(bk.status, 200);
    assert.ok(typeof bk.json?.id === 'number');
    const bkRead = await reqJson(baseUrl, `/api/user-backups?id=${bk.json.id}`, { token });
    assert.equal(bkRead.status, 200);
    assert.deepEqual(bkRead.json?.payload, bkPayload);

    // 6. Media upload + static serve verification
    const tinyPng = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    ]);
    const fd = new FormData();
    fd.append('file', new Blob([tinyPng], { type: 'image/png' }), 'smoke.png');
    const upRes = await fetch(`${baseUrl}/api/media/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: fd,
    });
    assert.equal(upRes.status, 200, 'Media upload should succeed');
    const upJson = await upRes.json();
    assert.match(upJson.url, /^\/media\/u\/[0-9a-f]{16}\/[0-9a-f]{32}\.png$/);
    const getImg = await fetch(`${baseUrl}${upJson.url}`);
    assert.equal(getImg.status, 200, 'Uploaded media must be readable');
    assert.equal(getImg.headers.get('content-type'), 'image/png');

    console.log('✅ Smoke test passed (API bundle + Web dist + Auth + Sync v2 + Lab + Backup + Media)');
  } catch (err) {
    if (stderrBuf.trim()) {
      console.error('Server stderr:\n' + stderrBuf);
    }
    throw err;
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 200));
    if (!child.killed) child.kill('SIGKILL');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('❌ Smoke test failed:', err);
  process.exit(1);
});
