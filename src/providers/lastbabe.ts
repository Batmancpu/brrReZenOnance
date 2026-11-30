import { createHash } from 'node:crypto';
import type { Config } from '../config.js';
import type { QobuzProvider, QobuzStream, QobuzTrack, Quality } from '../types.js';
import { upstreamRequest, jsonResponse } from './request.js';
import { currentSignal, UpstreamError } from './request.js';

export class LastBabeProvider implements QobuzProvider {
  constructor(private readonly config: Config) {}
  private resolvedBaseUrl?: string;
  private resolvedExpiresAt = 0;

  async search(query: string, _quality: Quality, _atmos: string): Promise<QobuzTrack[]> {
    const body = await this.request('/search', { q: query });
    const tracks = isRecord(body) && Array.isArray(body.tracks) ? body.tracks : [];
    return tracks.filter(isRecord).map(toTrack).filter((track): track is QobuzTrack => track !== null);
  }

  async getStream(trackId: string, quality: Quality, _atmos: string): Promise<QobuzStream | null> {
    const cleanId = trackId.includes(':') ? trackId.slice(trackId.lastIndexOf(':') + 1) : trackId;
    if (!/^[A-Za-z0-9_-]+$/.test(cleanId)) return null;
    const body = await this.request(`/stream/${encodeURIComponent(cleanId)}`, { quality });
    if (!isRecord(body) || typeof body.url !== 'string' || !/^https:\/\//i.test(body.url)) return null;
    return {
      url: body.url,
      format: stringValue(body.format),
      quality: stringValue(body.quality) ?? quality,
      codec: stringValue(body.codec),
      container: stringValue(body.container),
      manifest: body.manifest === 'hls' || body.manifest === 'dash' ? body.manifest : 'none',
      encrypted: body.encrypted === true,
    };
  }

  private async request(path: string, params: Record<string, string>): Promise<unknown> {
    const base = await this.resolveBaseUrl();
    const url = new URL(path.replace(/^\/+/, ''), base.endsWith('/') ? base : `${base}/`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return upstreamRequest(this, this.config, url, { headers: { accept: 'application/json' } }, jsonResponse);
  }

  private async resolveBaseUrl(): Promise<string> {
    const configured = this.config.lastBabeBaseUrl;
    if (!configured) throw new UpstreamError(502, 'LastBabe backend is not configured');
    if (!configured.includes('lastbabe.velixir.run') || /\/e\/[^/]+\/[^/]+/.test(configured)) return configured.replace(/\/$/, '');
    if (this.resolvedBaseUrl && Date.now() < this.resolvedExpiresAt - 60_000) return this.resolvedBaseUrl;
    return this.mintFreshUrl(configured);
  }

  private async mintFreshUrl(landingUrl: string): Promise<string> {
    const root = landingUrl.endsWith('/') ? landingUrl : `${landingUrl}/`;
    const challenge = await upstreamRequest(this, this.config, `${root}challenge`, {}, jsonResponse) as { challenge?: unknown; difficulty?: unknown };
    if (typeof challenge.challenge !== 'string') throw new UpstreamError(502, 'LastBabe challenge was malformed');
    const difficulty = typeof challenge.difficulty === 'number' && challenge.difficulty >= 1 && challenge.difficulty <= 8 ? challenge.difficulty : 4;
    const prefix = '0'.repeat(difficulty);
    let nonce = 0;
    let found: string | undefined;
    while (!found) {
      currentSignal()?.throwIfAborted();
      for (let i = 0; i < 20_000; i += 1) {
        nonce += 1;
        const candidate = String(nonce);
        if (createHash('sha256').update(challenge.challenge + candidate).digest('hex').startsWith(prefix)) { found = candidate; break; }
      }
      if (!found) await new Promise(resolve => setImmediate(resolve));
    }
    const minted = await upstreamRequest(this, this.config, `${root}mint`, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ challenge: challenge.challenge, nonce: found }),
    }, jsonResponse) as { manifestUrl?: unknown; addonUrl?: unknown; expiresAt?: unknown };
    const manifestUrl = typeof minted.manifestUrl === 'string' ? minted.manifestUrl : typeof minted.addonUrl === 'string' ? minted.addonUrl : undefined;
    if (!manifestUrl || !/^https:\/\//i.test(manifestUrl)) throw new UpstreamError(502, 'LastBabe mint response was malformed');
    const base = manifestUrl.replace(/\/manifest\.json$/, '').replace(/\/$/, '');
    this.resolvedBaseUrl = base;
    this.resolvedExpiresAt = typeof minted.expiresAt === 'number' ? minted.expiresAt * 1000 : Date.now() + 48 * 60 * 60 * 1000;
    return base;
  }
}

function toTrack(raw: Record<string, unknown>): QobuzTrack | null {
  const id = raw.trackId ?? raw.id;
  const title = raw.title;
  if ((typeof id !== 'number' && typeof id !== 'string') || typeof title !== 'string' || !title.trim()) return null;
  return {
    upstreamId: String(id),
    title: title.trim(),
    artist: typeof raw.artist === 'string' ? raw.artist : Array.isArray(raw.artists) ? raw.artists.filter((x): x is string => typeof x === 'string').join(', ') : undefined,
    album: typeof raw.album === 'string' ? raw.album : undefined,
    duration: typeof raw.duration === 'number' ? raw.duration : undefined,
    artworkURL: typeof raw.artwork === 'string' ? raw.artwork : typeof raw.artworkURL === 'string' ? raw.artworkURL : undefined,
    format: typeof raw.format === 'string' ? raw.format : undefined,
    audioQuality: typeof raw.audioQuality === 'string' ? raw.audioQuality : undefined,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null; }
function stringValue(value: unknown): string | undefined { return typeof value === 'string' ? value : undefined; }
