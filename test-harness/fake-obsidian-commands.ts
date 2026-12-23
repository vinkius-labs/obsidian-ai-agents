export class TFile {
  constructor(public path: string, public basename: string, public extension: string, public name: string) {}
}

export class TFolder {
  constructor(public path: string, public children: unknown[] = []) {}
}

export class Vault {}

export class FileManager {}

/* The toasts a legacy trash path raises. Records so a suite can assert what
 * the user was told, without the real host drawing anything. */
export const notices: string[] = [];
export class Notice {
  constructor(public message: string) {
    notices.push(message);
  }
}

/** The vault path normalizer, kept simple: backslashes fold to forward
 * slashes, and runs collapse. The commands library only builds forward-slash
 * paths, so this is a faithful stand-in. */
export function normalizePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
}

/* The host gate the trash() branch reads. Open by default: a modern host that
 * exposes FileManager.trashFile. A suite that wants the legacy Vault.trash
 * path flips it off and back. */
let gateOpen = true;
export function setHostGate(open: boolean): void {
  gateOpen = open;
}
export function requireApiVersion(_minVersion: string): boolean {
  return gateOpen;
}