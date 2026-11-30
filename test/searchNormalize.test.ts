import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeSearchQuery, fallbackSearchQuery, rankSearchResults } from '../src/searchNormalize.js';

test('removes metadata noise while keeping the artist and legitimate title', () => {
  const raw = 'Payal (From "Glory") | Yo Yo Honey Singh (Official Video)';
  assert.equal(sanitizeSearchQuery(raw), 'Payal - Yo Yo Honey Singh');
  assert.equal(sanitizeSearchQuery('Song [Official Audio] | T-Series'), 'Song');
  assert.equal(sanitizeSearchQuery('You & I (Live)'), 'You & I (Live)');
  assert.equal(fallbackSearchQuery('Song - A, B & C', 'Song - A, B & C'), 'Song A');
  assert.equal(fallbackSearchQuery('Payal Yo Yo Honey Singh & Another Artist', 'Payal Yo Yo Honey Singh & Another Artist'), 'Payal Yo Yo Honey Singh');
  assert.equal(fallbackSearchQuery('You & I', 'You & I'), undefined);
  assert.equal(sanitizeSearchQuery('Song (From "Rock \'n\' Roll")'), 'Song');
  assert.equal(fallbackSearchQuery(raw, sanitizeSearchQuery(raw)), raw);
});
test('penalizes unwanted versions but honors explicit requests', () => {
  const original = { title: 'Payal', artist: 'Yo Yo Honey Singh', format: 'flac' };
  for (const suffix of ['slowed', 'reverb', 'remix', 'karaoke']) {
    const variant = { ...original, title: 'Payal ' + suffix };
    assert.equal(rankSearchResults('Payal - Yo Yo Honey Singh', [variant, original])[0], original);
    assert.equal(rankSearchResults('Payal ' + suffix + ' - Yo Yo Honey Singh', [original, variant])[0], variant);
  }
});
