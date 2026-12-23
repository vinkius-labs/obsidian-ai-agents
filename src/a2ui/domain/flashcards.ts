/**
 * THE FLASHCARDS RENDERER: a DOM port of the flashcards primitive. Mirrors
 * the Vinkius web app: one card
 * at a time, the card flips to its answer, a hint shows before the flip, each
 * answer grades "I knew it" or "Didn't know" and advances, prev/next walk the
 * deck, the result page scores the grade and summarizes the session, retake
 * clears it, and suggestions offer follow-ups once done.
 */

import type { FlashcardsBlock } from '../canonical/flashcards';
import { suggestions } from './suggestions';
import type { DomainContext } from './types';

export function drawFlashcards(host: HTMLElement, block: FlashcardsBlock, ctx: DomainContext): void {
  const cards = block.cards;
  const total = cards.length;
  let index = 0;
  let flipped = false;
  let hintShown = false;
  const marks: (boolean | null)[] = cards.map(() => null);

  const root = host.createDiv('a2ui-flashcards');
  const draw = (): void => {
    root.setText('');
    const answered = marks.filter((mark) => mark !== null).length;
    const knew = marks.filter((mark) => mark === true).length;
    const done = total > 0 && answered === total;

    const header = root.createDiv('a2ui-panel-header');
    header.createSpan({ text: block.title === '' ? 'Flashcards' : block.title, cls: 'a2ui-panel-title' });
    // The rail carries the position; the header names the score once the deck is done.
    if (done) header.createSpan({ text: `Knew ${knew} of ${total}`, cls: 'a2ui-panel-meta' });

    const rail = root.createDiv('a2ui-progress-rail');
    rail.createDiv('a2ui-progress-fill').style.width = `${done ? 100 : total > 0 ? (index / total) * 100 : 0}%`;

    const body = root.createDiv('a2ui-panel-body');
    if (done) {
      drawSummary(body, knew, total);
    } else {
      const card = cards[index];
      if (card === undefined) return;
      drawCard(body, card, flipped, hintShown);
      const actions = body.createDiv('a2ui-flashcards-actions');
      if (!flipped && card.hint !== undefined && !hintShown) {
        const hint = actions.createEl('button', { text: 'Show hint', cls: 'a2ui-flashcards-hint' });
        hint.addEventListener('click', () => {
          hintShown = true;
          draw();
        });
      }
      if (!flipped) {
        const flip = actions.createEl('button', { text: 'Flip card', cls: 'a2ui-panel-primary' });
        flip.addEventListener('click', () => {
          flipped = true;
          hintShown = false;
          draw();
        });
      } else {
        const gradeRow = actions.createDiv('a2ui-flashcards-grade');
        const didnt = gradeRow.createEl('button', { text: 'Didn\'t know', cls: 'a2ui-panel-nav' });
        didnt.addEventListener('click', () => grade(false));
        const knewButton = gradeRow.createEl('button', { text: 'I knew it', cls: 'a2ui-panel-nav' });
        knewButton.addEventListener('click', () => grade(true));
      }
    }

    const footer = root.createDiv('a2ui-panel-footer');
    if (done) {
      const retake = footer.createEl('button', { text: 'Retake', cls: 'a2ui-panel-nav' });
      retake.addEventListener('click', () => {
        for (let i = 0; i < marks.length; i++) marks[i] = null;
        index = 0;
        flipped = false;
        hintShown = false;
        draw();
      });
      suggestions(footer, block.suggestions ?? [], ctx);
    } else {
      const previous = footer.createEl('button', { text: 'Previous card', cls: 'a2ui-panel-nav' });
      previous.disabled = index === 0;
      previous.addEventListener('click', () => goto(index - 1));
      const nextCard = footer.createEl('button', { text: 'Next card', cls: 'a2ui-panel-nav' });
      nextCard.disabled = index >= total - 1;
      nextCard.addEventListener('click', () => goto(index + 1));
    }
  };

  const grade = (knewIt: boolean): void => {
    marks[index] = knewIt;
    if (index < total - 1) index += 1;
    flipped = false;
    hintShown = false;
    draw();
  };

  const goto = (next: number): void => {
    index = Math.max(0, Math.min(total - 1, next));
    flipped = false;
    hintShown = false;
    draw();
  };

  draw();
}

function drawCard(body: HTMLElement, card: FlashcardsBlock['cards'][number], flipped: boolean, hintShown: boolean): void {
  const face = body.createDiv(`a2ui-flashcard-face ${flipped ? 'is-back' : 'is-front'}`);
  face.createDiv({ text: flipped ? 'Answer' : 'Question', cls: 'a2ui-flashcard-face-label' });
  face.createDiv({ text: flipped ? card.back : card.front, cls: 'a2ui-flashcard-face-text' });
  if (flipped && card.explanation !== undefined) {
    face.createDiv({ text: card.explanation, cls: 'a2ui-flashcard-face-explanation' });
  }
  if (!flipped && hintShown && card.hint !== undefined) {
    face.createDiv({ text: card.hint, cls: 'a2ui-flashcard-hint' });
  }
}

function drawSummary(body: HTMLElement, knew: number, total: number): void {
  const ratio = total > 0 ? knew / total : 0;
  const verdict = ratio === 1
    ? 'You knew every card. Flawless.'
    : ratio >= 0.6
      ? `${knew} of ${total}; solid, just a few to review.`
      : `${total - knew} of ${total} to review; go again.`;
  body.createDiv({ text: verdict, cls: 'a2ui-flashcards-verdict' });
  body.createDiv({ text: `${knew} knew · ${total - knew} to review`, cls: 'a2ui-flashcards-count' });
}