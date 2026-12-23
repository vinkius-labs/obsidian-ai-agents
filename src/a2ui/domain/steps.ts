/**
 * THE STEPS RENDERER: a DOM port of the steps primitive — a progress rail
 * whose state (done, active, pending) carries meaning, each step with its
 * label and detail.
 */

import type { StepsBlock } from '../canonical/steps';

export function drawSteps(host: HTMLElement, block: StepsBlock): void {
  const rail = host.createEl('ol', { cls: 'a2ui-steps' });
  for (const step of block.steps) {
    const item = rail.createEl('li', { cls: `a2ui-step is-${step.status}` });
    item.createSpan({
      text: step.status === 'done' ? '✓' : step.status === 'active' ? '●' : '○',
      cls: 'a2ui-step-marker',
    });
    const body = item.createDiv('a2ui-step-body');
    body.createSpan({ text: step.label, cls: 'a2ui-step-label' });
    if (step.detail !== undefined) body.createSpan({ text: step.detail, cls: 'a2ui-step-detail' });
  }
}