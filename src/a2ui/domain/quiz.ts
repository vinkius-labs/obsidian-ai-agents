/**
 * THE QUIZ RENDERER: a DOM port of the quiz primitive. Mirrors
 * the Vinkius web app: one question
 * at a time, options pick and hold their choice, prev/next, "See result"
 * enabled once every question is answered, a verdict judged by the score
 * against the declared verdicts, per-question commentary on the result page,
 * retake, and suggestion chips that ask the agent.
 */

import type { QuizBlock } from '../canonical/quiz';
import { suggestions } from './suggestions';
import type { DomainContext } from './types';

/** The verdict a score reads as: floors of (1 - ratio) into the verdict list. */
function verdictFor(verdicts: string[], correct: number, total: number): string {
  if (verdicts.length === 0) return '';
  const ratio = total > 0 ? correct / total : 0;
  const index = Math.min(verdicts.length - 1, Math.floor((1 - ratio) * verdicts.length));
  return verdicts[index] ?? '';
}

export function drawQuiz(host: HTMLElement, block: QuizBlock, ctx: DomainContext): void {
  const questions = block.questions;
  const total = questions.length;
  const answers: (number | null)[] = questions.map(() => null);
  const verdicts = block.verdicts ?? [];
  let current = 0;
  let finished = false;

  const score = (): number => answers.reduce<number>(
    (correct, answer, index) => {
      const question = questions[index];
      return question !== undefined && answer !== null && answer === question.answer ? correct + 1 : correct;
    },
    0,
  );

  const root = host.createDiv('a2ui-quiz');
  const draw = (): void => {
    root.setText('');
    const answeredCount = answers.filter((answer) => answer !== null).length;
    const onResults = finished || (total > 0 && answeredCount === total);

    const header = root.createDiv('a2ui-panel-header');
    header.createSpan({ text: block.title === '' ? 'Quiz' : block.title, cls: 'a2ui-panel-title' });
    header.createSpan({
      text: onResults ? `Score: ${score()}/${total}` : `${current + 1} of ${total}`,
      cls: 'a2ui-panel-meta',
    });

    const rail = root.createDiv('a2ui-progress-rail');
    rail.createDiv('a2ui-progress-fill').style.width = `${total > 0 ? ((onResults ? total : current) / total) * 100 : 0}%`;

    const body = root.createDiv('a2ui-panel-body');
    if (onResults) {
      drawResults(body, questions, answers, verdicts, score(), total);
    } else {
      const question = questions[current];
      if (question !== undefined) {
        drawQuestion(body, question, answers, current, (index) => {
          answers[current] = index;
          draw();
        });
      }
    }

    const footer = root.createDiv('a2ui-panel-footer');
    if (onResults) {
      const retakeButton = footer.createEl('button', { text: 'Retake', cls: 'a2ui-panel-nav' });
      retakeButton.addEventListener('click', () => {
        for (let i = 0; i < answers.length; i++) answers[i] = null;
        current = 0;
        finished = false;
        draw();
      });
      suggestions(footer, block.suggestions ?? [], ctx);
    } else {
      const previous = footer.createEl('button', { text: 'Previous question', cls: 'a2ui-panel-nav' });
      previous.disabled = current === 0;
      previous.addEventListener('click', () => {
        current = Math.max(0, current - 1);
        draw();
      });
      const isLast = current === total - 1;
      const next = footer.createEl('button', { text: 'Next question', cls: 'a2ui-panel-nav' });
      next.disabled = isLast;
      next.addEventListener('click', () => {
        current = Math.min(total - 1, current + 1);
        draw();
      });
      if (isLast) {
        const finish = footer.createEl('button', { text: 'See result', cls: 'a2ui-panel-primary' });
        finish.disabled = answeredCount < total;
        finish.addEventListener('click', () => {
          finished = true;
          draw();
        });
      }
      if (answeredCount < total) {
        root.createDiv({
          text: `Answer every question to see your result (${answeredCount}/${total} answered)`,
          cls: 'a2ui-quiz-hint',
        });
      }
    }
  };

  draw();
}

function drawQuestion(body: HTMLElement, question: QuizBlock['questions'][number], answers: (number | null)[], current: number, onChoose: (index: number) => void): void {
  body.createDiv({ text: question.prompt, cls: 'a2ui-quiz-prompt' });
  const options = body.createDiv('a2ui-quiz-options');
  question.options.forEach((option, index) => {
    const selected = answers[current] === index;
    const button = options.createEl('button', {
      cls: `a2ui-quiz-option${selected ? ' is-selected' : ''}`,
      attr: { 'aria-pressed': String(selected) },
    });
    button.createSpan({ text: selected ? '✓' : '○', cls: 'a2ui-quiz-option-mark' });
    button.createSpan({ text: option, cls: 'a2ui-quiz-option-text' });
    button.addEventListener('click', () => onChoose(index));
  });
}

function drawResults(body: HTMLElement, questions: QuizBlock['questions'], answers: (number | null)[], verdicts: string[], correct: number, total: number): void {
  const verdict = verdictFor(verdicts, correct, total);
  if (verdict !== '') body.createDiv({ text: verdict, cls: 'a2ui-quiz-verdict' });
  const list = body.createEl('ol', { cls: 'a2ui-quiz-results' });
  questions.forEach((question, index) => {
    const chosen = answers[index] ?? null;
    const isCorrect = chosen !== null && chosen === question.answer;
    const item = list.createEl('li', {
      cls: `a2ui-quiz-result ${chosen === null ? 'is-skipped' : isCorrect ? 'is-correct' : 'is-incorrect'}`,
    });
    item.createDiv({
      text: `${chosen === null ? '✕' : isCorrect ? '✓' : '✕'} ${question.prompt}`,
      cls: 'a2ui-quiz-result-prompt',
    });
    const answer = question.options[question.answer];
    if (answer === undefined) return;
    const line = item.createDiv({ text: `Correct answer: ${answer}`, cls: 'a2ui-quiz-result-answer' });
    if (chosen !== null && !isCorrect && chosen !== null) {
      line.setText(`Correct answer: ${answer} · You answered: ${question.options[chosen] ?? ''}`);
    }
    if (chosen !== null && !isCorrect) {
      const feedback = question.commentary?.[chosen];
      if (feedback !== undefined && feedback !== '') item.createDiv({ text: feedback, cls: 'a2ui-quiz-result-feedback' });
    }
  });
}