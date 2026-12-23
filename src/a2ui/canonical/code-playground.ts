/** Ported from the Vinkius web app (logic identical). */

import { asArray, isPlainObject, str, text } from './helpers';

export interface PlaygroundFile {
  path: string;
  content: string;
}

export interface CodePlaygroundBlock {
  type: 'code-playground';
  title: string;
  language: 'html' | 'css' | 'javascript';
  code: string;
  files?: PlaygroundFile[];
  suggestions?: string[];
}

const RUNNABLE_LANGUAGES = ['html', 'css', 'javascript'] as const;
type RunnableLanguage = (typeof RUNNABLE_LANGUAGES)[number];

const RUNNABLE_EXTENSIONS = ['.html', '.css', '.js', '.jsx', '.mjs'] as const;

const MAX_CODE = 40_000;
const MAX_TITLE = 160;
const MAX_SUGGESTIONS = 4;
const MAX_SUGGESTION_TEXT = 120;
const MAX_FILES = 8;
const MAX_FILE_PATH = 100;
const MAX_FILE_CONTENT = 20_000;

function canonicalLanguage(raw: unknown): RunnableLanguage | null {
  const value = str(raw).toLowerCase();
  return (RUNNABLE_LANGUAGES as readonly string[]).includes(value)
    ? (value as RunnableLanguage)
    : null;
}

function canonicalFilePath(raw: unknown): string | null {
  const rawPath = str(raw).trim().replace(/^\/+/, '');
  if (!rawPath || rawPath.length > MAX_FILE_PATH) return null;
  const lower = rawPath.toLowerCase();
  const runnable = RUNNABLE_EXTENSIONS.some((extension) => lower.endsWith(extension));
  return runnable ? rawPath : null;
}

function canonicalProjectFile(raw: unknown): PlaygroundFile | null {
  if (!isPlainObject(raw)) return null;
  const path = canonicalFilePath(raw.path ?? raw.name);
  const content = text(raw.content ?? raw.code ?? raw.source, MAX_FILE_CONTENT).trim();
  if (!path || !content) return null;
  return { path, content };
}

function canonicalProjectFiles(raw: unknown): PlaygroundFile[] | null {
  const seen = new Set<string>();
  const files: PlaygroundFile[] = [];
  for (const entry of asArray(raw)) {
    if (files.length >= MAX_FILES) break;
    const file = canonicalProjectFile(entry);
    if (!file || seen.has(file.path.toLowerCase())) continue;
    seen.add(file.path.toLowerCase());
    files.push(file);
  }
  const hasHtmlEntry = files.some((file) => file.path.toLowerCase().endsWith('.html'));
  return files.length > 0 && hasHtmlEntry ? files : null;
}

export function canonicalCodePlaygroundBlock(record: Record<string, unknown>): CodePlaygroundBlock | null {
  const title = text(record.title ?? record.name ?? record.heading, MAX_TITLE).trim();
  const language = canonicalLanguage(record.language ?? record.lang);
  const code = text(record.code ?? record.content ?? record.source, MAX_CODE).trim();
  if (!title || !language || !code) return null;

  const files = canonicalProjectFiles(record.files ?? record.project);

  const suggestions = asArray(record.suggestions ?? record.chips)
    .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
    .filter((entry) => entry !== '')
    .slice(0, MAX_SUGGESTIONS)
    .map((entry) => entry.slice(0, MAX_SUGGESTION_TEXT));

  return {
    type: 'code-playground',
    title,
    language,
    code,
    ...(files ? { files } : {}),
    ...(suggestions.length > 0 ? { suggestions } : {}),
  };
}