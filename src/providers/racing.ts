import type { QobuzProvider, QobuzStream, QobuzTrack, Quality } from '../types.js';
import { streamResponse } from '../normalize.js';
import { sameRecording } from '../searchNormalize.js';
import { currentSignal, inSignal, UpstreamError } from './request.js';

export interface DynamicSource {
  id: string;
  name: string;
  type?: 'built-in' | 'remote-addon';
  baseUrl?: string;
  enabled?: boolean;
  provider: QobuzProvider;
  healthStatus?: string;
  lastLatencyMs?: number;
}

export type Source = DynamicSource | { name: string; provider: QobuzProvider; id?: string; enabled?: boolean; type?: string; baseUrl?: string };

export class RacingProvider implements QobuzProvider {
  private sources: DynamicSource[];
  private readonly circuits = new Map<string, { failures: number; until: number }>();

  constructor(initialSources: Source[]) {
    this.sources = initialSources.map(s => ({
      id: s.id ?? s.name,
      name: s.name,
      type: (s as any).type ?? 'built-in',
      baseUrl: (s as any).baseUrl,
      enabled: s.enabled !== false,
      provider: s.provider,
      healthStatus: (s as any).healthStatus ?? 'operational',
      lastLatencyMs: (s as any).lastLatencyMs,
    }));
  }

  addSource(source: DynamicSource): void {
    const existingIndex = this.sources.findIndex(s => s.id === source.id);
    if (existingIndex >= 0) {
      this.sources[existingIndex] = { ...this.sources[existingIndex], ...source };
    } else {
      this.sources.push(source);
    }
  }

  removeSource(id: string): boolean {
    const initialLen = this.sources.length;
    this.sources = this.sources.filter(s => s.id !== id);
    this.circuits.delete(id);
    return this.sources.length < initialLen;
  }

  setSourceEnabled(id: string, enabled: boolean): boolean {
    const source = this.sources.find(s => s.id === id);
    if (!source) return false;
    source.enabled = enabled;
    return true;
  }

  getSources(): DynamicSource[] {
    return [...this.sources];
  }

  private activeSources(): DynamicSource[] {
    return this.sources.filter(source => source.enabled !== false && (this.circuits.get(source.id)?.until ?? 0) <= Date.now());
  }

  private race<T>(sources: DynamicSource[], operation: (source: DynamicSource) => Promise<T>,
    valid: (result: T) => boolean, empty: T): Promise<T> {
    if (!sources.length) return Promise.resolve(empty);
    const parent = currentSignal();
    const controllers = sources.map(() => new AbortController());
    return new Promise((resolve, reject) => {
      let pending = sources.length;
      let anySuccess = false;
      let lastError: unknown;
      let settled = false;
      const finish = () => {
        if (--pending || settled) return;
        settled = true;
        if (anySuccess) resolve(empty);
        else reject(lastError ?? new UpstreamError(502));
      };
      sources.forEach((source, i) => {
        const controller = controllers[i];
        const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
        void inSignal(signal, () => operation(source)).then(result => {
          if (settled || signal.aborted) return finish();
          this.circuits.delete(source.id);
          anySuccess = true;
          if (valid(result)) {
            settled = true;
            controllers.forEach((loser, j) => { if (j !== i) loser.abort(); });
            resolve(result);
          } else finish();
        }, error => {
          if (!settled && !signal.aborted) {
            lastError = error;
            const old = this.circuits.get(source.id);
            const failures = old && (!old.until || old.until > Date.now()) ? old.failures + 1 : 1;
            const limited = error instanceof UpstreamError && error.status === 429;
            if (error instanceof UpstreamError && error.status >= 400 && error.status < 500 && error.status !== 408 && !limited) {
              this.circuits.delete(source.id);
            } else {
              this.circuits.set(source.id, { failures, until: limited || failures >= 3 ? Date.now() + 60_000 : 0 });
            }
          }
          finish();
        });
      });
    });
  }

  async search(query: string, quality: Quality, atmos: string): Promise<QobuzTrack[]> {
    return this.race(this.activeSources(), async source => {
      const tracks = await source.provider.search(query, quality, atmos);
      return tracks.filter(track => typeof track.title === 'string' && track.title.trim() && typeof track.upstreamId === 'string' && track.upstreamId.trim())
        .map(track => ({
          ...track,
          upstreamId: 'v2:' + JSON.stringify([source.id, track.upstreamId, track.title, track.artist ?? '', track.duration ?? null]),
        }));
    }, tracks => tracks.length > 0, []);
  }

  async getStream(trackId: string, quality: Quality, atmos: string): Promise<QobuzStream | null> {
    let primary: string | undefined;
    let upstreamId = trackId;
    let reference: Pick<QobuzTrack, 'title' | 'artist' | 'duration'> | undefined;
    if (trackId.startsWith('v2:')) {
      try {
        const [source, id, title, artist, duration] = JSON.parse(trackId.slice(3));
        if ([source, id, title, artist].some(value => typeof value !== 'string') || !source || !id || !title) return null;
        primary = source;
        upstreamId = id;
        reference = { title, artist, duration: typeof duration === 'number' ? duration : undefined };
      } catch { return null; }
    } else {
      const separator = trackId.indexOf(':');
      if (separator > 0) {
        primary = trackId.slice(0, separator);
        upstreamId = trackId.slice(separator + 1);
      }
    }
    const sources = this.activeSources();
    const isPrimary = (source: DynamicSource) => source.id === primary || source.name === primary;
    // A legacy signed ID has no metadata to safely map across different catalogs.
    const eligible = primary ? sources.filter(source => isPrimary(source) || reference) : sources;
    return this.race<QobuzStream | null>(eligible, async source => {
      let id = upstreamId;
      if (primary && !isPrimary(source)) {
        if (!reference) return null;
        // Hedge the primary briefly; backups resolve their own catalog's ID.
        await new Promise(resolve => setTimeout(resolve, 150));
        currentSignal()?.throwIfAborted();
        const candidates = await source.provider.search([reference.title, reference.artist].filter(Boolean).join(' '), quality, atmos);
        const candidate = candidates.find(track => sameRecording(reference!, track));
        if (!candidate) return null;
        id = candidate.upstreamId;
      }
      const stream = await source.provider.getStream(id, quality, atmos);
      if (!stream) return null;
      try { return streamResponse(stream, quality); } catch { return null; }
    }, stream => stream !== null, null);
  }

}

export function createRacingProvider(
  qobuzdl: QobuzProvider,
  lastbabe: QobuzProvider,
  monochrome?: QobuzProvider,
  deezer?: QobuzProvider,
  eljohnzc?: QobuzProvider,
  instable?: QobuzProvider,
): RacingProvider {
  const sources: DynamicSource[] = [
    { id: 'lastbabe', name: 'LastBabe Source', provider: lastbabe, enabled: true },
    { id: 'qobuzdl', name: 'Legacy Source', provider: qobuzdl, enabled: true },
  ];
  if (deezer) sources.unshift({ id: 'deezer', name: 'Deezer Fallback', provider: deezer, enabled: true });
  if (monochrome) sources.unshift({ id: 'monochrome', name: 'Monochrome Lossless Core', provider: monochrome, enabled: true });
  if (eljohnzc) sources.unshift({ id: 'eljohnzc', name: 'Lossless Alternate', provider: eljohnzc, enabled: true });
  if (instable) sources.unshift({ id: 'instable', name: 'Arcod Lossless', provider: instable, enabled: true });
  return new RacingProvider(sources);
}
