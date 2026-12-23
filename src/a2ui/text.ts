/** A value read as text: numbers and booleans stringify; an object reads as
 * nothing rather than as "[object Object]". One law for the whole tree: the
 * renderer reads raw, callers that need it trim at their own site. */
export function textValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}