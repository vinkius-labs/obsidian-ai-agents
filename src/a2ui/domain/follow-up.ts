/**
 * The follow-up a click sends the agent. Ported from
 * the Vinkius web app (logic identical).
 *
 * `{name}` placeholders take the clicked item's values; a template that names
 * none still says what was clicked, as `label: value` lines after it (the same
 * shape a Button's action context takes), so the agent always knows which item
 * the user meant.
 */

/** One fact about what the user clicked: the placeholder names it answers to, its label and value. */
export interface FollowUpField {
  /** Placeholder names, matched case-insensitively (`{title}`, `{Customer}`). */
  readonly names: readonly string[];
  /** The name the context line uses when the template names no placeholder. */
  readonly label: string;
  readonly value: string;
}

export function fillFollowUp(template: string, fields: readonly FollowUpField[]): string {
  let filled = false;
  const text = template.replace(/\{([^{}]+)\}/g, (match, raw: string) => {
    const name = raw.trim().toLowerCase();
    const field = fields.find((entry) => entry.names.some((candidate) => candidate.toLowerCase() === name));
    if (!field) return match;
    filled = true;
    return field.value;
  });
  if (filled) return text;
  const context = fields
    .filter((field) => field.value.trim() !== '')
    .map((field) => `${field.label}: ${field.value}`);
  return context.length > 0 ? `${text}\n\n${context.join('\n')}` : text;
}

/**
 * A follow-up that carries the user's own choices. The template fills from
 * the item's facts and choices alike; every choice the template does not name
 * (a size picked, a party size set) is still appended as a `label: value`
 * line, so a decision made in the surface never gets lost on the way to the
 * agent.
 */
export function fillFollowUpWithChoices(
  template: string,
  fields: readonly FollowUpField[],
  choices: readonly FollowUpField[],
): string {
  const filled = fillFollowUp(template, [...fields, ...choices]);
  const named = new Set(
    [...template.matchAll(/\{([^{}]+)\}/g)]
      .map((match) => match[1])
      .filter((name): name is string => name !== undefined)
      .map((name) => name.trim().toLowerCase()),
  );
  const extra = choices
    .filter((choice) => choice.value.trim() !== '' && !choice.names.some((name) => named.has(name.toLowerCase())))
    .map((choice) => `${choice.label}: ${choice.value}`)
    .filter((line) => !filled.includes(line));
  return extra.length > 0 ? `${filled}${filled.includes('\n\n') ? '\n' : '\n\n'}${extra.join('\n')}` : filled;
}