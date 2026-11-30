import { AsyncLocalStorage } from 'node:async_hooks';
import type { Config } from '../config.js';

export class UpstreamError extends Error {
  constructor(public readonly status: number, message = 'upstream request failed') { super(message); }
}

const signals = new AsyncLocalStorage<AbortSignal>();
export function currentSignal(): AbortSignal | undefined { return signals.getStore(); }

export function inSignal<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
  return signals.run(signal, async () => {
    signal.throwIfAborted();
    let cancel: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      cancel = () => reject(signal.reason ?? new UpstreamError(504));
      signal.addEventListener('abort', cancel, { once: true });
    });
    try { return await Promise.race([operation(), aborted]); }
    finally { if (cancel) signal.removeEventListener('abort', cancel); }
  });
}

export async function withDeadline<T>(ms: number, operation: () => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const outer = currentSignal();
  const signal = outer ? AbortSignal.any([outer, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(new UpstreamError(504, 'request deadline exceeded')), ms);
  try { return await inSignal(signal, operation); }
  finally { clearTimeout(timer); controller.abort(); }
}

interface Circuit { failures: number; until: number }
const circuits = new WeakMap<object, Circuit>();

// Each adapter has independent warm-instance health. Cancellation by a winner is not a failure.
export async function upstreamRequest<T>(
  owner: object, config: Config, url: URL | string, init: RequestInit,
  parse: (response: Response) => Promise<T>,
): Promise<T> {
  const parent = currentSignal();
  const circuit = circuits.get(owner) ?? { failures: 0, until: 0 };
  circuits.set(owner, circuit);
  if (circuit.until > Date.now()) throw new UpstreamError(429, 'provider cooling down');
  if (circuit.until) { circuit.until = 0; circuit.failures = 0; }
  const headers = new Headers(init.headers);
  headers.set('user-agent', 'ReZenOnance/1.0');
  for (const name of ['x-forwarded-for', 'x-real-ip', 'x-vercel-forwarded-for', 'cf-connecting-ip', 'true-client-ip', 'cookie', 'referer', 'origin']) headers.delete(name);
  for (let attempt = 0; ; attempt++) {
    parent?.throwIfAborted();
    const controller = new AbortController();
    const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
    const timer = setTimeout(() => controller.abort(new UpstreamError(504, 'upstream timeout')), config.requestTimeoutMs);
    let retryable = false;
    let failure: UpstreamError;
    try {
      let response: Response;
      try {
        response = await fetch(url, { ...init, headers, signal });
      } catch {
        retryable = true;
        throw new UpstreamError(controller.signal.aborted ? 504 : 502);
      }
      if (!response.ok) {
        retryable = response.status === 408 || response.status >= 500;
        void response.body?.cancel().catch(() => {});
        throw new UpstreamError(response.status);
      }
      let result: T;
      try { result = await parse(response); }
      catch (error) {
        retryable = controller.signal.aborted || error instanceof TypeError;
        throw new UpstreamError(retryable ? 504 : 502, 'invalid upstream response');
      }
      parent?.throwIfAborted();
      circuit.failures = 0;
      return result;
    } catch (error) {
      parent?.throwIfAborted();
      failure = error instanceof UpstreamError ? error : new UpstreamError(502);
      if (failure.status === 429) {
        circuit.until = Date.now() + 60_000;
        circuit.failures = 0;
      } else if (retryable || failure.status >= 500) {
        if (++circuit.failures >= 3) circuit.until = Date.now() + 60_000;
      } else {
        circuit.failures = 0;
      }
    } finally { clearTimeout(timer); }
    if (!retryable || attempt >= config.upstreamRetries || circuit.until > Date.now()) throw failure;
  }
}

export const jsonResponse = (response: Response): Promise<unknown> => response.json();
