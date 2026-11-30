import type { Config } from '../config.js';
import type { QobuzProvider, QobuzStream, QobuzTrack, Quality } from '../types.js';
import { upstreamRequest, jsonResponse } from './request.js';

type RecordValue = Record<string, unknown>;

export class RemoteAddonProvider implements QobuzProvider {
  constructor(private readonly config: Config, private readonly configuredBaseUrl?: string) {}

  async search(query: string, quality: Quality, atmos: string): Promise<QobuzTrack[]> {
    const body = await this.request('/search', { q: query, quality, atmos });
    const items = isRecord(body) && Array.isArray(body.tracks) ? body.tracks : Array.isArray(body) ? body : [];
    return items.filter(isRecord).map(toTrack).filter((track): track is QobuzTrack => track !== null);
  }

  async getStream(trackId: string, quality: Quality, atmos: string): Promise<QobuzStream | null> {
    const cleanId = trackId.includes(':') ? trackId.slice(trackId.lastIndexOf(':') + 1) : trackId;
    if (!/^[A-Za-z0-9_-]+$/.test(cleanId)) return null;
    const body = await this.request(`/stream/${encodeURIComponent(cleanId)}`, { quality, atmos });
    if (!isRecord(body) || typeof body.url !== 'string' || !/^https:\/\//i.test(body.url)) return null;
    return {
      url: body.url,
      format: typeof body.format === 'string' ? body.format : (body.manifest === 'dash' ? 'dash' : undefined),
      quality: typeof body.quality === 'string' ? body.quality : quality,
      codec: typeof body.codec === 'string' ? body.codec : (body.format === 'flac' ? 'flac' : undefined),
      container: typeof body.container === 'string' ? body.container : undefined,
      manifest: body.manifest === 'hls' || body.manifest === 'dash' ? body.manifest : 'none',
      encrypted: body.encrypted === true,
      sampleRate: typeof body.sampleRate === 'number' ? body.sampleRate : undefined,
      bitDepth: typeof body.bitDepth === 'number' ? body.bitDepth : undefined,
      bitrate: typeof body.bitrate === 'number' ? body.bitrate : undefined,
    };
  }

  private async request(path: string, params: Record<string, string>): Promise<unknown> {
    const base = this.configuredBaseUrl ?? this.config.deezerBaseUrl ?? 'https://dzr.tabs-vs-spaces.wtf';
    const url = new URL(path.replace(/^\/+/, ''), base.endsWith('/') ? base : `${base}/`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return upstreamRequest(this, this.config, url, { headers: { accept: 'application/json' } }, jsonResponse);
  }
}

function toTrack(raw: RecordValue): QobuzTrack | null {
  const id = raw.id ?? raw.upstreamId ?? raw.trackId;
  const title = raw.title;
  if ((typeof id !== 'number' && typeof id !== 'string') || typeof title !== 'string' || !title.trim()) return null;
  const artist = typeof raw.artist === 'string' ? raw.artist : isRecord(raw.artist) && typeof raw.artist.name === 'string' ? raw.artist.name : undefined;
  const album = typeof raw.album === 'string' ? raw.album : isRecord(raw.album) && typeof raw.album.title === 'string' ? raw.album.title : undefined;
  const format = typeof raw.format === 'string' ? raw.format : undefined;
  const audioQuality = typeof raw.audioQuality === 'string' ? raw.audioQuality : typeof raw.quality === 'string' ? raw.quality : undefined;
  return {
    upstreamId: String(id),
    title: title.trim(),
    artist,
    album,
    duration: typeof raw.duration === 'number' ? raw.duration : undefined,
    artworkURL: typeof raw.artworkURL === 'string' ? raw.artworkURL : typeof raw.artwork === 'string' ? raw.artwork : undefined,
    format,
    audioQuality,
  };
}


function isRecord(value: unknown): value is RecordValue { return typeof value === 'object' && value !== null; }
