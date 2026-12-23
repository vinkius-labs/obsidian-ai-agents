/**
 * THE CLIPBOARD LAW the two toolbars share: the rows out as CSV text (quoting
 * any cell that carries a comma, quote or newline), written to the clipboard
 * in one click, no round trip.
 */
export function toCsv(rows: readonly (readonly string[])[]): string {
  return rows
    .map((row) => row.map((cell) => (/[",\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell)).join(','))
    .join('\n');
}

/** One click, one write: the toolbar hands its rows, the clipboard takes
 * them; the promise settles so the copy action can acknowledge in place. */
export function copyCsv(rows: readonly (readonly string[])[]): Promise<void> {
  return navigator.clipboard.writeText(toCsv(rows)).then(() => undefined, () => undefined);
}