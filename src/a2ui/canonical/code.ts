/** Ported from the Vinkius web app (logic identical). */

import { str, text } from './helpers';

export interface CodeBlock {
  type: 'code';
  code: string;
  language?: string;
  filename?: string;
}

export function canonicalCodeBlock(record: Record<string, unknown>): CodeBlock | null {
  const code = text(record.code ?? record.content ?? record.source, 20000);
  if (!code) return null;
  const language = str(record.language ?? record.lang).toLowerCase();
  const filename = str(record.filename ?? record.title ?? record.name);
  return {
    type: 'code',
    code,
    ...(language ? { language } : {}),
    ...(filename ? { filename } : {}),
  };
}