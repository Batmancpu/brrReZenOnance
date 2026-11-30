import type { Config } from '../config.js';
import type { QobuzProvider, QobuzStream, QobuzTrack, Quality } from '../types.js';
import { upstreamRequest, jsonResponse } from './request.js';
import { isPublicHttpsUrl } from '../normalize.js';

type RecordValue = Record<string, unknown>;

export class MonochromeProvider implements QobuzProvider {
  constructor(private readonly config: Config) {}

  async search(query: string, _quality: Quality, _atmos: string): Promise<QobuzTrack[]> {
    const body = await this.request('/search/tracks', { q: query, limit: '10' });
    const items = isRecord(body) && Array.isArray(body.tracks) ? body.tracks : [];
    return items.filter(isRecord).map(toTrack).filter((track): track is QobuzTrack => track !== null);
  }

  async getStream(trackId: string, _quality: Quality, _atmos: string): Promise<QobuzStream | null> {
    const cleanId = trackId.includes(':') ? trackId.slice(trackId.lastIndexOf(':') + 1) : trackId;
    if (!/^[A-Za-z0-9_-]+$/.test(cleanId)) return null;
    const streamUrl = new URL(`/track/${encodeURIComponent(cleanId)}`, this.baseUrl()).toString();

    // Probe before returning, preserving 429 so racing can trip its circuit.
    if (!isPublicHttpsUrl(streamUrl)) return null;
    await upstreamRequest(this, this.config, streamUrl, { method: 'HEAD' }, async () => undefined);

    return {
      url: streamUrl,
      format: 'flac', quality: 'LOSSLESS', manifest: 'none', encrypted: false,
    };
  }

  private baseUrl(): string { return this.config.monochromeBaseUrl ?? 'https://tracks.monochrome.st'; }

  private async request(path: string, params: Record<string, string>): Promise<unknown> {
    const url = new URL(path, this.baseUrl());
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return upstreamRequest(this, this.config, url, { headers: { accept: 'application/json' } }, jsonResponse);
  }
}


function toTrack(raw: RecordValue): QobuzTrack | null {
  const id = raw.id ?? raw.trackId;
  const title = raw.title;
  if ((typeof id !== 'number' && typeof id !== 'string') || typeof title !== 'string' || !title.trim()) return null;
  const artists = Array.isArray(raw.artistNames) ? raw.artistNames.filter((v): v is string => typeof v === 'string') : [];
  const duration = typeof raw.duration === 'number' ? Math.round(raw.duration / 1000) : undefined;
  return {
    upstreamId: String(id), title: title.trim(), artist: artists.join(', ') || undefined,
    artworkURL: typeof raw.artwork === 'string' ? raw.artwork : undefined,
    duration, format: 'flac', audioQuality: 'LOSSLESS',
  };
}

function isRecord(value: unknown): value is RecordValue { return typeof value === 'object' && value !== null; }
