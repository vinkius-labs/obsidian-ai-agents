/** Ported from the Vinkius web app (logic identical). */

import { asArray, isPlainObject, text } from './helpers';

export interface Flashcard {
  front: string;
  back: string;
  hint?: string;
  explanation?: string;
}

export interface FlashcardsBlock {
  type: 'flashcards';
  title: string;
  cards: Flashcard[];
  suggestions?: string[];
}

const MAX_CARDS = 30;
const MAX_FRONT = 400;
const MAX_BACK = 400;
const MAX_HINT = 200;
const MAX_EXPLANATION = 600;
const MAX_TITLE = 200;
const MAX_SUGGESTIONS = 4;
const MAX_SUGGESTION_TEXT = 120;

function canonicalCard(raw: unknown): Flashcard | null {
  if (!isPlainObject(raw)) return null;
  const front = text(raw.front ?? raw.question ?? raw.prompt, MAX_FRONT).trim();
  const back = text(raw.back ?? raw.answer, MAX_BACK).trim();
  if (!front || !back) return null;
  const hint = text(raw.hint, MAX_HINT).trim();
  const explanation = text(raw.explanation ?? raw.why, MAX_EXPLANATION).trim();
  return {
    front,
    back,
    ...(hint ? { hint } : {}),
    ...(explanation ? { explanation } : {}),
  };
}

export function canonicalFlashcardsBlock(record: Record<string, unknown>): FlashcardsBlock | null {
  const title = text(record.title ?? record.heading, MAX_TITLE).trim();
  const cards = asArray(record.cards ?? record.items)
    .map(canonicalCard)
    .filter((card): card is Flashcard => card !== null)
    .slice(0, MAX_CARDS);
  if (!title && cards.length === 0) return null;

  const suggestions = asArray(record.suggestions ?? record.chips)
    .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
    .filter((entry) => entry !== '')
    .slice(0, MAX_SUGGESTIONS)
    .map((entry) => entry.slice(0, MAX_SUGGESTION_TEXT));

  return {
    type: 'flashcards',
    title,
    cards,
    ...(suggestions.length > 0 ? { suggestions } : {}),
  };
}