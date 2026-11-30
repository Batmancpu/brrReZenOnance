import type { QobuzTrack } from './types.js';

const labels = /\b(?:t-series|zee music company|sony music india|tips official|saregama|speed records|desi music factory)\b|\b(?:records|recordings|music company|music india|entertainment|official|label|studios|productions|music label|films|company|music)\s*$/i;
const noise = /[\[(]\s*(?:official(?: music)? (?:video|audio)|lyrical(?: video)?|full (?:video|song|audio)|visualizer|audio|video song|4k|hd)\s*[\])]/gi;

export function sanitizeSearchQuery(rawQuery: string): string {
  const text = rawQuery.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
    .replace(/[\[(]\s*from\s+(["'])(.*?)\1\s*[\])]/gi, ' ')
    .replace(/\s*-\s*from\s+(["'])(.*?)\1/gi, ' ')
    .replace(noise, ' ')
    .replace(/\b(?:feat(?:uring)?|ft)\.?\s+/gi, ', ')
    .replace(/\s*,\s*,+/g, ', ');
  const [title, ...tails] = text.split('|').map(part => part.trim());
  // The first non-label pipe clause is often the artist, not a label.
  const artists = tails.filter(part => part && !labels.test(part));
  return [title, artists[0]].filter(Boolean).join(' - ').replace(/\s+/g, ' ').trim();
}

export function fallbackSearchQuery(raw: string, sanitized: string): string | undefined {
  const parts = sanitized.split(/\s+-\s+/);
  if (parts.length >= 2) {
    const artists = parts[parts.length - 1].split(/\s*(?:,|&)\s*/).filter(Boolean);
    if (artists.length > 1) return parts.slice(0, -1).join(' - ') + ' ' + artists[0];
  }
  // Flat YouTube queries often omit the title/artist delimiter. Try one
  // simplified version only after the original search has returned no tracks.
  if (parts.length === 1) {
    const artists = sanitized.split(/\s*,\s*|\s+&\s+/);
    const primary = artists[0].trim();
    if (artists.length > 1 && primary && (sanitized.includes(',') || primary.split(/\s+/).length > 1)) return primary;
  }
  return raw.trim() !== sanitized ? raw.trim() : undefined;
}

const unwanted = ['slowed', 'reverb', '8d', 'lofi', 'karaoke', 'instrumental', 'sped up', 'nightcore', 'remix', 'mashup', 'cover', 'live', 'unplugged'];
export const normalizedText = (value: string): string => value.normalize('NFKC').toLowerCase()
  .replace(/\blo[\s-]+fi\b/g, 'lofi')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const phrase = (text: string, value: string): boolean => (' ' + text + ' ').includes(' ' + value + ' ');
const tokens = (text: string): string[] => normalizedText(text).split(' ').filter(Boolean);
const overlap = (a: string[], b: string[]): number => a.length ? a.filter(word => b.includes(word)).length / a.length : 0;

export function rankSearchResults<T extends Pick<QobuzTrack, 'title' | 'artist' | 'format' | 'audioQuality'>>(
  query: string, results: readonly T[], originalQuery = query,
): T[] {
  const clean = normalizedText(sanitizeSearchQuery(query));
  const raw = normalizedText(originalQuery);
  const queryTokens = tokens(clean);
  const score = (track: T): number => {
    const title = normalizedText(track.title);
    const artist = normalizedText(track.artist ?? '');
    let value = (title && phrase(clean, title) ? 100 : 0)
      + 40 * overlap(tokens(title), queryTokens)
      + (artist && phrase(clean, artist) ? 45 : 0)
      + 35 * overlap(tokens(artist), queryTokens)
      + 20 * overlap(queryTokens, tokens(title + ' ' + artist));
    if (track.format?.toLowerCase() === 'flac' || track.audioQuality?.toUpperCase() === 'LOSSLESS') value += 12;
    for (const term of unwanted) if (phrase(title, term) && !phrase(raw, term)) value -= 200;
    return value;
  };
  return [...results].sort((a, b) => score(b) - score(a));
}

export function sameRecording(reference: Pick<QobuzTrack, 'title' | 'artist' | 'duration'>, candidate: QobuzTrack): boolean {
  const title = normalizedText(reference.title);
  const artist = normalizedText(reference.artist ?? '');
  return Boolean(title && artist && title === normalizedText(candidate.title)
    && overlap(tokens(artist), tokens(candidate.artist ?? '')) === 1
    && typeof reference.duration === 'number' && Number.isFinite(reference.duration)
    && typeof candidate.duration === 'number' && Number.isFinite(candidate.duration)
    && Math.abs(reference.duration - candidate.duration) <= 2);
}
