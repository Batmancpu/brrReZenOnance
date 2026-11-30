import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

test('Supabase-disabled open fallback and warm serverless handler', async () => {
  process.env.ADDON_SECRET_PATH = '';
  process.env.DISABLE_SUPABASE = 'true';
  process.env.QOBUZ_PROVIDER = 'stub';
  const { app } = await import('../src/server.js');
  const { default: handler } = await import('../api/index.js');
  try {
    assert.equal((await app.inject('/manifest.json')).statusCode, 200);
    assert.equal((await app.inject('/health')).statusCode, 200);
    for (const url of ['/admin', '/u/demo/manifest.json', '/api/auth/google/login']) {
      assert.equal((await app.inject(url)).statusCode, 404);
    }
    const server = createServer((req, res) => { void handler(req, res); });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const results = await Promise.all([1, 2].map(() => fetch(`http://127.0.0.1:${address.port}/health`)));
      for (const result of results) assert.deepEqual(await result.json(), { ok: true });
    } finally { await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve())); }
  } finally { await app.close(); }
});
