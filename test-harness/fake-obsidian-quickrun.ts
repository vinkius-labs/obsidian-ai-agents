export class TFile {
  constructor(public path: string, public basename: string, public extension: string, public name: string) {}
}

export class TFolder {
  constructor(public path: string, public children: unknown[] = []) {}
}

export class Vault {}

export function normalizePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
}

/** Must never run in the composition test: startRun throws before any engine
 * request, so this is a tripwire, not a live transport. */
export async function requestUrl(): Promise<never> {
  throw new Error('requestUrl must not fire in the quick-run composition test');
}

/** Modern host: every capability the plugin gates on is present. A fake that
 *  claims otherwise would silently test the degraded path. */
export function requireApiVersion(_minVersion: string): boolean {
  return true;
}
