import { requireApiVersion } from 'obsidian';
import type { App } from 'obsidian';
import type { AuthState } from './auth';

/** Auth tokens in the OS keychain through Obsidian's native `app.secretStorage`
 *  (available since app 1.11.4; the app seals the values with the OS keychain
 *  — DPAPI on Windows, Keychain on macOS, libsecret on Linux). The tokens
 *  live outside the vault, so sync, backups and git never carry them.
 *  Older apps and platforms without a keychain expose no usable store, so
 *  `isAvailable()` decides whether the plugin uses the keychain or keeps the
 *  plaintext data.json fallback (the mobile path, warned at bootstrap).
 *
 *  The entry id is scoped per vault: secretStorage is global to the app
 *  install, and a shared id would leak one vault's session into another. */

/** The id prefix; the vault scope is a stable digest of the vault path. */
const ID_PREFIX = 'vinkius-auth';
/** The legacy global id, adopted once per vault when present. */
const LEGACY_ID = 'vinkius-auth';
const PROBE_ID = 'vinkius-probe';
/** The clear convention for stores without deleteSecret: an empty value. */
const EMPTY_VALUE = '';

interface DeletableSecretStore {
  deleteSecret?(id: string): void;
}

export class SecretStorage {
  /** The vault-scoped entry id: 8 chars of prefix digest keep it inside the
   *  API's 64-char lowercase-alphanumeric-dashes limit for any vault path. */
  private readonly id: string;
  /** Confirmed once in the constructor: a write/read/delete round trip on a
   *  probe id. A keychain that exists but cannot seal (no OS credential)
   *  fails the probe, and the caller keeps the data.json fallback. */
  private readonly available: boolean;

  constructor(private readonly app: App, private readonly log: (event: string, detail?: string) => void) {
    this.id = scopedSecretId(app);
    this.available = this.probe();
    if (this.available) this.adoptLegacy();
  }

  /** True when the keychain store exists and works on this device. */
  isAvailable(): boolean {
    return this.available;
  }

  /** Stores the sealed state. `null` deletes it (sign-out). */
  save(state: AuthState | null): void {
    if (!this.available) return;
    try {
      if (state === null) {
        this.remove(this.id);
        return;
      }
      if (requireApiVersion('1.11.4')) this.app.secretStorage.setSecret(this.id, JSON.stringify(state));
    } catch (error) {
      this.log('secret write failed', errorMessage(error));
    }
  }

  /** The stored state, or null when nothing is stored or the blob no
   *  longer opens (keychain rotated): the caller treats that as
   *  signed-out. */
  load(): AuthState | null {
    if (!this.available) return null;
    try {
      const raw = requireApiVersion('1.11.4') ? this.app.secretStorage.getSecret(this.id) : null;
      if (raw === null || raw === EMPTY_VALUE) return null;
      const state = JSON.parse(raw) as unknown;
      if (!isAuthState(state)) {
        this.log('secret envelope invalid', this.id);
        this.remove(this.id);
        return null;
      }
      return state;
    } catch (error) {
      this.log('secret read failed', errorMessage(error));
      this.remove(this.id);
      return null;
    }
  }

  /** Sign-out must leave nothing behind. */
  clear(): void {
    if (!this.available) return;
    this.remove(this.id);
  }

  /** Moves the legacy global entry into this vault's scope, then lets it
   *  go. The global id carries no vault identity, so the vault running
   *  this adopt is the one that receives it. */
  private adoptLegacy(): void {
    try {
      if (requireApiVersion('1.11.4')) {
        const legacy = this.app.secretStorage.getSecret(LEGACY_ID);
        if (legacy === null || legacy === EMPTY_VALUE) return;
        const current = this.app.secretStorage.getSecret(this.id);
        if (current === null || current === EMPTY_VALUE) this.app.secretStorage.setSecret(this.id, legacy);
        this.remove(LEGACY_ID);
      }
    } catch (error) {
      this.log('legacy secret adopt failed', errorMessage(error));
    }
  }

  private remove(id: string): void {
    try {
      if (requireApiVersion('1.11.4')) {
        const store = this.app.secretStorage as DeletableSecretStore;
        if (typeof store.deleteSecret === 'function') store.deleteSecret(id);
        else this.app.secretStorage.setSecret(id, EMPTY_VALUE);
      }
    } catch (error) {
      this.log('secret remove failed', errorMessage(error));
    }
  }

  /** One write/read/delete round trip on a scratch id: confirms the store
   *  exists, seals and opens, and cleans up after itself. */
  private probe(): boolean {
    try {
      if (requireApiVersion('1.11.4')) {
        const store = this.app.secretStorage;
        if (store === undefined || typeof store.setSecret !== 'function' || typeof store.getSecret !== 'function') {
          return false;
        }
        store.setSecret(PROBE_ID, '1');
        const ok = store.getSecret(PROBE_ID) === '1';
        this.remove(PROBE_ID);
        return ok;
      }
      return false;
    } catch (error) {
      this.log('keychain probe failed', errorMessage(error));
      return false;
    }
  }
}

/** The vault-scoped entry id: a stable FNV-1a digest of the vault base path,
 *  deterministic across restarts and identical for every vault copy of the
 *  same device. Two vaults never share a session. */
function scopedSecretId(app: App): string {
  const raw = (app.vault.adapter as { basePath?: string }).basePath ?? app.vault.getName();
  let hash = 0xcbf29ce484222324n;
  for (const byte of new TextEncoder().encode(raw)) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return `${ID_PREFIX}-${hash.toString(16)}`;
}

function isAuthState(value: unknown): value is AuthState {
  if (typeof value !== 'object' || value === null) return false;
  const state = value as AuthState;
  return (
    typeof state.accessToken === 'string' &&
    typeof state.refreshToken === 'string' &&
    typeof state.tokenExpiresAtMs === 'number' &&
    (state.activeOrgId === null || typeof state.activeOrgId === 'string')
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}