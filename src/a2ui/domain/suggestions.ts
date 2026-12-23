/** The suggestion chips a finished block offers: each one asks the agent. */

import type { DomainContext } from './types';

export function suggestions(footer: HTMLElement, chips: string[], ctx: DomainContext): void {
  for (const chip of chips) {
    const button = footer.createEl('button', { cls: 'a2ui-suggestion' });
    button.createSpan({ text: '⟳ ', cls: 'a2ui-suggestion-mark' });
    button.createSpan({ text: chip });
    button.addEventListener('click', () => ctx.ask(chip));
  }
}