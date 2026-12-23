export class TFile {
  constructor(public path: string, public basename: string, public extension: string, public name: string) {}
}

export class TFolder {
  constructor(public path: string, public children: unknown[] = []) {}
}

export class Vault {}

/** The vault path normalizer, kept simple: backslashes fold to forward
 * slashes, and runs collapse. The commands library only builds forward-slash
 * paths, so this is a faithful stand-in. */
export function normalizePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
}

/** Modern host: every capability the plugin gates on is present. A fake that
 *  claims otherwise would silently test the degraded path. */
export function requireApiVersion(_minVersion: string): boolean {
  return true;
}
