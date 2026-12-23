/**
 * THE REFRESH RUNNER: the plugin half of the `refresh(source, args)` function.
 *
 * A recorded result settles the call while the arguments match it (no network).
 * When a control changed them, the recorded read-only capability re-runs on the
 * agents runtime (POST /a2ui/refresh), debounced, cached and never remembered
 * when it fails. Every caller that asks for the same source+args joins the same
 * in-flight promise.
 *
 * CONTRACT SOURCES (evidence):
 * - the Vinkius web app: recorded-first, merged
 *   vs recorded comparison, 300 ms quiet period, 64-entry cache, failures not
 *   remembered.
 * - the Vinkius agents runtime: POST /a2ui/refresh, body
 *   {source: 1..200, args?}, replies {data, args} or {code, message}.
 */

import { refreshArguments, sameJson, type RefreshResult } from './functions';
import { isRecord } from './model';

/** The slice of the client this runner needs: one engine-authenticated call. */
export interface RefreshClient {
  a2uiRefresh(source: string, args?: Readonly<Record<string, unknown>>): Promise<unknown>;
}

export interface RefreshOutcome {
  readonly data?: unknown;
  readonly args?: Readonly<Record<string, unknown>>;
  readonly code?: string;
  readonly error?: string;
}

const DEBOUNCE_MS = 300;

const CACHE_SIZE = 64;

export class RefreshRunner {
  private readonly cache = new Map<string, Promise<RefreshOutcome>>();
  private readonly quietTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /**
   * Keys that failed recently, with how often and when. A failed key waits
   * out an exponential window (300 ms doubling to 3 s) before the runtime is
   * asked again: one rejection must not become a request storm.
   */
  private readonly failures = new Map<string, { count: number; at: number }>();

  constructor(private readonly client: RefreshClient) {}

  /** The value a refresh call resolves to, without a network round when the arguments match. */
  execute(source: string, requestedArgs: unknown, recorded?: RefreshResult | undefined): Promise<RefreshOutcome> {
    const trimmed = source.trim();
    if (trimmed === '') return Promise.resolve({ code: 'source_required', error: 'A refresh needs a source id.' });
    const overrides = isRecord(requestedArgs) ? requestedArgs : {};
    const merged = refreshArguments(recorded?.args ?? {}, overrides);
    if (recorded !== undefined && sameJson(merged, recorded.args)) {
      return Promise.resolve({ data: recorded.data, args: recorded.args });
    }
    const key = cacheKey(trimmed, merged);
    const pending = this.cache.get(key);
    if (pending !== undefined) return pending;
    return this.schedule(key, trimmed, merged);
  }

  /** The key's failure window, or null when the key may ask the runtime again. */
  private cooling(key: string): Promise<RefreshOutcome> | null {
    const failure = this.failures.get(key);
    if (failure === undefined) return null;
    const window = Math.min(DEBOUNCE_MS * 2 ** Math.min(failure.count, 5), 3_000);
    if (Date.now() - failure.at >= window) {
      this.failures.delete(key);
      return null;
    }
    return Promise.resolve({ error: 'The refresh did not run. Try again in a moment.' });
  }

  private schedule(key: string, source: string, args: Record<string, unknown>): Promise<RefreshOutcome> {
    const cooled = this.cooling(key);
    if (cooled !== null) return cooled;
    const existing = this.quietTimers.get(key);
    if (existing !== undefined) clearTimeout(existing);
    const run = new Promise<RefreshOutcome>((resolve) => {
      const timer = setTimeout(() => {
        this.quietTimers.delete(key);
        this.client
          .a2uiRefresh(source, args)
          .then((body) => {
            const outcome = parseOutcome(body);
            if (outcome.error === undefined) {
              this.failures.delete(key);
              this.store(key, run);
            } else {
              this.record(key);
              this.cache.delete(key);
            }
            return outcome;
          })
          .then(
            (outcome: RefreshOutcome) => resolve(outcome),
            (error: unknown) => {
              this.record(key);
              this.cache.delete(key);
              resolve({ error: error instanceof Error ? error.message : 'The refresh did not run.' });
            },
          );
      }, DEBOUNCE_MS);
      this.quietTimers.set(key, timer);
    });
    this.cache.set(key, run);
    return run;
  }

  private record(key: string): void {
    const previous = this.failures.get(key);
    this.failures.set(key, { count: (previous?.count ?? 0) + 1, at: Date.now() });
  }

  private store(key: string, value: Promise<RefreshOutcome>): void {
    if (this.cache.size >= CACHE_SIZE) {
      const oldest = this.cache.keys().next();
      if (!oldest.done) this.cache.delete(oldest.value);
    }
    this.cache.set(key, value);
  }
}

function parseOutcome(body: unknown): RefreshOutcome {
  if (isRecord(body) && 'data' in body) {
    const args = body['args'];
    return { data: body['data'], args: isRecord(args) ? args : undefined };
  }
  return { error: 'The refresh returned no result.' };
}

function cacheKey(source: string, args: Record<string, unknown>): string {
  const entries = Object.entries(args).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return JSON.stringify([source, entries]);
}