import test from 'node:test';
import assert from 'node:assert/strict';

test('private manifest and health, bare 404 elsewhere', async () => {
  process.env.ADDON_SECRET_PATH = 'test-secret-123';
  process.env.DISABLE_SUPABASE = 'true';
  process.env.QOBUZ_PROVIDER = 'stub';
  const { app } = await import('../src/server.js');
  try {
    for (const url of ['/', '/manifest.json', '/search', '/stream/abc', '/admin', '/u/demo/manifest.json', '/p/wrong-secret/manifest.json', '/p/%ZZ/manifest.json', '/p//manifest.json', '/unknown', '/api/auth/config', '/tv']) {
      const res = await app.inject(url);
      assert.equal(res.statusCode, 404, url);
      assert.deepEqual(res.json(), { error: 'Not found' });
      assert.equal(res.headers['x-robots-tag'], 'noindex, nofollow');
      assert.equal(res.headers['x-powered-by'], undefined);
      assert.equal(res.headers['set-cookie'], undefined);
    }
    const res = await app.inject('/p/test-secret-123/manifest.json');
    assert.equal(res.statusCode, 200);
    const data = res.json();
    assert.equal(data.id, 'com.brrmusic.rezenonance');
    assert.equal(data.name, 'brrReZenOnance');
    assert.equal(data.allowDownloads, 0);
    assert.equal(data.checkValidLossless, 0);
    assert.notEqual(data.bitchordAuth, true);
    assert.equal((await app.inject('/p/test-secret-123/health')).statusCode, 200);
    assert.equal((await app.inject('/robots.txt')).payload, 'User-agent: *\nDisallow: /');
    const stream = await app.inject('/p/test-secret-123/stream/abc');
    assert.equal(stream.headers['cache-control'], 'no-store');
  } finally { await app.close(); }
});
