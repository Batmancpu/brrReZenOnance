import test from 'node:test';
import assert from 'node:assert/strict';
import { publicId } from '../src/normalize.js';

test('private routes sanitize and deduplicate searches, scrub incoming headers, and resolve signed IDs without search state', async () => {
  process.env.ADDON_SECRET_PATH = 'test-secret';
  process.env.DISABLE_SUPABASE = 'true';
  process.env.QOBUZ_PROVIDER = 'multi';
  process.env.INSTABLE_BASE_URL = 'https://arcod.example';
  process.env.MONOCHROME_BASE_URL = 'https://mono.example';
  process.env.QOBUZ_ID_SECRET = 'integration-secret';
  const originalFetch = globalThis.fetch;
  const raw = 'Payal (From "Glory") | Yo Yo Honey Singh (Official Video)';
  const seen: string[] = [];
  let streams = 0;
  const title = 'Payal';
  const artist = 'Yo Yo Honey Singh';
  const duration = 200;
  globalThis.fetch = (async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('user-agent'), 'ReZenOnance/1.0');
    for (const header of ['x-forwarded-for', 'x-real-ip', 'x-vercel-forwarded-for', 'cf-connecting-ip', 'true-client-ip', 'cookie', 'referer', 'origin']) {
      assert.equal(headers.has(header), false, header);
    }
    if (url.pathname.includes('/search')) {
      const query = url.searchParams.get('q')!;
      seen.push(query);
      if (url.hostname === 'arcod.example') {
        const items = query === raw ? [{ id: '42', title, performer: { name: artist }, duration, maximum_bit_depth: 24 }] : [];
        return new Response(JSON.stringify({ data: { tracks: { items } } }));
      }
      return new Response(JSON.stringify({ tracks: [] }));
    }
    if (url.pathname.includes('/api/player/stream/')) {
      streams++;
      const id = url.pathname.split('/').pop();
      return new Response(JSON.stringify({ url: 'https://cdn.example/' + id + '.flac', mimeType: 'audio/flac', quality: 27 }));
    }
    throw new Error('Unexpected upstream request');
  }) as typeof fetch;
  const { app } = await import('../src/server.js');
  try {
    const headers = { 'x-forwarded-for': '203.0.113.42', 'x-real-ip': '203.0.113.42', 'user-agent': 'brrMusic-client', cookie: 'demo=1', referer: 'https://client.example', origin: 'https://client.example' };
    const path = '/p/test-secret/search?q=' + encodeURIComponent(raw);
    const responses = await Promise.all([app.inject({ url: path, headers }), app.inject({ url: path, headers })]);
    for (const response of responses) {
      assert.equal(response.statusCode, 200);
      assert.equal(response.headers['x-robots-tag'], 'noindex, nofollow');
      assert.equal(response.headers['x-powered-by'], undefined);
      assert.equal(response.headers['set-cookie'], undefined);
      assert.deepEqual(Object.keys(response.json()), ['tracks']);
    }
    assert.equal(seen.filter(q => q === 'Payal - Yo Yo Honey Singh').length, 2);
    assert.equal(seen.filter(q => q === raw).length, 2);
    const [track] = responses[0].json().tracks;
    assert.equal(track.title, title);
    assert.equal(track.artist, artist);
    assert.equal(track.duration, duration);
    const streamPath = '/p/test-secret/stream/' + track.id;
    const results = await Promise.all([app.inject({ url: streamPath, headers }), app.inject({ url: streamPath, headers })]);
    for (const result of results) {
      assert.equal(result.statusCode, 200, result.payload);
      assert.equal(result.headers['cache-control'], 'no-store');
      assert.deepEqual(result.json(), { url: 'https://cdn.example/42.flac', format: 'flac', quality: '27', manifest: 'none', encrypted: false });
    }
    assert.equal(streams, 1);
    // This ID was never returned by this instance's search endpoint.
    const freshId = publicId({ upstreamId: 'v2:' + JSON.stringify(['instable', '99', title, artist, duration]), title }, 'integration-secret');
    const fresh = await app.inject('/p/test-secret/stream/' + freshId);
    assert.equal(fresh.statusCode, 200, fresh.payload);
    assert.equal(fresh.json().url, 'https://cdn.example/99.flac');
    assert.equal(streams, 2);
  } finally {
    await app.close();
    globalThis.fetch = originalFetch;
  }
});
