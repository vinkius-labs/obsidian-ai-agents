/** Ported from the Vinkius web app (logic identical). */

import { asArray, isPlainObject, str, text } from './helpers';

export interface DecisionTreeOption {
  label: string;
  next: string;
}

export interface DecisionTreeNode {
  id: string;
  prompt: string;
  options: DecisionTreeOption[];
}

export interface DecisionTreeOutcome {
  id: string;
  title: string;
  detail: string;
  tone?: 'default' | 'accent' | 'success' | 'warning' | 'danger';
}

export interface DecisionTreeBlock {
  type: 'decision-tree';
  title: string;
  start: string;
  nodes: DecisionTreeNode[];
  outcomes: DecisionTreeOutcome[];
  suggestions?: string[];
}

const MAX_NODES = 30;
const MAX_OUTCOMES = 20;
const MAX_OPTIONS = 6;
const MAX_ID = 64;
const MAX_PROMPT = 400;
const MAX_LABEL = 120;
const MAX_TITLE = 160;
const MAX_DETAIL = 600;
const MAX_SUGGESTIONS = 4;
const MAX_SUGGESTION_TEXT = 120;

function canonicalId(raw: unknown): string {
  return str(raw).trim().slice(0, MAX_ID);
}

function canonicalNode(raw: unknown): DecisionTreeNode | null {
  if (!isPlainObject(raw)) return null;
  const id = canonicalId(raw.id);
  const prompt = text(raw.prompt ?? raw.question ?? raw.text, MAX_PROMPT).trim();
  const options = asArray(raw.options ?? raw.choices)
    .map((entry) => {
      if (!isPlainObject(entry)) return null;
      const label = text(entry.label ?? entry.text, MAX_LABEL).trim();
      const next = canonicalId(entry.next ?? entry.target ?? entry.goto);
      return label && next ? { label, next } : null;
    })
    .filter((entry): entry is DecisionTreeOption => entry !== null)
    .slice(0, MAX_OPTIONS);
  // One option is a legitimate funnel ("Yes → the one next question"); zero
  // options is a dead end the tree cannot walk, so only that is dropped here.
  if (!id || !prompt || options.length < 1) return null;
  return { id, prompt, options };
}

function canonicalOutcome(raw: unknown): DecisionTreeOutcome | null {
  if (!isPlainObject(raw)) return null;
  const id = canonicalId(raw.id);
  const title = text(raw.title ?? raw.verdict ?? raw.headline, MAX_TITLE).trim();
  const detail = text(raw.detail ?? raw.description ?? raw.text, MAX_DETAIL).trim();
  if (!id || !title) return null;
  const rawTone = str(raw.tone).toLowerCase();
  const tone = rawTone === 'accent' || rawTone === 'success' || rawTone === 'warning' || rawTone === 'danger'
    ? (rawTone as DecisionTreeOutcome['tone'])
    : undefined;
  return { id, title, detail, ...(tone ? { tone } : {}) };
}

export function canonicalDecisionTreeBlock(record: Record<string, unknown>): DecisionTreeBlock | null {
  const title = text(record.title ?? record.heading, MAX_PROMPT).trim();
  const start = canonicalId(record.start ?? record.startNode ?? record.root);
  const nodes = asArray(record.nodes)
    .map(canonicalNode)
    .filter((node): node is DecisionTreeNode => node !== null)
    .slice(0, MAX_NODES);
  const outcomes = asArray(record.outcomes ?? record.verdicts)
    .map(canonicalOutcome)
    .filter((outcome): outcome is DecisionTreeOutcome => outcome !== null)
    .slice(0, MAX_OUTCOMES);
  if (!title || !start || nodes.length === 0 || outcomes.length === 0) return null;

  const known = new Set<string>([...nodes.map(({ id }) => id), ...outcomes.map(({ id }) => id)]);
  const reachableNodes = nodes
    .map((node) => ({
      ...node,
      options: node.options.filter(({ next }) => known.has(next)),
    }))
    .filter((node) => node.options.length >= 1);
  if (!known.has(start) || !reachableNodes.some(({ id }) => id === start)) return null;

  const suggestions = asArray(record.suggestions ?? record.chips)
    .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
    .filter((entry) => entry !== '')
    .slice(0, MAX_SUGGESTIONS)
    .map((entry) => entry.slice(0, MAX_SUGGESTION_TEXT));

  return {
    type: 'decision-tree',
    title,
    start,
    nodes: reachableNodes,
    outcomes,
    ...(suggestions.length > 0 ? { suggestions } : {}),
  };
}