/**
 * THE DECISION-TREE RENDERER: a DOM port of the decision-tree primitive.
 * Mirrors the Vinkius web app:
 * one node at a time from `start`, each option walks to its `next` (an id or an
 * outcome), the outcome renders with its tone, restart returns to `start`, and
 * suggestions offer follow-ups once the walk ends.
 */

import type { DecisionTreeBlock, DecisionTreeOutcome } from '../canonical/decision-tree';
import { suggestions } from './suggestions';
import type { DomainContext } from './types';

/** The tone classes of an outcome (mirrors OUTCOME_TONE, on Obsidian tokens). */
const TONE_CLASS: Record<string, string> = {
  default: 'a2ui-tree-outcome is-default',
  accent: 'a2ui-tree-outcome is-accent',
  success: 'a2ui-tree-outcome is-success',
  warning: 'a2ui-tree-outcome is-warning',
  danger: 'a2ui-tree-outcome is-danger',
};

export function drawDecisionTree(host: HTMLElement, block: DecisionTreeBlock, ctx: DomainContext): void {
  let currentId = block.start;

  const root = host.createDiv('a2ui-decision-tree');
  const draw = (): void => {
    root.setText('');
    const node = block.nodes.find((entry) => entry.id === currentId) ?? null;
    const outcome = node === null ? block.outcomes.find((entry) => entry.id === currentId) ?? null : null;

    const header = root.createDiv('a2ui-panel-header');
    header.createSpan({ text: block.title === '' ? 'Decision tree' : block.title, cls: 'a2ui-panel-title' });
    header.createSpan({
      text: outcome !== null ? 'Verdict' : 'In progress',
      cls: 'a2ui-panel-meta',
    });

    const body = root.createDiv('a2ui-panel-body');
    if (outcome !== null) {
      drawOutcome(body, outcome);
    } else if (node !== null) {
      body.createDiv({ text: node.prompt, cls: 'a2ui-tree-prompt' });
      const options = body.createDiv('a2ui-tree-options');
      for (const option of node.options) {
        const button = options.createEl('button', { cls: 'a2ui-tree-option' });
        button.createSpan({ text: option.label, cls: 'a2ui-tree-option-label' });
        button.addEventListener('click', () => {
          currentId = option.next;
          draw();
        });
      }
    }

    const footer = root.createDiv('a2ui-panel-footer');
    const restart = footer.createEl('button', { text: 'Start over', cls: 'a2ui-panel-nav' });
    restart.addEventListener('click', () => {
      currentId = block.start;
      draw();
    });
    if (outcome !== null) suggestions(footer, block.suggestions ?? [], ctx);
  };

  draw();
}

function drawOutcome(body: HTMLElement, outcome: DecisionTreeOutcome): void {
  const box = body.createDiv(TONE_CLASS[outcome.tone ?? 'default'] ?? TONE_CLASS.default ?? '');
  box.createDiv({ text: outcome.title, cls: 'a2ui-tree-outcome-title' });
  if (outcome.detail !== '') box.createDiv({ text: outcome.detail, cls: 'a2ui-tree-outcome-detail' });
}