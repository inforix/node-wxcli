'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { spawn } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '..');
const cliPath = path.join(repoRoot, 'bin', 'node-wxcli.js');

function runCLI(args, env, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliPath, ...args], {
      cwd: repoRoot,
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({
        status: typeof code === 'number' ? code : 1,
        stdout,
        stderr
      });
    });

    if (typeof options.input === 'string') {
      child.stdin.end(options.input);
      return;
    }
    child.stdin.end();
  });
}

function mustSucceed(result, label) {
  assert.equal(
    result.status,
    0,
    `${label} failed (status=${result.status})\nstdout:\n${result.stdout || ''}\nstderr:\n${result.stderr || ''}`
  );
}

function parseJSONOutput(result, label) {
  mustSucceed(result, label);
  try {
    return JSON.parse(result.stdout);
  } catch (err) {
    assert.fail(`${label} did not output valid JSON: ${err.message}\nstdout:\n${result.stdout}`);
  }
}

function normalizeParityPayload(value) {
  if (Array.isArray(value)) {
    return value.map((item) => normalizeParityPayload(item));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (key === 'update_time' && Number(item) === 0) {
        continue;
      }
      out[key] = normalizeParityPayload(item);
    }
    return out;
  }
  return value;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function writeJSON(res, code, payload, headers = {}) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    ...headers
  });
  res.end(`${JSON.stringify(payload)}\n`);
}

test('node native commands keep parity with go core across draft/material matrix', async (t) => {
  const probe = await runCLI(['core', '--help'], {});
  if (probe.status !== 0) {
    t.skip('Go core is unavailable in this environment; skipping parity matrix test');
    return;
  }

  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'node-wxcli-parity-'));
  t.after(async () => {
    await fsp.rm(tempRoot, { recursive: true, force: true });
  });

  const uploadPath = path.join(tempRoot, 'upload.bin');
  await fsp.writeFile(uploadPath, Buffer.from('upload-bytes'));

  const counters = new Map();
  const bump = (key) => {
    const next = (counters.get(key) || 0) + 1;
    counters.set(key, next);
    return next;
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = url.pathname;

    if (pathname === '/cgi-bin/token') {
      writeJSON(res, 200, {
        access_token: 'token-parity',
        expires_in: 7200
      });
      return;
    }

    if (pathname === '/cgi-bin/draft/batchget') {
      const n = bump(pathname);
      if (n % 2 === 1) {
        writeJSON(res, 429, { errcode: 429, errmsg: 'rate limit' }, { 'Retry-After': '0' });
        return;
      }
      writeJSON(res, 200, {
        total_count: 1,
        item_count: 1,
        item: [{ media_id: 'm-draft' }]
      });
      return;
    }

    if (pathname === '/cgi-bin/material/get_materialcount') {
      const n = bump(pathname);
      if (n % 2 === 1) {
        writeJSON(res, 500, { errcode: 500, errmsg: 'upstream error' });
        return;
      }
      writeJSON(res, 200, {
        voice_count: 1,
        video_count: 2,
        image_count: 3,
        news_count: 4
      });
      return;
    }

    if (pathname === '/cgi-bin/draft/add') {
      writeJSON(res, 200, { media_id: 'draft-added' });
      return;
    }
    if (pathname === '/cgi-bin/draft/get') {
      writeJSON(res, 200, {
        news_item: [{ title: 'Draft Title', author: 'Draft Author' }]
      });
      return;
    }
    if (pathname === '/cgi-bin/draft/delete') {
      writeJSON(res, 200, {});
      return;
    }

    if (pathname === '/cgi-bin/material/get_material') {
      const raw = await readBody(req);
      const payload = JSON.parse(raw.toString('utf8'));
      if (payload.media_id === 'news1') {
        writeJSON(res, 200, {
          news_item: [{ title: 'News A', author: 'Author A', url: 'https://example.com/a' }]
        });
        return;
      }
      writeJSON(res, 200, {
        title: 'Video A',
        description: 'desc',
        down_url: 'https://example.com/video'
      });
      return;
    }
    if (pathname === '/cgi-bin/material/batchget_material') {
      writeJSON(res, 200, {
        total_count: 1,
        item_count: 1,
        item: [
          {
            media_id: 'news-media',
            content: {
              news_item: [{ title: 'Material Title' }]
            }
          }
        ]
      });
      return;
    }
    if (pathname === '/cgi-bin/material/del_material') {
      writeJSON(res, 200, {});
      return;
    }
    if (pathname === '/cgi-bin/material/add_material') {
      writeJSON(res, 200, {
        media_id: 'up-media',
        url: 'https://example.com/uploaded'
      });
      return;
    }
    if (pathname === '/cgi-bin/material/add_news') {
      writeJSON(res, 200, {
        media_id: 'news-created'
      });
      return;
    }
    if (pathname === '/cgi-bin/material/update_news') {
      writeJSON(res, 200, {});
      return;
    }

    writeJSON(res, 404, { errcode: 404, errmsg: `unhandled ${pathname}` });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  });

  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseURL = `http://127.0.0.1:${addr.port}`;

  const nodeEnv = {
    NODE_WXCLI_CONFIG_DIR: path.join(tempRoot, 'node-config')
  };
  const goEnv = {
    XDG_CONFIG_HOME: path.join(tempRoot, 'go-config')
  };

  mustSucceed(
    await runCLI(['auth', 'set', '--appid', 'app', '--appsecret', 'secret'], nodeEnv),
    'node auth set'
  );
  mustSucceed(
    await runCLI(['core', 'auth', 'set', '--appid', 'app', '--appsecret', 'secret'], goEnv),
    'core auth set'
  );

  const matrix = [
    ['draft', 'add', '--title', 'T', '--content', '<p>x</p>', '--thumb-media-id', 'tm'],
    ['draft', 'get', 'm-draft'],
    ['draft', 'list', '--offset', '0', '--count', '2', '--no-content', '1'],
    ['draft', 'delete', 'm-draft'],
    ['material', 'get', 'news1'],
    ['material', 'list', '--type', 'news', '--offset', '0', '--count', '2'],
    ['material', 'delete', 'm-material'],
    ['material', 'count'],
    ['material', 'upload', '--type', 'image', '--file', uploadPath],
    ['material', 'add-news', '--title', 'N', '--content', '<p>n</p>', '--thumb-media-id', 'tm'],
    ['material', 'update-news', 'news-media', '--index', '0', '--title', 'N2', '--content', '<p>u</p>', '--thumb-media-id', 'tm']
  ];

  for (const command of matrix) {
    const nodeResult = parseJSONOutput(
      await runCLI(['--json', '--base-url', baseURL, ...command], nodeEnv),
      `node ${command.join(' ')}`
    );
    const coreResult = parseJSONOutput(
      await runCLI(['core', '--json', '--base-url', baseURL, ...command], goEnv),
      `core ${command.join(' ')}`
    );
    assert.deepEqual(
      normalizeParityPayload(nodeResult),
      normalizeParityPayload(coreResult),
      `json parity mismatch for: ${command.join(' ')}`
    );
  }

  assert.ok(
    (counters.get('/cgi-bin/draft/batchget') || 0) >= 4,
    'expected retry path for draft batchget to run for both node/core'
  );
  assert.ok(
    (counters.get('/cgi-bin/material/get_materialcount') || 0) >= 4,
    'expected retry path for material count to run for both node/core'
  );
});
