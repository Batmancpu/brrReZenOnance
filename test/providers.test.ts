import test from 'node:test';
import assert from 'node:assert/strict';
import { RacingProvider } from '../src/providers/racing.js';
import { RemoteAddonProvider } from '../src/providers/remote-addon.js';
import { UpstreamError } from '../src/providers/http.js';
import type { QobuzProvider, QobuzTrack, QobuzStream, Quality } from '../src/types.js';
import { loadConfig } from '../src/config.js';

const config = loadConfig();

test('RacingProvider returns first successful tracks', async () => {
  const slowProvider: QobuzProvider = {
    async search() {
      await new Promise(r => setTimeout(r, 100));
      return [{ upstreamId: 'slow-1', title: 'Slow Song' }];
    },
    async getStream() { return null; },
  };

  const fastProvider: QobuzProvider = {
    async search() {
      return [{ upstreamId: 'fast-1', title: 'Fast Song' }];
    },
    async getStream() { return null; },
  };

  const racing = new RacingProvider([
    { name: 'slow', provider: slowProvider },
    { name: 'fast', provider: fastProvider },
  ]);

  const results = await racing.search('query', 'LOSSLESS', 'auto');
  assert.equal(results.length, 1);
  assert.deepEqual(JSON.parse(results[0].upstreamId.slice(3)), ['fast', 'fast-1', 'Fast Song', '', null]);
  assert.equal(results[0].title, 'Fast Song');
});

test('RacingProvider tolerates failing providers and returns surviving results', async () => {
  const failingProvider: QobuzProvider = {
    async search() { throw new UpstreamError(502, 'Failing source down'); },
    async getStream() { return null; },
  };

  const goodProvider: QobuzProvider = {
    async search() {
      await new Promise(r => setTimeout(r, 20));
      return [{ upstreamId: 'good-1', title: 'Good Song' }];
    },
    async getStream() { return null; },
  };

  const racing = new RacingProvider([
    { name: 'fail', provider: failingProvider },
    { name: 'good', provider: goodProvider },
  ]);

  const results = await racing.search('query', 'LOSSLESS', 'auto');
  assert.equal(results.length, 1);
  assert.deepEqual(JSON.parse(results[0].upstreamId.slice(3)), ['good', 'good-1', 'Good Song', '', null]);
});

test('RacingProvider returns empty list when a provider cleanly finds no tracks', async () => {
  const emptyProvider: QobuzProvider = {
    async search() { return []; },
    async getStream() { return null; },
  };

  const failingProvider: QobuzProvider = {
    async search() {
      await new Promise(r => setTimeout(r, 20));
      throw new UpstreamError(502, 'Outage');
    },
    async getStream() { return null; },
  };

  const racing = new RacingProvider([
    { name: 'empty', provider: emptyProvider },
    { name: 'fail', provider: failingProvider },
  ]);

  const results = await racing.search('unknown-song-xyz', 'LOSSLESS', 'auto');
  assert.deepEqual(results, []);
});

test('RacingProvider routes getStream using source prefix', async () => {
  const providerA: QobuzProvider = {
    async search() { return []; },
    async getStream(id) {
      if (id === 'track-a') return { url: 'https://cdn.example/a.flac', format: 'flac', manifest: 'none' };
      return null;
    },
  };

  const racing = new RacingProvider([
    { name: 'srcA', provider: providerA },
  ]);

  const stream = await racing.getStream('srcA:track-a', 'LOSSLESS', 'auto');
  assert.ok(stream);
  assert.equal(stream.url, 'https://cdn.example/a.flac');
});

test('rate limit trips a per-provider cooldown without retrying', async () => {
  let calls = 0;
  const provider: QobuzProvider = {
    async search() { calls++; throw new UpstreamError(429, 'limited'); },
    async getStream() { return null; },
  };
  const racing = new RacingProvider([{ name: 'limited', provider }]);
  await assert.rejects(racing.search('song', 'LOSSLESS', 'auto'));
  assert.deepEqual(await racing.search('song', 'LOSSLESS', 'auto'), []);
  assert.equal(calls, 1);
});

test('fresh racing instance uses signed metadata to fail over across catalogs', async () => {
  const track = { upstreamId: 'a-1', title: 'Payal', artist: 'Yo Yo Honey Singh', duration: 200 };
  const primary: QobuzProvider = {
    async search() { return [track]; },
    async getStream() { return { url: 'https://127.0.0.1/audio' }; },
  };
  const backup: QobuzProvider = {
    async search() { return [{ ...track, upstreamId: 'b-9' }]; },
    async getStream(id) {
      assert.equal(id, 'b-9');
      return { url: 'https://cdn.example/audio.flac' };
    },
  };
  const first = new RacingProvider([{ name: 'a', provider: primary }]);
  const [found] = await first.search('Payal', 'LOSSLESS', 'auto');
  const { publicId, upstreamIdFromPublicId } = await import('../src/normalize.js');
  const id = publicId(found, 'secret');
  const fresh = new RacingProvider([{ name: 'a', provider: primary }, { name: 'b', provider: backup }]);
  assert.equal((await fresh.getStream(upstreamIdFromPublicId(id, 'secret')!, 'LOSSLESS', 'auto'))?.url, 'https://cdn.example/audio.flac');
});

test('HTTP adapters use neutral headers, do not retry 429, and abort losing fetches', async () => {
  const { HttpQobuzProvider } = await import('../src/providers/http.js');
  const originalFetch = globalThis.fetch;
  const config = { ...loadConfig(), provider: 'http' as const, apiBaseUrl: 'https://provider.example', searchPath: '/search', streamPath: '/stream/{id}', requestTimeoutMs: 100, upstreamRetries: 1 };
  let calls = 0;
  let loserAborted = false;
  try {
    globalThis.fetch = (async (input, init) => {
      calls++;
      const headers = new Headers(init?.headers);
      assert.equal(headers.get('user-agent'), 'ReZenOnance/1.0');
      for (const name of ['x-forwarded-for', 'cookie', 'referer', 'origin']) assert.equal(headers.has(name), false);
      if (String(input).includes('limited.example')) return new Response('', { status: 429 });
      if (String(input).includes('slow.example')) return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => { loserAborted = true; reject(init.signal?.reason); }, { once: true });
      });
      return new Response(JSON.stringify({ tracks: [{ upstreamId: '1', title: 'Song' }] }));
    }) as typeof fetch;
    const limited = new HttpQobuzProvider({ ...config, apiBaseUrl: 'https://limited.example' });
    await assert.rejects(limited.search('x', 'LOSSLESS', 'auto'), { status: 429 });
    await assert.rejects(limited.search('x', 'LOSSLESS', 'auto'), { status: 429 });
    assert.equal(calls, 1);
    const racing = new RacingProvider([
      { name: 'slow', provider: new HttpQobuzProvider({ ...config, apiBaseUrl: 'https://slow.example' }) },
      { name: 'fast', provider: new HttpQobuzProvider(config) },
    ]);
    assert.equal((await racing.search('Song', 'LOSSLESS', 'auto')).length, 1);
    assert.equal(loserAborted, true);
  } finally { globalThis.fetch = originalFetch; }
});

test('per-attempt retry policy, three-failure breaker, and overall deadline', async () => {
  const { HttpQobuzProvider } = await import('../src/providers/http.js');
  const { withDeadline } = await import('../src/providers/request.js');
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const config = { ...loadConfig(), provider: 'http' as const, apiBaseUrl: 'https://provider.example', searchPath: '/search', streamPath: '/stream/{id}', requestTimeoutMs: 1000, upstreamRetries: 1 };
  let status = 400;
  let calls = 0;
  let aborted = false;
  try {
    globalThis.fetch = (async (_input, init) => {
      calls++;
      if (status === 0) return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => { aborted = true; reject(init.signal?.reason); }, { once: true });
      });
      return new Response(status === 200 ? '{"tracks":[]}' : '', { status });
    }) as typeof fetch;
    const provider = new HttpQobuzProvider(config);
    for (const code of [400, 404]) {
      status = code;
      const before = calls;
      await assert.rejects(provider.search('Song', 'LOSSLESS', 'auto'), { status: code });
      assert.equal(calls - before, 1);
    }
    status = 503;
    const before = calls;
    await assert.rejects(provider.search('Song', 'LOSSLESS', 'auto'), { status: 503 });
    assert.equal(calls - before, 2);
    await assert.rejects(provider.search('Song', 'LOSSLESS', 'auto'), { status: 503 });
    assert.equal(calls - before, 3);
    await assert.rejects(provider.search('Song', 'LOSSLESS', 'auto'), { status: 429 });
    assert.equal(calls - before, 3);
    const now = originalNow();
    Date.now = () => now + 61_000;
    status = 200;
    assert.deepEqual(await provider.search('Song', 'LOSSLESS', 'auto'), []);
    Date.now = originalNow;
    status = 0;
    await assert.rejects(withDeadline(25, () => new HttpQobuzProvider(config).search('Song', 'LOSSLESS', 'auto')), { status: 504 });
    assert.equal(aborted, true);
  } finally {
    Date.now = originalNow;
    globalThis.fetch = originalFetch;
  }
});
