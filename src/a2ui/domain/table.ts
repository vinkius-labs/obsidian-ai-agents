/**
 * THE TABLE RENDERER: a DOM port of the A2UI table panel. Mirrors
 * the Vinkius web app: sortable
 * columns (numbers sort by value, first click takes the column's alignment
 * direction), a filter box once the table is long, paging (PAGE_ROWS) with a
 * show-all affordance, numeric columns aligning right on their own, cells
 * carrying links, images, status pills, trends and strong emphasis; a row
 * opens its link or, with `rowPrompt`, asks the agent the row's follow-up.
 *
 * Plugin laws: no icon set ships with the plugin, so a cell's icon name stays
 * text (the image leads every cell that has one); copy CSV only (no browser
 * download inside a note); tokens carry the pills and typography.
 */

import { lucide } from '../../views/icons';
import { humanize } from '../canonical/helpers';
import type { CanonicalChartPayload, PanelAlign, PanelCell, TableBlock } from '../canonical';
import { fillFollowUp } from './follow-up';
import { copyAction, domainToolbar } from './toolbar';
import { drawChart } from './chart';
import type { DomainContext } from './types';

/** Rows shown before the "show all" affordance (mirrors PAGE_ROWS). */
const PAGE_ROWS = 10;
/** A table this long earns a filter box (mirrors FILTER_MIN_ROWS). */
const FILTER_MIN_ROWS = 8;
/** Provider object ids (Stripe and friends) read as code, not prose (mirrors ID_SHAPED). */
const ID_SHAPED = /^(ch|cus|re|dp|pi|sub|in|price|prod|acct|card|evt|txn)_[A-Za-z0-9]{6,}$/;

type Sort = { column: number; order: 'asc' | 'desc' } | null;

export function cellText(cell: PanelCell | undefined): string {
  if (!cell) return '';
  return cell.kind === 'stat' ? cell.stat.value : cell.text;
}

/** A number inside a display string: "$12,400" → 12400, "98.2%" → 98.2 (mirrors numericValue). */
function numericValue(cell: PanelCell | undefined): number | null {
  if (!cell) return null;
  if (cell.kind === 'stat') return numericValue({ kind: 'text', text: cell.stat.value });
  const compact = cell.text.replace(/[\s\u00a0]/g, '');
  if (!/^[^\d-]{0,4}-?[\d.,]+[^\d]{0,4}$/.test(compact)) return null;
  // A letter right before the dash is an identifier ("VNK-0109", "ISSUE-42"), not a negative amount.
  if (/[A-Za-z]-\d/.test(compact)) return null;
  const digits = compact.replace(/[^\d.,-]/g, '');
  const lastComma = digits.lastIndexOf(',');
  const lastDot = digits.lastIndexOf('.');
  const decimalComma = lastComma > lastDot && digits.length - lastComma - 1 !== 3;
  const normalized = decimalComma ? digits.replace(/\./g, '').replace(',', '.') : digits.replace(/,/g, '');
  const value = Number.parseFloat(normalized);
  return Number.isFinite(value) ? value : null;
}

/** Declared alignment wins; otherwise a column whose every value is a number aligns right. */
function columnAlignments(block: TableBlock): PanelAlign[] {
  return block.columns.map((_, index) => {
    const declared = block.align?.[index];
    if (declared) return declared;
    const values = block.rows.map((row) => row[index]).filter((cell) => cellText(cell) !== '');
    return values.length > 0 && values.every((cell) => numericValue(cell) !== null) ? 'right' : 'left';
  });
}

function compareCells(left: PanelCell | undefined, right: PanelCell | undefined): number {
  const a = numericValue(left);
  const b = numericValue(right);
  if (a !== null && b !== null) return a - b;
  return cellText(left).localeCompare(cellText(right), undefined, { numeric: true, sensitivity: 'base' });
}

/**
 * `{Column}` placeholders of a row prompt take that row's values. A prompt
 * that names no column still says which row was clicked: the row follows as
 * `Column: value` lines (mirrors fillRowPrompt).
 */
function fillRowPrompt(template: string, columns: string[], row: PanelCell[]): string {
  return fillFollowUp(template, columns.map((column, index) => ({
    names: [column, humanize(column)],
    label: humanize(column),
    value: cellText(row[index]),
  })));
}

function rowHref(row: PanelCell[]): string | undefined {
  for (const cell of row) {
    if (cell.kind === 'text' && cell.href) return cell.href;
  }
  return undefined;
}

/** Draws the table. `ctx.select` is not part of this primitive's contract (rows click, they do not filter). */
export function drawTable(host: HTMLElement, block: TableBlock, ctx: DomainContext): void {
  const state = { sort: null as Sort, query: '', expanded: false };
  const panel = host.createDiv('a2ui-table-panel');
  const render = (): void => {
    panel.setText('');
    const needle = state.query.trim().toLowerCase();
    const indexed = block.rows.map((row, index) => ({ row, index }));
    const filtered = needle === ''
      ? indexed
      : indexed.filter(({ row }) => row.some((cell) => cellText(cell).toLowerCase().includes(needle)));
    let visible = filtered;
    if (state.sort !== null) {
      const direction = state.sort.order === 'asc' ? 1 : -1;
      const column = state.sort.column;
      visible = [...filtered].sort((left, right) => direction * compareCells(left.row[column], right.row[column]) || left.index - right.index);
    }
    domainToolbar(panel, {
      title: block.title,
      meta: needle === '' ? `${block.rows.length} rows` : `${visible.length} of ${block.rows.length} rows`,
      actions: (band) => {
        if (block.rows.length >= FILTER_MIN_ROWS) {
          const label = band.createEl('label', { cls: 'a2ui-filter' });
          const glyph = label.createSpan({ cls: 'a2ui-filter-icon' });
          glyph.innerHTML = lucide('search', 14, 1.8);
          const input = label.createEl('input', {
            attr: { type: 'search', placeholder: 'Filter rows', 'aria-label': 'Filter rows' },
            cls: 'a2ui-table-filter',
          });
          input.value = state.query;
          input.addEventListener('input', () => {
            state.query = input.value;
            render();
            const fresh = panel.querySelector?.('input.a2ui-table-filter') as HTMLInputElement | null | undefined;
            fresh?.focus();
            fresh?.setSelectionRange(fresh.value.length, fresh.value.length);
          });
        }
        copyAction(band, 'Copy CSV', () => [block.columns, ...visible.map(({ row }) => row.map((cell) => cellText(cell)))]);
      },
    });

    const count = visible.length;
    const paged = state.expanded || needle !== '' ? visible : visible.slice(0, PAGE_ROWS);
    const hidden = count - paged.length;
    const body = panel.createDiv('a2ui-table-body');
    if (paged.length === 0) {
      body.createDiv('a2ui-table-empty').setText(needle === '' ? 'No rows' : `No rows match "${state.query}"`);
    } else {
      const align = columnAlignments(block);
      const table = body.createEl('table', { cls: 'a2ui-table' });
      const head = table.createEl('thead').createEl('tr');
      block.columns.forEach((column, index) => {
        const sort = state.sort;
        const order = sort !== null && sort.column === index ? sort.order : null;
        const alignment = align[index] ?? 'left';
        const th = head.createEl('th', {
          cls: `a2ui-align-${alignment}`,
          attr: { scope: 'col', 'aria-sort': order === 'asc' ? 'ascending' : order === 'desc' ? 'descending' : 'none' },
        });
        const button = th.createEl('button', {
          cls: `a2ui-table-sort${alignment === 'right' ? ' is-right' : ''}${order !== null ? ' is-active' : ''}`,
          attr: { type: 'button', 'aria-label': `Sort by ${humanize(column)}` },
        });
        button.createSpan({ text: humanize(column) });
        const glyph = button.createSpan({ cls: 'a2ui-sort-icon' });
        glyph.innerHTML = lucide(order === 'asc' ? 'arrow-up' : order === 'desc' ? 'arrow-down' : 'chevrons-up-down', 12, 2);
        button.addEventListener('click', () => {
          const first = align[index] === 'right' ? 'desc' : 'asc';
          if (state.sort === null || state.sort.column !== index) state.sort = { column: index, order: first };
          else if (state.sort.order === first) state.sort = { column: index, order: first === 'asc' ? 'desc' : 'asc' };
          else state.sort = null;
          render();
        });
      });
      head.createEl('th', { cls: 'a2ui-table-rail', attr: { 'aria-hidden': 'true' } });
      const tbody = table.createEl('tbody');
      for (const { row } of paged) {
        const clickable = rowHref(row) !== undefined || (block.rowPrompt !== undefined && block.rowPrompt.trim() !== '');
        const tr = tbody.createEl('tr', { cls: clickable ? 'is-interactive' : undefined });
        block.columns.forEach((_, columnIndex) => {
          const td = tr.createEl('td', { cls: `a2ui-align-${align[columnIndex] ?? 'left'}` });
          drawCell(td, row[columnIndex], ctx);
        });
        const rail = tr.createEl('td', { cls: 'a2ui-table-rail' });
        if (clickable) {
          const affordance = rail.createSpan({ cls: 'a2ui-row-affordance' });
          affordance.innerHTML = lucide(rowHref(row) !== undefined ? 'arrow-up-right' : 'message-square-text', 14, 2);
        }
        if (clickable) {
          /* Gold keyboard affordance: table-renderer.tsx:321/324 gives the
           * clickable row `tabIndex={clickable ? 0 : undefined}` and
           * `onKeyDown={onRowKey}`; onRowKey (table-renderer.tsx:197-201)
           * returns on any other key, preventDefaults, then activates the
           * row. tabindex makes the a2ui-table.css :focus-visible arm
           * reachable; Enter/Space reuse the click's activate(). */
          tr.setAttribute('tabindex', '0');
          tr.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            activate(row, block, ctx);
          });
          tr.addEventListener('click', (event) => {
            if ((event.target as Element).closest('a') !== null) return;
            activate(row, block, ctx);
          });
        }
      }
    }
    if (hidden > 0 || (state.expanded && count > PAGE_ROWS && state.query.trim() === '')) {
      const toggle = panel.createEl('button', {
        cls: `a2ui-table-expand${state.expanded ? ' is-expanded' : ''}`,
        attr: { type: 'button' },
      });
      toggle.createSpan({ text: state.expanded ? 'Show less' : `Show all ${count} rows` });
      const chevron = toggle.createSpan({ cls: 'a2ui-expand-icon' });
      chevron.innerHTML = lucide('chevron-down', 14, 2);
      toggle.addEventListener('click', () => {
        state.expanded = !state.expanded;
        render();
      });
    }
    if (block.chart !== undefined) {
      const derived = tableChartPayload(block);
      if (derived !== null) drawChart(panel, derived, ctx);
    }
  };
  render();
}

function activate(row: PanelCell[], block: TableBlock, ctx: DomainContext): void {
  const href = rowHref(row);
  if (href !== undefined) {
    ctx.open(href);
    return;
  }
  const prompt = block.rowPrompt;
  if (prompt !== undefined && prompt.trim() !== '') {
    ctx.ask(fillRowPrompt(prompt, block.columns, row));
  }
}

/** A cell reads as text, stat, link, image or status pill; the plugin draws icon names as text. */
function drawCell(td: HTMLElement, cell: PanelCell | undefined, ctx: DomainContext): void {
  if (cell === undefined) return;
  if (cell.kind === 'stat') {
    const stat = cell.stat;
    const value = td.createSpan({ text: stat.value, cls: 'a2ui-table-stat' });
    if (stat.trend !== undefined) {
      const trend = stat.trend === 'up' ? '▲' : stat.trend === 'down' ? '▼' : '—';
      value.createSpan({ text: ` ${trend}`, cls: `a2ui-trend is-${stat.trend}` });
    }
    if (stat.hint !== undefined) value.createDiv({ text: stat.hint, cls: 'a2ui-table-hint' });
    return;
  }
  if (cell.image !== undefined) {
    td.createEl('img', { attr: { src: cell.image, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }, cls: 'a2ui-table-cell-image' });
  } else if (cell.icon !== undefined && cell.icon.trim() !== '') {
    td.createSpan({ text: cell.icon, cls: 'a2ui-table-cell-icon' });
  }
  const body = td.createSpan({
    text: cell.text,
    cls: cell.tone !== undefined ? `a2ui-pill a2ui-pill-${cell.tone}` : ID_SHAPED.test(cell.text) ? 'a2ui-table-id' : cell.strong === true ? 'a2ui-table-strong' : undefined,
  });
  if (cell.href !== undefined) {
    const link = body.createEl('a', { text: cell.text, attr: { href: cell.href, target: '_blank', rel: 'noopener' }, cls: 'a2ui-table-link' });
    link.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      ctx.open(cell.href ?? '');
    });
  }
}

/**
 * A table's derived chart: the model names the x column (name or index) and
 * the numeric series; the host builds the canonical payload from the table's
 * own rows, single source of truth, degrading to nothing when the spec
 * references nothing numeric (mirrors the cloud's law).
 */
function tableChartPayload(block: TableBlock): import('../canonical').CanonicalChartPayload | null {
  const spec = block.chart;
  if (spec === undefined) return null;
  const columns = block.columns;
  const resolve = (ref: string | number): number | null => {
    if (typeof ref === 'number') return ref >= 0 && ref < columns.length ? ref : null;
    const exact = columns.findIndex((column) => column.toLowerCase() === ref.toLowerCase());
    return exact >= 0 ? exact : null;
  };
  const xIndex = spec.x !== undefined ? resolve(spec.x) : 0;
  if (xIndex === null) return null;
  const seriesIndexes = (spec.series ?? columns.map((_, index) => index).filter((index) => index !== xIndex))
    .map(resolve)
    .filter((index): index is number => index !== null);
  if (seriesIndexes.length === 0) return null;
  const series = seriesIndexes.map((index) => ({
    name: humanize(columns[index] ?? String(index)),
    values: block.rows.map((row) => numericValue(row[index])),
  }));
  const categories = block.rows.map((row) => cellText(row[xIndex]));
  return { kind: spec.kind ?? 'bar', categories, series } as CanonicalChartPayload;
}