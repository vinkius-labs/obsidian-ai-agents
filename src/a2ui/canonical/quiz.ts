/** Ported from the Vinkius web app (logic identical). */

import { asArray, isPlainObject, str, text } from './helpers';

export interface QuizQuestion {
  prompt: string;
  options: string[];
  answer: number;
  commentary?: string[];
}

export interface QuizBlock {
  type: 'quiz';
  title: string;
  questions: QuizQuestion[];
  verdicts?: string[];
  suggestions?: string[];
}

const MAX_QUESTIONS = 20;
const MAX_OPTIONS = 6;
const MAX_OPTION_TEXT = 200;
const MAX_PROMPT = 600;
const MAX_COMMENTARY = 500;
const MAX_VERDICTS = 4;
const MAX_VERDICT_TEXT = 240;
const MAX_SUGGESTIONS = 4;
const MAX_SUGGESTION_TEXT = 120;

function canonicalQuestion(raw: unknown): QuizQuestion | null {
  if (!isPlainObject(raw)) return null;
  const prompt = text(raw.prompt ?? raw.question ?? raw.text, MAX_PROMPT).trim();
  const options = asArray(raw.options ?? raw.choices)
    .map((entry) => text(entry, MAX_OPTION_TEXT).trim())
    .filter((entry) => entry !== '')
    .slice(0, MAX_OPTIONS);
  if (!prompt || options.length < 2) return null;

  const answerRaw = raw.answer ?? raw.correct ?? raw.correctIndex;
  const answer = typeof answerRaw === 'number' ? answerRaw : Number.parseInt(str(answerRaw), 10);
  if (!Number.isInteger(answer) || answer < 0 || answer >= options.length) return null;

  const commentary = asArray(raw.commentary ?? raw.explanations)
    .map((entry) => text(entry, MAX_COMMENTARY).trim())
    .slice(0, options.length);
  const alignedCommentary = commentary.length === options.length ? commentary : undefined;

  return {
    prompt,
    options,
    answer,
    ...(alignedCommentary ? { commentary: alignedCommentary } : {}),
  };
}

export function canonicalQuizBlock(record: Record<string, unknown>): QuizBlock | null {
  const title = text(record.title ?? record.heading, MAX_PROMPT).trim();
  const questions = asArray(record.questions ?? record.items)
    .map(canonicalQuestion)
    .filter((question): question is QuizQuestion => question !== null)
    .slice(0, MAX_QUESTIONS);
  if (!title && questions.length === 0) return null;

  const verdicts = asArray(record.verdicts ?? record.results)
    .map((entry) => text(entry, MAX_VERDICT_TEXT).trim())
    .filter((entry) => entry !== '')
    .slice(0, MAX_VERDICTS);

  const suggestions = asArray(record.suggestions ?? record.chips)
    .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
    .filter((entry) => entry !== '')
    .slice(0, MAX_SUGGESTIONS)
    .map((entry) => entry.slice(0, MAX_SUGGESTION_TEXT));

  return {
    type: 'quiz',
    title,
    questions,
    ...(verdicts.length > 0 ? { verdicts } : {}),
    ...(suggestions.length > 0 ? { suggestions } : {}),
  };
}