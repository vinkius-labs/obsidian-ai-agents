import { Modal } from 'obsidian';
import type { AuthManager, DeviceFlowInitiation, DevicePollResult } from '../auth';
import type { App } from 'obsidian';
import { openExternal } from '../external';

export class LoginModal extends Modal {
  private timer: number | null = null;
  private statusEl: HTMLElement | null = null;
  private codeEl: HTMLElement | null = null;
  private pendingInitiation: DeviceFlowInitiation | null = null;

  constructor(app: App, private readonly auth: AuthManager, private readonly onApproved: () => void) {
    super(app);
  }

  async onOpen(): Promise<void> {
    const { contentEl: root } = this;
    root.empty();
    root.addClass('vinkius-login');

    const heading = root.createEl('h2');
    heading.setText('Sign in to Vinkius');
    heading.addClass('vinkius-login-heading');

    const intro = root.createEl('p');
    intro.setText('Approve the code below on the Vinkius page to connect this vault.');

    this.codeEl = root.createEl('div', { cls: 'vinkius-login-code' });
    this.statusEl = root.createEl('p', { cls: 'vinkius-login-status', text: 'Requesting a code…' });

    const actions = root.createDiv('vinkius-login-actions');
    const retry = actions.createEl('button', { text: 'Use a new code' });
    retry.addEventListener('click', () => void this.restart());
    const open = actions.createEl('button', { text: 'Open Vinkius', cls: 'mod-cta' });
    open.addEventListener('click', () => void this.openApprovalPage());

    await this.begin();
  }

  onClose(): void {
    this.clearTimer();
    this.contentEl.empty();
  }

  private async begin(): Promise<void> {
    this.clearTimer();
    this.setCode('Loading…');
    try {
      const initiation = await this.auth.initiateDeviceFlow();
      this.setCode(initiation.user_code);
      this.setStatus('Waiting for approval in your browser.');
      this.pendingInitiation = initiation;
      this.schedulePoll(initiation.device_code, Math.max(initiation.interval, 2) * 1000);
    } catch {
      this.setStatus('Could not reach Vinkius. Check your connection, then try again.');
    }
  }

  private restart(): void {
    void this.begin();
  }

  private openApprovalPage(): void {
    const url = this.pendingInitiation?.verification_uri_complete;
    if (url !== undefined && url !== '') openExternal(url);
  }

  private setCode(code: string): void {
    if (this.codeEl !== null) this.codeEl.setText(code);
  }

  private setStatus(text: string): void {
    if (this.statusEl !== null) this.statusEl.setText(text);
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private schedulePoll(deviceCode: string, delayMs: number): void {
    this.timer = window.setTimeout(() => void this.poll(deviceCode), delayMs);
  }

  private async poll(deviceCode: string): Promise<void> {
    try {
      const result = await this.auth.pollDeviceCode(deviceCode);
      this.handleResult(deviceCode, result);
    } catch {
      this.schedulePoll(deviceCode, 5_000);
    }
  }

  private handleResult(deviceCode: string, result: DevicePollResult): void {
    switch (result.status) {
      case 'pending':
        this.schedulePoll(deviceCode, result.intervalMs);
        break;
      case 'slow-down':
        this.schedulePoll(deviceCode, result.intervalMs);
        break;
      case 'approved':
        this.onApproved();
        this.close();
        break;
      case 'expired':
        this.setStatus('The code expired. Use a new code to continue.');
        break;
      case 'denied':
        this.setStatus('The request was cancelled or already used. Use a new code.');
        break;
      case 'unknown':
        this.schedulePoll(deviceCode, 5_000);
        break;
    }
  }
}