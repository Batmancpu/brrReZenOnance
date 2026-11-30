export class TtlCache<V> {
  private readonly values = new Map<string, { value: V; expiresAt: number }>();
  private readonly pending = new Map<string, Promise<V>>();
  constructor(private readonly ttlMs: number, private readonly maxEntries = 200) {}
  get(key: string): V | undefined {
    const hit = this.values.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt <= Date.now()) return undefined;
    this.values.delete(key);
    this.values.set(key, hit);
    return hit.value;
  }
  getStale(key: string): V | undefined {
    return this.values.get(key)?.value;
  }
  set(key: string, value: V): void {
    this.values.delete(key);
    if (this.values.size >= this.maxEntries) this.values.delete(this.values.keys().next().value as string);
    this.values.set(key, { value, expiresAt: Date.now() + this.ttlMs });
  }
  async getOrLoad(key: string, load: () => Promise<V>, cacheable: (value: V) => boolean = () => true): Promise<V> {
    const cached = this.get(key);
    if (cached !== undefined) return cached;
    const existing = this.pending.get(key);
    if (existing) return existing;
    const operation = Promise.resolve().then(load).then(value => {
      if (cacheable(value)) this.set(key, value);
      return value;
    });
    if (this.pending.size >= this.maxEntries) return operation;
    this.pending.set(key, operation);
    try { return await operation; }
    finally { this.pending.delete(key); }
  }
}
