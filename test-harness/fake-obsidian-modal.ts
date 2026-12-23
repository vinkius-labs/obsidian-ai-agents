/* The test Double of Obsidian's Modal used by the key-guide render smoke. It
 * hands the modal a plain DOM element (the dom-shim's) so the suite can call the
 * real modal code and inspect what it renders. Keeping it a standalone module
 * keeps the esbuild `obsidian` alias light. */
export class Modal {
  app: unknown;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  contentEl: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  modalEl: any;

  constructor(app: unknown) {
    this.app = app;
    this.contentEl = document.createElement('div');
    this.modalEl = document.createElement('div');
  }

  open(): void {
    this.onOpen();
  }

  close(): void {
    this.onClose();
  }

  onOpen(): void {}

  onClose(): void {}
}

/** Modern host: every capability the plugin gates on is present. A fake that
 *  claims otherwise would silently test the degraded path. */
export function requireApiVersion(_minVersion: string): boolean {
  return true;
}
