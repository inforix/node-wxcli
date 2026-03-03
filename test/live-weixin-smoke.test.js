'use strict';

const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { spawnSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '..');
const cliPath = path.join(repoRoot, 'bin', 'node-wxcli.js');

function runCLI(args, env) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    cwd: repoRoot,
    env: { ...process.env, ...env },
    encoding: 'utf8'
  });
}

test('optional live weixin api smoke (requires env credentials)', async (t) => {
  const appID = process.env.LIVE_WXCLI_APPID || '';
  const appSecret = process.env.LIVE_WXCLI_APPSECRET || '';
  if (!appID || !appSecret) {
    t.skip('LIVE_WXCLI_APPID/LIVE_WXCLI_APPSECRET not set');
    return;
  }

  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'node-wxcli-live-'));
  t.after(async () => {
    await fsp.rm(tempRoot, { recursive: true, force: true });
  });

  const env = {
    NODE_WXCLI_CONFIG_DIR: path.join(tempRoot, 'node-config')
  };

  const setResult = runCLI(['auth', 'set', '--appid', appID, '--appsecret', appSecret], env);
  assert.equal(
    setResult.status,
    0,
    `auth set failed\nstdout:\n${setResult.stdout || ''}\nstderr:\n${setResult.stderr || ''}`
  );

  const baseURL = process.env.LIVE_WXCLI_BASE_URL || '';
  const baseArgs = baseURL ? ['--base-url', baseURL] : [];

  const countResult = runCLI(['--json', ...baseArgs, 'material', 'count'], env);
  assert.equal(
    countResult.status,
    0,
    `material count failed\nstdout:\n${countResult.stdout || ''}\nstderr:\n${countResult.stderr || ''}`
  );
  const counts = JSON.parse(countResult.stdout);
  assert.ok(typeof counts === 'object' && counts !== null, 'material count should return a JSON object');

  const draftResult = runCLI(['--json', ...baseArgs, 'draft', 'list', '--offset', '0', '--count', '1', '--no-content', '1'], env);
  assert.equal(
    draftResult.status,
    0,
    `draft list failed\nstdout:\n${draftResult.stdout || ''}\nstderr:\n${draftResult.stderr || ''}`
  );
  const drafts = JSON.parse(draftResult.stdout);
  assert.ok(typeof drafts === 'object' && drafts !== null, 'draft list should return a JSON object');
});
