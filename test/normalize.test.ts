import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTrack, streamResponse, upstreamIdFromPublicId } from '../src/normalize.js';
import { TtlCache } from '../src/cache.js';

test('normalizes a track to an opaque stable id', () => {
  const track = normalizeTrack({ upstreamId: '123', title: 'Song', artist: 'Artist', artworkURL: 'https://cdn.example/a.jpg' });
  assert.match(track.id, /^qobuz_[A-Za-z0-9_-]+$/);
  assert.equal(track.title, 'Song');
  assert.equal(upstreamIdFromPublicId(track.id), '123');
});

test('signed IDs reject tampering', () => {
  const id = normalizeTrack({ upstreamId: '123', title: 'Song' }).id;
  assert.equal(upstreamIdFromPublicId(`${id.slice(0, -1)}x`), undefined);
});

test('cache exposes stale values for outage fallback', async () => {
  const cache = new TtlCache<string>(1);
  cache.set('key', 'value');
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(cache.get('key'), undefined);
  assert.equal(cache.getStale('key'), 'value');
});

test('drops non-absolute artwork URLs', () => {
  assert.equal(normalizeTrack({ upstreamId: '123', title: 'Song', artworkURL: '/cover.jpg' }).artworkURL, undefined);
});

test('rejects encrypted or non-HTTPS streams', () => {
  assert.throws(() => streamResponse({ url: 'https://cdn.example/a.flac', encrypted: true }, 'LOSSLESS'));
  assert.throws(() => streamResponse({ url: 'http://cdn.example/a.flac' }, 'LOSSLESS'));
});

test('rejects private stream addresses and malformed URLs', () => {
  for (const url of ['https://localhost/a', 'https://127.0.0.1/a', 'https://[::1]/a', 'https://10.1.2.3/a', 'https://172.16.0.1/a', 'https://192.168.1.1/a', 'https://', 'https://2130706433/a', 'https://[::ffff:127.0.0.1]/a']) {
    assert.throws(() => streamResponse({ url }, 'LOSSLESS'), url);
  }
});
test('cache is LRU and coalesces concurrent loads', async () => {
  const cache = new TtlCache<number>(1000, 2);
  let calls = 0;
  const load = async () => { calls++; await new Promise(resolve => setTimeout(resolve, 5)); return 1; };
  assert.deepEqual(await Promise.all([cache.getOrLoad('a', load), cache.getOrLoad('a', load)]), [1, 1]);
  assert.equal(calls, 1);
  cache.set('b', 2);
  assert.equal(cache.get('a'), 1);
  cache.set('c', 3);
  assert.equal(cache.get('b'), undefined);
});
