/* The slice of Obsidian the sidebar view resolves: enough for the class graph
 * it imports (a leaf, menus, modals), nothing more. A test fixture, not the
 * real API. */

/* The fixture vault: the readBinary rejects, which is the path the brand
 * loader is designed for (a failed read resolves null and the pane rides the
 * bare title). Without it, app.vault is undefined and the view crashes on
 * open before any render assertion runs. */
export class App {
  readonly vault = {
    adapter: {
      readBinary(): Promise<never> {
        return Promise.reject(new Error('no vault bytes in the view fixture'));
      },
    },
  };
}

export class ItemView {
  readonly app = new App();
  readonly contentEl: unknown;

  constructor(_leaf: unknown) {
    this.contentEl = (globalThis as unknown as { document: { createElement(tag: string): unknown } }).document.createElement('div');
  }

  addAction(): void {}
}

export class Menu {
  addItem(): void {}
  addSeparator(): void {}
  showAtPosition(): void {}
  showAtMouseEvent(): void {}
}

export class Modal {
  constructor(readonly app: App) {}
  open(): void {}
  close(): void {}
}

export class SuggestModal<T> {
  constructor(readonly app: App) {}
  open(): void {}
  /** The real host picks the highlighted suggestion; the double just records the call. */
  selectActiveSuggestion(_evt: MouseEvent): void {}
}

export class Setting {}
export class Notice {}
export class Plugin {}
export class PluginSettingTab {}
export function requestUrl(): never {
  throw new Error('requestUrl must not ride the view test');
}

/** Modern host: every capability the plugin gates on is present. A fake that
 *  claims otherwise would silently test the degraded path. */
export function requireApiVersion(_minVersion: string): boolean {
  return true;
}
