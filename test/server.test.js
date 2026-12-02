import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';

test('the loopback server serves the browser assets and excludes project files', async t => {
  const server = spawn(process.execPath, ['serve.js'], {
    cwd: new URL('../', import.meta.url), env: { ...process.env, PORT: '0' }, windowsHide: true,
  });
  const stopped = once(server, 'exit');
  t.after(async () => { server.kill(); await stopped; });
  const [message] = await once(server.stdout, 'data');
  const base = String(message).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(base);

  const page = await fetch(base);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /The Valley/);
  const module = await fetch(base + '/src/main.js?v=1');
  assert.equal(module.status, 200);
  assert.match(module.headers.get('content-type'), /javascript/);
  assert.equal((await fetch(base + '/tools/check-trail.js')).status, 404);
  assert.equal((await fetch(base + '/audit.md')).status, 404);
});
